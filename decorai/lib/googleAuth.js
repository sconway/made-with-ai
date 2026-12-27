/**
 * Signing in to Google's APIs as a service account, and checking that a
 * message really came from Google. Used by push (lib/push.js) and by Google
 * Play purchases (lib/storePurchases.js).
 */

import { createPublicKey, createSign, verify } from 'node:crypto';

const b64url = (v) => Buffer.from(v).toString('base64url');
const CERTS = 'https://www.googleapis.com/oauth2/v3/certs';

/** A service account's JSON key file, or null if this isn't one. */
export function parseServiceAccount(text) {
  try {
    const a = JSON.parse(text);
    if (a.project_id && a.client_email && a.private_key) return a;
  } catch { /* fall through */ }
  return null;
}

/** @returns {() => Promise<string>} an access token, reused until shortly before it runs out */
export function createGoogleSignIn(account, scope, { fetchImpl, now = Date.now }) {
  let access = null;
  let until = 0;
  return async () => {
    if (access && now() < until) return access;
    const iat = Math.floor(now() / 1000);
    const head = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
      iss: account.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600,
    }))}`;
    const assertion = `${head}.${createSign('RSA-SHA256').update(head).sign(account.private_key, 'base64url')}`;
    const response = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) throw new Error(`Google sign-in failed (${response.status})`);
    access = data.access_token;
    until = now() + ((data.expires_in || 3600) - 300) * 1000;
    return access;
  };
}

/**
 * Checks the `Authorization: Bearer …` that Google Cloud puts on the messages it pushes.
 * @returns {(authorization: string) => Promise<boolean>} throws if Google's keys can't be fetched
 */
export function createGoogleCallerCheck({ audience, email, fetchImpl, now = Date.now }) {
  let keys = new Map();
  let fetchedAt = -Infinity;
  async function keyFor(kid) {
    // Google changes them every few days; a made-up one shouldn't cause a fetch each time.
    const age = now() - fetchedAt;
    if (age > 60 * 60_000 || (!keys.has(kid) && age > 60_000)) {
      const response = await fetchImpl(CERTS);
      if (!response.ok) throw new Error(`Google's keys: HTTP ${response.status}`);
      keys = new Map((await response.json()).keys.map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })]));
      fetchedAt = now();
    }
    return keys.get(kid);
  }
  return async (authorization) => {
    const parts = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(String(authorization || '').slice(0, 10_000))?.slice(1);
    if (!parts) return false;
    let head; let claims;
    try { [head, claims] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url'))); } catch { return false; }
    if (head?.alg !== 'RS256' || typeof head.kid !== 'string') return false;
    const key = await keyFor(head.kid);
    if (!key || !verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'))) return false;
    return claims.aud === audience && claims.email === email && claims.email_verified === true
      && ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)
      && claims.exp * 1000 > now() - 60_000;
  };
}
