// Face ID sign-in (auth.mjs) through the real Worker, offline: passkeys are generated here with
// WebCrypto and sign exactly what a phone would (authenticatorData || SHA-256(clientDataJSON)),
// KV is an in-memory stand-in and GitHub is stubbed. game-tracker/worker/auth.test.mjs is the
// same suite against that Worker.
import worker from './index.mjs';
import { b64u, derToRaw, makeChallenge } from './auth.mjs';
import { emptyDoc } from './merge.mjs';
import assert from 'node:assert/strict';

let pass = 0, fail = 0;
const test = async (name, fn) => {
  try { await fn(); pass++; console.log(`PASS  ${name}`); }
  catch (e) { fail++; console.log(`FAIL  ${name}\n        ${e.message}`); }
};

const SITE_ORIGIN = 'https://family-holocron.pages.dev';
const RP_ID = 'family-holocron.pages.dev';
const enc = new TextEncoder();

function fakeKV() {
  const m = new Map();
  return {
    m,
    async get(k, type) { const v = m.get(k); return v == null ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; }
  };
}

// The one statement auth.mjs runs, as SQLite answers it.
function fakeClaims() {
  const names = new Set();
  return { names, prepare: (sql) => { assert.match(sql, /^INSERT INTO claims .* ON CONFLICT DO NOTHING$/); return { bind: (name) => ({ run: async () => {
    const changes = names.has(name) ? 0 : 1; names.add(name); return { meta: { changes } };
  } }) }; } };
}

const baseEnv = () => ({
  REPO: 'conflagarationman/steph-tv-tracker', BRANCH: 'data', GITHUB_TOKEN: 'fake', SYNC_KEY: 'k',
  ALLOWED_ORIGINS: `${SITE_ORIGIN},https://conflagarationman.github.io`,
  REQUIRE_AUTH: 'true', RP_ID, RP_ORIGIN: SITE_ORIGIN, SITE: 'steph', AUTH_SECRET: 'test-secret',
  FAMILY_AUTH: fakeKV(), FAMILY_CLAIMS: fakeClaims()
});

// GitHub contents API stand-in: one progress file on the data branch.
function fakeGitHub() {
  const state = { file: JSON.stringify(emptyDoc()), sha: 's0', writes: 0 };
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET') return new Response(JSON.stringify({ content: btoa(state.file), sha: state.sha }), { status: 200 });
    state.writes++;
    const body = JSON.parse(init.body);
    state.file = decodeURIComponent(escape(atob(body.content)));
    state.sha = 's' + state.writes;
    return new Response('{}', { status: 200 });
  };
  return state;
}

const call = (env, path, { method = 'POST', body, headers = {}, origin = SITE_ORIGIN } = {}) =>
  worker.fetch(new Request('https://w.dev' + path, {
    method,
    headers: { Origin: origin, 'X-Sync-Key': 'k', 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  }), env);

function rawToDer(raw) {
  const int = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; let v = b.slice(i); if (v[0] & 0x80) v = Uint8Array.of(0, ...v); return Uint8Array.of(0x02, v.length, ...v); };
  const r = int(raw.slice(0, 32)), s = int(raw.slice(32));
  return Uint8Array.of(0x30, r.length + s.length, ...r, ...s);
}

// A pretend authenticator (phone). alg -7 is ES256 (iPhone, Android), -257 is RS256 (some
// Windows Hello setups).
async function makeDevice(alg = -7) {
  const keys = alg === -7
    ? await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    : await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const spki = b64u.enc(await crypto.subtle.exportKey('spki', keys.publicKey));
  const id = b64u.enc(crypto.getRandomValues(new Uint8Array(20)));
  const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(RP_ID)));
  const authData = ({ flags = 0x05, rp = rpHash } = {}) => Uint8Array.of(...rp, flags, 0, 0, 0, 0);
  const clientData = (type, challenge, origin = SITE_ORIGIN) => b64u.enc(enc.encode(JSON.stringify({ type, challenge: b64u.enc(enc.encode(challenge)), origin })));
  async function sign(ad, cd) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', b64u.dec(cd)));
    const data = Uint8Array.of(...ad, ...h);
    if (alg === -7) return b64u.enc(rawToDer(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, data))));
    return b64u.enc(await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, keys.privateKey, data));
  }
  return {
    id, alg,
    async register(env, invite, opts = {}) {
      const optRes = await call(env, '/auth/register/options', { body: { invite } });
      if (!optRes.ok) return optRes;
      const o = await optRes.json();
      return call(env, '/auth/register/verify', { body: {
        invite, challenge: o.challenge, id: opts.id || id, alg, publicKey: spki, label: opts.label || 'Test phone',
        clientDataJSON: clientData(opts.type || 'webauthn.create', opts.challenge || o.challenge, opts.origin),
        authenticatorData: b64u.enc(authData(opts))
      } });
    },
    async login(env, opts = {}) {
      const o = await (await call(env, '/auth/login/options', { body: {} })).json();
      const challenge = opts.challenge || o.challenge;
      const cd = clientData(opts.type || 'webauthn.get', challenge, opts.origin);
      const ad = authData(opts);
      let signature = await sign(ad, cd);
      if (opts.tamper) { const s = b64u.dec(signature); s[s.length - 1] ^= 1; signature = b64u.enc(s); }
      return call(env, '/auth/login/verify', { body: { challenge, id: opts.id || id, clientDataJSON: cd, authenticatorData: b64u.enc(ad), signature } });
    }
  };
}

