// Lembretes de aula (cron a cada 5 minutos).
import { paraValor } from './firebase.js';

// Usa a agenda nova: aulas datadas (class_sessions) que começam nos próximos REMINDER_MINUTES
// e as reservas confirmadas de cada uma (bookings). Um lembrete por aula, registrado em lembretes.
export async function lembretesDeAula(env, fb, rel, agora = new Date()) {
  const antecedencia = Number(env.REMINDER_MINUTES || 60);
  const ate = new Date(agora.getTime() + antecedencia * 60000);
  const campo = (op, v) => ({ fieldFilter: { field: { fieldPath: 'startsAt' }, op, value: paraValor(v) } });
  const aulas = await fb.runQuery({
    from: [{ collectionId: 'class_sessions' }],
    where: { compositeFilter: { op: 'AND', filters: [campo('GREATER_THAN', agora), campo('LESS_THAN_OR_EQUAL', ate)] } },
  });
  rel.aulasNaJanela = (rel.aulasNaJanela || 0) + aulas.length; // diagnóstico (aparece em /run)
  for (const s of aulas) {
    // Estimativa de custo: registro(1) + reservas(1) + tokens(1) + envios
    if (!fb.orc.tem(3 + (s.occupied || 0) + 1)) return; // tenta de novo na próxima execução
    const reservado = await fb.criarSeNaoExiste('lembretes', `aula_${s._id}`, { sessionId: s._id, enviadoEm: agora });
    if (!reservado) continue; // já enviado

    let reservas, tokens;
    try {
      reservas = (await fb.query('bookings', { campo: 'sessionId', op: 'EQUAL', valor: s._id }))
        .filter((b) => b.status === 'confirmado');
      const uids = [...new Set(reservas.map((b) => b.studentId))];
      if (s.teacherId) uids.push(s.teacherId);
      tokens = uids.length ? await fb.tokensDe(uids) : [];
    } catch (e) {
      // Nada foi enviado ainda: libera o registro para tentar de novo na próxima execução.
      if (fb.orc.tem(1)) await fb.apagar('lembretes', `aula_${s._id}`).catch(() => {});
      throw e;
    }
    const alunos = new Set(reservas.map((b) => b.studentId));
    rel.aparelhos = (rel.aparelhos || 0) + tokens.length;
    if (!tokens.length) continue;
    const min = Math.max(1, Math.round((Date.parse(s.startsAt) - agora.getTime()) / 60000));
    for (const tk of tokens) {
      const ehAluno = alunos.has(tk.uid) && tk.uid !== s.teacherId;
      await fb.enviar(tk._id, {
        title: ehAluno ? 'Sua aula está chegando ⏰' : `Aula de ${s.className} em breve`,
        body: ehAluno
          ? `${s.className} começa às ${s.startTime} (em ${min} min). Até já!`
          : `Começa às ${s.startTime}. ${reservas.length} aluno(s) confirmado(s).`,
        link: ehAluno ? '/#/aulas' : `/#/aula/${s._id}`,
      }, rel);
    }
    rel.lembretes++;
  }
}
