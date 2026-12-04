// Verificação do ID token do Firebase Auth (worker/src/auth.js) com uma chave gerada no teste.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verificarIdToken } from '../worker/src/auth.js';

const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const { privateKey, publicKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' };
const buscarChaves = async () => [jwk];
const agora = Date.UTC(2026, 11, 3, 15);
const seg = agora / 1000;

async function token(dados, cab = { alg: 'RS256', kid: 'k1' }) {
  const entrada = `${b64(cab)}.${b64(dados)}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(entrada));
  return `${entrada}.${Buffer.from(sig).toString('base64url')}`;
}
const valido = { aud: 'app-due', iss: 'https://securetoken.google.com/app-due', sub: 'uid123', iat: seg - 60, auth_time: seg - 60, exp: seg + 3000 };

test('aceita token válido e devolve o uid', async () => {
  assert.equal(await verificarIdToken(await token(valido), 'app-due', { buscarChaves, agora }), 'uid123');
});

test('recusa token expirado, de outro projeto, sem assinatura ou adulterado', async () => {
  const opts = { buscarChaves, agora };
  await assert.rejects(verificarIdToken(await token({ ...valido, exp: seg - 1 }), 'app-due', opts), /expirado/);
  await assert.rejects(verificarIdToken(await token({ ...valido, aud: 'outro' }), 'app-due', opts), /outro projeto/);
  await assert.rejects(verificarIdToken(await token(valido, { alg: 'none', kid: 'k1' }), 'app-due', opts), /algoritmo/);
  await assert.rejects(verificarIdToken(await token(valido, { alg: 'RS256', kid: 'x' }), 'app-due', opts), /chave/);
  const [h, , s] = (await token(valido)).split('.');
  await assert.rejects(verificarIdToken(`${h}.${b64({ ...valido, sub: 'admin' })}.${s}`, 'app-due', opts), /assinatura/);
});
