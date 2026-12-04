// Regras de negócio da agenda (worker/src/agenda.js) contra o emulador do Firestore.
// O relógio é fixo (quinta, 03/12/2026 12:00 em Brasília) para os cenários serem reproduzíveis.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { Firebase, Orcamento } from '../worker/src/firebase.js';
import * as ag from '../worker/src/agenda.js';

const PROJETO = 'demo-espaco-due';
const HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const fb = new Firebase({ FIREBASE_PROJECT_ID: PROJETO, FIRESTORE_EMULATOR_HOST: HOST }, new Orcamento(1e9));
const em = (iso) => new Date(iso);
const AGORA = em('2026-12-03T12:00:00-03:00');

const ler = async (col, id) => (await fb.batchGet([[col, id]])).docs[0];
const gravar = (col, id, dados) => fb.commit([fb.escrever(col, id, dados)]);
const todos = (col) => fb.runQuery({ from: [{ collectionId: col }] });
const rejeita = (p, trecho) => assert.rejects(p, (e) => { assert.match(e.message, new RegExp(trecho)); return true; });

const T = {}; // ids das turmas
const sessao = (turma, data) => ag.idSessao(T[turma], data);
const reserva = (turma, data, aluno) => ag.idReserva(sessao(turma, data), aluno);

before(async () => {
  await fetch(`http://${HOST}/emulator/v1/projects/${PROJETO}/databases/(default)/documents`, { method: 'DELETE' });
  await gravar('users', 'ana', { nome: 'Ana', role: 'admin', isTeacher: true });     // Admin + Professora
  await gravar('users', 'bia', { nome: 'Bia', isTeacher: true });
  for (const s of ['s1', 's2', 's3']) await gravar('users', s, { nome: `Aluno ${s}`, role: 'aluno' }); // modelo antigo
  await gravar('users', 's4', { nome: 'Aluno s4', isStudent: true });               // modelo novo
});

test('feriados nacionais (Páscoa e 20/11)', async () => {
  assert.equal(ag.pascoa(2026), '2026-04-05');
  assert.equal(ag.pascoa(2027), '2027-03-28');
  const f = ag.feriadosNacionais(2026).map((h) => h.date);
  assert.ok(f.includes('2026-04-03') && f.includes('2026-11-20') && f.length === 10);
  await ag.semearFeriados(fb, { ano: 2026, agora: AGORA });
  await ag.semearFeriados(fb, { ano: 2027, agora: AGORA });
  assert.equal((await todos('holidays')).length, 20);
  // feriado apagado de propósito não volta na rotina diária
  await fb.commit([fb.remover('holidays', '2027-11-02')]);
  assert.equal(await ag.semearFeriados(fb, { ano: 2027, agora: AGORA }), 0);
  assert.equal(await ler('holidays', '2027-11-02'), null);
});

test('turma nova gera 60 dias de aulas, pulando feriados', async () => {
  await rejeita(ag.salvarTurma(fb, { uid: 'bia', dados: { name: 'X', teacherId: 'bia', dayOfWeek: 5, startTime: '10:00', maxCapacity: 2 }, agora: AGORA }), 'Somente o Admin');
  await rejeita(ag.salvarTurma(fb, { uid: 'ana', dados: { name: 'X', teacherId: 's1', dayOfWeek: 5, startTime: '10:00', maxCapacity: 2 }, agora: AGORA }), 'professor ativo');
  T.sexta = (await ag.salvarTurma(fb, { uid: 'ana', dados: { name: 'Sexta 10h', teacherId: 'ana', dayOfWeek: 5, startTime: '10:00', maxCapacity: 2 }, agora: AGORA })).classId;
  T.sab9 = (await ag.salvarTurma(fb, { uid: 'ana', dados: { name: 'Sábado 9h', teacherId: 'bia', dayOfWeek: 6, startTime: '09:00', maxCapacity: 1 }, agora: AGORA })).classId;
  T.sab11 = (await ag.salvarTurma(fb, { uid: 'ana', dados: { name: 'Sábado 11h', teacherId: 'bia', dayOfWeek: 6, startTime: '11:00', maxCapacity: 3 }, agora: AGORA })).classId;

  const sextas = (await todos('class_sessions')).filter((s) => s.classId === T.sexta).map((s) => s.date).sort();
  // 04/12 a 01/02, sem 25/12 e 01/01 (feriados em sextas)
  assert.deepEqual(sextas, ['2026-12-04', '2026-12-11', '2026-12-18', '2027-01-08', '2027-01-15', '2027-01-22', '2027-01-29']);
  const s = await ler('class_sessions', sessao('sexta', '2026-12-04'));
  assert.equal(s.startsAt, '2026-12-04T13:00:00Z');
  assert.equal(s.occupied, 0);
  const r = await ag.sincronizarAgenda(fb, { agora: AGORA });
  assert.equal(r.aulasCriadas + r.reservasCriadas + r.aulasRemovidas, 0, 'idempotente');
});

