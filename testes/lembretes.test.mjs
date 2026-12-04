// Lembretes de aula (worker/src/lembretes.js) usando a agenda nova, no emulador do Firestore.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { Firebase, Orcamento } from '../worker/src/firebase.js';
import { lembretesDeAula } from '../worker/src/lembretes.js';

const PROJETO = 'demo-espaco-due-lembretes';
const HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const fb = new Firebase({ FIREBASE_PROJECT_ID: PROJETO, FIRESTORE_EMULATOR_HOST: HOST }, new Orcamento(1e9));
const gravar = (col, id, dados) => fb.commit([fb.escrever(col, id, dados)]);
const AGORA = new Date('2026-12-04T09:20:00-03:00');
const enviados = [];
fb.enviar = async (token, msg, rel) => { enviados.push({ token, ...msg }); rel.envios++; };

before(async () => {
  await fetch(`http://${HOST}/emulator/v1/projects/${PROJETO}/databases/(default)/documents`, { method: 'DELETE' });
  const sessao = (id, hora) => ({ classId: id.split('_')[0], className: `Turma ${hora}`, teacherId: 'prof', startTime: hora,
    date: '2026-12-04', startsAt: new Date(`2026-12-04T${hora}:00-03:00`), occupied: 1, maxCapacity: 3 });
  await gravar('class_sessions', 'c10_2026-12-04', sessao('c10_2026-12-04', '10:00')); // em 40 min
  await gravar('class_sessions', 'c12_2026-12-04', sessao('c12_2026-12-04', '12:00')); // em 2h40: ainda não
  await gravar('bookings', 'c10_2026-12-04_a1', { sessionId: 'c10_2026-12-04', studentId: 'a1', status: 'confirmado' });
  await gravar('bookings', 'c10_2026-12-04_a2', { sessionId: 'c10_2026-12-04', studentId: 'a2', status: 'cancelado_no_prazo' });
  await gravar('bookings', 'c12_2026-12-04_a1', { sessionId: 'c12_2026-12-04', studentId: 'a1', status: 'confirmado' });
  for (const [tk, uid] of [['tkA1', 'a1'], ['tkA2', 'a2'], ['tkP', 'prof']]) await gravar('tokens', tk, { uid });
});

test('lembra só as aulas da próxima hora, alunos confirmados e o professor, uma vez', async () => {
  const rel = { lembretes: 0, envios: 0, erros: [] };
  await lembretesDeAula({ REMINDER_MINUTES: '60' }, fb, rel, AGORA);
  assert.equal(rel.lembretes, 1);
  assert.deepEqual(enviados.map((e) => e.token).sort(), ['tkA1', 'tkP']);
  const aluno = enviados.find((e) => e.token === 'tkA1');
  assert.match(aluno.body, /Turma 10:00 começa às 10:00 \(em 40 min\)/);
  assert.equal(aluno.link, '/#/aulas');
  assert.equal(enviados.find((e) => e.token === 'tkP').link, '/#/aula/c10_2026-12-04');
  await lembretesDeAula({ REMINDER_MINUTES: '60' }, fb, rel, new Date(AGORA.getTime() + 5 * 60000));
  assert.equal(rel.lembretes, 1, 'não repete');
});
