// Cloudflare Worker do Espaço Due
// Roda a cada 5 minutos (Cron) e:
//   1) envia lembretes de aula X minutos antes do início;
//   2) envia push das notícias do mural marcadas como "pendente";
//   3) uma vez por hora, atualiza o feed do Instagram (se houver token) e renova o token.
// Também responde em /instagram com o feed em JSON para o site (as fotos continuam no Instagram)
// e em /api/* com a API de agendamento (api.js); uma vez por dia roda a rotina da agenda.
// Usa a conta de serviço do Firebase para falar com o Firestore (REST) e o FCM HTTP v1.
//
// Limite do plano gratuito do Cloudflare: 50 subrequisições por execução.
// O Worker conta as chamadas e, se a fila for grande, continua na próxima execução.

import { Firebase, Orcamento } from './firebase.js';
import { tratarApi } from './api.js';
import { rotinaDiaria } from './agenda.js';

// Cron diário da agenda (00:15 em Brasília): feriados, expiração de créditos e 60 dias de aulas.
const CRON_AGENDA = '15 3 * * *';

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === CRON_AGENDA) {
      const fb = new Firebase(env, new Orcamento(Number(env.SUBREQUEST_BUDGET || 45)));
      ctx.waitUntil(rotinaDiaria(fb).then((r) => console.log('agenda', JSON.stringify(r)))
        .catch((e) => console.error('erro na rotina da agenda', e.stack || e)));
      return;
    }
    ctx.waitUntil(executar(env).catch((e) => console.error('erro na execução', e.stack || e)));
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/run') {
      if (!env.RUN_KEY || url.searchParams.get('key') !== env.RUN_KEY) return new Response('não autorizado', { status: 401 });
      const r = await executar(env, { forcarInstagram: url.searchParams.has('instagram') });
      return Response.json(r);
    }
    if (url.pathname === '/instagram') return feedInstagram(req, env);
    if (url.pathname.startsWith('/api/')) return tratarApi(req, env);
    return new Response('Espaço Due worker ok');
  },
};

async function executar(env, { forcarInstagram = false } = {}) {
  const orc = new Orcamento(Number(env.SUBREQUEST_BUDGET || 45));
  const fb = new Firebase(env, orc);
  const rel = { lembretes: 0, noticias: 0, envios: 0, erros: [] };
  try { await lembretesDeAula(env, fb, rel); } catch (e) { if (e.message !== 'SEM_ORCAMENTO') rel.erros.push(String(e)); }
  try { await pushNoticias(fb, rel); } catch (e) { if (e.message !== 'SEM_ORCAMENTO') rel.erros.push(String(e)); }
  // Instagram: só na primeira execução de cada hora (minuto 0 a 4), depois das notificações.
  if (forcarInstagram || new Date().getUTCMinutes() < 5) {
    try { await atualizarInstagram(env, fb, rel, forcarInstagram); } catch (e) { if (e.message !== 'SEM_ORCAMENTO') rel.erros.push('instagram: ' + String(e)); }
  }
  rel.subrequisicoes = orc.usado;
  console.log(JSON.stringify(rel));
  return rel;
}

