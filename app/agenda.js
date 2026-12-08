// Espaço Due — telas do agendamento (Aluno, Professor e Admin).
// O app só LÊ as coleções da agenda; toda ação (cancelar, repor, chamada, matrícula, turma,
// feriado) vai para a API do Worker, que aplica prazos, créditos e lotação em transações.
// Veja docs/agendamento.md.
import {
  doc, getDoc, getDocs, updateDoc, deleteField, collection, query, where, orderBy, limit,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

// ------------------------------------------------------------- papéis
// Flags acumuláveis (isAdmin/isTeacher/isStudent) + o campo "role" antigo.
export function papeis(u) {
  const role = u?.role;
  return {
    admin: u?.isAdmin === true || role === 'admin',
    prof: u?.isTeacher === true || role === 'professor',
    aluno: u?.isStudent === true || role === 'aluno',
    fisio: u?.isPhysio === true,
    ativo: !!u && u.active !== false,
  };
}
export function papelTexto(u) {
  const p = papeis(u);
  return [p.admin && 'Administração', p.prof && 'Professor(a)', p.fisio && 'Fisioterapeuta', p.aluno && 'Aluno(a)'].filter(Boolean).join(' · ') || 'Sem papel';
}

// --------------------------------------------------------------- datas
// "Hoje" e os horários seguem Brasília, como no Worker.
const TZ = 'America/Sao_Paulo';
const PRAZO_MS = 3 * 3600 * 1000;
const LIMITE_CREDITOS = 2;
const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const DIAS_LONGOS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const fmtDia = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtHora = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });

const diaSP = (d = new Date()) => fmtDia.format(d);                    // 'YYYY-MM-DD'
const mesSP = (d = new Date()) => diaSP(d).slice(0, 7);                // 'YYYY-MM'
const horaSP = (d) => fmtHora.format(d);                               // 'HH:MM'
const instante = (iso, hora = '00:00') => new Date(`${iso}T${hora}:00-03:00`);
const diaSemana = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
const dataBR = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const dataBRAno = (iso) => `${dataBR(iso)}/${iso.slice(0, 4)}`;
const toDate = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);
const mesTexto = (mes) => `${MESES[Number(mes.slice(5)) - 1]} de ${mes.slice(0, 4)}`;
const mesCurto = (mes) => MESES[Number(mes.slice(5)) - 1];
function somaDias(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function somaMeses(mes, n) {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(Date.UTC(a, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
function ultimoDia(mes) {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
}
const inicioSemana = (iso) => somaDias(iso, -((diaSemana(iso) + 6) % 7)); // segunda-feira
function diaTexto(iso) {
  const hoje = diaSP();
  if (iso === hoje) return 'Hoje';
  if (iso === somaDias(hoje, 1)) return 'Amanhã';
  if (iso === somaDias(hoje, -1)) return 'Ontem';
  return `${DIAS_LONGOS[diaSemana(iso)]}, ${dataBR(iso)}`;
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ------------------------------------------------------------- reservas
const STATUS = {
  confirmado: ['Confirmada', ''],
  presente: ['Presente', 'ok'],
  falta_injustificada: ['Falta', 'falta'],
  cancelado_no_prazo: ['Cancelada', 'cancel'],
  cancelado_fora_prazo: ['Cancelada fora do prazo', 'cancel'],
};
const ATIVAS = ['confirmado', 'presente', 'falta_injustificada'];
const cancelada = (b) => b.status?.startsWith('cancelado');
const lista = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
const porNome = (a, b) => (a.nome || a.name || '').localeCompare(b.nome || b.name || '', 'pt-BR');
const ordemTurma = (a, b) => ((a.dayOfWeek + 6) % 7) - ((b.dayOfWeek + 6) % 7) || String(a.startTime).localeCompare(String(b.startTime)) || porNome(a, b);
const matriculaAtiva = (m, hoje = diaSP()) => !m.endDate || m.endDate >= hoje;

export function criarAgenda(ctx) {
  const { db, auth, S, CFG, shell, toast, errMsg, esc, $, $$, avatarHTML, fotosDe, icon, dadosPessoaisHTML, privadoRef } = ctx;
  const uid = () => S.user.uid;
  const eu = () => papeis(S.perfil);
  const col = (c) => collection(db, c);

  // ---------------------------------------------------------------- API
  async function api(rota, corpo = {}) {
    const base = String(CFG.apiUrl || '').replace(/\/$/, '');
    if (!base) throw new Error('Falta o endereço da API (apiUrl) no config.js.');
    const token = await auth.currentUser.getIdToken();
    let r;
    try {
      r = await fetch(`${base}/${rota}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(corpo),
      });
    } catch {
      throw new Error('Sem conexão com o servidor. Verifique a internet.');
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.erro || `Erro ${r.status}. Tente de novo.`);
    return j.resultado;
  }

  // ------------------------------------------------------------- modal
  // Devolve os valores dos campos [name] se confirmar, ou null se voltar.
  function modal({ titulo, corpo = '', ok = 'Confirmar', voltar = 'Voltar', perigo = false }) {
    return new Promise((resolve) => {
      const d = document.createElement('dialog');
      d.className = 'modal';
      d.innerHTML = `<form method="dialog">
        <h3>${esc(titulo)}</h3>
        <div class="modal-body">${corpo}</div>
        <div class="btn-row end">
          <button value="n" class="btn sm ghost" formnovalidate>${esc(voltar)}</button>
          ${ok ? `<button value="s" class="btn sm ${perigo ? 'danger' : ''}">${esc(ok)}</button>` : ''}
        </div></form>`;
      document.body.append(d);
      d.addEventListener('close', () => {
        const v = d.returnValue === 's'
          ? Object.fromEntries($$('[name]', d).map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value]))
          : null;
        d.remove();
        resolve(v);
      });
      d.showModal();
    });
  }

  async function acao(btn, fn) {
    if (btn) btn.disabled = true;
    try { return await fn(); } catch (e) { toast(errMsg(e), true); return undefined; } finally { if (btn?.isConnected) btn.disabled = false; }
  }

  // --------------------------------------------------------- leituras
  const creditosDe = async (studentId) => lista(await getDocs(query(col('makeup_credits'), where('studentId', '==', studentId))));
  const sessoesPorId = async (ids) => {
    const unicos = [...new Set(ids)];
    const docs = await Promise.all(unicos.map((id) => getDoc(doc(db, 'class_sessions', id)).catch(() => null)));
    return Object.fromEntries(docs.filter((d) => d?.exists()).map((d) => [d.id, { id: d.id, ...d.data() }]));
  };
  // Aulas num intervalo [ini, fim) de datas; professor (sem ser Admin) só vê as suas.
  function filtroEquipe(teacherId) {
    if (teacherId) return [where('teacherId', '==', teacherId)];
    return eu().admin ? [] : [where('teacherId', '==', uid())];
  }
  async function sessoesEntre(ini, fim, teacherId) {
    return lista(await getDocs(query(col('class_sessions'), ...filtroEquipe(teacherId),
      where('startsAt', '>=', instante(ini)), where('startsAt', '<', instante(fim)), orderBy('startsAt'))));
  }
  async function reservasEntre(ini, fim, teacherId) {
    return lista(await getDocs(query(col('bookings'), ...filtroEquipe(teacherId),
      where('startsAt', '>=', instante(ini)), where('startsAt', '<', instante(fim)), orderBy('startsAt'))));
  }
  let cacheUsers = null;
  async function todosUsuarios(recarregar = false) {
    if (!cacheUsers || recarregar) cacheUsers = lista(await getDocs(col('users'))).sort(porNome);
    return cacheUsers;
  }

  // ------------------------------------------------------------ peças
  const badgeTipo = (t) => (t === 'reposicao' ? '<span class="badge repo">Reposição</span>' : '<span class="badge">Regular</span>');
  const badgeStatus = (s) => { const [t, c] = STATUS[s] || [s, '']; return `<span class="badge st ${c}">${esc(t)}</span>`; };
  function lotacaoHTML(s) {
    const cheia = s.occupied >= s.maxCapacity;
    return `<div class="lot ${cheia ? 'full' : ''}" title="Ocupação"><b>${s.occupied ?? 0}/${s.maxCapacity ?? 0}</b><small>${cheia ? 'lotada' : 'vagas'}</small></div>`;
  }
  function chamadaBadge(s) {
    if (s.attendanceTakenAt) return '<span class="badge st ok">Chamada feita</span>';
    if (toDate(s.startsAt) <= new Date() && (s.occupied || 0) > 0) return '<span class="badge st falta">Chamada pendente</span>';
    return '';
  }
  function sessaoCardHTML(s, { prof = true, data = true, extra = '' } = {}) {
    return `<a class="card aula" href="#/aula/${esc(s.id)}">
      <div class="next-class">
        <div class="when"><small>${DIAS[diaSemana(s.date)]}</small><b>${esc(s.startTime)}</b></div>
        <div class="grow"><h3>${esc(s.className)}</h3>
          <p class="muted small">${data ? esc(diaTexto(s.date)) : ''}${data && prof ? ' · ' : ''}${prof ? esc(s.teacherName || '') : ''}</p>
          <div class="tags">${chamadaBadge(s)}${extra}</div></div>
        ${lotacaoHTML(s)}
      </div></a>`;
  }
  function prazoTexto(b) {
    const inicio = toDate(b.startsAt);
    const prazo = new Date(inicio - PRAZO_MS);
    const mesmoDia = diaSP(prazo) === b.date;
    const quando = `${horaSP(prazo)}${mesmoDia ? '' : ` de ${dataBR(diaSP(prazo))}`}`;
    return Date.now() < prazo ? `Pode cancelar até ${quando}` : `Prazo para cancelar encerrou às ${quando}`;
  }
  function reservaCardHTML(b, s, { cancelar = false } = {}) {
    const inicio = toDate(b.startsAt);
    const futura = inicio > new Date();
    const podeCancelar = cancelar && futura && b.status === 'confirmado';
    return `<div class="card aula ${cancelada(b) ? 'apagada' : ''}">
      <div class="next-class">
        <div class="when"><small>${DIAS[diaSemana(b.date)]}</small><b>${esc(horaSP(inicio))}</b></div>
        <div class="grow"><h3>${esc(b.className)}</h3>
          <p class="muted small">${esc(diaTexto(b.date))}${s?.teacherName ? ` · ${esc(s.teacherName)}` : ''}</p>
          <div class="tags">${badgeTipo(b.type)}${b.status !== 'confirmado' || !futura ? badgeStatus(b.status) : ''}</div></div>
      </div>
      ${podeCancelar ? `<div class="aula-foot"><span class="small muted">${icon.clock}${esc(prazoTexto(b))}</span>
        <button class="btn sm danger" data-cancelar="${esc(b.id)}">Cancelar</button></div>` : ''}
    </div>`;
  }

  // Cancela uma reserva com a confirmação do que vai acontecer com o crédito.
  async function cancelarReserva(b, { equipe = false } = {}) {
    const inicio = toDate(b.startsAt);
    const agora = Date.now();
    if (agora >= inicio) { toast('A aula já começou. Use a chamada.', true); return false; }
    const fora = agora > inicio - PRAZO_MS;
    const quem = equipe ? (b.studentName || 'o aluno') : 'você';
    const titulo = `Cancelar ${b.className}?`;
    const sub = `<p class="muted small">${esc(cap(diaTexto(b.date)))} às ${esc(horaSP(inicio))}${equipe ? ` · ${esc(b.studentName || '')}` : ''}</p>`;
    if (fora && !equipe) {
      await modal({ titulo: 'Prazo encerrado', ok: null, voltar: 'Entendi',
        corpo: `${sub}<p>O cancelamento pelo app vai até <b>3 horas antes</b> da aula. Fale com a recepção do estúdio.</p>` });
      return false;
    }
    let aviso;
    if (fora) aviso = 'Faltam menos de 3 horas: fica registrado como <b>cancelado fora do prazo</b>, sem crédito de reposição.';
    else if (b.type === 'reposicao') aviso = 'Esta aula é uma <b>reposição</b>. A vaga é liberada, mas o crédito usado não volta.';
    else {
      let n = null;
      try {
        if (!equipe || eu().admin) n = (await getDocs(query(col('makeup_credits'), where('studentId', '==', b.studentId), where('month', '==', b.month)))).size;
      } catch { /* professor não lê créditos */ }
      const valido = dataBR(ultimoDia(b.month));
      if (n === null) aviso = `Se ainda houver crédito no mês, ${esc(quem)} ganha 1 crédito de reposição válido até ${valido}.`;
      else if (n < LIMITE_CREDITOS) aviso = `${equipe ? esc(quem) : 'Você'} ${equipe ? 'ganha' : 'vai ganhar'} <b>1 crédito de reposição</b> válido até ${valido}.`;
      else aviso = `${equipe ? `${esc(quem)} já usou` : 'Você já usou'} os 2 créditos de ${mesCurto(b.month)}: a vaga será liberada <b>sem crédito</b>.`;
    }
    const ok = await modal({ titulo, corpo: `${sub}<p>${aviso}</p>`, ok: 'Cancelar aula', voltar: 'Manter', perigo: true });
    if (!ok) return false;
    const r = await api('cancelar-aula', { bookingId: b.id });
    toast(r.creditoGerado ? 'Aula cancelada. 1 crédito de reposição liberado.' : 'Aula cancelada.');
    return true;
  }
  function ligarCancelar(root, reservas, opcoes) {
    $$('[data-cancelar]', root).forEach((btn) => btn.addEventListener('click', () => acao(btn, async () => {
      const b = reservas.find((x) => x.id === btn.dataset.cancelar);
      if (b && await cancelarReserva(b, opcoes)) ctx.route();
    })));
  }

  // ===================================================================
  // ALUNO
  // ===================================================================
  function saldoHTML(creds) {
    const mes = mesSP();
    const disp = creds.filter((c) => c.status === 'disponivel' && c.month >= mes).sort((a, b) => a.month.localeCompare(b.month));
    const doMes = creds.filter((c) => c.month === mes);
    const usados = doMes.filter((c) => c.status === 'utilizado').length;
    const linhas = disp.length
      ? Object.entries(disp.reduce((acc, c) => ((acc[c.month] = (acc[c.month] || 0) + 1), acc), {}))
        .map(([m, n]) => `<p><b class="big">${n}</b> crédito${n > 1 ? 's' : ''} de ${esc(mesCurto(m))} · vale até ${dataBR(ultimoDia(m))}</p>`).join('')
      : '<p class="muted">Nenhum crédito disponível agora.</p>';
    return `<section class="card saldo">
      <div class="card-head"><h3>Reposições</h3><span class="badge">${doMes.length} de ${LIMITE_CREDITOS} no mês</span></div>
      ${linhas}
      <p class="small muted">Cancelando uma aula regular até 3h antes, você ganha 1 crédito (no máximo ${LIMITE_CREDITOS} por mês) para repor no mesmo mês.${usados ? ` Você já usou ${usados} este mês.` : ''}</p>
      ${disp.some((c) => c.month === mes) ? '<a class="btn sm" href="#/repor">Repor uma aula</a>' : ''}
    </section>`;
  }

  async function inicioAluno() {
    const agora = new Date();
    const [res, creds] = await Promise.all([
      getDocs(query(col('bookings'), where('studentId', '==', uid()), where('startsAt', '>=', agora), orderBy('startsAt'), limit(10))),
      creditosDe(uid()),
    ]);
    const proximas = lista(res).filter((b) => b.status === 'confirmado');
    const prox = proximas[0];
    const sess = prox ? await sessoesPorId([prox.sessionId]) : {};
    return {
      hero: prox ? `Sua próxima aula: <b style="color:#fff">${esc(prox.className)}</b>, ${esc(diaTexto(prox.date).toLowerCase())} às ${esc(horaSP(toDate(prox.startsAt)))}.` : 'Você não tem aulas marcadas.',
      html: `
        <section class="list">
          <div class="page-head"><h2>Próxima aula</h2><a href="#/aulas" class="small">Minhas aulas</a></div>
          ${prox ? reservaCardHTML(prox, sess[prox.sessionId], { cancelar: true })
            : '<div class="card empty">Nenhuma aula marcada. A matrícula na turma fixa é feita pelo estúdio.</div>'}
        </section>
        ${saldoHTML(creds)}`,
      ligar: (main) => ligarCancelar(main, proximas),
    };
  }

  async function viewAulas(m) {
    const historico = !!m[1];
    const main = shell('aulas', '<div class="empty">Carregando…</div>');
    const agora = new Date();
    const desde = new Date(agora.getTime() - 120 * 864e5);
    const todas = lista(await getDocs(query(col('bookings'), where('studentId', '==', uid()), where('startsAt', '>=', desde), orderBy('startsAt'))));
    const futuras = todas.filter((b) => toDate(b.startsAt) > agora && !cancelada(b));
    const passadas = todas.filter((b) => !futuras.includes(b)).reverse();
    const sess = historico ? {} : await sessoesPorId(futuras.slice(0, 20).map((b) => b.sessionId));
    const itens = historico ? passadas : futuras;
    const resumo = (() => {
      const mes = mesSP();
      const doMes = passadas.filter((b) => b.month === mes);
      const c = (st) => doMes.filter((b) => b.status === st).length;
      return `<p class="small muted">Em ${esc(mesCurto(mes))}: ${c('presente')} presença(s), ${c('falta_injustificada')} falta(s), ${doMes.filter(cancelada).length} cancelamento(s).</p>`;
    })();
    main.innerHTML = `
      <div class="page-head"><h1>Minhas aulas</h1><a class="btn sm ghost" href="#/repor">Repor aula</a></div>
      <div class="seg"><a href="#/aulas" class="${historico ? '' : 'on'}">Próximas</a><a href="#/aulas/historico" class="${historico ? 'on' : ''}">Histórico</a></div>
      ${historico ? resumo : ''}
      <div class="list">${itens.length ? itens.map((b) => reservaCardHTML(b, sess[b.sessionId], { cancelar: !historico })).join('')
        : `<div class="card empty">${historico ? 'Nada no histórico ainda.' : 'Nenhuma aula marcada.'}</div>`}</div>`;
    ligarCancelar(main, itens);
  }

  async function viewRepor() {
    const main = shell('repor', '<div class="empty">Carregando…</div>');
    const mes = mesSP();
    const agora = new Date();
    const [sessSnap, minhas, creds] = await Promise.all([
      getDocs(query(col('class_sessions'), where('month', '==', mes), orderBy('startsAt'))),
      getDocs(query(col('bookings'), where('studentId', '==', uid()), where('month', '==', mes))),
      creditosDe(uid()),
    ]);
    const jaTenho = new Set(lista(minhas).map((b) => b.sessionId));
    const aulas = lista(sessSnap).filter((s) => toDate(s.startsAt) > agora && s.occupied < s.maxCapacity && !jaTenho.has(s.id));
    const credito = creds.filter((c) => c.month === mes && c.status === 'disponivel').sort((a, b) => a.id.localeCompare(b.id))[0];
    const nCred = creds.filter((c) => c.month === mes && c.status === 'disponivel').length;
    const profs = [...new Set(aulas.map((s) => s.teacherName).filter(Boolean))].sort();
    const dias = [...new Set(aulas.map((s) => s.date))];
    const periodo = (h) => (h < '12:00' ? 'manha' : h < '18:00' ? 'tarde' : 'noite');

    main.innerHTML = `
      <div class="page-head"><h1>Repor aula</h1></div>
      <section class="card ${credito ? 'aqua' : ''}">
        ${credito ? `<p>Você tem <b>${nCred} crédito${nCred > 1 ? 's' : ''}</b> para usar até ${dataBR(ultimoDia(mes))}.</p>`
          : '<p><b>Sem crédito disponível.</b> Cancele uma aula regular até 3h antes para ganhar um crédito de reposição.</p>'}
        <p class="small muted">Aulas de ${esc(mesTexto(mes))} com vaga. Reposição só no mês corrente.</p>
      </section>
      <div class="filtros">
        <select id="fDia"><option value="">Todos os dias</option>${dias.map((d) => `<option value="${d}">${esc(cap(diaTexto(d)))}</option>`).join('')}</select>
        <select id="fPer"><option value="">Qualquer horário</option><option value="manha">Manhã</option><option value="tarde">Tarde</option><option value="noite">Noite</option></select>
        ${profs.length > 1 ? `<select id="fProf"><option value="">Todos os professores</option>${profs.map((p) => `<option>${esc(p)}</option>`).join('')}</select>` : ''}
      </div>
      <div class="list" id="vitrine"></div>`;

    const vitrine = $('#vitrine', main);
    const desenhar = () => {
      const fd = $('#fDia', main).value, fp = $('#fPer', main).value, fprof = $('#fProf', main)?.value || '';
      const vis = aulas.filter((s) => (!fd || s.date === fd) && (!fp || periodo(s.startTime) === fp) && (!fprof || s.teacherName === fprof));
      if (!vis.length) { vitrine.innerHTML = '<div class="card empty">Nenhuma aula com vaga para esse filtro.</div>'; return; }
      let html = '', dia = '';
      for (const s of vis) {
        if (s.date !== dia) { dia = s.date; html += `<h3 class="dia-head">${esc(cap(diaTexto(dia)))}</h3>`; }
        const vagas = s.maxCapacity - s.occupied;
        html += `<div class="card aula"><div class="next-class">
          <div class="when"><small>${DIAS[diaSemana(s.date)]}</small><b>${esc(s.startTime)}</b></div>
          <div class="grow"><h3>${esc(s.className)}</h3><p class="muted small">${esc(s.teacherName || '')} · ${vagas} vaga${vagas > 1 ? 's' : ''}</p></div>
          <button class="btn sm" data-reservar="${esc(s.id)}" ${credito ? '' : 'disabled title="Sem crédito de reposição"'}>Reservar</button>
        </div></div>`;
      }
      vitrine.innerHTML = html;
    };
    desenhar();
    $$('.filtros select', main).forEach((s) => s.addEventListener('change', desenhar));
    vitrine.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-reservar]');
      if (!btn) return;
      const s = aulas.find((x) => x.id === btn.dataset.reservar);
      acao(btn, async () => {
        const ok = await modal({ titulo: 'Reservar reposição?', ok: 'Reservar',
          corpo: `<p><b>${esc(s.className)}</b><br>${esc(cap(diaTexto(s.date)))} às ${esc(s.startTime)} · ${esc(s.teacherName || '')}</p>
            <p class="small muted">Usa 1 crédito de reposição. Se cancelar depois (até 3h antes), a vaga é liberada mas o crédito não volta.</p>` });
        if (!ok) return;
        await api('agendar-reposicao', { sessionId: s.id });
        toast('Reposição marcada! Até a aula 🙂');
        location.hash = '#/aulas';
      });
    });
  }

  // ===================================================================
  // PROFESSOR / EQUIPE
  // ===================================================================
  async function inicioProfessor() {
    const hoje = diaSP();
    const agora = new Date();
    const [doDia, recentes] = await Promise.all([
      sessoesEntre(hoje, somaDias(hoje, 1)),
      sessoesEntre(somaDias(hoje, -30), hoje),
    ]);
    const pendentes = [...recentes, ...doDia].filter((s) => toDate(s.startsAt) <= agora && !s.attendanceTakenAt && (s.occupied || 0) > 0);
    return {
      hero: doDia.length ? `Você tem <b style="color:#fff">${doDia.length} aula${doDia.length > 1 ? 's' : ''}</b> hoje.` : 'Nenhuma aula sua hoje.',
      html: `
        ${pendentes.length ? `<section class="list"><div class="page-head"><h2>Chamadas pendentes (${pendentes.length})</h2></div>
          ${pendentes.map((s) => sessaoCardHTML(s, { prof: false })).join('')}</section>` : ''}
        <section class="list"><div class="page-head"><h2>Aulas de hoje</h2><a href="#/agenda" class="small">Agenda</a></div>
          ${doDia.length ? doDia.map((s) => sessaoCardHTML(s, { prof: false, data: false })).join('') : '<div class="card empty">Nenhuma aula hoje.</div>'}
        </section>`,
    };
  }

  async function viewAula(m) {
    const id = m[1];
    const p = eu();
    if (!p.admin && !p.prof) { location.hash = '#/inicio'; return; }
    const main = shell('agenda', '<div class="empty">Carregando…</div>');
    const snap = await getDoc(doc(db, 'class_sessions', id)).catch(() => null);
    if (!snap?.exists()) { main.innerHTML = '<div class="card empty">Aula não encontrada.</div>'; return; }
    const s = { id, ...snap.data() };
    if (!p.admin && s.teacherId !== uid()) { main.innerHTML = '<div class="card empty">Esta aula é de outro professor.</div>'; return; }
    const reservas = lista(await getDocs(query(col('bookings'), where('sessionId', '==', id), ...(p.admin ? [] : [where('teacherId', '==', uid())]))))
      .sort((a, b) => (a.studentName || '').localeCompare(b.studentName || '', 'pt-BR'));
    const fotos = await fotosDe(reservas.map((b) => b.studentId));
    const ativas = reservas.filter((b) => ATIVAS.includes(b.status));
    const canceladas = reservas.filter(cancelada);
    const inicio = toDate(s.startsAt);
    const abre = s.date <= diaSP();
    const futura = inicio > new Date();

    const linha = (b) => `<div class="p" data-bid="${esc(b.id)}">
      <div class="info">${avatarHTML(b.studentName, fotos[b.studentId])}<div><b>${esc(b.studentName || 'Aluno')}</b>
        <small>${badgeTipo(b.type)} ${b.status !== 'confirmado' ? badgeStatus(b.status) : ''}</small></div></div>
      <div class="acoes">
        ${abre ? `<div class="pres">
          <label><input type="radio" name="${esc(b.id)}" value="presente" ${b.status === 'presente' ? 'checked' : ''}><span>Presente</span></label>
          <label class="f"><input type="radio" name="${esc(b.id)}" value="falta_injustificada" ${b.status === 'falta_injustificada' ? 'checked' : ''}><span>Falta</span></label>
        </div>` : ''}
        ${futura && b.status === 'confirmado' ? `<button type="button" class="btn sm danger" data-cancelar="${esc(b.id)}">Cancelar</button>` : ''}
      </div></div>`;

    main.innerHTML = `
      <button class="back" onclick="history.length > 1 ? history.back() : (location.hash='#/agenda')">‹ Voltar</button>
      <section class="card">
        <div class="card-head"><div><h1 style="font-size:1.35rem">${esc(s.className)}</h1>
          <p class="muted">${esc(cap(diaTexto(s.date)))} · ${esc(s.startTime)} · ${esc(s.teacherName || '')}</p></div>${lotacaoHTML(s)}</div>
        <div class="tags">${chamadaBadge(s)}${s.attendanceTakenAt ? `<span class="small muted">em ${esc(dataBR(diaSP(toDate(s.attendanceTakenAt))))} ${esc(horaSP(toDate(s.attendanceTakenAt)))}</span>` : ''}</div>
      </section>
      <form class="card" id="chamada">
        <div class="card-head"><h3>Alunos (${ativas.length})</h3>${abre && ativas.length ? '<button type="button" class="btn sm ghost" id="todos">Todos presentes</button>' : ''}</div>
        ${abre ? '' : '<p class="small muted">A chamada abre no dia da aula.</p>'}
        <div class="people">${ativas.length ? ativas.map(linha).join('') : '<p class="muted small">Nenhum aluno confirmado.</p>'}</div>
        ${abre && ativas.length ? '<button class="btn block" type="submit">Salvar chamada</button>' : ''}
      </form>
      ${canceladas.length ? `<section class="card"><h3>Canceladas (${canceladas.length})</h3><div class="people">
        ${canceladas.map((b) => `<div class="p apagada"><div class="info">${avatarHTML(b.studentName, fotos[b.studentId])}<div><b>${esc(b.studentName || 'Aluno')}</b>
          <small>${badgeTipo(b.type)} ${badgeStatus(b.status)}</small></div></div></div>`).join('')}</div></section>` : ''}`;

    ligarCancelar(main, reservas, { equipe: true });
    $('#todos', main)?.addEventListener('click', () => {
      $$('.pres', main).forEach((g) => { if (!$('input:checked', g)) $('input[value=presente]', g).checked = true; });
    });
    $('#chamada', main).addEventListener('submit', (ev) => {
      ev.preventDefault();
      const chamada = Object.fromEntries($$('.pres input:checked', main).map((i) => [i.name, i.value]));
      if (!Object.keys(chamada).length) return toast('Marque Presente ou Falta para pelo menos um aluno.', true);
      acao($('#chamada [type=submit]', main), async () => {
        await api('chamada', { sessionId: id, chamada });
        const faltam = ativas.length - Object.keys(chamada).length;
        toast(faltam ? `Chamada salva. ${faltam} aluno(s) sem marcação.` : 'Chamada salva.');
        ctx.route();
      });
    });
  }

  // ----------------------------------------------------------- agenda
  async function viewAgenda(m) {
    const p = eu();
    if (!p.admin && !p.prof) { location.hash = '#/inicio'; return; }
    const modo = m[1] === 'mes' ? 'mes' : 'semana';
    const hoje = diaSP();
    let ini, fim, titulo, ant, prox;
    if (modo === 'mes') {
      const mes = /^\d{4}-\d{2}$/.test(m[2] || '') ? m[2] : hoje.slice(0, 7);
      ini = `${mes}-01`; fim = `${somaMeses(mes, 1)}-01`;
      titulo = cap(mesTexto(mes)); ant = somaMeses(mes, -1); prox = somaMeses(mes, 1);
    } else {
      ini = inicioSemana(/^\d{4}-\d{2}-\d{2}$/.test(m[2] || '') ? m[2] : hoje); fim = somaDias(ini, 7);
      titulo = `${dataBR(ini)} a ${dataBR(somaDias(fim, -1))}`; ant = somaDias(ini, -7); prox = somaDias(ini, 7);
    }
    const main = shell('agenda', '<div class="empty">Carregando…</div>');
    const filtroProf = p.admin ? (sessionStorage.getItem('due.agendaProf') || '') : '';
    const [sessoes, reservas, feriados] = await Promise.all([
      sessoesEntre(ini, fim, filtroProf || undefined),
      reservasEntre(ini, fim, filtroProf || undefined),
      getDocs(query(col('holidays'), where('date', '>=', ini), where('date', '<', fim))).then(lista).catch(() => []),
    ]);
    const profs = p.admin ? (await todosUsuarios()).filter((u) => papeis(u).prof) : [];
    const cont = {};
    for (const b of reservas) {
      if (!ATIVAS.includes(b.status)) continue;
      const c = (cont[b.sessionId] ||= { regular: 0, reposicao: 0 });
      c[b.type === 'reposicao' ? 'reposicao' : 'regular']++;
    }
    const feriadoDe = Object.fromEntries(feriados.map((h) => [h.date, h.description]));
    const datas = [...new Set([...sessoes.map((s) => s.date), ...Object.keys(feriadoDe)])].sort();
    const ocup = sessoes.reduce((a, s) => a + (s.occupied || 0), 0);
    const capT = sessoes.reduce((a, s) => a + (s.maxCapacity || 0), 0);

    main.innerHTML = `
      <div class="page-head"><h1>Agenda</h1>
        <div class="seg mini"><a href="#/agenda/semana" class="${modo === 'semana' ? 'on' : ''}">Semana</a><a href="#/agenda/mes" class="${modo === 'mes' ? 'on' : ''}">Mês</a></div></div>
      <div class="pager"><a class="btn sm ghost" href="#/agenda/${modo}/${ant}">‹</a><b>${esc(titulo)}</b><a class="btn sm ghost" href="#/agenda/${modo}/${prox}">›</a></div>
      ${p.admin ? `<select id="fProf"><option value="">Todos os professores</option>${profs.map((u) => `<option value="${esc(u.id)}" ${u.id === filtroProf ? 'selected' : ''}>${esc(u.nome)}</option>`).join('')}</select>` : ''}
      <p class="small muted">${sessoes.length} aula(s) · ocupação ${capT ? Math.round((ocup / capT) * 100) : 0}% (${ocup} de ${capT} vagas)</p>
      <div class="list">${datas.length ? datas.map((d) => `
        <h3 class="dia-head ${d === hoje ? 'hoje' : ''}">${esc(cap(diaTexto(d)))}${feriadoDe[d] ? ` <span class="badge lotada">Feriado: ${esc(feriadoDe[d])}</span>` : ''}</h3>
        ${sessoes.filter((s) => s.date === d).map((s) => {
          const c = cont[s.id] || { regular: 0, reposicao: 0 };
          return sessaoCardHTML(s, { data: false, prof: p.admin, extra: `<span class="small muted">${c.regular} regular${c.regular === 1 ? '' : 'es'}${c.reposicao ? ` · ${c.reposicao} reposição${c.reposicao > 1 ? 'ões' : ''}` : ''}</span>` });
        }).join('')}`).join('') : '<div class="card empty">Nenhuma aula neste período.</div>'}</div>`;
    $('#fProf', main)?.addEventListener('change', (e) => { sessionStorage.setItem('due.agendaProf', e.target.value); ctx.route(); });
  }

  // ----------------------------------------------------------- turmas
  async function viewTurmas() {
    const p = eu();
    if (!p.admin && !p.prof) { location.hash = '#/inicio'; return; }
    const main = shell('turmas', '<div class="empty">Carregando…</div>');
    const [turmas, mats] = await Promise.all([
      getDocs(p.admin ? col('classes') : query(col('classes'), where('teacherId', '==', uid()))).then(lista),
      getDocs(p.admin ? col('enrollments') : query(col('enrollments'), where('teacherId', '==', uid()))).then(lista),
    ]);
    const hoje = diaSP();
    const n = (id) => mats.filter((x) => x.classId === id && matriculaAtiva(x, hoje)).length;
    const card = (t) => `<a class="card" href="#/turma/${esc(t.id)}">
      <div class="next-class"><div class="when"><small>${DIAS[t.dayOfWeek]}</small><b>${esc(t.startTime)}</b></div>
        <div class="grow"><h3>${esc(t.name)}</h3><p class="muted small">${esc(t.teacherName || '—')} · ${esc(t.durationMinutes)} min</p>
          ${t.active === false ? '<div class="tags"><span class="badge encerrada">Desativada</span></div>' : ''}</div>
        <div class="lot ${n(t.id) >= t.maxCapacity ? 'full' : ''}"><b>${n(t.id)}/${t.maxCapacity}</b><small>fixos</small></div></div></a>`;
    const ativas = turmas.filter((t) => t.active !== false).sort(ordemTurma);
    const inativas = turmas.filter((t) => t.active === false).sort(ordemTurma);
    main.innerHTML = `
      <div class="page-head"><h1>Turmas</h1>${p.admin ? '<a class="btn sm" href="#/turma/nova">+ Nova turma</a>' : ''}</div>
      <p class="small muted">Cada turma é um horário fixo semanal. Os alunos fixos ganham as aulas dos próximos 60 dias automaticamente.</p>
      <div class="list grid">${ativas.length ? ativas.map(card).join('') : `<div class="card empty">${p.admin ? 'Nenhuma turma ainda. Crie a primeira!' : 'Você ainda não tem turmas.'}</div>`}</div>
      ${inativas.length ? `<h2>Desativadas</h2><div class="list grid">${inativas.map(card).join('')}</div>` : ''}`;
  }

  async function viewTurma(m) {
    const id = m[1];
    const p = eu();
    if (!p.admin && !p.prof) { location.hash = '#/inicio'; return; }
    const main = shell('turmas', '<div class="empty">Carregando…</div>');
    const snap = await getDoc(doc(db, 'classes', id)).catch(() => null);
    if (!snap?.exists()) { main.innerHTML = '<div class="card empty">Turma não encontrada.</div>'; return; }
    const t = { id, ...snap.data() };
    const meu = p.admin ? [] : [where('teacherId', '==', uid())];
    const [mats, sess, users] = await Promise.all([
      getDocs(query(col('enrollments'), where('classId', '==', id), ...meu)).then(lista),
      getDocs(query(col('class_sessions'), where('classId', '==', id), ...meu)).then(lista),
      todosUsuarios(),
    ]);
    const hoje = diaSP();
    const ativos = mats.filter((x) => matriculaAtiva(x, hoje)).sort((a, b) => (a.studentName || '').localeCompare(b.studentName || '', 'pt-BR'));
    const antigos = mats.filter((x) => !matriculaAtiva(x, hoje)).sort((a, b) => b.endDate.localeCompare(a.endDate));
    const agora = new Date();
    const proximas = sess.filter((s) => toDate(s.startsAt) > agora).sort((a, b) => toDate(a.startsAt) - toDate(b.startsAt)).slice(0, 4);
    const fotos = await fotosDe(mats.map((x) => x.studentId));
    const matriculados = new Set(ativos.map((x) => x.studentId));
    const candidatos = users.filter((u) => { const q = papeis(u); return q.aluno && q.ativo && !matriculados.has(u.id); });

    main.innerHTML = `
      <button class="back" onclick="history.length > 1 ? history.back() : (location.hash='#/turmas')">‹ Voltar</button>
      <section class="card">
        <div class="card-head"><h1 style="font-size:1.35rem">${esc(t.name)}</h1>${t.active === false ? '<span class="badge encerrada">Desativada</span>' : ''}</div>
        <div class="meta"><span>${icon.cal}${esc(cap(DIAS_LONGOS[t.dayOfWeek]))}</span><span>${icon.clock}${esc(t.startTime)} · ${esc(t.durationMinutes)} min</span><span>${icon.user}${esc(t.teacherName || '—')}</span></div>
        <p class="small muted">${ativos.length} de ${t.maxCapacity} vagas fixas ocupadas · vigência desde ${dataBRAno(t.validFrom)}${t.validUntil ? ` até ${dataBRAno(t.validUntil)}` : ''}</p>
        ${p.admin ? `<div class="btn-row"><a class="btn sm ghost" href="#/turma/${esc(id)}/editar">Editar</a>
          <button class="btn sm ${t.active === false ? '' : 'danger'}" id="ativar">${t.active === false ? 'Reativar turma' : 'Desativar turma'}</button></div>` : ''}
      </section>

      <section class="card">
        <div class="card-head"><h3>Alunos fixos (${ativos.length})</h3></div>
        <div class="people">${ativos.length ? ativos.map((x) => `<div class="p">
          <div class="info">${avatarHTML(x.studentName, fotos[x.studentId])}<div><b>${esc(x.studentName || 'Aluno')}</b>
            <small class="muted">desde ${dataBR(x.startDate)}${x.endDate ? ` · sai em ${dataBR(x.endDate)}` : ''}</small></div></div>
          <div class="acoes">${p.admin ? `<a class="btn sm ghost" href="#/pessoa/${esc(x.studentId)}">Ver</a>` : ''}
            <button class="btn sm danger" data-encerrar="${esc(x.studentId)}" data-nome="${esc(x.studentName || '')}">Encerrar</button></div></div>`).join('')
          : '<p class="muted small">Nenhum aluno fixo ainda.</p>'}</div>
        ${ativos.length < t.maxCapacity && t.active !== false ? `
          <h3 style="margin-top:6px">Vincular aluno</h3>
          <input id="busca" placeholder="Buscar aluno por nome ou e-mail" autocomplete="off">
          <div class="people" id="cand"></div>` : ''}
      </section>

      <section class="list"><div class="page-head"><h2>Próximas aulas</h2></div>
        ${proximas.length ? proximas.map((s) => sessaoCardHTML(s, { prof: false })).join('') : '<div class="card empty">Nenhuma aula gerada.</div>'}</section>

      ${antigos.length ? `<section class="card"><h3>Matrículas encerradas</h3><div class="people">${antigos.map((x) => `<div class="p apagada">
        <div class="info">${avatarHTML(x.studentName, fotos[x.studentId])}<div><b>${esc(x.studentName || 'Aluno')}</b>
        <small class="muted">${dataBR(x.startDate)} a ${dataBR(x.endDate)}</small></div></div></div>`).join('')}</div></section>` : ''}`;

    const cand = $('#cand', main);
    const desenhar = (q = '') => {
      if (!cand) return;
      const termo = q.trim().toLowerCase();
      if (!termo) { cand.innerHTML = `<p class="muted small">${candidatos.length} aluno(s) disponível(is). Digite para buscar.</p>`; return; }
      const achados = candidatos.filter((u) => `${u.nome} ${u.email}`.toLowerCase().includes(termo)).slice(0, 8);
      cand.innerHTML = achados.length ? achados.map((u) => `<div class="p"><div class="info">${avatarHTML(u.nome, u.foto)}<div><b>${esc(u.nome)}</b><small class="muted">${esc(u.email || '')}</small></div></div>
        <button class="btn sm" data-vincular="${esc(u.id)}">Vincular</button></div>`).join('') : '<p class="muted small">Ninguém encontrado. A pessoa precisa ter conta de aluno no app.</p>';
    };
    desenhar();
    $('#busca', main)?.addEventListener('input', (e) => desenhar(e.target.value));
    cand?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-vincular]');
      if (!btn) return;
      const u = candidatos.find((x) => x.id === btn.dataset.vincular);
      acao(btn, async () => {
        const v = await modal({ titulo: `Vincular ${u.nome}?`, ok: 'Vincular',
          corpo: `<p class="small muted">${esc(t.name)} · ${esc(DIAS_LONGOS[t.dayOfWeek])} às ${esc(t.startTime)}. As aulas a partir do início entram na agenda do aluno.</p>
            <label for="ini">Início</label><input type="date" id="ini" name="startDate" value="${hoje}" min="${hoje}" required>` });
        if (!v) return;
        const r = await api('matricula/vincular', { classId: id, studentId: u.id, startDate: v.startDate });
        toast(`${u.nome} vinculado(a).${r?.reservasSemVaga ? ` ${r.reservasSemVaga} aula(s) sem vaga por causa de reposições.` : ''}`);
        ctx.route();
      });
    });
    $$('[data-encerrar]', main).forEach((btn) => btn.addEventListener('click', () => acao(btn, async () => {
      const v = await modal({ titulo: `Encerrar matrícula de ${btn.dataset.nome}?`, ok: 'Encerrar', perigo: true,
        corpo: `<p class="small muted">As aulas regulares depois desta data saem da agenda do aluno. Presenças e cancelamentos ficam no histórico.</p>
          <label for="fim">Último dia</label><input type="date" id="fim" name="endDate" value="${hoje}" required>` });
      if (!v) return;
      await api('matricula/encerrar', { classId: id, studentId: btn.dataset.encerrar, endDate: v.endDate });
      toast('Matrícula encerrada.');
      ctx.route();
    })));
    $('#ativar', main)?.addEventListener('click', (e) => acao(e.target, async () => {
      const desativar = t.active !== false;
      if (desativar && !await modal({ titulo: 'Desativar turma?', ok: 'Desativar', perigo: true,
        corpo: '<p>As aulas futuras desta turma saem da agenda. Quem tinha reposição marcada recebe o crédito de volta.</p>' })) return;
      await api('turma', { classId: id, dados: { active: !desativar } });
      toast(desativar ? 'Turma desativada.' : 'Turma reativada.');
      ctx.route();
    }));
  }

  async function viewTurmaForm(m) {
    if (!eu().admin) { location.hash = '#/turmas'; return; }
    const id = m[1];
    const main = shell('turmas', '<div class="empty">Carregando…</div>');
    const [users, tSnap] = await Promise.all([todosUsuarios(true), id ? getDoc(doc(db, 'classes', id)) : null]);
    const hoje = diaSP();
    const t = tSnap?.exists() ? tSnap.data()
      : { name: '', dayOfWeek: 1, startTime: '07:00', durationMinutes: 50, maxCapacity: 4, teacherId: '', validFrom: hoje, validUntil: null, active: true };
    const profs = users.filter((u) => papeis(u).prof && papeis(u).ativo);
    main.innerHTML = `
      <button class="back" onclick="history.back()">‹ Voltar</button>
      <h1 style="font-size:1.4rem">${id ? 'Editar turma' : 'Nova turma'}</h1>
      <form class="card" id="f">
        <div class="field"><label for="nome">Nome da turma</label><input id="nome" required maxlength="80" value="${esc(t.name)}" placeholder="Ex.: Pilates Aparelho · seg 7h"></div>
        <div class="row field">
          <div><label for="dia">Dia da semana</label><select id="dia">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<option value="${d}" ${t.dayOfWeek === d ? 'selected' : ''}>${cap(DIAS_LONGOS[d])}</option>`).join('')}</select></div>
          <div><label for="hora">Horário</label><input id="hora" type="time" required value="${esc(t.startTime)}"></div>
        </div>
        <div class="row field">
          <div><label for="dur">Duração (min)</label><input id="dur" type="number" min="15" max="240" step="5" required value="${esc(t.durationMinutes)}"></div>
          <div><label for="cap">Vagas</label><input id="cap" type="number" min="1" max="50" required value="${esc(t.maxCapacity)}"></div>
        </div>
        <div class="field"><label for="prof">Professor(a)</label><select id="prof" required>
          <option value="">Escolha…</option>${profs.map((u) => `<option value="${esc(u.id)}" ${u.id === t.teacherId ? 'selected' : ''}>${esc(u.nome)}</option>`).join('')}</select>
          ${profs.length ? '' : '<small class="muted">Ninguém com papel de professor ainda. Ligue o papel em <a href="#/usuarios">Pessoas</a>.</small>'}</div>
        <div class="row field">
          <div><label for="de">Vale a partir de</label><input id="de" type="date" required value="${esc(t.validFrom || hoje)}"></div>
          <div><label for="ate">Até (opcional)</label><input id="ate" type="date" value="${esc(t.validUntil || '')}"></div>
        </div>
        <label class="check"><input type="checkbox" id="ativa" ${t.active !== false ? 'checked' : ''}> Turma ativa</label>
        <p class="small muted">Para uma turma em dois dias (ex.: seg e qua 7h), crie uma turma para cada dia. Mudar dia, horário, professor ou vagas ajusta as aulas futuras.</p>
        <button class="btn block" type="submit">${id ? 'Salvar alterações' : 'Criar turma'}</button>
      </form>`;
    $('#f', main).addEventListener('submit', (ev) => {
      ev.preventDefault();
      const v = (s) => $(s, main).value.trim();
      const dados = {
        name: v('#nome'), dayOfWeek: Number(v('#dia')), startTime: v('#hora'),
        durationMinutes: Number(v('#dur')), maxCapacity: Number(v('#cap')), teacherId: v('#prof'),
        validFrom: v('#de'), validUntil: v('#ate') || null, active: $('#ativa', main).checked,
      };
      if (dados.validUntil && dados.validUntil < dados.validFrom) return toast('A data final é antes do início.', true);
      acao(ev.submitter, async () => {
        const r = await api('turma', { classId: id || undefined, dados });
        toast(id ? 'Turma atualizada.' : 'Turma criada! As aulas dos próximos 60 dias já estão na agenda.');
        location.hash = `#/turma/${r.classId}`;
      });
    });
  }

  // ===================================================================
  // ADMIN
  // ===================================================================
  async function inicioAdmin() {
    const hoje = diaSP();
    const agora = new Date();
    const seg = inicioSemana(hoje);
    const mes = mesSP();
    const [semana, recentes, creds] = await Promise.all([
      sessoesEntre(seg, somaDias(seg, 7)),
      sessoesEntre(somaDias(hoje, -30), hoje),
      getDocs(query(col('makeup_credits'), where('month', '==', mes), where('status', '==', 'disponivel'))).then(lista),
    ]);
    const doDia = semana.filter((s) => s.date === hoje);
    const pendentes = [...recentes, ...doDia].filter((s) => toDate(s.startsAt) <= agora && !s.attendanceTakenAt && (s.occupied || 0) > 0);
    const lotadas = semana.filter((s) => s.occupied >= s.maxCapacity && toDate(s.startsAt) > agora);
    const ocup = semana.reduce((a, s) => a + (s.occupied || 0), 0);
    const capT = semana.reduce((a, s) => a + (s.maxCapacity || 0), 0);
    const pct = capT ? Math.round((ocup / capT) * 100) : 0;
    const nomes = await nomesDe(creds.map((c) => c.studentId));
    const porAluno = Object.entries(creds.reduce((a, c) => ((a[c.studentId] = (a[c.studentId] || 0) + 1), a), {}));
    return {
      hero: `Semana de ${dataBR(seg)} a ${dataBR(somaDias(seg, 6))}: <b style="color:#fff">${semana.length} aulas</b>, ${pct}% de ocupação.`,
      html: `
        <section class="stats">
          <a class="card stat" href="#/agenda"><small>Ocupação da semana</small><b>${pct}%</b><span>${ocup} de ${capT} vagas</span></a>
          <a class="card stat ${lotadas.length ? 'warn' : ''}" href="#/agenda"><small>Aulas lotadas</small><b>${lotadas.length}</b><span>até domingo</span></a>
          <div class="card stat ${pendentes.length ? 'warn' : ''}"><small>Chamadas pendentes</small><b>${pendentes.length}</b><span>últimos 30 dias</span></div>
          <a class="card stat" href="#/relatorios"><small>Créditos a vencer</small><b>${creds.length}</b><span>até ${dataBR(ultimoDia(mes))}</span></a>
        </section>
        <div class="grid2">
          <section class="list"><div class="page-head"><h2>Aulas de hoje</h2><a href="#/agenda" class="small">Agenda</a></div>
            ${doDia.length ? doDia.map((s) => sessaoCardHTML(s, { data: false })).join('') : '<div class="card empty">Nenhuma aula hoje.</div>'}</section>
          <section class="list">
            ${pendentes.length ? `<div class="page-head"><h2>Chamadas pendentes</h2></div>${pendentes.slice(0, 8).map((s) => sessaoCardHTML(s)).join('')}` : ''}
            ${lotadas.length ? `<div class="page-head"><h2>Lotadas na semana</h2></div>${lotadas.map((s) => sessaoCardHTML(s)).join('')}` : ''}
            ${porAluno.length ? `<section class="card"><h3>Créditos de ${esc(mesCurto(mes))} ainda não usados</h3><div class="people">
              ${porAluno.map(([sid, n]) => `<a class="p" href="#/pessoa/${esc(sid)}"><div class="info"><div><b>${esc(nomes[sid] || 'Aluno')}</b></div></div><span class="badge">${n} crédito${n > 1 ? 's' : ''}</span></a>`).join('')}
            </div></section>` : ''}
          </section>
        </div>`,
    };
  }
  async function nomesDe(ids) {
    const unicos = [...new Set(ids)];
    if (!unicos.length) return {};
    const docs = await Promise.all(unicos.map((u) => getDoc(doc(db, 'users', u)).catch(() => null)));
    return Object.fromEntries(docs.filter((d) => d?.exists()).map((d) => [d.id, d.data().nome || '']));
  }

  // ------------------------------------------------------------ pessoas
  async function viewPessoas(m) {
    if (!eu().admin) { location.hash = '#/inicio'; return; }
    const filtro = m[1] || 'todos';
    const main = shell('usuarios', '<div class="empty">Carregando…</div>');
    const users = await todosUsuarios(true);
    const filtros = { todos: () => true, alunos: (u) => papeis(u).aluno, professores: (u) => papeis(u).prof, fisio: (u) => papeis(u).fisio, admin: (u) => papeis(u).admin, inativos: (u) => !papeis(u).ativo };
    const vis = users.filter(filtros[filtro] || filtros.todos);
    const chip = (u, k, rotulo) => {
      const on = papeis(u)[k];
      const travado = u.id === uid() && k === 'admin';
      return `<button type="button" class="chip ${on ? 'on' : ''}" data-papel="${k}" data-uid="${esc(u.id)}" ${travado ? 'disabled title="Você não pode tirar o próprio acesso de Admin"' : ''}>${rotulo}</button>`;
    };
    main.innerHTML = `
      <div class="page-head"><h1>Pessoas</h1></div>
      <p class="muted small">Toda conta nasce como aluno(a). Ligue ou desligue os papéis abaixo; uma pessoa pode ter mais de um. Conta inativa não marca nem cancela aulas.</p>
      <div class="seg scroll">${[['todos', 'Todos'], ['alunos', 'Alunos'], ['professores', 'Professores'], ['fisio', 'Fisioterapeutas'], ['admin', 'Admin'], ['inativos', 'Inativos']]
        .map(([k, l]) => `<a href="#/usuarios/${k}" class="${filtro === k ? 'on' : ''}">${l} (${users.filter(filtros[k]).length})</a>`).join('')}</div>
      <input id="busca" placeholder="Buscar por nome ou e-mail">
      <section class="card"><div class="people">${vis.length ? vis.map((u) => `<div class="p ${papeis(u).ativo ? '' : 'apagada'}">
        <a class="info" href="#/pessoa/${esc(u.id)}">${avatarHTML(u.nome, u.foto)}<div><b>${esc(u.nome)}</b><small class="muted">${esc(u.email)}${u.telefone ? ' · ' + esc(u.telefone) : ''}${papeis(u).fisio && u.crefito ? ' · CREFITO ' + esc(u.crefito) : ''}</small></div></a>
        <div class="acoes chips">${chip(u, 'aluno', 'Aluno')}${chip(u, 'prof', 'Professor')}${chip(u, 'fisio', 'Fisio')}${chip(u, 'admin', 'Admin')}
          <button type="button" class="chip ${papeis(u).ativo ? 'ok' : 'off'}" data-ativo="${esc(u.id)}" ${u.id === uid() ? 'disabled' : ''}>${papeis(u).ativo ? 'Ativa' : 'Inativa'}</button></div>
      </div>`).join('') : '<p class="muted small">Ninguém por aqui.</p>'}</div></section>`;
    $('#busca', main).addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase();
      $$('.people .p', main).forEach((p) => { p.style.display = p.textContent.toLowerCase().includes(q) ? '' : 'none'; });
    });
    ligarPapeis(main, users);
  }
  function ligarPapeis(root, users) {
    $$('[data-papel]', root).forEach((b) => b.addEventListener('click', () => acao(b, async () => {
      const u = users.find((x) => x.id === b.dataset.uid);
      const p = papeis(u);
      const k = b.dataset.papel;
      const novo = { admin: p.admin, prof: p.prof, aluno: p.aluno, fisio: p.fisio, [k]: !p[k] };
      // Grava as flags e tira o "role" antigo, para desligar um papel valer de verdade.
      const dados = { isAdmin: novo.admin, isTeacher: novo.prof, isStudent: novo.aluno, isPhysio: novo.fisio, role: deleteField() };
      // Fisioterapeuta: pede o número do CREFITO ao ligar o papel.
      if (k === 'fisio' && novo.fisio) {
        const crefito = await pedirCrefito(u);
        if (crefito === null) return;
        dados.crefito = crefito;
      }
      await updateDoc(doc(db, 'users', u.id), dados);
      Object.assign(u, { isAdmin: novo.admin, isTeacher: novo.prof, isStudent: novo.aluno, isPhysio: novo.fisio }); delete u.role;
      if ('crefito' in dados) u.crefito = dados.crefito;
      toast('Papéis atualizados.');
      ctx.route();
    })));
    $$('[data-ativo]', root).forEach((b) => b.addEventListener('click', () => acao(b, async () => {
      const u = users.find((x) => x.id === b.dataset.ativo);
      const ativo = papeis(u).ativo;
      if (ativo && !await modal({ titulo: `Inativar ${u.nome}?`, ok: 'Inativar', perigo: true,
        corpo: '<p>A pessoa continua com login, mas não marca nem cancela aulas e não recebe novas matrículas. As matrículas atuais continuam até você encerrar.</p>' })) return;
      await updateDoc(doc(db, 'users', u.id), { active: !ativo });
      u.active = !ativo;
      toast(ativo ? 'Conta inativada.' : 'Conta reativada.');
      ctx.route();
    })));
  }

  // Número do CREFITO (registro do(a) fisioterapeuta no conselho regional). Devolve null se voltar.
  async function pedirCrefito(u) {
    const v = await modal({ titulo: `CREFITO de ${u.nome}`, ok: 'Salvar',
      corpo: `<p class="small muted">Número de registro no Conselho Regional de Fisioterapia, como aparece na carteira (ex.: 123456-F). Ele acompanha cada evolução que a pessoa registrar.</p>
        <label for="crefito">CREFITO</label><input id="crefito" name="crefito" required maxlength="30" value="${esc(u.crefito || '')}" placeholder="123456-F">` });
    if (!v) return null;
    const c = v.crefito.trim().toUpperCase();
    if (!c) { toast('Informe o número do CREFITO.', true); return null; }
    return c;
  }

  async function viewPessoa(m) {
    if (!eu().admin) { location.hash = '#/inicio'; return; }
    const id = m[1];
    const main = shell('usuarios', '<div class="empty">Carregando…</div>');
    const uSnap = await getDoc(doc(db, 'users', id));
    if (!uSnap.exists()) { main.innerHTML = '<div class="card empty">Pessoa não encontrada.</div>'; return; }
    const u = { id, ...uSnap.data() };
    const agora = new Date();
    const desde = new Date(agora.getTime() - 120 * 864e5);
    const [mats, reservas, creds, turmas] = await Promise.all([
      getDocs(query(col('enrollments'), where('studentId', '==', id))).then(lista),
      getDocs(query(col('bookings'), where('studentId', '==', id), where('startsAt', '>=', desde), orderBy('startsAt'))).then(lista),
      creditosDe(id),
      getDocs(col('classes')).then(lista),
    ]);
    const turma = Object.fromEntries(turmas.map((t) => [t.id, t]));
    const hoje = diaSP();
    const mes = mesSP();
    const doMes = reservas.filter((b) => b.month === mes);
    const c = (st) => doMes.filter((b) => b.status === st).length;
    const futuras = reservas.filter((b) => toDate(b.startsAt) > agora && b.status === 'confirmado');
    const passadas = reservas.filter((b) => !futuras.includes(b)).reverse().slice(0, 30);
    const credsOrd = creds.sort((a, b) => b.id.localeCompare(a.id)).slice(0, 8);
    const STC = { disponivel: ['Disponível', 'ok'], utilizado: ['Usado', ''], expirado: ['Expirado', 'cancel'] };
    const ativasM = mats.filter((x) => matriculaAtiva(x, hoje));
    const livres = turmas.filter((t) => t.active !== false && !ativasM.some((x) => x.classId === t.id)).sort(ordemTurma);
    const linhaRes = (b) => `<div class="p ${cancelada(b) ? 'apagada' : ''}"><div class="info"><div><b>${esc(b.className)}</b>
      <small class="muted">${esc(cap(diaTexto(b.date)))} · ${esc(horaSP(toDate(b.startsAt)))}</small></div></div>
      <div class="acoes">${badgeTipo(b.type)}${badgeStatus(b.status)}${futuras.includes(b) ? `<button class="btn sm danger" data-cancelar="${esc(b.id)}">Cancelar</button>` : ''}</div></div>`;

    main.innerHTML = `
      <button class="back" onclick="history.length > 1 ? history.back() : (location.hash='#/usuarios')">‹ Voltar</button>
      <section class="card">
        <div class="info" style="display:flex;gap:14px;align-items:center">${avatarHTML(u.nome, u.foto, 'width:64px;height:64px;font-size:1.4rem')}
          <div><h1 style="font-size:1.3rem">${esc(u.nome)}</h1><p class="small muted">${esc(u.email || '')}${u.telefone ? ' · ' + esc(u.telefone) : ''}</p>
          <div class="tags"><span class="badge">${esc(papelTexto(u))}</span>${papeis(u).fisio ? `<span class="badge">CREFITO ${esc(u.crefito || 'não informado')}</span>` : ''}${papeis(u).ativo ? '' : '<span class="badge encerrada">Inativa</span>'}</div></div></div>
        <div class="btn-row"><button type="button" class="btn sm ghost" id="dadosBtn">Dados pessoais</button>
          <a class="btn sm ghost" href="#/fisio/${esc(id)}">Ficha de fisioterapia</a>
          ${papeis(u).fisio ? '<button type="button" class="btn sm ghost" id="crefitoBtn">Editar CREFITO</button>' : ''}</div>
        <div class="dados" id="dados" hidden></div>
      </section>

      <section class="stats">
        <div class="card stat"><small>Presenças em ${esc(mesCurto(mes))}</small><b>${c('presente')}</b></div>
        <div class="card stat ${c('falta_injustificada') ? 'warn' : ''}"><small>Faltas</small><b>${c('falta_injustificada')}</b></div>
        <div class="card stat"><small>Cancelamentos</small><b>${doMes.filter(cancelada).length}</b></div>
        <div class="card stat"><small>Reposições</small><b>${doMes.filter((b) => b.type === 'reposicao' && !cancelada(b)).length}</b></div>
      </section>

      <section class="card"><h3>Matrículas</h3><div class="people">
        ${mats.length ? mats.sort((a, b) => b.startDate.localeCompare(a.startDate)).map((x) => {
          const t = turma[x.classId];
          return `<div class="p ${matriculaAtiva(x, hoje) ? '' : 'apagada'}"><a class="info" href="#/turma/${esc(x.classId)}"><div><b>${esc(t?.name || 'Turma')}</b>
            <small class="muted">${t ? `${esc(DIAS[t.dayOfWeek])} ${esc(t.startTime)} · ` : ''}${dataBR(x.startDate)}${x.endDate ? ` a ${dataBR(x.endDate)}` : ' · ativa'}</small></div></a></div>`;
        }).join('') : '<p class="muted small">Nenhuma matrícula.</p>'}</div>
        ${papeis(u).aluno && papeis(u).ativo && livres.length ? `<form class="row" id="vinc" style="align-items:flex-end">
          <div><label for="tsel">Vincular a uma turma</label><select id="tsel">${livres.map((t) => `<option value="${esc(t.id)}">${esc(DIAS[t.dayOfWeek])} ${esc(t.startTime)} · ${esc(t.name)}</option>`).join('')}</select></div>
          <div style="flex:0 0 auto"><button class="btn sm" type="submit">Vincular</button></div></form>` : ''}
      </section>

      <section class="card"><h3>Créditos de reposição</h3><div class="people">
        ${credsOrd.length ? credsOrd.map((x) => `<div class="p"><div class="info"><div><b>${esc(cap(mesTexto(x.month)))}</b>
          <small class="muted">vale até ${dataBR(x.expiresOn)}</small></div></div>${(() => { const [t, k] = STC[x.status] || [x.status, '']; return `<span class="badge st ${k}">${t}</span>`; })()}</div>`).join('')
          : '<p class="muted small">Nenhum crédito.</p>'}</div></section>

      <section class="card"><h3>Próximas aulas (${futuras.length})</h3><div class="people">${futuras.length ? futuras.map(linhaRes).join('') : '<p class="muted small">Nenhuma.</p>'}</div></section>
      <section class="card"><h3>Histórico</h3><div class="people">${passadas.length ? passadas.map(linhaRes).join('') : '<p class="muted small">Nada ainda.</p>'}</div></section>`;

    ligarCancelar(main, reservas, { equipe: true });
    $('#crefitoBtn', main)?.addEventListener('click', (e) => acao(e.target, async () => {
      const crefito = await pedirCrefito(u);
      if (crefito === null) return;
      await updateDoc(doc(db, 'users', id), { crefito });
      if (id === uid()) S.perfil.crefito = crefito;
      toast('CREFITO atualizado.');
      ctx.route();
    }));
    $('#dadosBtn', main).addEventListener('click', async () => {
      const box = $('#dados', main);
      box.hidden = !box.hidden;
      if (box.hidden || box.dataset.ok) return;
      box.innerHTML = '<span class="muted small">Carregando…</span>';
      try {
        const ps = await getDoc(privadoRef(id));
        box.innerHTML = dadosPessoaisHTML(u, ps.exists() ? ps.data() : null)
          + (u.foto ? '<div class="btn-row" style="margin-top:10px"><button type="button" class="btn sm danger" data-tirar-foto>Remover foto</button></div>' : '');
        box.dataset.ok = '1';
        // Moderação: a administração pode tirar uma foto inadequada.
        $('[data-tirar-foto]', box)?.addEventListener('click', (e) => acao(e.target, async () => {
          if (!await modal({ titulo: `Remover a foto de ${u.nome}?`, ok: 'Remover', perigo: true })) return;
          await updateDoc(doc(db, 'users', id), { foto: deleteField() });
          if (id === uid()) delete S.perfil.foto;
          toast('Foto removida.');
          ctx.route();
        }));
      } catch (e) { box.innerHTML = `<span class="small" style="color:var(--danger)">${esc(errMsg(e))}</span>`; }
    });
    $('#vinc', main)?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const t = turma[$('#tsel', main).value];
      acao(ev.submitter, async () => {
        const v = await modal({ titulo: `Vincular a ${t.name}?`, ok: 'Vincular',
          corpo: `<label for="ini">Início</label><input type="date" id="ini" name="startDate" value="${hoje}" min="${hoje}" required>` });
        if (!v) return;
        await api('matricula/vincular', { classId: t.id, studentId: id, startDate: v.startDate });
        toast('Aluno vinculado.');
        ctx.route();
      });
    });
  }

  // ----------------------------------------------------------- feriados
  async function viewFeriados(m) {
    if (!eu().admin) { location.hash = '#/inicio'; return; }
    const ano = Number(m[1]) || Number(diaSP().slice(0, 4));
    const main = shell('mais', '<div class="empty">Carregando…</div>');
    const fer = lista(await getDocs(query(col('holidays'), where('date', '>=', `${ano}-01-01`), where('date', '<=', `${ano}-12-31`), orderBy('date'))));
    const hoje = diaSP();
    main.innerHTML = `
      <button class="back" onclick="location.hash='#/mais'">‹ Mais</button>
      <div class="page-head"><h1>Feriados</h1></div>
      <div class="pager"><a class="btn sm ghost" href="#/feriados/${ano - 1}">‹</a><b>${ano}</b><a class="btn sm ghost" href="#/feriados/${ano + 1}">›</a></div>
      <p class="small muted">Em dia de feriado não há aula. Ao cadastrar, as aulas daquele dia saem da agenda e quem tinha reposição recebe o crédito de volta. Os nacionais do ano corrente e do próximo entram sozinhos.</p>
      <form class="card" id="novo">
        <h3>Cadastrar feriado ou recesso</h3>
        <div class="row"><div><label for="fd">Data</label><input type="date" id="fd" required min="${hoje}"></div>
          <div><label for="ft">Tipo</label><select id="ft"><option value="local">Local</option><option value="nacional">Nacional</option></select></div></div>
        <div><label for="fdesc">Descrição</label><input id="fdesc" required maxlength="120" placeholder="Ex.: Aniversário da cidade"></div>
        <button class="btn" type="submit">Cadastrar</button>
      </form>
      <section class="card"><div class="card-head"><h3>${ano} (${fer.length})</h3>
        <button class="btn sm ghost" id="nacionais">Gerar nacionais de ${ano}</button></div>
        <label class="check small"><input type="checkbox" id="facult"> Incluir Carnaval e Corpus Christi (pontos facultativos)</label>
        <div class="people">${fer.length ? fer.map((h) => `<div class="p ${h.date < hoje ? 'apagada' : ''}"><div class="info"><div><b>${dataBR(h.date)} · ${esc(cap(DIAS_LONGOS[diaSemana(h.date)]))}</b>
          <small class="muted">${esc(h.description)} · ${h.type === 'local' ? 'local' : 'nacional'}</small></div></div>
          ${h.date >= hoje ? `<button class="btn sm danger" data-remover="${esc(h.date)}">Remover</button>` : ''}</div>`).join('') : '<p class="muted small">Nenhum feriado cadastrado neste ano.</p>'}</div>
      </section>`;
    $('#novo', main).addEventListener('submit', (ev) => {
      ev.preventDefault();
      acao(ev.submitter, async () => {
        const r = await api('feriado', { acao: 'adicionar', date: $('#fd', main).value, description: $('#fdesc', main).value.trim(), type: $('#ft', main).value });
        toast(`Feriado cadastrado.${r?.agenda?.aulasRemovidas ? ` ${r.agenda.aulasRemovidas} aula(s) saíram da agenda.` : ''}`);
        ctx.route();
      });
    });
    $('#nacionais', main).addEventListener('click', (e) => acao(e.target, async () => {
      const r = await api('feriado', { acao: 'nacionais', ano, pontosFacultativos: $('#facult', main).checked });
      toast(r.criados ? `${r.criados} feriado(s) nacional(is) cadastrado(s).` : 'Os feriados nacionais já estavam cadastrados.');
      ctx.route();
    }));
    $$('[data-remover]', main).forEach((b) => b.addEventListener('click', () => acao(b, async () => {
      if (!await modal({ titulo: `Remover o feriado de ${dataBR(b.dataset.remover)}?`, ok: 'Remover', perigo: true, corpo: '<p>As aulas daquele dia voltam para a agenda.</p>' })) return;
      await api('feriado', { acao: 'remover', date: b.dataset.remover });
      toast('Feriado removido.');
      ctx.route();
    })));
  }

  // --------------------------------------------------------- relatórios
  async function viewRelatorios(m) {
    if (!eu().admin) { location.hash = '#/inicio'; return; }
    const mes = /^\d{4}-\d{2}$/.test(m[1] || '') ? m[1] : mesSP();
    const main = shell('mais', '<div class="empty">Carregando…</div>');
    const [reservas, creds] = await Promise.all([
      getDocs(query(col('bookings'), where('month', '==', mes))).then(lista),
      getDocs(query(col('makeup_credits'), where('month', '==', mes))).then(lista),
    ]);
    const agora = new Date();
    const alunos = {};
    for (const b of reservas) {
      const a = (alunos[b.studentId] ||= { id: b.studentId, nome: b.studentName || 'Aluno', aulas: 0, presente: 0, falta: 0, noPrazo: 0, foraPrazo: 0, repo: 0, futuras: 0 });
      if (b.type === 'reposicao' && !cancelada(b)) a.repo++;
      if (b.status === 'presente') a.presente++;
      else if (b.status === 'falta_injustificada') a.falta++;
      else if (b.status === 'cancelado_no_prazo') a.noPrazo++;
      else if (b.status === 'cancelado_fora_prazo') a.foraPrazo++;
      else if (b.status === 'confirmado' && toDate(b.startsAt) > agora) a.futuras++;
      if (!cancelada(b)) a.aulas++;
    }
    const linhas = Object.values(alunos).sort(porNome);
    const tot = linhas.reduce((t, a) => { for (const k of ['aulas', 'presente', 'falta', 'noPrazo', 'foraPrazo', 'repo']) t[k] += a[k]; return t; }, { aulas: 0, presente: 0, falta: 0, noPrazo: 0, foraPrazo: 0, repo: 0 });
    const freq = (a) => (a.presente + a.falta ? `${Math.round((a.presente / (a.presente + a.falta)) * 100)}%` : '—');
    const cc = (st) => creds.filter((x) => x.status === st).length;
    main.innerHTML = `
      <button class="back" onclick="location.hash='#/mais'">‹ Mais</button>
      <div class="page-head"><h1>Relatórios</h1><button class="btn sm ghost" id="csv">Baixar CSV</button></div>
      <div class="pager"><a class="btn sm ghost" href="#/relatorios/${somaMeses(mes, -1)}">‹</a><b>${esc(cap(mesTexto(mes)))}</b><a class="btn sm ghost" href="#/relatorios/${somaMeses(mes, 1)}">›</a></div>
      <section class="stats">
        <div class="card stat"><small>Frequência</small><b>${freq(tot)}</b><span>${tot.presente} presenças · ${tot.falta} faltas</span></div>
        <div class="card stat"><small>Cancelamentos</small><b>${tot.noPrazo + tot.foraPrazo}</b><span>${tot.foraPrazo} fora do prazo</span></div>
        <div class="card stat"><small>Reposições</small><b>${tot.repo}</b><span>marcadas no mês</span></div>
        <div class="card stat"><small>Créditos</small><b>${creds.length}</b><span>${cc('utilizado')} usados · ${cc('disponivel')} livres · ${cc('expirado')} expirados</span></div>
      </section>
      <section class="card tabela"><h3>Por aluno (${linhas.length})</h3>
        <div class="scroll-x"><table><thead><tr><th>Aluno</th><th>Aulas</th><th>Pres.</th><th>Faltas</th><th>Freq.</th><th>Canc.</th><th>Fora prazo</th><th>Repos.</th></tr></thead>
        <tbody>${linhas.length ? linhas.map((a) => `<tr><td><a href="#/pessoa/${esc(a.id)}">${esc(a.nome)}</a></td><td>${a.aulas}</td><td>${a.presente}</td><td>${a.falta}</td><td>${freq(a)}</td><td>${a.noPrazo}</td><td>${a.foraPrazo}</td><td>${a.repo}</td></tr>`).join('')
          : '<tr><td colspan="8" class="muted">Sem reservas neste mês.</td></tr>'}</tbody></table></div>
        <p class="small muted">Frequência = presenças ÷ (presenças + faltas). Aulas sem chamada ainda não contam.</p>
      </section>`;
    $('#csv', main).addEventListener('click', () => {
      const cab = ['Aluno', 'Aulas', 'Presenças', 'Faltas', 'Frequência', 'Cancelamentos no prazo', 'Cancelamentos fora do prazo', 'Reposições'];
      const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
      const csv = [cab, ...linhas.map((a) => [a.nome, a.aulas, a.presente, a.falta, freq(a), a.noPrazo, a.foraPrazo, a.repo])].map((l) => l.map(q).join(';')).join('\r\n');
      const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `relatorio-${mes}.csv` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  function viewMais() {
    if (!eu().admin) { location.hash = '#/inicio'; return; }
    const main = shell('mais', '');
    const item = (href, t, d) => `<a class="card" href="${href}"><h3>${t}</h3><p class="small muted">${d}</p></a>`;
    main.innerHTML = `
      <div class="page-head"><h1>Mais</h1></div>
      <div class="list grid">
        ${item('#/feriados', 'Feriados', 'Cadastrar feriados locais e gerar os nacionais.')}
        ${item('#/fisio', 'Fisioterapia', 'Fichas dos pacientes e evoluções (só fisioterapeutas e administração).')}
        ${item('#/relatorios', 'Relatórios', 'Frequência, faltas e uso de reposição por mês.')}
        ${item('#/mural', 'Mural', 'Publicar recados e avisos para os alunos.')}
        ${item('#/perfil', 'Meu perfil', 'Seus dados, foto e notificações.')}
        ${eu().aluno ? item('#/aulas', 'Minhas aulas (aluno)', 'Suas reservas como aluno(a).') : ''}
      </div>
      <section class="card"><h3>Agenda</h3>
        <p class="small muted">Todo dia às 00:15 a agenda dos próximos 60 dias é refeita sozinha. Use o botão só se algo parecer desatualizado.</p>
        <div><button class="btn sm ghost" id="gerar">Atualizar agenda agora</button></div></section>`;
    $('#gerar', main).addEventListener('click', (e) => acao(e.target, async () => {
      const r = await api('agenda/gerar');
      toast(`Agenda atualizada: ${r.aulasCriadas} aula(s) nova(s), ${r.reservasCriadas} reserva(s) nova(s).`);
    }));
  }

  // --------------------------------------------------------------- início
  async function inicio() {
    const p = eu();
    if (p.admin) return inicioAdmin();
    if (p.prof) {
      const r = await inicioProfessor();
      if (p.fisio) r.html += '<section class="card aqua"><h3>Fisioterapia</h3><div class="btn-row"><a class="btn sm" href="#/fisio">Fichas dos pacientes</a></div></section>';
      if (p.aluno) r.html += '<section class="card aqua"><h3>Também é aluno(a)?</h3><div class="btn-row"><a class="btn sm" href="#/aulas">Minhas aulas</a><a class="btn sm ghost" href="#/repor">Repor aula</a></div></section>';
      return r;
    }
    return inicioAluno();
  }

  return {
    inicio,
    api,
    modal,
    acao,
    todosUsuarios,
    routes: [
      [/^#\/aulas(\/historico)?$/, viewAulas],
      [/^#\/repor$/, viewRepor],
      [/^#\/aula\/([\w-]+)$/, viewAula],
      [/^#\/agenda(?:\/(semana|mes)(?:\/([\d-]+))?)?$/, viewAgenda],
      [/^#\/turmas$/, viewTurmas],
      [/^#\/turma\/nova$/, viewTurmaForm],
      [/^#\/turma\/([\w-]+)\/editar$/, viewTurmaForm],
      [/^#\/turma\/([\w-]+)$/, viewTurma],
      [/^#\/usuarios(?:\/(\w+))?$/, viewPessoas],
      [/^#\/pessoa\/([\w-]+)$/, viewPessoa],
      [/^#\/feriados(?:\/(\d{4}))?$/, viewFeriados],
      [/^#\/relatorios(?:\/([\d-]+))?$/, viewRelatorios],
      [/^#\/mais$/, viewMais],
    ],
  };
}
