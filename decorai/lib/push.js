/**
 * Push notifications to the native apps: "Your design is ready". Straight to
 * Apple (APNs) and Google (FCM), with no service in between and no new
 * dependency. Off until their keys are set; a platform without keys is skipped.
 *
 * The text never says what's in the room: it shows on a locked phone.
 *
 * Unit-tested in test/unit/push.test.mjs with fake senders.
 */

import { createPrivateKey, createSign, sign } from 'node:crypto';
import http2 from 'node:http2';

const MAX_DEVICES = 10;
const b64url = (v) => Buffer.from(v).toString('base64url');

function apnsConfig(env) {
  const { APNS_KEY_ID: keyId, APNS_TEAM_ID: teamId, APNS_BUNDLE_ID: bundleId, APNS_PRIVATE_KEY: key } = env;
  return keyId && teamId && bundleId && key ? { keyId, teamId, bundleId, key: key.replace(/\\n/g, '\n') } : null;
}

function fcmConfig(env, warn) {
  if (!env.FCM_SERVICE_ACCOUNT) return null;
  try {
    const a = JSON.parse(env.FCM_SERVICE_ACCOUNT);
    if (a.project_id && a.client_email && a.private_key) return a;
  } catch { /* fall through */ }
  warn('[push] FCM_SERVICE_ACCOUNT is not a service account JSON — Android notifications are off');
  return null;
}

/** Sends one alert to one iPhone or iPad. */
export function createApnsSender(config, { connect = http2.connect, now = Date.now } = {}) {
  let token = null;
  let tokenAt = 0;
  // Apple wants the same token reused for 20 to 60 minutes.
  function bearer() {
    if (!token || now() - tokenAt > 40 * 60_000) {
      tokenAt = now();
      const head = `${b64url(JSON.stringify({ alg: 'ES256', kid: config.keyId }))}.${b64url(JSON.stringify({ iss: config.teamId, iat: Math.floor(tokenAt / 1000) }))}`;
      token = `${head}.${sign('sha256', Buffer.from(head), { key: createPrivateKey(config.key), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    }
    return token;
  }
  return (device, { title, body, data }) => new Promise((resolve) => {
    let session;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      session?.close();
      resolve(result);
    };
    const timer = setTimeout(() => { finish({ ok: false, detail: 'timeout' }); session?.destroy(); }, 10_000);
    try {
      session = connect(`https://${device.sandbox ? 'api.sandbox.push.apple.com' : 'api.push.apple.com'}`);
      session.on('error', (err) => finish({ ok: false, detail: err.message }));
      const req = session.request({
        ':method': 'POST',
        ':path': `/3/device/${device.token}`,
        authorization: `bearer ${bearer()}`,
        'apns-topic': config.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(Math.floor(now() / 1000) + 24 * 3600),
      });
      let status = 0;
      let text = '';
      req.on('response', (h) => { status = h[':status']; });
      req.setEncoding('utf8');
      req.on('data', (d) => { text += d; });
      req.on('error', (err) => finish({ ok: false, detail: err.message }));
      req.on('end', () => {
        const reason = status === 200 ? null : (() => { try { return JSON.parse(text).reason; } catch { return `HTTP ${status}`; } })();
        finish({ ok: status === 200, gone: status === 410 || reason === 'BadDeviceToken', detail: reason });
      });
      req.end(JSON.stringify({ aps: { alert: { title, body }, sound: 'default' }, ...data }));
    } catch (err) {
      finish({ ok: false, detail: err.message });
    }
  });
}

/** Sends one alert to one Android device. */
export function createFcmSender(account, { fetchImpl, now = Date.now } = {}) {
  let access = null;
  let until = 0;
  async function bearer() {
    if (access && now() < until) return access;
    const iat = Math.floor(now() / 1000);
    const head = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
      iss: account.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600,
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
  }
  return async (device, { title, body, data }) => {
    try {
      const response = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await bearer()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: { token: device.token, notification: { title, body }, data, android: { priority: 'high', ttl: '86400s' } },
        }),
      });
      if (response.ok) return { ok: true };
      const err = await response.json().catch(() => ({}));
      const code = err?.error?.details?.find((d) => d.errorCode)?.errorCode || err?.error?.status || `HTTP ${response.status}`;
      return { ok: false, gone: code === 'UNREGISTERED', detail: code };
    } catch (err) {
      return { ok: false, detail: err.message };
    }
  };
}

const TOKENS = { ios: /^[0-9a-fA-F]{64,200}$/, android: /^[A-Za-z0-9_:.-]{20,4096}$/ };

/**
 * @param {object} deps
 * @param {object|null} deps.supabase
 * @param {typeof fetch} deps.fetchImpl
 * @param {{ ios?: Function, android?: Function }} [deps.senders]  for tests
 */
export function createPush({ supabase, fetchImpl, env = process.env, senders, warn = console.warn }) {
  const apns = apnsConfig(env);
  const fcm = fcmConfig(env, warn);
  const send = senders || {
    ios: apns ? createApnsSender(apns) : null,
    android: fcm ? createFcmSender(fcm, { fetchImpl }) : null,
  };

  /** @returns {Promise<{ ok: boolean, status?: number, error?: string }>} */
  async function register(userId, { token, platform, sandbox } = {}) {
    if (!Object.hasOwn(TOKENS, String(platform)) || typeof token !== 'string' || !TOKENS[platform].test(token)) {
      return { ok: false, status: 400, error: 'platform ("ios" or "android") and its push token are required' };
    }
    const { error } = await supabase.from('push_devices').upsert({
      token, user_id: userId, platform, sandbox: platform === 'ios' && sandbox === true, updated_at: new Date().toISOString(),
    }, { onConflict: 'token' });
    if (error) throw new Error(`push_devices: ${error.message || error}`);
    return { ok: true };
  }

  /** Signing out: this phone stops hearing about this account. */
  async function unregister(userId, token) {
    const { error } = await supabase.from('push_devices').delete().eq('token', String(token)).eq('user_id', userId);
    if (error) throw new Error(`push_devices: ${error.message || error}`);
  }

  /** Best effort, to the account's most recent devices. Tokens no longer in use are dropped. */
  async function notify(userId, message) {
    if (!supabase || (!send.ios && !send.android)) return;
    const { data, error } = await supabase.from('push_devices').select('token, platform, sandbox').eq('user_id', userId)
      .order('updated_at', { ascending: false }).limit(MAX_DEVICES);
    if (error || !data?.length) return;
    await Promise.all(data.map(async (device) => {
      const result = send[device.platform] ? await send[device.platform](device, message) : { ok: true };
      if (result.gone) await unregister(userId, device.token);
      else if (!result.ok) warn(`[push] ${device.platform} not delivered: ${result.detail}`);
    }));
  }

  return { register, unregister, notify, platforms: { ios: !!send.ios, android: !!send.android } };
}