test('matrícula fixa cria reservas regulares e respeita a lotação', async () => {
  await ag.vincularAluno(fb, { uid: 'ana', classId: T.sexta, studentId: 's1', agora: AGORA });
  await ag.vincularAluno(fb, { uid: 'ana', classId: T.sexta, studentId: 's2', agora: AGORA });
  await rejeita(ag.vincularAluno(fb, { uid: 'ana', classId: T.sexta, studentId: 's3', agora: AGORA }), 'sem vaga');
  await rejeita(ag.vincularAluno(fb, { uid: 'bia', classId: T.sexta, studentId: 's3', agora: AGORA }), 'professor da turma');
  await rejeita(ag.vincularAluno(fb, { uid: 'ana', classId: T.sexta, studentId: 'bia', agora: AGORA }), 'aluno ativo');
  await ag.vincularAluno(fb, { uid: 'bia', classId: T.sab9, studentId: 's4', agora: AGORA });

  const regulares = (await todos('bookings')).filter((b) => b.classId === T.sexta);
  assert.equal(regulares.length, 14);
  assert.ok(regulares.every((b) => b.type === 'regular' && b.status === 'confirmado' && b.teacherId === 'ana'));
  assert.equal((await ler('class_sessions', sessao('sexta', '2026-12-04'))).occupied, 2);
});

test('cancelamento no prazo: até 2 créditos no mês da aula', async () => {
  const r1 = await ag.cancelarAula(fb, { uid: 's1', bookingId: reserva('sexta', '2026-12-04', 's1'), agora: AGORA });
  const r2 = await ag.cancelarAula(fb, { uid: 's1', bookingId: reserva('sexta', '2026-12-11', 's1'), agora: AGORA });
  const r3 = await ag.cancelarAula(fb, { uid: 's1', bookingId: reserva('sexta', '2026-12-18', 's1'), agora: AGORA });
  assert.deepEqual([r1.creditoGerado, r2.creditoGerado, r3.creditoGerado], [true, true, false]);
  assert.equal(r3.status, 'cancelado_no_prazo');
  const c = await ler('makeup_credits', 's1_2026-12_1');
  assert.equal(c.status, 'disponivel');
  assert.equal(c.expiresOn, '2026-12-31');
  assert.equal((await ler('class_sessions', sessao('sexta', '2026-12-04'))).occupied, 1, 'vaga liberada');
  await rejeita(ag.cancelarAula(fb, { uid: 's1', bookingId: r1.bookingId, agora: AGORA }), 'confirmadas');
  await rejeita(ag.cancelarAula(fb, { uid: 's2', bookingId: reserva('sexta', '2027-01-08', 's1'), agora: AGORA }), 'Sem permissão');
  // o gerador nunca recria a reserva cancelada
  await ag.sincronizarAgenda(fb, { agora: AGORA });
  assert.equal((await ler('bookings', r1.bookingId)).status, 'cancelado_no_prazo');
});

test('reposição: crédito do mês, vaga livre, mês corrente; cancelar não estorna', async () => {
  await rejeita(ag.agendarReposicao(fb, { uid: 's3', sessionId: sessao('sab11', '2026-12-05'), agora: AGORA }), 'não tem crédito');
  await rejeita(ag.agendarReposicao(fb, { uid: 's1', sessionId: sessao('sab9', '2026-12-05'), agora: AGORA }), 'Aula lotada');
  await rejeita(ag.agendarReposicao(fb, { uid: 's1', sessionId: sessao('sab11', '2027-01-09'), agora: AGORA }), 'mês corrente');
  await rejeita(ag.agendarReposicao(fb, { uid: 'bia', sessionId: sessao('sab11', '2026-12-05'), agora: AGORA }), 'Somente alunos');
  await rejeita(ag.agendarReposicao(fb, { uid: 's1', sessionId: sessao('sexta', '2026-12-04'), agora: AGORA }), 'cancelou esta aula');

  const { bookingId, creditId } = await ag.agendarReposicao(fb, { uid: 's1', sessionId: sessao('sab11', '2026-12-05'), agora: AGORA });
  assert.equal((await ler('bookings', bookingId)).type, 'reposicao');
  assert.equal((await ler('makeup_credits', creditId)).status, 'utilizado');
  assert.equal((await ler('class_sessions', sessao('sab11', '2026-12-05'))).occupied, 1);
  await rejeita(ag.agendarReposicao(fb, { uid: 's1', sessionId: sessao('sab11', '2026-12-05'), agora: AGORA }), 'já tem reserva');

  const c = await ag.cancelarAula(fb, { uid: 's1', bookingId, agora: AGORA });
  assert.equal(c.status, 'cancelado_no_prazo');
  assert.equal(c.creditoGerado, false);
  assert.equal((await ler('makeup_credits', creditId)).status, 'utilizado', 'crédito não volta');
  assert.equal((await ler('class_sessions', sessao('sab11', '2026-12-05'))).occupied, 0, 'vaga liberada');
});