// ------------------------------------------------------------ lembretes
async function lembretesDeAula(env, fb, rel) {
  const antecedencia = Number(env.REMINDER_MINUTES || 60);
  const offsetMin = Number(env.TZ_OFFSET_MINUTES ?? -180); // Brasília = UTC-3
  const agoraLocal = new Date(Date.now() + offsetMin * 60000); // usar getUTC* como hora local

  const turmas = await fb.query('turmas', { campo: 'status', op: 'IN', valor: ['aberta', 'fechada'] });
  for (const t of turmas) {
    if (!Array.isArray(t.dias) || !t.horario) continue;
    const [hh, mm] = String(t.horario).split(':').map(Number);
    for (let d = 0; d <= 1; d++) {
      const inicio = new Date(Date.UTC(agoraLocal.getUTCFullYear(), agoraLocal.getUTCMonth(), agoraLocal.getUTCDate() + d, hh, mm));
      if (!t.dias.includes(inicio.getUTCDay())) continue;
      const faltam = (inicio - agoraLocal) / 60000;
      if (faltam <= 0 || faltam > antecedencia) continue;

      // Estimativa de custo: reserva(1) + inscrições(1) + tokens(1) + envios
      const inscritos = Number(t.inscritos || 0) + 1; // + professor(a)
      if (!fb.orc.tem(3 + inscritos)) return; // tenta de novo na próxima execução

      const chave = `${t._id}_${inicio.toISOString().slice(0, 10)}`;
      const reservado = await fb.criarSeNaoExiste('lembretes', chave, { turmaId: t._id, enviadoEm: new Date() });
      if (!reservado) continue; // já enviado

      const insc = await fb.query('inscricoes', { campo: 'turmaId', op: 'EQUAL', valor: t._id });
      const uids = insc.map((i) => i.uid);
      const alunos = new Set(uids);
      if (t.professorId) uids.push(t.professorId);
      if (!uids.length) continue;
      const tokens = await fb.tokensDe(uids);
      const min = Math.round(faltam);
      for (const tk of tokens) {
        const ehAluno = alunos.has(tk.uid);
        await fb.enviar(tk._id, {
          title: ehAluno ? 'Sua aula está chegando ⏰' : `Aula de ${t.nome} em breve`,
          body: ehAluno
            ? `${t.nome} começa às ${t.horario} (em ${min} min). Até já!`
            : `Começa às ${t.horario}. ${t.inscritos || 0} aluno(s) inscrito(s).`,
          link: `/#/turma/${t._id}`,
        }, rel);
      }
      rel.lembretes++;
    }
  }
}

// --------------------------------------------------------------- mural
async function pushNoticias(fb, rel) {
  const pendentes = await fb.query('noticias', { campo: 'pushStatus', op: 'EQUAL', valor: 'pendente' });
  if (!pendentes.length) return;
  const tokens = (await fb.listarTodos('tokens')).sort((a, b) => (a._id < b._id ? -1 : 1));
  for (const n of pendentes) {
    let pos = Number(n.pushOffset || 0);
    while (pos < tokens.length) {
      if (!fb.orc.tem(2)) break; // guarda 1 para salvar o progresso
      await fb.enviar(tokens[pos]._id, {
        title: n.titulo || 'Novidade no Espaço Due',
        body: String(n.texto || '').slice(0, 180),
        link: '/#/mural',
      }, rel);
      pos++;
    }
    const terminou = pos >= tokens.length;
    await fb.atualizar('noticias', n._id, terminou ? { pushStatus: 'enviado', pushOffset: pos } : { pushOffset: pos });
    if (terminou) rel.noticias++;
    else return; // continua na próxima execução
  }
}

// ------------------------------------------------------------ Instagram
// Usa a "API do Instagram com login do Instagram" (conta Profissional: Empresa ou Criador de conteúdo).
// O token inicial vem do segredo INSTAGRAM_TOKEN. O Worker guarda uma cópia em sistema/instagram
// (Firestore, só a conta de serviço lê) e a renova sozinho a cada 7 dias, antes de vencer (60 dias).
// Para trocar o token, basta gravar um novo INSTAGRAM_TOKEN: ele passa na frente da cópia guardada.
const IG = 'https://graph.instagram.com';
const IG_DOC = ['sistema', 'instagram'];
const IG_FEED_HORAS = 3;      // de quanto em quanto tempo busca posts novos
const IG_RENOVAR_DIAS = 7;    // de quanto em quanto tempo renova o token
const IG_POSTS = 12;

