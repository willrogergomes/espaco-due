// Regras de negócio do agendamento (Firestore + conta de serviço).
//
// O app (cliente) só LÊ as coleções da agenda; toda escrita passa por aqui, chamada
// pela API do Worker (api.js) ou pela rotina diária (cron). Assim as regras de
// cancelamento, crédito, lotação e chamada valem para todo mundo, sem depender do app.
//
// Coleções (ids determinísticos garantem unicidade sem índice único):
//   classes/{classId}                         turma fixa (molde semanal)
//   enrollments/{classId}_{studentId}         matrícula fixa
//   holidays/{YYYY-MM-DD}                     dia sem expediente
//   class_sessions/{classId}_{YYYY-MM-DD}     aula real (uma por turma por dia)
//   bookings/{sessionId}_{studentId}          vaga do aluno na aula (uma por aluno por aula)
//   makeup_credits/{studentId}_{YYYY-MM}_{1|2} crédito de reposição (no máximo 2 por mês)

export const FUSO = 'America/Sao_Paulo';
export const DIAS_AGENDA = 60;
export const PRAZO_CANCELAMENTO_MS = 3 * 3600 * 1000;
export const LIMITE_CREDITOS_MES = 2;

const STATUS_OCUPA_VAGA = ['confirmado', 'presente'];
const STATUS_ATIVOS = ['confirmado', 'presente', 'falta_injustificada'];

export class ErroRegra extends Error {
  constructor(mensagem, status = 400) {
    super(mensagem);
    this.status = status;
  }
}

// ----------------------------------------------------------------- datas
const fmtDia = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit' });
export const hojeLocal = (agora = new Date()) => fmtDia.format(agora);            // 'YYYY-MM-DD' em Brasília
export const mesDe = (data) => data.slice(0, 7);                                  // 'YYYY-MM'
export function somaDias(data, n) {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const diaDaSemana = (data) => new Date(`${data}T12:00:00Z`).getUTCDay(); // 0 = domingo
// O Brasil não tem horário de verão desde 2019: Brasília é sempre UTC-3.
export const instanteLocal = (data, hora) => new Date(`${data}T${hora}:00-03:00`);
export function ultimoDiaDoMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
}
const ms = (v) => (v instanceof Date ? v.getTime() : Date.parse(v));

// ------------------------------------------------------------------- ids
export const idSessao = (classId, data) => `${classId}_${data}`;
export const idReserva = (sessionId, studentId) => `${sessionId}_${studentId}`;
export const idMatricula = (classId, studentId) => `${classId}_${studentId}`;
export const idCredito = (studentId, mes, n) => `${studentId}_${mes}_${n}`;
const dataDaSessao = (sessionId) => sessionId.slice(-10);

// ----------------------------------------------------------------- papéis
// Flags novas (isAdmin/isTeacher/isStudent) com compatibilidade com o campo "role" do app atual.
export function papeis(u) {
  const role = u?.role;
  return {
    admin: u?.isAdmin === true || role === 'admin',
    professor: u?.isTeacher === true || role === 'professor',
    aluno: u?.isStudent === true || role === 'aluno',
    ativo: !!u && u.active !== false,
  };
}
function exigir(cond, mensagem, status = 403) {
  if (!cond) throw new ErroRegra(mensagem, status);
}

// ------------------------------------------------------------- transação
// Abre uma transação de leitura e escrita: o que for lido com ler() fica travado até o
// commit, e outra transação que leia o mesmo documento espera ou é abortada (e repetida).
async function transacao(fb, corpo, tentativas = 5) {
  for (let i = 1; ; i++) {
    let tx = null;
    const ler = async (refs) => {
      const r = await fb.batchGet(refs, tx ? { transaction: tx } : { newTransaction: true });
      tx = tx || r.transaction;
      return r.docs;
    };
    // consulta dentro da transação (precisa de um ler() antes, que abre a transação)
    const consultar = (q) => fb.runQuery(q, { transaction: tx });
    let res;
    try {
      res = await corpo(ler, consultar);
    } catch (e) {
      if (tx) await fb.rollback(tx).catch(() => {});
      throw e;
    }
    try {
      await fb.commit(res.writes, tx);
      return res.resultado;
    } catch (e) {
      if (e.codigo === 'ABORTED' && i < tentativas) continue; // disputa com outra transação: repete
      throw e;
    }
  }
}

