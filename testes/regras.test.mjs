// firestore.rules no emulador: leitura por papel nas coleções da agenda e
// compatibilidade com o app atual (role 'aluno' | 'professor' | 'admin').
import { test, before, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, deleteField, collection, query, where } from 'firebase/firestore';

let env;
const db = (uid) => env.authenticatedContext(uid).firestore();

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-espaco-due-regras',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host, port: Number(port) },
  });
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    const docs = {
      'users/ana': { nome: 'Ana', role: 'admin', isTeacher: true },
      'users/chefe': { nome: 'Chefe', isAdmin: true },             // Admin só por flag
      'users/bia': { nome: 'Bia', isTeacher: true },
      'users/leo': { nome: 'Léo', role: 'professor' },             // professor no modelo antigo
      'users/s1': { nome: 'Aluno 1', role: 'aluno' },
      'users/s2': { nome: 'Aluno 2', isStudent: true },
      'classes/cA': { name: 'Sexta', teacherId: 'ana' },
      'classes/cB': { name: 'Sábado', teacherId: 'bia' },
      'enrollments/cA_s1': { classId: 'cA', studentId: 's1', teacherId: 'ana' },
      'enrollments/cB_s2': { classId: 'cB', studentId: 's2', teacherId: 'bia' },
      'class_sessions/cA_2026-12-04': { classId: 'cA', teacherId: 'ana', occupied: 1, maxCapacity: 2 },
      'class_sessions/cB_2026-12-05': { classId: 'cB', teacherId: 'bia', occupied: 1, maxCapacity: 2 },
      'bookings/cA_2026-12-04_s1': { sessionId: 'cA_2026-12-04', studentId: 's1', teacherId: 'ana', status: 'confirmado' },
      'bookings/cB_2026-12-05_s2': { sessionId: 'cB_2026-12-05', studentId: 's2', teacherId: 'bia', status: 'confirmado' },
      'makeup_credits/s1_2026-12_1': { studentId: 's1', month: '2026-12', status: 'disponivel' },
      'makeup_credits/s2_2026-12_1': { studentId: 's2', month: '2026-12', status: 'disponivel' },
      'holidays/2026-12-25': { date: '2026-12-25', description: 'Natal', type: 'nacional' },
    };
    for (const [p, v] of Object.entries(docs)) await setDoc(doc(d, p), v);
  });
});
after(() => env.cleanup());

test('aluno: só as próprias reservas e créditos; lê a vitrine; não escreve', async () => {
  const s1 = db('s1');
  await assertSucceeds(getDoc(doc(s1, 'bookings/cA_2026-12-04_s1')));
  await assertFails(getDoc(doc(s1, 'bookings/cB_2026-12-05_s2')));
  await assertSucceeds(getDocs(query(collection(s1, 'bookings'), where('studentId', '==', 's1'))));
  await assertFails(getDocs(collection(s1, 'bookings')));
  await assertSucceeds(getDocs(query(collection(s1, 'makeup_credits'), where('studentId', '==', 's1'))));
  await assertFails(getDoc(doc(s1, 'makeup_credits/s2_2026-12_1')));
  await assertSucceeds(getDocs(collection(s1, 'class_sessions')));           // vitrine (sem dados de alunos)
  await assertSucceeds(getDoc(doc(s1, 'classes/cA')));                       // matriculado
  await assertFails(getDoc(doc(s1, 'classes/cB')));
  await assertFails(getDocs(collection(s1, 'classes')));
  await assertSucceeds(getDocs(collection(s1, 'holidays')));
  await assertFails(setDoc(doc(s1, 'bookings/cB_2026-12-05_s1'), { studentId: 's1', status: 'confirmado' }));
  await assertFails(updateDoc(doc(s1, 'bookings/cA_2026-12-04_s1'), { status: 'cancelado_no_prazo' }));
  await assertFails(updateDoc(doc(s1, 'class_sessions/cB_2026-12-05'), { occupied: 0 }));
  await assertFails(setDoc(doc(s1, 'makeup_credits/s1_2026-12_2'), { studentId: 's1', status: 'disponivel' }));
  await assertFails(getDocs(collection(s1, 'users')));
});