test('regra das 3 horas', async () => {
  const id = reserva('sexta', '2026-12-04', 's2');
  const duasHorasAntes = em('2026-12-04T08:00:00-03:00');
  await rejeita(ag.cancelarAula(fb, { uid: 's2', bookingId: id, agora: duasHorasAntes }), '3 horas antes');
  const r = await ag.cancelarAula(fb, { uid: 'ana', bookingId: id, agora: duasHorasAntes }); // professora da aula
  assert.equal(r.status, 'cancelado_fora_prazo');
  assert.equal(r.creditoGerado, false);
  assert.equal(await ler('makeup_credits', 's2_2026-12_1'), null);
  // exatamente 3h antes ainda pode
  const r2 = await ag.cancelarAula(fb, { uid: 's2', bookingId: reserva('sexta', '2026-12-11', 's2'), agora: em('2026-12-11T07:00:00-03:00') });
  assert.equal(r2.status, 'cancelado_no_prazo');
  await rejeita(ag.cancelarAula(fb, { uid: 'ana', bookingId: reserva('sexta', '2026-12-18', 's2'), agora: em('2026-12-18T10:05:00-03:00') }), 'já começou');
});

test('chamada: professor da aula ou Admin, no dia ou depois; falta não gera crédito', async () => {
  const sid = sessao('sab9', '2026-12-05');
  const bid = reserva('sab9', '2026-12-05', 's4');
  await rejeita(ag.registrarChamada(fb, { uid: 'bia', sessionId: sid, chamada: { [bid]: 'presente' }, agora: AGORA }), 'no dia da aula');
  const sabado = em('2026-12-05T10:00:00-03:00');
  await rejeita(ag.registrarChamada(fb, { uid: 's1', sessionId: sid, chamada: { [bid]: 'presente' }, agora: sabado }), 'professor responsável');
  await rejeita(ag.registrarChamada(fb, { uid: 'bia', sessionId: sid, chamada: { [bid]: 'cancelado_no_prazo' }, agora: sabado }), 'inválido');
  await ag.registrarChamada(fb, { uid: 'bia', sessionId: sid, chamada: { [bid]: 'falta_injustificada' }, agora: sabado });
  assert.equal((await ler('bookings', bid)).status, 'falta_injustificada');
  assert.equal((await ler('class_sessions', sid)).occupied, 0);
  await ag.registrarChamada(fb, { uid: 'ana', sessionId: sid, chamada: { [bid]: 'presente' }, agora: em('2026-12-07T10:00:00-03:00') }); // Admin, dias depois
  assert.equal((await ler('bookings', bid)).status, 'presente');
  assert.equal((await ler('class_sessions', sid)).occupied, 1);
  assert.equal(await ler('makeup_credits', 's4_2026-12_1'), null);
  // cancelada não entra
  await rejeita(ag.registrarChamada(fb, { uid: 'ana', sessionId: sessao('sexta', '2026-12-04'),
    chamada: { [reserva('sexta', '2026-12-04', 's1')]: 'presente' }, agora: sabado }), 'cancelada');
});

test('expiração na virada do mês', async () => {
  await gravar('makeup_credits', 's3_2026-11_1', { studentId: 's3', month: '2026-11', status: 'disponivel', expiresOn: '2026-11-30' });
  assert.equal(await ag.expirarCreditos(fb, { agora: AGORA }), 1);
  assert.equal((await ler('makeup_credits', 's3_2026-11_1')).status, 'expirado');
  assert.equal((await ler('makeup_credits', 's1_2026-12_2')).status, 'disponivel');
});

test('matrícula alterada: só as reservas futuras mudam', async () => {
  const dia10 = em('2026-12-10T12:00:00-03:00');
  await ag.encerrarMatricula(fb, { uid: 'ana', classId: T.sexta, studentId: 's2', endDate: '2026-12-10', agora: dia10 });
  const s2 = (await todos('bookings')).filter((b) => b.studentId === 's2' && b.classId === T.sexta);
  assert.deepEqual(s2.map((b) => b.date).sort(), ['2026-12-04', '2026-12-11'], 'passadas/canceladas ficam; futuras confirmadas saem');
  assert.equal((await ler('class_sessions', sessao('sexta', '2027-01-08'))).occupied, 1);

  await ag.vincularAluno(fb, { uid: 'ana', classId: T.sexta, studentId: 's3', startDate: '2026-12-12', agora: dia10 });
  const s3 = (await todos('bookings')).filter((b) => b.studentId === 's3' && b.classId === T.sexta).map((b) => b.date).sort();
  assert.equal(s3[0], '2026-12-18');
  assert.equal((await ler('class_sessions', sessao('sexta', '2027-01-08'))).occupied, 2);
});