// =====================================================================
// cancelar_aula
// =====================================================================
export async function cancelarAula(fb, { uid, bookingId, agora = new Date() }) {
  return transacao(fb, async (ler) => {
    const [b, eu] = await ler([['bookings', bookingId], ['users', uid]]);
    exigir(b, 'Reserva não encontrada', 404);
    const [s, c1, c2] = await ler([
      ['class_sessions', b.sessionId],
      ['makeup_credits', idCredito(b.studentId, b.month, 1)],
      ['makeup_credits', idCredito(b.studentId, b.month, 2)],
    ]);
    exigir(s, 'Aula não encontrada', 404);

    const p = papeis(eu);
    const equipe = p.ativo && (p.admin || (p.professor && s.teacherId === uid));
    exigir(b.studentId === uid || equipe, 'Sem permissão para cancelar esta reserva');
    exigir(b.status === 'confirmado', `Só é possível cancelar reservas confirmadas (status atual: ${b.status})`, 409);

    const inicio = ms(s.startsAt);
    const t = agora.getTime();
    exigir(t < inicio, 'A aula já começou; use a chamada', 409);

    const sessao = fb.alterar('class_sessions', s._id, { occupied: s.occupied - 1 });
    const marca = { cancelledAt: agora, cancelledBy: uid };

    // Menos de 3h: aluno não cancela pelo app; equipe registra sem crédito.
    if (t > inicio - PRAZO_CANCELAMENTO_MS) {
      exigir(equipe, 'Cancelamento permitido somente até 3 horas antes da aula. Fale com a recepção.', 409);
      return {
        writes: [fb.alterar('bookings', b._id, { status: 'cancelado_fora_prazo', ...marca }), sessao],
        resultado: { bookingId: b._id, status: 'cancelado_fora_prazo', creditoGerado: false, creditId: null },
      };
    }

    const writes = [fb.alterar('bookings', b._id, { status: 'cancelado_no_prazo', ...marca }), sessao];
    let creditId = null;
    // Regular no prazo: gera crédito se o aluno ainda não tem 2 no mês da aula.
    // Reposição no prazo: só libera a vaga; o crédito usado continua 'utilizado'.
    if (b.type === 'regular') {
      const vaga = !c1 ? 1 : !c2 ? 2 : null;
      if (vaga) {
        creditId = idCredito(b.studentId, b.month, vaga);
        writes.push(fb.escrever('makeup_credits', creditId, {
          studentId: b.studentId,
          month: b.month,
          status: 'disponivel',
          expiresOn: ultimoDiaDoMes(b.month),
          originBookingId: b._id,
          createdAt: agora,
        }, { exists: false }));
      }
    }
    return {
      writes,
      resultado: { bookingId: b._id, status: 'cancelado_no_prazo', creditoGerado: !!creditId, creditId },
    };
  });
}