const putInvite = (env, code = 'invite-code-123456', sites = ['steph', 'games']) =>
  env.FAMILY_AUTH.put('inv:' + code, JSON.stringify({ sites, label: '', by: 'setup' }));
const save = (env, session) => call(env, '/progress', { body: { overrides: { 7: { ep: 2, updatedAt: '2026-11-28T12:00:00.000Z' } } }, headers: session ? { 'X-Session': session } : {} });

await test('a locked device cannot save, and is told to unlock', async () => {
  const env = baseEnv(); const gh = fakeGitHub();
  const res = await save(env);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).locked, true);
  assert.equal(gh.writes, 0);
});

await test('anyone can still read progress (view-only)', async () => {
  const env = baseEnv(); fakeGitHub();
  const res = await call(env, '/progress', { method: 'GET' });
  assert.equal(res.status, 200);
});

await test('an invite sets up Face ID and the device can then save', async () => {
  const env = baseEnv(); const gh = fakeGitHub(); await putInvite(env);
  const phone = await makeDevice();
  const reg = await phone.register(env, 'invite-code-123456');
  assert.equal(reg.status, 200);
  const { session, sites } = await reg.json();
  assert.deepEqual(sites, ['steph', 'games']);
  assert.equal((await save(env, session)).status, 200);
  assert.equal(gh.writes, 1);
});

await test('an invite works once only', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env);
  assert.equal((await (await makeDevice()).register(env, 'invite-code-123456')).status, 200);
  assert.equal((await (await makeDevice()).register(env, 'invite-code-123456')).status, 410);
});

await test('an invite cannot take over a device that is already set up', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env); await putInvite(env, 'second-invite-0002');
  const phone = await makeDevice(), thief = await makeDevice();
  await phone.register(env, 'invite-code-123456');
  const before = env.FAMILY_AUTH.m.get('cred:' + phone.id);
  const res = await thief.register(env, 'second-invite-0002', { id: phone.id });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).session, undefined);
  assert.equal(env.FAMILY_AUTH.m.get('cred:' + phone.id), before);
  assert.equal((await phone.login(env)).status, 200);
  assert.equal((await thief.login(env, { id: phone.id })).status, 401);
  assert.equal((await thief.register(env, 'second-invite-0002')).status, 200);      // the invite still works for a device of its own
});

await test('two devices at the same moment: one id goes to one of them, one invite to one of them', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env); await putInvite(env, 'second-invite-0002'); await putInvite(env, 'third-invite-00003');
  const a = await makeDevice(), b = await makeDevice(), c = await makeDevice(), d = await makeDevice();
  const both = async (...x) => (await Promise.all(x)).map((r) => r.status).sort();
  assert.deepEqual(await both(a.register(env, 'invite-code-123456'), b.register(env, 'second-invite-0002', { id: a.id })), [200, 409]);
  assert.deepEqual(await both(c.register(env, 'third-invite-00003'), d.register(env, 'third-invite-00003')), [200, 410]);
});

await test('a removed device id is never handed out again, so its old sessions stay dead', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env); await putInvite(env, 'second-invite-0002');
  const phone = await makeDevice(), next = await makeDevice();
  const { session } = await (await phone.register(env, 'invite-code-123456')).json();
  assert.equal((await call(env, '/auth/devices/remove', { body: { id: phone.id }, headers: { 'X-Session': session } })).status, 200);
  assert.equal((await next.register(env, 'second-invite-0002', { id: phone.id })).status, 409);
  assert.equal((await save(env, session)).status, 401);
});

await test('a KV that is a minute behind changes nothing: the database alone decides', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env); await putInvite(env, 'second-invite-0002');
  const phone = await makeDevice(), thief = await makeDevice();
  await phone.register(env, 'invite-code-123456');
  const get = env.FAMILY_AUTH.get;
  env.FAMILY_AUTH.get = async (k, t) => (k.startsWith('cred:') ? null : get(k, t));
  assert.equal((await thief.register(env, 'second-invite-0002', { id: phone.id })).status, 409);
});

await test('without the claims database no device can be added, and unlocking still works', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env); await putInvite(env, 'second-invite-0002');
  const phone = await makeDevice(); await phone.register(env, 'invite-code-123456');
  delete env.FAMILY_CLAIMS;
  assert.equal((await (await makeDevice()).register(env, 'second-invite-0002')).status, 503);
  assert.equal((await phone.login(env)).status, 200);
});

await test('no invite, no setup', async () => {
  const env = baseEnv(); fakeGitHub();
  assert.equal((await (await makeDevice()).register(env, 'made-up-invite-000')).status, 410);
});