test('feriado novo remove aulas e devolve crédito de reposição; removido, recria', async () => {
  const { creditId } = await ag.agendarReposicao(fb, { uid: 's1', sessionId: sessao('sab11', '2026-12-12'), agora: AGORA });
  await rejeita(ag.salvarFeriado(fb, { uid: 'bia', acao: 'adicionar', date: '2026-12-12', description: 'x', type: 'local', agora: AGORA }), 'Somente o Admin');
  const r = await ag.salvarFeriado(fb, { uid: 'ana', acao: 'adicionar', date: '2026-12-12', description: 'Aniversário da cidade', type: 'local', agora: AGORA });
  assert.equal(r.agenda.aulasRemovidas, 2);
  assert.equal(await ler('class_sessions', sessao('sab11', '2026-12-12')), null);
  assert.equal((await ler('makeup_credits', creditId)).status, 'disponivel');
  await ag.salvarFeriado(fb, { uid: 'ana', acao: 'remover', date: '2026-12-12', agora: AGORA });
  assert.equal((await ler('class_sessions', sessao('sab9', '2026-12-12'))).occupied, 1, 'recriada com a regular do s4');
});

test('troca de professor e desativação da turma valem só para o futuro', async () => {
  const depois = em('2026-12-06T12:00:00-03:00');
  await ag.salvarTurma(fb, { uid: 'ana', classId: T.sab9, dados: { teacherId: 'ana' }, agora: depois });
  assert.equal((await ler('class_sessions', sessao('sab9', '2026-12-05'))).teacherId, 'bia', 'aula passada mantém');
  assert.equal((await ler('class_sessions', sessao('sab9', '2026-12-12'))).teacherId, 'ana');
  assert.equal((await ler('bookings', reserva('sab9', '2026-12-12', 's4'))).teacherId, 'ana');

  const { bookingId, creditId } = await ag.agendarReposicao(fb, { uid: 's1', sessionId: sessao('sab11', '2026-12-19'), agora: depois });
  await ag.salvarTurma(fb, { uid: 'ana', classId: T.sab11, dados: { active: false }, agora: depois });
  assert.equal((await todos('class_sessions')).filter((s) => s.classId === T.sab11 && s.date > '2026-12-06').length, 0);
  assert.equal(await ler('bookings', bookingId), null);
  assert.equal((await ler('makeup_credits', creditId)).status, 'disponivel', 'crédito devolvido');
  assert.ok(await ler('class_sessions', sessao('sab11', '2026-12-05')), 'histórico fica');
});

test('concorrência: duas reposições na última vaga, só uma entra', async () => {
  for (let rodada = 0; rodada < 5; rodada++) {
    const { classId } = await ag.salvarTurma(fb, { uid: 'ana', dados: { name: `Domingo ${rodada}`, teacherId: 'bia', dayOfWeek: 0, startTime: `0${rodada + 1}:00`, maxCapacity: 1 }, agora: AGORA });
    const sid = ag.idSessao(classId, '2026-12-06');
    for (const aluno of ['s3', 's4']) {
      await gravar('makeup_credits', `${aluno}_2026-12_1`, { studentId: aluno, month: '2026-12', status: 'disponivel', expiresOn: '2026-12-31' });
    }
    const res = await Promise.allSettled(['s3', 's4'].map((uid) => ag.agendarReposicao(fb, { uid, sessionId: sid, agora: AGORA })));
    const ok = res.filter((r) => r.status === 'fulfilled');
    const falhas = res.filter((r) => r.status === 'rejected');
    assert.equal(ok.length, 1, `rodada ${rodada}: ${JSON.stringify(res.map((r) => r.reason?.message || 'ok'))}`);
    assert.match(falhas[0].reason.message, /Aula lotada/);
    assert.equal((await ler('class_sessions', sid)).occupied, 1);
    const reservas = (await todos('bookings')).filter((b) => b.sessionId === sid && b.status === 'confirmado');
    assert.equal(reservas.length, 1);
    const perdedor = reservas[0].studentId === 's3' ? 's4' : 's3';
    assert.equal((await ler('makeup_credits', `${perdedor}_2026-12_1`)).status, 'disponivel', 'quem perdeu mantém o crédito');
  }
});