// =====================================================================
// agendar_reposicao
// Lê a aula DENTRO da transação (trava): duas reservas simultâneas na última
// vaga são serializadas e a segunda vê a aula lotada.
// =====================================================================
export async function agendarReposicao(fb, { uid, sessionId, agora = new Date() }) {
  const mes = mesDe(dataDaSessao(sessionId));
  const bookingId = idReserva(sessionId, uid);
  return transacao(fb, async (ler) => {
    const [s, eu, existente, feriado, c1, c2] = await ler([
      ['class_sessions', sessionId],
      ['users', uid],
      ['bookings', bookingId],
      ['holidays', dataDaSessao(sessionId)],
      ['makeup_credits', idCredito(uid, mes, 1)],
      ['makeup_credits', idCredito(uid, mes, 2)],
    ]);
    const p = papeis(eu);
    exigir(p.ativo && p.aluno, 'Somente alunos agendam reposição');
    exigir(s, 'Aula não encontrada', 404);
    exigir(ms(s.startsAt) > agora.getTime(), 'Só é possível reservar aulas futuras', 409);
    exigir(s.month === mesDe(hojeLocal(agora)), 'Reposição só em aulas do mês corrente', 409);
    exigir(!feriado, 'Não há expediente nesta data', 409);
    if (existente) {
      exigir(!STATUS_ATIVOS.includes(existente.status), 'Você já tem reserva nesta aula', 409);
      exigir(false, 'Você cancelou esta aula; escolha outro horário', 409);
    }
    exigir(s.occupied < s.maxCapacity, 'Aula lotada', 409);

    const credito = [c1, c2].find((c) => c && c.status === 'disponivel' && c.expiresOn >= s.date);
    exigir(credito, 'Você não tem crédito de reposição disponível neste mês', 409);

    return {
      writes: [
        fb.alterar('class_sessions', s._id, { occupied: s.occupied + 1 }),
        fb.alterar('makeup_credits', credito._id, { status: 'utilizado', usedAt: agora, usedBookingId: bookingId }),
        fb.escrever('bookings', bookingId, {
          ...dadosReserva(s, uid, eu?.nome || ''),
          type: 'reposicao',
          status: 'confirmado',
          creditId: credito._id,
          createdAt: agora,
          createdBy: uid,
        }, { exists: false }),
      ],
      resultado: { bookingId, creditId: credito._id },
    };
  });
}

function dadosReserva(s, studentId, studentName) {
  return {
    sessionId: s._id,
    classId: s.classId,
    className: s.className,
    teacherId: s.teacherId,
    studentId,
    studentName,
    date: s.date,
    month: s.month,
    startsAt: new Date(s.startsAt),
  };
}

// =====================================================================
// Chamada: presente | falta_injustificada (falta não gera crédito)
// chamada = { [bookingId]: 'presente' | 'falta_injustificada' }
// =====================================================================
export async function registrarChamada(fb, { uid, sessionId, chamada, agora = new Date() }) {
  const ids = Object.keys(chamada || {});
  exigir(ids.length > 0 && ids.length <= 60, 'Chamada vazia', 400);
  for (const st of Object.values(chamada)) {
    exigir(['presente', 'falta_injustificada'].includes(st), `Status de chamada inválido: ${st}`, 400);
  }
  return transacao(fb, async (ler) => {
    const [s, eu, ...reservas] = await ler([['class_sessions', sessionId], ['users', uid], ...ids.map((id) => ['bookings', id])]);
    exigir(s, 'Aula não encontrada', 404);
    const p = papeis(eu);
    exigir(p.ativo && (p.admin || (p.professor && s.teacherId === uid)), 'Só o professor responsável ou o Admin faz a chamada');
    exigir(s.date <= hojeLocal(agora), 'A chamada só pode ser feita no dia da aula ou depois', 409);

    let ocupadas = s.occupied;
    const writes = [];
    reservas.forEach((b, i) => {
      exigir(b && b.sessionId === sessionId, `Reserva ${ids[i]} não pertence a esta aula`, 400);
      exigir(STATUS_ATIVOS.includes(b.status), 'Reserva cancelada não entra na chamada', 409);
      const novo = chamada[ids[i]];
      ocupadas += (STATUS_OCUPA_VAGA.includes(novo) ? 1 : 0) - (STATUS_OCUPA_VAGA.includes(b.status) ? 1 : 0);
      writes.push(fb.alterar('bookings', b._id, { status: novo, attendanceMarkedAt: agora, attendanceMarkedBy: uid }));
    });
    writes.push(fb.alterar('class_sessions', s._id, { occupied: ocupadas, attendanceTakenAt: agora }));
    return { writes, resultado: { registradas: ids.length } };
  });
}

