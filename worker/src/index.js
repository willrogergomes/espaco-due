// Cloudflare Worker do Espaço Due
// Roda a cada 5 minutos (Cron) e:
//   1) envia lembretes de aula X minutos antes do início;
//   2) envia push das notícias do mural marcadas como "pendente";
//   3) uma vez por hora, atualiza o feed do Instagram (se houver token) e renova o token.
// Também responde em /instagram com o feed em JSON para o site (as fotos continuam no Instagram).
// Usa a conta de serviço do Firebase para falar com o Firestore (REST) e o FCM HTTP v1.
//
// Limite do plano gratuito do Cloudflare: 50 subrequisições por execução.
// O Worker conta as chamadas e, se a fila for grande, continua na próxima execução.

export default {
  async scheduled(_event, env, ctx) {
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
    return new Response('Espaço Due worker ok');
  },
};

// ------------------------------------------------------------ orçamento
class Orcamento {
  constructor(max) { this.max = max; this.usado = 0; }
  tem(n = 1) { return this.usado + n <= this.max; }
  async fetch(url, init) {
    if (!this.tem()) throw new Error('SEM_ORCAMENTO');
    this.usado++;
    return fetch(url, init);
  }
}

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

// ------------------------------------------------------------ Firebase
class Firebase {
  constructor(env, orc) {
    this.env = env;
    this.orc = orc;
    this.projeto = env.FIREBASE_PROJECT_ID;
    this.base = `https://firestore.googleapis.com/v1/projects/${this.projeto}/databases/(default)/documents`;
  }

  async token() {
    if (Firebase._tok && Firebase._tok.exp > Date.now() + 60000) return Firebase._tok.valor;
    const agora = Math.floor(Date.now() / 1000);
    const jwt = await assinarJWT({
      iss: this.env.FIREBASE_CLIENT_EMAIL,
      scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: agora,
      exp: agora + 3600,
    }, this.env.FIREBASE_PRIVATE_KEY);
    const r = await this.orc.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`,
    });
    const j = await r.json();
    if (!j.access_token) throw new Error('Falha ao obter token Google: ' + JSON.stringify(j));
    Firebase._tok = { valor: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    return j.access_token;
  }

  async req(url, init = {}) {
    const tok = await this.token();
    const r = await this.orc.fetch(url, { ...init, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', ...(init.headers || {}) } });
    return r;
  }

  async runQuery(structuredQuery) {
    const r = await this.req(`${this.base}:runQuery`, { method: 'POST', body: JSON.stringify({ structuredQuery }) });
    if (!r.ok) throw new Error(`runQuery ${r.status}: ${await r.text()}`);
    const linhas = await r.json();
    return linhas.filter((l) => l.document).map((l) => docParaObj(l.document));
  }

  query(colecao, { campo, op, valor }) {
    return this.runQuery({
      from: [{ collectionId: colecao }],
      where: { fieldFilter: { field: { fieldPath: campo }, op, value: paraValor(valor) } },
    });
  }

  listarTodos(colecao) {
    return this.runQuery({ from: [{ collectionId: colecao }] });
  }

  async tokensDe(uids) {
    const out = [];
    for (let i = 0; i < uids.length; i += 30) {
      out.push(...(await this.query('tokens', { campo: 'uid', op: 'IN', valor: uids.slice(i, i + 30) })));
    }
    return out;
  }

  async ler(colecao, id) {
    const r = await this.req(`${this.base}/${colecao}/${encodeURIComponent(id)}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`get ${colecao} ${r.status}: ${await r.text()}`);
    return docParaObj(await r.json());
  }

  async criarSeNaoExiste(colecao, id, dados) {
    const r = await this.req(`${this.base}/${colecao}?documentId=${encodeURIComponent(id)}`, {
      method: 'POST', body: JSON.stringify({ fields: paraCampos(dados) }),
    });
    if (r.status === 409) return false;
    if (!r.ok) throw new Error(`create ${colecao} ${r.status}: ${await r.text()}`);
    return true;
  }

  async atualizar(colecao, id, dados) {
    const mask = Object.keys(dados).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
    const r = await this.req(`${this.base}/${colecao}/${encodeURIComponent(id)}?${mask}`, {
      method: 'PATCH', body: JSON.stringify({ fields: paraCampos(dados) }),
    });
    if (!r.ok) throw new Error(`update ${colecao} ${r.status}: ${await r.text()}`);
  }

  async apagar(colecao, id) {
    await this.req(`${this.base}/${colecao}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async enviar(fcmToken, { title, body, link }, rel) {
    const appUrl = (this.env.APP_URL || '').replace(/\/$/, '');
    const mensagem = {
      message: {
        token: fcmToken,
        webpush: {
          notification: { title, body, icon: `${appUrl}/img/icon-192.png`, badge: `${appUrl}/img/icon-192.png` },
          fcm_options: appUrl ? { link: `${appUrl}${link}` } : undefined,
        },
        data: { title, body, link: `${appUrl}${link}` },
      },
    };
    const r = await this.req(`https://fcm.googleapis.com/v1/projects/${this.projeto}/messages:send`, {
      method: 'POST', body: JSON.stringify(mensagem),
    });
    if (r.ok) { rel.envios++; return; }
    const txt = await r.text();
    // Token velho/inválido: remove para não tentar de novo
    if (r.status === 404 || /UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT/.test(txt)) {
      if (this.orc.tem(1)) await this.apagar('tokens', fcmToken).catch(() => {});
    } else {
      rel.erros.push(`fcm ${r.status}: ${txt.slice(0, 200)}`);
    }
  }
}

// ------------------------------------------------------ conversões REST
function paraValor(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(paraValor) } };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'object') return { mapValue: { fields: paraCampos(v) } };
  return { stringValue: String(v) };
}
function paraCampos(o) {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, paraValor(v)]));
}
function deValor(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(deValor);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, deValor(x)]));
  return null;
}
function docParaObj(d) {
  const o = Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, deValor(v)]));
  o._id = decodeURIComponent(d.name.split('/').pop());
  return o;
}

// ----------------------------------------------------------------- JWT
function b64url(buf) {
  const bytes = typeof buf === 'string' ? new TextEncoder().encode(buf) : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function assinarJWT(payload, pem) {
  const corpo = String(pem).replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(corpo), (c) => c.charCodeAt(0));
  const chave = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const entrada = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify(payload))}`;
  const assinatura = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', chave, new TextEncoder().encode(entrada));
  return `${entrada}.${b64url(assinatura)}`;
}
