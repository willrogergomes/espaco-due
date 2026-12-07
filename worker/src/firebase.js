// Acesso ao Firebase pela conta de serviço: Firestore (REST) e FCM HTTP v1.
// Usado pelo Worker de notificações e pelas regras de agendamento (agenda.js).

// ------------------------------------------------------------ orçamento
// Limite do plano gratuito do Cloudflare: 50 subrequisições por execução/requisição.
export class Orcamento {
  constructor(max) { this.max = max; this.usado = 0; }
  tem(n = 1) { return this.usado + n <= this.max; }
  async fetch(url, init) {
    if (!this.tem()) throw new Error('SEM_ORCAMENTO');
    this.usado++;
    return fetch(url, init);
  }
}

async function erroFirestore(op, r) {
  const txt = await r.text();
  let j = null;
  try { j = JSON.parse(txt); } catch { /* corpo não JSON */ }
  const codigo = (Array.isArray(j) ? j[0] : j)?.error?.status || '';
  const e = new Error(`${op} ${r.status} ${codigo}: ${txt.slice(0, 300)}`);
  e.codigo = codigo;
  e.status = r.status;
  return e;
}

// ------------------------------------------------------------ Firebase
export class Firebase {
  constructor(env, orc) {
    this.env = env;
    this.orc = orc;
    this.projeto = env.FIREBASE_PROJECT_ID;
    // FIRESTORE_EMULATOR_HOST só existe nos testes locais (emulador do Firebase).
    const host = env.FIRESTORE_EMULATOR_HOST ? `http://${env.FIRESTORE_EMULATOR_HOST}` : 'https://firestore.googleapis.com';
    this.raiz = `projects/${this.projeto}/databases/(default)/documents`;
    this.base = `${host}/v1/${this.raiz}`;
  }

  // Nome completo de um documento (usado em batchGet/commit)
  nome(colecao, id) { return `${this.raiz}/${colecao}/${id}`; }

  async token() {
    if (this.env.FIRESTORE_EMULATOR_HOST) return 'owner';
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

  // opcoes: { transaction } para ler dentro de uma transação já aberta
  async runQuery(structuredQuery, opcoes = {}) {
    const r = await this.req(`${this.base}:runQuery`, { method: 'POST', body: JSON.stringify({ structuredQuery, ...opcoes }) });
    if (!r.ok) throw await erroFirestore('runQuery', r);
    const linhas = await r.json();
    return linhas.filter((l) => l.document).map((l) => docParaObj(l.document));
  }

  // ------------------------------------------------ transações e lotes
  // Lê vários documentos de uma vez. Com { newTransaction: true } abre uma transação
  // de leitura e escrita: os documentos lidos ficam travados até o commit (o "FOR UPDATE" do Firestore).
  // refs: [[colecao, id], ...]. Devolve { docs: [obj|null na mesma ordem], transaction }.
  async batchGet(refs, opcoes = {}) {
    const nomes = refs.map(([c, id]) => this.nome(c, id));
    const corpo = { documents: nomes };
    if (opcoes.transaction) corpo.transaction = opcoes.transaction;
    if (opcoes.newTransaction) corpo.newTransaction = { readWrite: {} };
    const r = await this.req(`${this.base}:batchGet`, { method: 'POST', body: JSON.stringify(corpo) });
    if (!r.ok) throw await erroFirestore('batchGet', r);
    const linhas = await r.json();
    const porNome = new Map();
    let transaction = opcoes.transaction || null;
    for (const l of linhas) {
      if (l.transaction) transaction = l.transaction;
      if (l.found) porNome.set(l.found.name, docParaObj(l.found));
    }
    return { docs: nomes.map((n) => porNome.get(n) || null), transaction };
  }

  // Grava tudo ou nada. Erros viram exceção com .codigo ('ABORTED', 'FAILED_PRECONDITION', ...).
  async commit(writes, transaction) {
    if (!writes.length && !transaction) return;
    const r = await this.req(`${this.base}:commit`, { method: 'POST', body: JSON.stringify({ writes, ...(transaction ? { transaction } : {}) }) });
    if (!r.ok) throw await erroFirestore('commit', r);
  }

  async rollback(transaction) {
    await this.req(`${this.base}:rollback`, { method: 'POST', body: JSON.stringify({ transaction }) });
  }

  // Lote não atômico: cada escrita vale por si (usado em rotinas idempotentes).
  async batchWrite(writes) {
    if (!writes.length) return [];
    const r = await this.req(`${this.base}:batchWrite`, { method: 'POST', body: JSON.stringify({ writes }) });
    if (!r.ok) throw await erroFirestore('batchWrite', r);
    const j = await r.json();
    return (j.status || []).map((s) => !s.code);
  }

  // Construtores de escrita. cond: { exists: bool } ou { updateTime: '...' }
  escrever(colecao, id, dados, cond) {
    return { update: { name: this.nome(colecao, id), fields: paraCampos(dados) }, ...(cond ? { currentDocument: cond } : {}) };
  }
  alterar(colecao, id, dados, cond = { exists: true }) {
    return {
      update: { name: this.nome(colecao, id), fields: paraCampos(dados) },
      updateMask: { fieldPaths: Object.keys(dados) },
      currentDocument: cond,
    };
  }
  remover(colecao, id, cond) {
    return { delete: this.nome(colecao, id), ...(cond ? { currentDocument: cond } : {}) };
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
    if (r.ok) { rel.envios++; return true; }
    const txt = await r.text();
    // Token velho/inválido: remove para não tentar de novo.
    // INVALID_ARGUMENT sozinho também aparece quando o problema é a MENSAGEM (não o aparelho);
    // nesse caso o token fica, senão um erro na mensagem apagaria os tokens de todo mundo.
    const tokenRuim = r.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(txt)
      || (/INVALID_ARGUMENT/.test(txt) && /registration token/i.test(txt));
    if (tokenRuim) {
      rel.tokensRemovidos = (rel.tokensRemovidos || 0) + 1;
      // guarda o motivo (diagnóstico): o aparelho precisa ativar as notificações de novo
      (rel.removidos ||= []).push(`fcm ${r.status}: ${txt.replace(/\s+/g, ' ').slice(0, 200)}`);
      if (this.orc.tem(1)) await this.apagar('tokens', fcmToken).catch(() => {});
    } else {
      rel.erros.push(`fcm ${r.status}: ${txt.slice(0, 300)}`);
    }
    return false;
  }
}

// ------------------------------------------------------ conversões REST
export function paraValor(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(paraValor) } };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'object') return { mapValue: { fields: paraCampos(v) } };
  return { stringValue: String(v) };
}
export function paraCampos(o) {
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
export function docParaObj(d) {
  const o = Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, deValor(v)]));
  o._id = decodeURIComponent(d.name.split('/').pop());
  if (d.updateTime) o._updateTime = d.updateTime;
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
