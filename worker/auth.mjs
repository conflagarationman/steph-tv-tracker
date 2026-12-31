// Face ID (passkey) sign-in for the family sites. The same file ships in both Workers
// (steph-tv-tracker/worker/auth.mjs and game-tracker/worker/auth.mjs; edit one, copy to the
// other), and both Workers share one KV namespace, so a device set up once can edit every site
// its passkey was granted.
//
// Why: the pages are public, so a key baked into them stops nobody. Only a device that has
// proved it holds a registered passkey (Face ID / Touch ID / Windows Hello) gets a session, and
// only a session may write. Everyone else sees the page read-only.
//
// The moving parts:
//   - Passkeys live on the family's devices; the Worker keeps only each one's PUBLIC key
//     (KV "cred:<id>"). The browser hands over that key at registration via getPublicKey(), so
//     no CBOR parsing is needed here.
//   - A new device can only register with an invite (KV "inv:<code>", 15 minutes, single use)
//     made by a device that is already trusted. The very first invite is put in KV by hand.
//   - Adding a device also needs the FAMILY_CLAIMS database (D1, shared by both Workers): one table that hands out each
//     device id and each invite once. claims(name TEXT PRIMARY KEY, at TEXT). Signing in doesn't use it.
//   - A successful Face ID check returns a session token the page keeps in localStorage; KV
//     stores only its SHA-256 (KV "sess:<hash>", one year). Removing a device's passkey record
//     ends its sessions too, because every session check also looks the passkey up.
//   - Challenges are stateless (HMAC-signed with the AUTH_SECRET Worker secret, 5 minutes), so
//     a sign-in costs no KV writes and can't trip over KV's eventual consistency.
//
// Turned on by REQUIRE_AUTH = "true" in wrangler.toml. With it on and no KV binding or secret,
// every write fails closed (503) instead of quietly allowing it.

const enc = new TextEncoder();
const SESSION_TTL = 365 * 86400;
const INVITE_TTL = 15 * 60;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const FLAG_UP = 0x01, FLAG_UV = 0x04;

