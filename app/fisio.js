// Espaço Due — fisioterapia: fichas de pacientes e evoluções.
// Dados de saúde (LGPD, art. 11): só fisioterapeutas e administração leem (veja firestore.rules,
// bloco FISIOTERAPIA). Professores(as) e o(a) próprio(a) aluno(a) não têm acesso.
// Coleções: fisio_fichas/{uid do paciente} e fisio_fichas/{uid}/evolucoes/{id}.
// Nada é apagado pelo app: uma correção depois de 24 horas vira uma nova evolução.
import {
  doc, getDoc, getDocs, collection, query, orderBy, writeBatch, setDoc, updateDoc, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { papeis } from './agenda.js';

const TZ = 'America/Sao_Paulo';
const fmtDia = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtDataHora = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const hojeSP = () => fmtDia.format(new Date());
const dataBR = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
const toDate = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);
const lista = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
const porNome = (a, b) => (a.pacienteNome || a.nome || '').localeCompare(b.pacienteNome || b.nome || '', 'pt-BR');
const TEXTO_MAX = 8000; // o mesmo limite está em firestore.rules
const PRAZO_CORRECAO_MS = 24 * 3600 * 1000;

export function criarFisio(ctx) {
  const { db, S, shell, toast, errMsg, esc, $, $$, avatarHTML, modal, acao, todosUsuarios } = ctx;
  const eu = () => papeis(S.perfil);
  const podeVer = () => eu().admin || eu().fisio;
  const fichaRef = (id) => doc(db, 'fisio_fichas', id);
  const evolucoesCol = (id) => collection(db, 'fisio_fichas', id, 'evolucoes');
  // Tela-mãe no menu: Admin acende "Mais"; fisioterapeuta, "Fichas".
  const rotaMenu = () => (eu().admin ? 'mais' : 'fisio');

  async function criarFicha(u) {
    await setDoc(fichaRef(u.id), {
      pacienteId: u.id,
      pacienteNome: u.nome || '',
      criadaEm: serverTimestamp(),
      criadaPor: S.user.uid,
      criadaPorNome: S.perfil.nome || '',
    });
  }

  // ------------------------------------------------------------ lista
  async function viewFichas() {
    if (!podeVer()) { location.hash = '#/inicio'; return; }
    const main = shell(rotaMenu(), '<div class="empty">Carregando…</div>');
    const fichas = lista(await getDocs(query(collection(db, 'fisio_fichas'), orderBy('pacienteNome'))));
    if (!main.isConnected) return;
    main.innerHTML = `
      ${eu().admin ? '<button class="back" onclick="location.hash=\'#/mais\'">‹ Mais</button>' : ''}
      <div class="page-head"><h1>Fisioterapia</h1><button class="btn sm" id="nova">Nova ficha</button></div>
      <p class="small muted">Fichas de pacientes. Só fisioterapeutas e a administração veem estas informações; professores(as) e alunos(as) não têm acesso.</p>
      <input id="busca" placeholder="Buscar paciente">
      <section class="card"><div class="people">${fichas.length ? fichas.map((f) => `
        <a class="p" href="#/fisio/${esc(f.id)}"><div class="info"><div><b>${esc(f.pacienteNome || 'Paciente')}</b>
          <small class="muted">${f.ultimaEvolucao ? `Última evolução em ${dataBR(f.ultimaEvolucao)}` : 'Sem evoluções ainda'}</small></div></div>
          <span class="badge">Ficha</span></a>`).join('') : '<p class="muted small">Nenhuma ficha ainda. Toque em "Nova ficha" para abrir a primeira.</p>'}</div></section>`;
    $('#busca', main).addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase();
      $$('.people .p', main).forEach((p) => { p.style.display = p.textContent.toLowerCase().includes(q) ? '' : 'none'; });
    });
    $('#nova', main).addEventListener('click', (e) => acao(e.target, async () => {
      const comFicha = new Set(fichas.map((f) => f.id));
      const candidatos = (await todosUsuarios(true)).filter((u) => !comFicha.has(u.id) && papeis(u).ativo);
      if (!candidatos.length) return toast('Todas as pessoas cadastradas já têm ficha.');
      const v = await modal({
        titulo: 'Nova ficha de fisioterapia', ok: 'Criar ficha',
        corpo: `<p class="small muted">Escolha a pessoa (ela precisa ter conta no app).</p>
          <label for="pac">Paciente</label><select id="pac" name="paciente" required>
          ${candidatos.map((u) => `<option value="${esc(u.id)}">${esc(u.nome)}${u.email ? ` · ${esc(u.email)}` : ''}</option>`).join('')}</select>`,
      });
      if (!v?.paciente) return;
      const u = candidatos.find((x) => x.id === v.paciente);
      await criarFicha(u);
      toast('Ficha criada.');
      location.hash = `#/fisio/${u.id}`;
    }));
  }

  // ------------------------------------------------------------ ficha
  async function viewFicha(m) {
    if (!podeVer()) { location.hash = '#/inicio'; return; }
    const id = m[1];
    const ordem = m[2] === 'antigas' ? 'antigas' : 'recentes';
    const main = shell(rotaMenu(), '<div class="empty">Carregando…</div>');
    const [fSnap, uSnap] = await Promise.all([getDoc(fichaRef(id)), getDoc(doc(db, 'users', id)).catch(() => null)]);
    if (!main.isConnected) return;
    const u = uSnap?.exists() ? { id, ...uSnap.data() } : { id, nome: fSnap.exists() ? fSnap.data().pacienteNome : 'Paciente' };
    const voltar = `<button class="back" onclick="location.hash='#/fisio'">‹ Fichas</button>`;
    const cabecalho = (extra = '') => `<section class="card">
        <div class="info" style="display:flex;gap:14px;align-items:center">${avatarHTML(u.nome, u.foto, 'width:56px;height:56px;font-size:1.2rem')}
          <div><h1 style="font-size:1.25rem">${esc(u.nome)}</h1><p class="small muted">${esc(u.email || '')}${u.telefone ? ' · ' + esc(u.telefone) : ''}</p>${extra}</div></div>
      </section>`;

    if (!fSnap.exists()) {
      main.innerHTML = `${voltar}${cabecalho()}
        <section class="card empty"><p>${esc(u.nome)} ainda não tem ficha de fisioterapia.</p>
          ${uSnap?.exists() ? '<div class="btn-row" style="justify-content:center"><button class="btn sm" id="criar">Criar ficha</button></div>' : ''}</section>`;
      $('#criar', main)?.addEventListener('click', (e) => acao(e.target, async () => {
        await criarFicha(u);
        toast('Ficha criada.');
        ctx.route();
      }));
      return;
    }

    const f = { id, ...fSnap.data() };
    const evs = lista(await getDocs(query(evolucoesCol(id), orderBy('data'))))
      .sort((a, b) => a.data.localeCompare(b.data) || (toDate(a.criadoEm) - toDate(b.criadoEm)));
    if (ordem === 'recentes') evs.reverse();
    if (!main.isConnected) return;
    const agora = Date.now();
    const podeCorrigir = (e) => eu().fisio && e.autorId === S.user.uid && agora - (toDate(e.criadoEm)?.getTime() || 0) < PRAZO_CORRECAO_MS;
    const criada = toDate(f.criadaEm);
    const hoje = hojeSP();

    main.innerHTML = `${voltar}
      ${cabecalho(`<p class="small muted" style="margin:4px 0 0">Ficha aberta${criada ? ` em ${esc(fmtDataHora.format(criada).split(',')[0])}` : ''}${f.criadaPorNome ? ` por ${esc(f.criadaPorNome)}` : ''}</p>`)}
      ${eu().fisio ? `<form class="card" id="nova">
        <h3>Nova evolução</h3>
        <div class="row"><div><label for="edata">Data do atendimento</label><input type="date" id="edata" required value="${hoje}" max="${hoje}"></div></div>
        <div><label for="etexto">Procedimento realizado</label>
          <textarea id="etexto" required minlength="3" maxlength="${TEXTO_MAX}" placeholder="Descreva o atendimento: queixa do dia, condutas, procedimentos, resposta do paciente e orientações."></textarea></div>
        <p class="small muted" style="margin:0">Fica registrado com seu nome${S.perfil.crefito ? ` e CREFITO ${esc(S.perfil.crefito)}` : ''}. Você pode corrigir o texto nas primeiras 24 horas; depois, registre uma nova evolução.</p>
        <button class="btn" type="submit">Salvar evolução</button>
      </form>` : `<p class="small muted">A administração consulta a ficha; só fisioterapeutas lançam evoluções.</p>`}
      <section class="card"><div class="card-head"><h3>Evoluções (${evs.length})</h3>
        ${evs.length > 1 ? `<a class="small" href="#/fisio/${esc(id)}${ordem === 'recentes' ? '/antigas' : ''}">${ordem === 'recentes' ? 'Mais antigas primeiro' : 'Mais recentes primeiro'}</a>` : ''}</div>
        <div class="list">${evs.length ? evs.map((e) => `
          <article class="evolucao">
            <div class="card-head"><div><b>${dataBR(e.data)}</b>
              <small class="muted"> · ${esc(e.autorNome || 'Fisioterapeuta')}${e.autorCrefito ? ` · CREFITO ${esc(e.autorCrefito)}` : ''}</small></div>
              ${podeCorrigir(e) ? `<button class="btn sm ghost" data-corrigir="${esc(e.id)}">Corrigir</button>` : ''}</div>
            <div class="body">${esc(e.descricao)}</div>
            <small class="muted">Registrado em ${esc(fmtDataHora.format(toDate(e.criadoEm) || new Date()))}${e.editadoEm ? ` · corrigido em ${esc(fmtDataHora.format(toDate(e.editadoEm)))}` : ''}</small>
          </article>`).join('') : '<p class="muted small">Nenhuma evolução registrada.</p>'}</div>
      </section>`;

    $('#nova', main)?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      acao(ev.submitter, async () => {
        const data = $('#edata', main).value;
        const descricao = $('#etexto', main).value.trim();
        if (!data || data > hoje) throw new Error('Escolha a data do atendimento (hoje ou antes).');
        if (descricao.length < 3) throw new Error('Descreva o procedimento realizado.');
        const b = writeBatch(db);
        b.set(doc(evolucoesCol(id)), {
          data, descricao,
          autorId: S.user.uid,
          autorNome: S.perfil.nome || '',
          autorCrefito: S.perfil.crefito || '',
          criadoEm: serverTimestamp(),
        });
        if (!f.ultimaEvolucao || data > f.ultimaEvolucao) b.update(fichaRef(id), { ultimaEvolucao: data });
        await b.commit();
        toast('Evolução registrada.');
        ctx.route();
      });
    });
    $$('[data-corrigir]', main).forEach((btn) => btn.addEventListener('click', () => acao(btn, async () => {
      const e = evs.find((x) => x.id === btn.dataset.corrigir);
      const v = await modal({
        titulo: `Corrigir evolução de ${dataBR(e.data)}`, ok: 'Salvar correção',
        corpo: `<label for="cdata">Data do atendimento</label><input type="date" id="cdata" name="data" required value="${esc(e.data)}" max="${hoje}">
          <label for="ctexto">Procedimento realizado</label><textarea id="ctexto" name="descricao" required minlength="3" maxlength="${TEXTO_MAX}">${esc(e.descricao)}</textarea>`,
      });
      if (!v) return;
      if (!v.data || v.data > hoje || v.descricao.trim().length < 3) throw new Error('Preencha a data e o texto da evolução.');
      await updateDoc(doc(evolucoesCol(id), e.id), { data: v.data, descricao: v.descricao.trim(), editadoEm: serverTimestamp() });
      if (!f.ultimaEvolucao || v.data > f.ultimaEvolucao) await updateDoc(fichaRef(id), { ultimaEvolucao: v.data });
      toast('Evolução corrigida.');
      ctx.route();
    })));
  }

  return {
    routes: [
      [/^#\/fisio$/, viewFichas],
      [/^#\/fisio\/([\w-]+)(?:\/(antigas))?$/, viewFicha],
    ],
  };
}