// =====================================================================
// gerar_agenda_futura / sincronização
// Mantém as aulas dos próximos 60 dias e as reservas regulares em dia com
// turmas, matrículas e feriados. Só mexe no FUTURO (startsAt > agora).
// Concorrência: cada aula e suas reservas vão num mesmo commit com pré-condição
// (updateTime/exists). Se uma reposição mexeu na aula no meio, o commit falha,
// e a sincronização relê e refaz (até 3 vezes).
// =====================================================================
export async function sincronizarAgenda(fb, { agora = new Date(), classId = null, dias = DIAS_AGENDA } = {}) {
  const total = { aulasCriadas: 0, aulasAtualizadas: 0, aulasRemovidas: 0, reservasCriadas: 0, reservasRemovidas: 0, reservasSemVaga: 0, conflitos: 0 };
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const plano = await planejarAgenda(fb, { agora, classId, dias });
    let falhou = false;
    for (const lote of plano.lotes) {
      try {
        await fb.commit(lote);
      } catch (e) {
        if (e.codigo !== 'FAILED_PRECONDITION' && e.codigo !== 'ABORTED') throw e;
        falhou = true;
        total.conflitos++;
      }
    }
    for (const k of Object.keys(plano.contagem)) total[k] += plano.contagem[k];
    if (!falhou) break;
  }
  return total;
}

function filtro(campo, op, valor) {
  const v = typeof valor === 'boolean' ? { booleanValue: valor } : { stringValue: valor };
  return { fieldFilter: { field: { fieldPath: campo }, op, value: v } };
}
function consulta(colecao, ...filtros) {
  const q = { from: [{ collectionId: colecao }] };
  if (filtros.length === 1) q.where = filtros[0];
  if (filtros.length > 1) q.where = { compositeFilter: { op: 'AND', filters: filtros } };
  return q;
}