export const b64u = {
  enc(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(str) {
    const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }
};

const sha256 = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomToken = (n = 32) => b64u.enc(crypto.getRandomValues(new Uint8Array(n)));
const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ---- CORS: a short list of origins instead of one ----------------------------------------
// ALLOWED_ORIGINS is comma-separated (ALLOWED_ORIGIN, the old single value, still works). The
// matching origin is echoed back, since a browser accepts exactly one in the response header.
export function corsOrigin(env, reqOrigin) {
  const list = String(env.ALLOWED_ORIGINS || env.ALLOWED_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!list.length) return { ok: true, header: '*' };
  if (!reqOrigin) return { ok: true, header: list[0] };
  return list.includes(reqOrigin) ? { ok: true, header: reqOrigin } : { ok: false, header: list[0] };
}

export const authRequired = (env) => env.REQUIRE_AUTH === 'true';
const configured = (env) => Boolean(env.FAMILY_AUTH && env.AUTH_SECRET && env.RP_ID && env.RP_ORIGIN && env.SITE);

// ---- Stateless challenges ------------------------------------------------------------------
async function hmac(env, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.AUTH_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
export async function makeChallenge(env, kind, extra = {}, now = Date.now()) {
  const body = b64u.enc(enc.encode(JSON.stringify({ k: kind, x: now + CHALLENGE_TTL_MS, n: randomToken(16), ...extra })));
  return body + '.' + b64u.enc(await hmac(env, body));
}
export async function readChallenge(env, challenge, kind, now = Date.now()) {
  const [body, mac] = String(challenge || '').split('.');
  if (!body || !mac) return null;
  if (!sameBytes(b64u.dec(mac), await hmac(env, body))) return null;
  let data;
  try { data = JSON.parse(new TextDecoder().decode(b64u.dec(body))); } catch { return null; }
  if (data.k !== kind || typeof data.x !== 'number' || data.x < now) return null;
  return data;
}

// ---- WebAuthn checks -----------------------------------------------------------------------
// The challenge the browser signed travels inside clientDataJSON as base64url of the bytes we
// handed it, and the bytes we handed it are the UTF-8 of our challenge string.
async function checkClient(env, clientDataB64, type, challenge) {
  let client;
  try { client = JSON.parse(new TextDecoder().decode(b64u.dec(clientDataB64))); } catch { return 'unreadable client data'; }
  if (client.type !== type) return 'wrong ceremony';
  if (client.origin !== env.RP_ORIGIN) return 'wrong site';
  if (client.challenge !== b64u.enc(enc.encode(challenge))) return 'challenge mismatch';
  return null;
}
async function checkAuthData(env, authData) {
  if (authData.length < 37) return 'short authenticator data';
  if (!sameBytes(authData.slice(0, 32), await sha256(env.RP_ID))) return 'wrong relying party';
  const flags = authData[32];
  if (!(flags & FLAG_UP) || !(flags & FLAG_UV)) return 'Face ID / passcode was not confirmed';
  return null;
}

// WebAuthn's ES256 signatures are DER (SEQUENCE of two INTEGERs); WebCrypto wants raw r||s.
export function derToRaw(der) {
  if (der[0] !== 0x30) throw new Error('not DER');
  let i = 2;
  if (der[1] & 0x80) i = 2 + (der[1] & 0x7f);
  const part = () => {
    if (der[i] !== 0x02) throw new Error('bad DER integer');
    const len = der[i + 1];
    let v = der.slice(i + 2, i + 2 + len);
    i += 2 + len;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const r = part(), s = part();
  const raw = new Uint8Array(64);
  raw.set(r, 0); raw.set(s, 32);
  return raw;
}

async function importKey(spkiB64, alg) {
  const spki = b64u.dec(spkiB64);
  if (alg === -7) return crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (alg === -257) return crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  throw new Error('unsupported key type');
}
async function verifySignature(cred, authData, clientDataB64, signatureB64) {
  const key = await importKey(cred.spki, cred.alg);
  const signed = new Uint8Array(authData.length + 32);
  signed.set(authData, 0);
  signed.set(await sha256(b64u.dec(clientDataB64)), authData.length);
  const sig = b64u.dec(signatureB64);
  if (cred.alg === -7) return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(sig), signed);
  return crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, sig, signed);
}

// ---- Sessions ------------------------------------------------------------------------------
async function newSession(env, credId, cred) {
  const token = randomToken(32);
  await env.FAMILY_AUTH.put('sess:' + hex(await sha256(token)), JSON.stringify({ cred: credId, created: new Date().toISOString() }), { expirationTtl: SESSION_TTL });
  return { session: token, sites: cred.sites, label: cred.label };
}

// The session behind this request, or null. Sites and label come from the passkey record, not
// the session, so removing or narrowing a device takes effect on its very next request.
export async function sessionFor(request, env) {
  const token = request.headers.get('X-Session');
  if (!token || !env.FAMILY_AUTH) return null;
  const key = 'sess:' + hex(await sha256(token));
  const sess = await env.FAMILY_AUTH.get(key, 'json');
  if (!sess) return null;
  const cred = await env.FAMILY_AUTH.get('cred:' + sess.cred, 'json');
  if (!cred) return null;
  return { key, credId: sess.cred, sites: cred.sites || [], label: cred.label || '' };
}

// Gate for every write. Returns null when the request may go ahead, else the Response to send.
export async function writeGate(request, env, json, origin) {
  if (!authRequired(env)) return null;
  if (!configured(env)) return json({ error: 'sign-in is not set up on this server' }, 503, origin);
  const sess = await sessionFor(request, env);
  if (!sess) return json({ error: 'locked: unlock with Face ID to make changes', locked: true }, 401, origin);
  if (!sess.sites.includes(env.SITE)) return json({ error: 'this device may not edit this site', locked: true }, 403, origin);
  return null;
}

// True for exactly one caller per name, however many ask at once. Names are never given back.
async function claim(env, name) {
  const r = await env.FAMILY_CLAIMS.prepare('INSERT INTO claims (name, at) VALUES (?, ?) ON CONFLICT DO NOTHING')
    .bind(name, new Date().toISOString()).run();
  return r.meta.changes === 1;
}

// ---- The /auth/* routes --------------------------------------------------------------------
// Returns a Response for /auth/* paths, or null for anything else.
export async function handleAuth(request, env, url, json, origin) {
  const path = url.pathname.replace(/\/+$/, '');
  if (!/\/auth\/[a-z/-]+$/.test(path)) return null;
  if (!configured(env)) return json({ error: 'sign-in is not set up on this server' }, 503, origin);
  if (request.method !== 'POST' && !path.endsWith('/auth/me')) return json({ error: 'method not allowed' }, 405, origin);
  let body = {};
  if (request.method === 'POST') {
    try { body = await request.json(); } catch { body = {}; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  }
  const kv = env.FAMILY_AUTH;

  if (path.endsWith('/auth/register/options')) {
    const inv = await kv.get('inv:' + String(body.invite || ''), 'json');
    if (!inv) return json({ error: 'this invite has expired or was already used; ask for a new one' }, 410, origin);
    return json({
      challenge: await makeChallenge(env, 'register', { i: String(body.invite) }),
      rpId: env.RP_ID,
      userId: randomToken(16),
      label: inv.label || ''
    }, 200, origin);
  }

  if (path.endsWith('/auth/register/verify')) {
    const ch = await readChallenge(env, body.challenge, 'register');
    if (!ch || ch.i !== String(body.invite || '')) return json({ error: 'setup took too long; try again' }, 400, origin);
    const inv = await kv.get('inv:' + ch.i, 'json');
    if (!inv) return json({ error: 'this invite has expired or was already used; ask for a new one' }, 410, origin);
    const bad = (await checkClient(env, body.clientDataJSON, 'webauthn.create', body.challenge))
      || (await checkAuthData(env, b64u.dec(body.authenticatorData)));
    if (bad) return json({ error: 'setup failed: ' + bad }, 400, origin);
    const alg = Number(body.alg);
    try { await importKey(body.publicKey, alg); } catch (e) { return json({ error: 'setup failed: ' + e.message }, 400, origin); }
    const id = String(body.id || '');
    if (!/^[A-Za-z0-9_-]{16,}$/.test(id)) return json({ error: 'setup failed: bad credential id' }, 400, origin);
    const label = String(body.label || inv.label || 'Device').slice(0, 40);
    // A device that exists stays as it is: otherwise anyone with an invite could put their own key under somebody else's id
    // and be signed in as them. Each id and each invite is handed out once, ever, by a database that can't give the same
    // one twice (KV can, for up to a minute). The KV look covers devices from before that list.
    if (!env.FAMILY_CLAIMS) return json({ error: 'adding devices is not set up on this server' }, 503, origin);
    if (await kv.get('cred:' + id) || !(await claim(env, 'cred:' + id))) return json({ error: 'this device is already set up; use Unlock' }, 409, origin);
    if (!(await claim(env, 'inv:' + ch.i))) return json({ error: 'this invite has expired or was already used; ask for a new one' }, 410, origin);
    const cred = { spki: body.publicKey, alg, label, sites: inv.sites, created: new Date().toISOString(), invitedBy: inv.by || '' };
    await kv.put('cred:' + id, JSON.stringify(cred));
    await kv.delete('inv:' + ch.i);
    return json(await newSession(env, id, cred), 200, origin);
  }

  if (path.endsWith('/auth/login/options')) {
    return json({ challenge: await makeChallenge(env, 'login'), rpId: env.RP_ID }, 200, origin);
  }

  if (path.endsWith('/auth/login/verify')) {
    if (!(await readChallenge(env, body.challenge, 'login'))) return json({ error: 'unlock took too long; try again' }, 400, origin);
    const id = String(body.id || '');
    const cred = /^[A-Za-z0-9_-]{16,}$/.test(id) ? await kv.get('cred:' + id, 'json') : null;
    if (!cred) return json({ error: 'this device is not set up for Family Holocron; ask for an invite' }, 401, origin);
    const authData = b64u.dec(body.authenticatorData);
    const bad = (await checkClient(env, body.clientDataJSON, 'webauthn.get', body.challenge)) || (await checkAuthData(env, authData));
    if (bad) return json({ error: 'unlock failed: ' + bad }, 400, origin);
    let ok = false;
    try { ok = await verifySignature(cred, authData, body.clientDataJSON, body.signature); } catch { ok = false; }
    if (!ok) return json({ error: 'unlock failed: signature did not match' }, 401, origin);
    return json(await newSession(env, id, cred), 200, origin);
  }

  // Everything below needs a signed-in device.
  const sess = await sessionFor(request, env);
  if (!sess) return json({ error: 'locked', locked: true }, 401, origin);

  if (path.endsWith('/auth/me')) return json({ sites: sess.sites, label: sess.label }, 200, origin);

  if (path.endsWith('/auth/logout')) {
    await kv.delete(sess.key);
    return json({ ok: true }, 200, origin);
  }

  if (path.endsWith('/auth/invite')) {
    // A device can only hand out sites it has itself.
    const want = Array.isArray(body.sites) && body.sites.length ? body.sites.map(String) : sess.sites;
    const sites = want.filter((s) => sess.sites.includes(s));
    if (!sites.length) return json({ error: 'nothing to invite to' }, 400, origin);
    const code = randomToken(18);
    await kv.put('inv:' + code, JSON.stringify({ sites, label: String(body.label || '').slice(0, 40), by: sess.label, created: new Date().toISOString() }), { expirationTtl: INVITE_TTL });
    return json({ invite: code, sites, expiresInMinutes: INVITE_TTL / 60 }, 200, origin);
  }

  if (path.endsWith('/auth/devices')) {
    const out = [];
    let cursor;
    do {
      const page = await kv.list({ prefix: 'cred:', cursor });
      for (const k of page.keys) {
        const c = await kv.get(k.name, 'json');
        if (c) out.push({ id: k.name.slice(5), label: c.label, sites: c.sites, created: c.created, thisDevice: k.name.slice(5) === sess.credId });
      }
      cursor = page.list_complete ? null : page.cursor;
    } while (cursor);
    return json({ devices: out }, 200, origin);
  }

  if (path.endsWith('/auth/devices/remove')) {
    const id = String(body.id || '');
    const cred = await kv.get('cred:' + id, 'json');
    if (!cred) return json({ error: 'no such device' }, 404, origin);
    if (!(cred.sites || []).every((s) => sess.sites.includes(s))) return json({ error: 'this device may not remove that one' }, 403, origin);
    await kv.delete('cred:' + id);
    return json({ ok: true }, 200, origin);
  }

  return json({ error: 'not found' }, 404, origin);
}
