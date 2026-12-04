// Verifica o ID token do Firebase Auth enviado pelo app (Authorization: Bearer <token>).
// https://firebase.google.com/docs/auth/admin/verify-id-tokens#verify_id_tokens_using_a_third-party_jwt_library
const URL_CHAVES = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let cacheChaves = { ate: 0, chaves: null };

async function chavesGoogle(fetcher) {
  if (cacheChaves.chaves && cacheChaves.ate > Date.now()) return cacheChaves.chaves;
  const r = await fetcher(URL_CHAVES);
  if (!r.ok) throw new Error(`chaves do Firebase Auth: ${r.status}`);
  const maxAge = Number(/max-age=(\d+)/.exec(r.headers.get('cache-control') || '')?.[1] || 3600);
  cacheChaves = { ate: Date.now() + maxAge * 1000, chaves: (await r.json()).keys || [] };
  return cacheChaves.chaves;
}

function b64urlBytes(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

// Devolve o uid. buscarChaves é injetável nos testes.
export async function verificarIdToken(token, projeto, { buscarChaves = () => chavesGoogle(fetch), agora = Date.now() } = {}) {
  const partes = String(token || '').split('.');
  if (partes.length !== 3) throw new Error('token malformado');
  const [h, p, s] = partes;
  const cab = b64urlJson(h);
  const dados = b64urlJson(p);
  const seg = Math.floor(agora / 1000);
  if (cab.alg !== 'RS256' || !cab.kid) throw new Error('algoritmo inválido');
  if (dados.aud !== projeto || dados.iss !== `https://securetoken.google.com/${projeto}`) throw new Error('token de outro projeto');
  if (!(dados.exp > seg) || !(dados.iat <= seg + 300) || !(dados.auth_time <= seg + 300)) throw new Error('token expirado');
  if (typeof dados.sub !== 'string' || !dados.sub || dados.sub.length > 128) throw new Error('token sem usuário');

  const jwk = (await buscarChaves()).find((k) => k.kid === cab.kid);
  if (!jwk) throw new Error('chave desconhecida');
  const chave = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', chave, b64urlBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('assinatura inválida');
  return dados.sub;
}