async function planejarAgenda(fb, { agora, classId, dias }) {
  const hoje = hojeLocal(agora);
  const fim = somaDias(hoje, dias);
  const t = agora.getTime();
  // Só filtros de um campo (sem índice composto): por turma OU por data; o resto é filtrado aqui.
  const futuro = filtro('date', 'GREATER_THAN_OR_EQUAL', hoje);
  const recorte = classId ? filtro('classId', 'EQUAL', classId) : futuro;
  const [turmas, feriados, matriculas, sessoesLidas, reservasLidas] = await Promise.all([
    classId ? fb.batchGet([['classes', classId]]).then((r) => r.docs.filter(Boolean)) : fb.runQuery(consulta('classes')),
    fb.runQuery(consulta('holidays', futuro)),
    fb.runQuery(classId ? consulta('enrollments', recorte) : consulta('enrollments')),
    fb.runQuery(consulta('class_sessions', recorte)),
    fb.runQuery(consulta('bookings', recorte)),
  ]);
  const sessoes = sessoesLidas.filter((s) => s.date >= hoje);
  const reservas = reservasLidas.filter((b) => b.date >= hoje);
  const ehFeriado = new Set(feriados.map((h) => h._id));
  const sessaoPorId = new Map(sessoes.map((s) => [s._id, s]));
  const reservasDaSessao = new Map();
  for (const b of reservas) {
    if (!reservasDaSessao.has(b.sessionId)) reservasDaSessao.set(b.sessionId, []);
    reservasDaSessao.get(b.sessionId).push(b);
  }

  // 1) Aulas desejadas
  const desejadas = new Map();
  for (const c of turmas) {
    if (!c.active) continue;
    const de = c.validFrom && c.validFrom > hoje ? c.validFrom : hoje;
    const ate = c.validUntil && c.validUntil < fim ? c.validUntil : fim;
    for (let d = de; d <= ate; d = somaDias(d, 1)) {
      if (diaDaSemana(d) !== c.dayOfWeek || ehFeriado.has(d)) continue;
      const inicio = instanteLocal(d, c.startTime);
      if (inicio.getTime() <= t) continue;
      desejadas.set(idSessao(c._id, d), {
        classId: c._id,
        className: c.name,
        teacherId: c.teacherId,
        teacherName: c.teacherName || '',
        date: d,
        month: mesDe(d),
        startTime: c.startTime,
        startsAt: inicio,
        endsAt: new Date(inicio.getTime() + (c.durationMinutes || 50) * 60000),
        maxCapacity: c.maxCapacity,
      });
    }
  }

  const contagem = { aulasCriadas: 0, aulasAtualizadas: 0, aulasRemovidas: 0, reservasCriadas: 0, reservasRemovidas: 0, reservasSemVaga: 0 };
  const grupos = [];

  // 2) Aulas futuras que não deveriam existir (turma desativada/alterada, feriado novo)
  const turmaAtiva = new Set(turmas.filter((c) => c.active).map((c) => c._id));
  for (const s of sessoes) {
    if (ms(s.startsAt) <= t || desejadas.has(s._id)) continue;
    if (s.date > fim && turmaAtiva.has(s.classId)) continue; // além da janela: não é motivo para apagar
    const g = [fb.remover('class_sessions', s._id, { updateTime: s._updateTime })];
    for (const b of reservasDaSessao.get(s._id) || []) {
      g.push(fb.remover('bookings', b._id, { updateTime: b._updateTime }));
      // reposição marcada nesta aula: devolve o crédito
      if (b.type === 'reposicao' && b.status === 'confirmado' && b.creditId) {
        g.push(fb.alterar('makeup_credits', b.creditId, { status: 'disponivel', usedAt: null, usedBookingId: null }));
      }
      contagem.reservasRemovidas++;
    }
    contagem.aulasRemovidas++;
    grupos.push(g);
  }

  // 3) Aulas desejadas: cria/atualiza e acerta reservas regulares
  const matriculaVale = (m, d) => m.startDate <= d && (!m.endDate || m.endDate >= d);
  for (const [id, alvo] of desejadas) {
    const atual = sessaoPorId.get(id);
    const doDia = reservasDaSessao.get(id) || [];
    const temReserva = new Set(doDia.map((b) => b.studentId));
    const naTurma = matriculas.filter((m) => m.classId === alvo.classId && matriculaVale(m, alvo.date));
    const matriculados = new Set(naTurma.map((m) => m.studentId));
    const g = [];
    let ocupadas = atual ? atual.occupied : 0;

    // matrícula encerrada: remove a reserva regular futura ainda confirmada
    for (const b of doDia) {
      if (b.type === 'regular' && b.status === 'confirmado' && !matriculados.has(b.studentId)) {
        g.push(fb.remover('bookings', b._id, { updateTime: b._updateTime }));
        ocupadas--;
        contagem.reservasRemovidas++;
      }
    }

    // mudou professor, horário ou lotação: atualiza a aula e o que as reservas copiam dela
    const mudou = atual && (atual.teacherId !== alvo.teacherId || atual.startTime !== alvo.startTime
      || ms(atual.endsAt) !== alvo.endsAt.getTime() || atual.maxCapacity !== alvo.maxCapacity || atual.className !== alvo.className);
    if (mudou) {
      contagem.aulasAtualizadas++;
      for (const b of doDia) {
        if (g.some((w) => w.delete && w.delete.endsWith(`/bookings/${b._id}`))) continue;
        g.push(fb.alterar('bookings', b._id, { teacherId: alvo.teacherId, startsAt: alvo.startsAt, className: alvo.className }, { updateTime: b._updateTime }));
      }
    }

    const capacidade = alvo.maxCapacity;
    for (const m of naTurma.sort((a, b) => (a.createdAt || '') < (b.createdAt || '') ? -1 : 1)) {
      if (temReserva.has(m.studentId)) continue; // inclusive cancelada: nunca recria
      if (ocupadas >= capacidade) { contagem.reservasSemVaga++; continue; } // sem overbooking
      g.push(fb.escrever('bookings', idReserva(id, m.studentId), {
        sessionId: id, classId: alvo.classId, className: alvo.className, teacherId: alvo.teacherId,
        studentId: m.studentId, studentName: m.studentName || '', date: alvo.date, month: alvo.month,
        startsAt: alvo.startsAt, type: 'regular', status: 'confirmado', enrollmentId: m._id, createdAt: agora,
      }, { exists: false }));
      ocupadas++;
      contagem.reservasCriadas++;
    }

    if (!atual) {
      g.unshift(fb.escrever('class_sessions', id, { ...alvo, occupied: ocupadas, createdAt: agora }, { exists: false }));
      contagem.aulasCriadas++;
    } else if (g.length) {
      g.unshift(fb.alterar('class_sessions', id, { ...alvo, occupied: ocupadas }, { updateTime: atual._updateTime }));
    }
    if (g.length) grupos.push(g);
  }

  // Junta os grupos em lotes de até 400 escritas (cada aula fica inteira num lote)
  const lotes = [];
  let lote = [];
  for (const g of grupos) {
    if (lote.length + g.length > 400 && lote.length) { lotes.push(lote); lote = []; }
    lote.push(...g);
  }
  if (lote.length) lotes.push(lote);
  return { lotes, contagem };
}