await test('setup from another website, for another site name, or without Face ID is refused', async () => {
  const env = baseEnv(); fakeGitHub();
  for (const [code, opts] of [['i-origin-000000001', { origin: 'https://evil.example' }], ['i-rpid-0000000002', { rp: new Uint8Array(32) }], ['i-nouv-0000000003', { flags: 0x01 }], ['i-type-0000000004', { type: 'webauthn.get' }]]) {
    await putInvite(env, code);
    const res = await (await makeDevice()).register(env, code, opts);
    assert.equal(res.status, 400, JSON.stringify(opts));
  }
});

await test('Face ID unlock on a set-up device gives a working session', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env);
  const phone = await makeDevice(); await phone.register(env, 'invite-code-123456');
  const res = await phone.login(env);
  assert.equal(res.status, 200);
  assert.equal((await save(env, (await res.json()).session)).status, 200);
});

await test('Windows Hello style RSA passkeys work too', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env);
  const pc = await makeDevice(-257);
  assert.equal((await pc.register(env, 'invite-code-123456')).status, 200);
  assert.equal((await pc.login(env)).status, 200);
});

await test('a forged signature, a stranger passkey, a stale or forged challenge are all refused', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env);
  const phone = await makeDevice(); await phone.register(env, 'invite-code-123456');
  assert.equal((await phone.login(env, { tamper: true })).status, 401);
  const stranger = await makeDevice();
  assert.equal((await stranger.login(env)).status, 401);
  const stale = await makeChallenge(env, 'login', {}, Date.now() - 10 * 60 * 1000);
  assert.equal((await phone.login(env, { challenge: stale })).status, 400);
  const forged = await makeChallenge({ AUTH_SECRET: 'someone-elses' }, 'login');
  assert.equal((await phone.login(env, { challenge: forged })).status, 400);
  const wrongKind = await makeChallenge(env, 'register', { i: 'x' });
  assert.equal((await phone.login(env, { challenge: wrongKind })).status, 400);
  assert.equal((await phone.login(env, { origin: 'https://evil.example' })).status, 400);
});

await test('invites need a session, and only grant sites the inviter has', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env, 'steph-only-invite-01', ['steph']);
  assert.equal((await call(env, '/auth/invite', { body: {} })).status, 401);
  const phone = await makeDevice();
  const { session } = await (await phone.register(env, 'steph-only-invite-01')).json();
  const res = await call(env, '/auth/invite', { body: { sites: ['steph', 'games'] }, headers: { 'X-Session': session } });
  assert.equal(res.status, 200);
  const inv = await res.json();
  assert.deepEqual(inv.sites, ['steph']);
  const second = await makeDevice();
  assert.equal((await second.register(env, inv.invite)).status, 200);
});

await test('a session for another site cannot save here', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env, 'games-only-invite-1', ['games']);
  const { session } = await (await (await makeDevice()).register(env, 'games-only-invite-1')).json();
  assert.equal((await save(env, session)).status, 403);
});

await test('removing a device ends its sessions at once; logging out ends just that one', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env); await putInvite(env, 'second-invite-0002');
  const a = await makeDevice(), b = await makeDevice();
  const sa = (await (await a.register(env, 'invite-code-123456')).json()).session;
  const sb = (await (await b.register(env, 'second-invite-0002')).json()).session;
  const list = await (await call(env, '/auth/devices', { body: {}, headers: { 'X-Session': sa } })).json();
  assert.equal(list.devices.length, 2);
  assert.equal((await call(env, '/auth/devices/remove', { body: { id: b.id }, headers: { 'X-Session': sa } })).status, 200);
  assert.equal((await save(env, sb)).status, 401);
  assert.equal((await call(env, '/auth/logout', { body: {}, headers: { 'X-Session': sa } })).status, 200);
  assert.equal((await save(env, sa)).status, 401);
});

await test('KV keeps no session tokens, only their hashes', async () => {
  const env = baseEnv(); fakeGitHub(); await putInvite(env);
  const { session } = await (await (await makeDevice()).register(env, 'invite-code-123456')).json();
  for (const [k, v] of env.FAMILY_AUTH.m) assert.ok(!k.includes(session) && !v.includes(session));
});

await test('with sign-in required but not configured, saving fails closed', async () => {
  const env = baseEnv(); fakeGitHub(); delete env.FAMILY_AUTH;
  assert.equal((await save(env, 'anything')).status, 503);
  const env2 = baseEnv(); delete env2.AUTH_SECRET;
  assert.equal((await save(env2, 'anything')).status, 503);
});

await test('both site addresses are allowed, any other website is not', async () => {
  const env = baseEnv(); fakeGitHub();
  for (const o of [SITE_ORIGIN, 'https://conflagarationman.github.io']) {
    const res = await call(env, '/progress', { method: 'GET', origin: o });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), o);
  }
  assert.equal((await call(env, '/progress', { method: 'GET', origin: 'https://evil.example' })).status, 403);
});

await test('DER signatures with short or padded integers convert correctly', async () => {
  const raw = Uint8Array.from({ length: 64 }, (_, i) => (i === 0 || i === 32 ? 0 : i));
  assert.deepEqual(derToRaw(rawToDer(raw)), raw);
});

console.log(`\n${pass}/${pass + fail} passing`);
if (fail) process.exit(1);
