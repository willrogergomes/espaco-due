// API de agendamento: POST /api/<acao> com JSON e Authorization: Bearer <ID token do Firebase>.
// Toda escrita da agenda passa por aqui (o Firestore recusa escrita do app nessas coleções).
import { Firebase, Orcamento } from './firebase.js';
import { verificarIdToken } from './auth.js';
import * as agenda from './agenda.js';

const ROTAS = {
  'cancelar-aula':      (fb, uid, c) => agenda.cancelarAula(fb, { uid, bookingId: texto(c.bookingId) }),
  'agendar-reposicao':  (fb, uid, c) => agenda.agendarReposicao(fb, { uid, sessionId: texto(c.sessionId) }),
  'chamada':            (fb, uid, c) => agenda.registrarChamada(fb, { uid, sessionId: texto(c.sessionId), chamada: c.chamada }),
  'matricula/vincular': (fb, uid, c) => agenda.vincularAluno(fb, { uid, classId: texto(c.classId), studentId: texto(c.studentId), startDate: data(c.startDate) }),
  'matricula/encerrar': (fb, uid, c) => agenda.encerrarMatricula(fb, { uid, classId: texto(c.classId), studentId: texto(c.studentId), endDate: data(c.endDate) }),
  'turma':              (fb, uid, c) => agenda.salvarTurma(fb, { uid, classId: c.classId ? texto(c.classId) : null, dados: c.dados || {} }),
  'feriado':            (fb, uid, c) => agenda.salvarFeriado(fb, { uid, ...c }),
  // Teste de notificação: manda um push de verdade para os aparelhos de quem pediu.
  'push-teste':         async (fb, uid) => {
    const tokens = await fb.tokensDe([uid]);
    const rel = { envios: 0, erros: [] };
    for (const tk of tokens.slice(0, 10)) {
      await fb.enviar(tk._id, { title: 'Espaço Due', body: 'Teste do servidor: as notificações estão funcionando! ✅', link: '/#/inicio' }, rel);
    }
    return { aparelhos: tokens.length, enviados: rel.envios, erros: [...rel.erros, ...(rel.removidos || [])], removidos: rel.tokensRemovidos || 0 };
  },
  'agenda/gerar':       async (fb, uid) => {
    const [eu] = (await fb.batchGet([['users', uid]])).docs;
    if (!agenda.papeis(eu).admin) throw new agenda.ErroRegra('Somente o Admin gera a agenda', 403);
    return agenda.sincronizarAgenda(fb);
  },
};

// ids de documento: letras, números, _ e - (evita caminhos forjados)
function texto(v) {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(v)) throw new agenda.ErroRegra('Identificador inválido', 400);
  return v;
}
function data(v) {
  if (v == null || v === '') return undefined;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new agenda.ErroRegra('Data deve ser YYYY-MM-DD', 400);
  return v;
}

function cors(req, env) {
  const origem = req.headers.get('origin') || '';
  const permitidas = String(env.API_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    'access-control-allow-origin': permitidas.includes(origem) ? origem : (permitidas[0] || '*'),
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}

// Admin: roda agora o mesmo envio do cron (lembretes + mural) e diz quando o cron rodou pela última vez.
async function notificacoesAgora(fb, uid, extras) {
  const [eu, cron] = (await fb.batchGet([['users', uid], ['sistema', 'cron']])).docs;
  if (!agenda.papeis(eu).admin) throw new agenda.ErroRegra('Somente o Admin', 403);
  const resultado = await extras.executarAgora();
  return { ultimoCron: cron?.em || null, ultimoCronResumo: cron?.resumo || null, resultado };
}

// Equipe (Admin/professor): envia na hora as notícias do mural marcadas como "pendente".
async function enviarMural(fb, uid, extras) {
  const [eu] = (await fb.batchGet([['users', uid]])).docs;
  const p = agenda.papeis(eu);
  if (!p.ativo || !(p.admin || p.professor)) throw new agenda.ErroRegra('Somente a equipe', 403);
  return extras.enviarMural();
}

export async function tratarApi(req, env, extras = {}) {
  const cab = cors(req, env);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cab });
  const responder = (corpo, status = 200) => Response.json(corpo, { status, headers: cab });
  if (req.method !== 'POST') return responder({ erro: 'Use POST' }, 405);

  const nomeRota = new URL(req.url).pathname.replace(/^\/api\//, '');
  const rota = nomeRota === 'notificacoes/agora' && extras.executarAgora
    ? (fb, uid) => notificacoesAgora(fb, uid, extras)
    : nomeRota === 'mural/enviar' && extras.enviarMural
      ? (fb, uid) => enviarMural(fb, uid, extras)
      : ROTAS[nomeRota];
  if (!rota) return responder({ erro: 'Rota não encontrada' }, 404);

  const orc = new Orcamento(Number(env.SUBREQUEST_BUDGET || 45));
  let uid;
  try {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    uid = await verificarIdToken(token, env.FIREBASE_PROJECT_ID);
  } catch (e) {
    return responder({ erro: 'Sessão inválida, entre de novo' }, 401);
  }
  try {
    const corpo = await req.json().catch(() => ({}));
    const resultado = await rota(new Firebase(env, orc), uid, corpo || {});
    return responder({ ok: true, resultado });
  } catch (e) {
    if (e instanceof agenda.ErroRegra) return responder({ erro: e.message }, e.status);
    console.error('api', e.stack || e);
    return responder({ erro: 'Erro interno, tente de novo' }, 500);
  }
}