async function atualizarInstagram(env, fb, rel, forcar) {
  const doc = await fb.ler(...IG_DOC);
  if (!env.INSTAGRAM_TOKEN && !doc?.token) return; // ainda não configurado
  if (!fb.orc.tem(4)) return;

  const agora = Date.now();
  const mud = {};
  let token = doc?.token;
  if (env.INSTAGRAM_TOKEN) {
    const semente = await sha256(env.INSTAGRAM_TOKEN);
    if (doc?.tokenSemente !== semente) {
      token = env.INSTAGRAM_TOKEN;
      Object.assign(mud, { token, tokenSemente: semente, tokenRenovadoEm: new Date(agora) });
    }
  }

  const erros = [];
  const renovadoEm = mud.tokenRenovadoEm ? agora : (Date.parse(doc?.tokenRenovadoEm || '') || 0);
  if (agora - renovadoEm > IG_RENOVAR_DIAS * 864e5) {
    const r = await fb.orc.fetch(`${IG}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`);
    const j = await r.json().catch(() => ({}));
    if (j.access_token) {
      token = j.access_token;
      Object.assign(mud, { token, tokenRenovadoEm: new Date(agora) });
      rel.instagramToken = 'renovado';
    } else {
      erros.push(`renovar token: ${JSON.stringify(j.error || j).slice(0, 300)}`);
    }
  }

  const feedEm = Date.parse(doc?.feedEm || '') || 0;
  if (forcar || mud.token || agora - feedEm > IG_FEED_HORAS * 36e5) {
    const campos = 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp';
    const [rp, rm] = [
      await fb.orc.fetch(`${IG}/me?fields=username&access_token=${encodeURIComponent(token)}`),
      await fb.orc.fetch(`${IG}/me/media?fields=${campos}&limit=${IG_POSTS}&access_token=${encodeURIComponent(token)}`),
    ];
    const perfil = await rp.json().catch(() => ({}));
    const midia = await rm.json().catch(() => ({}));
    if (Array.isArray(midia.data)) {
      const posts = midia.data.map((m) => ({
        link: m.permalink,
        img: m.media_type === 'VIDEO' ? m.thumbnail_url : m.media_url,
        tipo: { VIDEO: 'video', CAROUSEL_ALBUM: 'album' }[m.media_type] || 'foto',
        legenda: String(m.caption || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        data: m.timestamp,
      })).filter((p) => /^https:\/\/(www\.)?instagram\.com\//.test(p.link || '') && /^https:\/\//.test(p.img || ''));
      const usuario = /^[\w.]{1,30}$/.test(perfil.username || '') ? perfil.username : '';
      Object.assign(mud, { feed: JSON.stringify({ usuario, atualizadoEm: new Date(agora).toISOString(), posts }), feedEm: new Date(agora) });
      rel.instagramPosts = posts.length;
    } else {
      erros.push(`feed: ${JSON.stringify(midia.error || midia).slice(0, 300)}`);
    }
  }

  mud.erro = erros.join(' | '); // fica visível no Firestore para diagnóstico
  for (const e of erros) rel.erros.push('instagram ' + e);
  if (Object.keys(mud).length > 1 || mud.erro !== (doc?.erro || '')) await fb.atualizar(...IG_DOC, mud);
}

// GET /instagram: devolve só o feed público (nunca o token), com cache curto.
let cacheFeed = { em: 0, corpo: null };
async function feedInstagram(req, env) {
  const cabec = {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': 'public, max-age=900',
  };
  if (req.method === 'OPTIONS') return new Response(null, { headers: { ...cabec, 'access-control-allow-methods': 'GET' } });
  if (!cacheFeed.corpo || Date.now() - cacheFeed.em > 10 * 60000) {
    try {
      const doc = await new Firebase(env, new Orcamento(5)).ler(...IG_DOC);
      cacheFeed = { em: Date.now(), corpo: doc?.feed || '{"posts":[]}' };
    } catch (e) {
      console.error('feed instagram', e.stack || e);
      if (!cacheFeed.corpo) return new Response('{"posts":[]}', { headers: { ...cabec, 'cache-control': 'public, max-age=60' } });
    }
  }
  return new Response(cacheFeed.corpo, { headers: cabec });
}

async function sha256(texto) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

