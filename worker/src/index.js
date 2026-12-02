// Cloudflare Worker do Espaço Due
// Roda a cada 5 minutos (Cron) e:
//   1) envia lembretes de aula X minutos antes do início;
//   2) envia push das notícias do mural marcadas como "pendente".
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
      const r = await executar(env);
      return Response.json(r);
    }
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

async function executar(env) {
  const orc = new Orcamento(Number(env.SUBREQUEST_BUDGET || 45));
  const fb = new Firebase(env, orc);
  const rel = { lembretes: 0, noticias: 0, envios: 0, erros: [] };
  try { await lembretesDeAula(env, fb, rel); } catch (e) { if (e.message !== 'SEM_ORCAMENTO') rel.erros.push(String(e)); }
  try { await pushNoticias(fb, rel); } catch (e) { if (e.message !== 'SEM_ORCAMENTO') rel.erros.push(String(e)); }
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