// =====================================================================
// Expiração de créditos (rotina diária): disponível vencido vira expirado
// =====================================================================
export async function expirarCreditos(fb, { agora = new Date() } = {}) {
  const hoje = hojeLocal(agora);
  const disp = await fb.runQuery(consulta('makeup_credits', filtro('status', 'EQUAL', 'disponivel')));
  const vencidos = disp.filter((c) => c.expiresOn < hoje);
  let expirados = 0;
  for (let i = 0; i < vencidos.length; i += 400) {
    const writes = vencidos.slice(i, i + 400).map((c) =>
      fb.alterar('makeup_credits', c._id, { status: 'expirado', expiredAt: agora }, { updateTime: c._updateTime }));
    expirados += (await fb.batchWrite(writes)).filter(Boolean).length; // usado no mesmo instante: fica como está
  }
  return expirados;
}

// =====================================================================
// Matrículas (Admin ou professor da turma)
// =====================================================================
export async function vincularAluno(fb, { uid, classId, studentId, startDate, agora = new Date() }) {
  const inicio = startDate || hojeLocal(agora);
  const id = idMatricula(classId, studentId);
  await transacao(fb, async (ler, consultar) => {
    const [c, eu, aluno, atual] = await ler([['classes', classId], ['users', uid], ['users', studentId], ['enrollments', id]]);
    exigir(c, 'Turma não encontrada', 404);
    const p = papeis(eu);
    exigir(p.ativo && (p.admin || (p.professor && c.teacherId === uid)), 'Só o Admin ou o professor da turma vincula alunos');
    const pa = papeis(aluno);
    exigir(pa.ativo && pa.aluno, 'A pessoa precisa ser um aluno ativo', 400);
    exigir(!atual || (atual.endDate && atual.endDate < inicio), 'Aluno já matriculado nesta turma', 409);
    // Lotação da matrícula fixa: lê as matrículas da turma dentro da transação
    const ativas = (await consultar(consulta('enrollments', filtro('classId', 'EQUAL', classId))))
      .filter((m) => m._id !== id && (!m.endDate || m.endDate >= inicio));
    exigir(ativas.length < c.maxCapacity, `Turma sem vaga para matrícula fixa (${ativas.length} de ${c.maxCapacity})`, 409);
    return {
      writes: [fb.escrever('enrollments', id, {
        classId, studentId, studentName: aluno.nome || '', teacherId: c.teacherId,
        startDate: inicio, endDate: null, createdAt: agora, createdBy: uid,
      }, atual ? { updateTime: atual._updateTime } : { exists: false })],
    };
  });
  return sincronizarAgenda(fb, { agora, classId });
}