test('professor: só as próprias turmas/aulas/reservas; lê a lista global de alunos', async () => {
  for (const [uid, turma, aula, reserva, outra] of [
    ['bia', 'classes/cB', 'class_sessions/cB_2026-12-05', 'bookings/cB_2026-12-05_s2', 'class_sessions/cA_2026-12-04'],
    ['ana', 'classes/cA', 'class_sessions/cA_2026-12-04', 'bookings/cA_2026-12-04_s1', null],
  ]) {
    const d = db(uid);
    await assertSucceeds(getDoc(doc(d, turma)));
    await assertSucceeds(getDoc(doc(d, aula)));
    await assertSucceeds(getDoc(doc(d, reserva)));
    if (outra) await assertFails(getDoc(doc(d, outra)));
  }
  const bia = db('bia');
  await assertSucceeds(getDocs(query(collection(bia, 'classes'), where('teacherId', '==', 'bia'))));
  await assertFails(getDocs(collection(bia, 'classes')));
  await assertSucceeds(getDocs(query(collection(bia, 'class_sessions'), where('teacherId', '==', 'bia'))));
  await assertSucceeds(getDocs(query(collection(bia, 'bookings'), where('teacherId', '==', 'bia'))));
  await assertFails(getDoc(doc(bia, 'bookings/cA_2026-12-04_s1')));
  await assertSucceeds(getDocs(query(collection(bia, 'enrollments'), where('teacherId', '==', 'bia'))));
  await assertFails(getDoc(doc(bia, 'enrollments/cA_s1')));
  await assertFails(getDoc(doc(bia, 'makeup_credits/s2_2026-12_1')));
  await assertSucceeds(getDocs(collection(bia, 'users')));                   // lista global de alunos
  await assertSucceeds(getDocs(collection(db('leo'), 'users')));             // role antigo continua valendo
  await assertFails(setDoc(doc(bia, 'enrollments/cB_s1'), { classId: 'cB', studentId: 's1', teacherId: 'bia' }));
});

test('admin (por flag ou role): lê tudo; escrita da agenda só pela API', async () => {
  for (const uid of ['ana', 'chefe']) {
    const d = db(uid);
    for (const c of ['classes', 'enrollments', 'class_sessions', 'bookings', 'makeup_credits', 'users']) {
      await assertSucceeds(getDocs(collection(d, c)));
    }
    await assertFails(setDoc(doc(d, 'holidays/2026-12-24'), { date: '2026-12-24', description: 'Véspera', type: 'local' }));
  }
  await assertSucceeds(updateDoc(doc(db('chefe'), 'users/bia'), { isAdmin: true }));  // Admin muda papéis
});

test('cadastro e perfil: aluno nasce aluno e não se promove', async () => {
  const novo = db('novo');
  await assertFails(setDoc(doc(novo, 'users/novo'), { nome: 'N', role: 'aluno', isStudent: true, isAdmin: true }));
  await assertFails(setDoc(doc(novo, 'users/novo'), { nome: 'N', role: 'aluno', isStudent: false }));
  await assertSucceeds(setDoc(doc(novo, 'users/novo'), { nome: 'N', role: 'aluno', isStudent: true }));
  await assertSucceeds(setDoc(doc(db('outro'), 'users/outro'), { nome: 'O', role: 'aluno' })); // app atual
  await assertFails(updateDoc(doc(db('s1'), 'users/s1'), { isAdmin: true }));
  await assertFails(updateDoc(doc(db('s1'), 'users/s1'), { isTeacher: true }));
  await assertSucceeds(updateDoc(doc(db('s1'), 'users/s1'), { nome: 'Aluno Um' }));
});

test('turmas antigas aposentadas: ninguém se inscreve; só o Admin lê e apaga', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'turmas/t1'), { nome: 'Antiga', capacidade: 5, inscritos: 0, status: 'aberta' });
    await setDoc(doc(ctx.firestore(), 'inscricoes/t1_s2'), { turmaId: 't1', uid: 's2' });
  });
  await assertFails(getDoc(doc(db('s1'), 'turmas/t1')));
  await assertFails(updateDoc(doc(db('s1'), 'turmas/t1'), { inscritos: 1 }));
  await assertFails(setDoc(doc(db('s1'), 'inscricoes/t1_s1'), { turmaId: 't1', uid: 's1' }));
  await assertFails(getDoc(doc(db('s2'), 'inscricoes/t1_s2')));
  await assertFails(getDoc(doc(db('leo'), 'turmas/t1')));   // professor (role antigo)
  await assertSucceeds(getDoc(doc(db('chefe'), 'turmas/t1')));
  await assertFails(updateDoc(doc(db('chefe'), 'turmas/t1'), { status: 'fechada' }));
  await assertSucceeds(deleteDoc(doc(db('chefe'), 'inscricoes/t1_s2')));
});

test('Pessoas: Admin liga e desliga papéis (flags) e inativa contas', async () => {
  await assertSucceeds(updateDoc(doc(db('chefe'), 'users/leo'), { isAdmin: false, isTeacher: true, isStudent: true, role: deleteField() }));
  await assertSucceeds(updateDoc(doc(db('chefe'), 'users/s2'), { active: false }));
  await assertFails(updateDoc(doc(db('s1'), 'users/s1'), { active: false }));
  await assertFails(updateDoc(doc(db('leo'), 'users/s1'), { isStudent: false })); // professor não muda papéis
});