export async function encerrarMatricula(fb, { uid, classId, studentId, endDate, agora = new Date() }) {
  const fimMat = endDate || hojeLocal(agora);
  const id = idMatricula(classId, studentId);
  await transacao(fb, async (ler) => {
    const [c, eu, m] = await ler([['classes', classId], ['users', uid], ['enrollments', id]]);
    exigir(c && m, 'Matrícula não encontrada', 404);
    const p = papeis(eu);
    exigir(p.ativo && (p.admin || (p.professor && c.teacherId === uid)), 'Só o Admin ou o professor da turma altera matrículas');
    exigir(fimMat >= m.startDate, 'Data de fim antes do início da matrícula', 400);
    return { writes: [fb.alterar('enrollments', id, { endDate: fimMat, endedBy: uid })] };
  });
  return sincronizarAgenda(fb, { agora, classId });
}

// =====================================================================
// Turmas e feriados (Admin)
// =====================================================================
const CAMPOS_TURMA = ['name', 'teacherId', 'dayOfWeek', 'startTime', 'durationMinutes', 'maxCapacity', 'active', 'validFrom', 'validUntil'];

export async function salvarTurma(fb, { uid, classId, dados, agora = new Date() }) {
  const id = classId || crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  await transacao(fb, async (ler) => {
    const [eu, atual, prof] = await ler([['users', uid], ['classes', id], ['users', dados.teacherId || '_']]);
    exigir(papeis(eu).ativo && papeis(eu).admin, 'Somente o Admin cadastra turmas');
    exigir(!classId || atual, 'Turma não encontrada', 404);
    const t = { ...(atual || {}), ...Object.fromEntries(Object.entries(dados).filter(([k]) => CAMPOS_TURMA.includes(k))) };
    exigir(typeof t.name === 'string' && t.name.trim() && t.name.length <= 80, 'Nome da turma inválido', 400);
    exigir(Number.isInteger(t.dayOfWeek) && t.dayOfWeek >= 0 && t.dayOfWeek <= 6, 'dayOfWeek deve ser 0 (domingo) a 6', 400);
    exigir(/^([01]\d|2[0-3]):[0-5]\d$/.test(t.startTime || ''), 'startTime deve ser HH:MM', 400);
    exigir(Number.isInteger(t.maxCapacity) && t.maxCapacity >= 1 && t.maxCapacity <= 50, 'maxCapacity de 1 a 50', 400);
    t.durationMinutes = t.durationMinutes ?? 50;
    exigir(Number.isInteger(t.durationMinutes) && t.durationMinutes >= 15 && t.durationMinutes <= 240, 'durationMinutes de 15 a 240', 400);
    t.active = t.active !== false;
    t.validFrom = t.validFrom || hojeLocal(agora);
    t.validUntil = t.validUntil || null;
    exigir(!t.validUntil || t.validUntil >= t.validFrom, 'validUntil antes de validFrom', 400);
    if (!atual || dados.teacherId !== undefined) {
      const pp = papeis(prof);
      exigir(pp.ativo && pp.professor, 'teacherId precisa ser um professor ativo', 400);
    }
    const doc = Object.fromEntries(CAMPOS_TURMA.map((k) => [k, t[k] ?? null]));
    doc.teacherName = dados.teacherId ? (prof?.nome || '') : (atual?.teacherName || '');
    doc.updatedAt = agora;
    if (!atual) doc.createdAt = agora;
    return { writes: [atual ? fb.alterar('classes', id, doc, { updateTime: atual._updateTime }) : fb.escrever('classes', id, doc, { exists: false })] };
  });
  const agenda = await sincronizarAgenda(fb, { agora, classId: id });
  return { classId: id, agenda };
}

export function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

// Feriados nacionais (Lei 662/1949, Lei 6.802/1980, Lei 14.759/2023) + Sexta-feira Santa.
// Carnaval e Corpus Christi são pontos facultativos: só com pontosFacultativos = true.
export function feriadosNacionais(ano, pontosFacultativos = false) {
  const p = pascoa(ano);
  const f = (md, description) => ({ date: `${ano}-${md}`, description });
  const lista = [
    f('01-01', 'Confraternização Universal'),
    { date: somaDias(p, -2), description: 'Sexta-feira Santa' },
    f('04-21', 'Tiradentes'),
    f('05-01', 'Dia do Trabalho'),
    f('09-07', 'Independência do Brasil'),
    f('10-12', 'Nossa Senhora Aparecida'),
    f('11-02', 'Finados'),
    f('11-15', 'Proclamação da República'),
    f('11-20', 'Dia Nacional de Zumbi e da Consciência Negra'),
    f('12-25', 'Natal'),
  ];
  if (pontosFacultativos) {
    lista.push({ date: somaDias(p, -48), description: 'Carnaval (ponto facultativo)' },
      { date: somaDias(p, -47), description: 'Carnaval (ponto facultativo)' },
      { date: somaDias(p, 60), description: 'Corpus Christi (ponto facultativo)' });
  }
  return lista.map((h) => ({ ...h, type: 'nacional' }));
}

// Grava os feriados nacionais do ano que ainda não existem (não sobrescreve nem recria os apagados
// de propósito: o ano fica anotado em sistema/agenda.feriadosNacionais).
export async function semearFeriados(fb, { ano, pontosFacultativos = false, forcar = false, agora = new Date() }) {
  const [sis] = (await fb.batchGet([['sistema', 'agenda']])).docs;
  const anos = sis?.feriadosNacionais || [];
  if (anos.includes(ano) && !forcar) return 0;
  const ok = await fb.batchWrite(feriadosNacionais(ano, pontosFacultativos).map((h) =>
    fb.escrever('holidays', h.date, { ...h, createdAt: agora }, { exists: false })));
  const marca = { feriadosNacionais: [...new Set([...anos, ano])].sort() };
  await fb.commit([sis ? fb.alterar('sistema', 'agenda', marca) : fb.escrever('sistema', 'agenda', marca, { exists: false })]);
  return ok.filter(Boolean).length;
}

export async function salvarFeriado(fb, { uid, acao, date, description, type, ano, pontosFacultativos, agora = new Date() }) {
  const [eu] = (await fb.batchGet([['users', uid]])).docs;
  exigir(papeis(eu).ativo && papeis(eu).admin, 'Somente o Admin cadastra feriados');
  if (acao === 'nacionais') {
    exigir(Number.isInteger(ano) && ano >= 2020 && ano <= 2100, 'Ano inválido', 400);
    const criados = await semearFeriados(fb, { ano, pontosFacultativos, forcar: true, agora });
    return { criados, agenda: await sincronizarAgenda(fb, { agora }) };
  }
  exigir(/^\d{4}-\d{2}-\d{2}$/.test(date || ''), 'date deve ser YYYY-MM-DD', 400);
  if (acao === 'remover') {
    await fb.commit([fb.remover('holidays', date)]);
  } else {
    exigir(typeof description === 'string' && description.trim() && description.length <= 120, 'Descrição inválida', 400);
    exigir(['nacional', 'local'].includes(type), "type deve ser 'nacional' ou 'local'", 400);
    await fb.commit([fb.escrever('holidays', date, { date, description, type, createdAt: agora })]);
  }
  return { agenda: await sincronizarAgenda(fb, { agora }) };
}

// =====================================================================
// Rotina diária (cron 00:15 de Brasília)
// =====================================================================
export async function rotinaDiaria(fb, { agora = new Date() } = {}) {
  const ano = Number(hojeLocal(agora).slice(0, 4));
  const feriados = (await semearFeriados(fb, { ano, agora })) + (await semearFeriados(fb, { ano: ano + 1, agora }));
  const expirados = await expirarCreditos(fb, { agora });
  const agenda = await sincronizarAgenda(fb, { agora });
  return { feriados, expirados, agenda };
}
