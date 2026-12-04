// Face ID for the family sites, browser half (the Worker half is worker/auth.mjs). The same
// file ships in steph-tv-tracker and game-tracker; edit one, copy to the other.
//
// A device that has unlocked with Face ID holds a session token in localStorage and may edit;
// every other visitor sees the page view-only. Passkeys are bound to the web address, so
// unlocking only works on family-holocron.pages.dev. The GitHub Pages mirror stays view-only.
//
// Use:  FamilyAuth.init({ worker: '<Worker URL>', site: 'steph' | 'games', onChange(fn) })
//       FamilyAuth.canWrite()        may this device edit this site right now?
//       FamilyAuth.headers({...})    adds X-Session to a fetch's headers
//       FamilyAuth.locked()          call when the Worker answers 401: drops the session
//       FamilyAuth.unlock()          Face ID prompt; resolves true when unlocked
//
// It draws one small pill in the corner: "View only · Unlock" or "Editing on" (tap for "Add a
// device" and "Lock this device"). An invite link (#invite=...) opens a one-step setup card.
var FamilyAuth = (function () {
  var RP_ID = 'family-holocron.pages.dev';
  var SITE_URL = 'https://' + RP_ID + '/';
  var KEY = 'fh_session', SITES = 'fh_sites';
  var cfg = { worker: '', site: '', onChange: function () {} };
  var pill, menu;

  function store(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function read(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function sites() { try { return JSON.parse(read(SITES) || '[]'); } catch (e) { return []; } }
  function token() { return read(KEY); }
  function here() { return location.hostname === RP_ID; }
  function supported() { return !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create); }
  function canWrite() { return !!token() && sites().indexOf(cfg.site) >= 0; }

  function headers(extra) {
    var h = {}, k;
    for (k in (extra || {})) h[k] = extra[k];
    var t = token();
    if (t) h['X-Session'] = t;
    return h;
  }

  var enc = {
    b64u: function (buf) {
      var b = new Uint8Array(buf), s = '';
      for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    fromB64u: function (str) {
      var s = str.replace(/-/g, '+').replace(/_/g, '/');
      var bin = atob(s + '==='.slice((s.length + 3) % 4));
      return Uint8Array.from(bin, function (c) { return c.charCodeAt(0); });
    },
    utf8: function (s) { return new TextEncoder().encode(s); }
  };

  function post(path, body, withSession) {
    return fetch(cfg.worker + path, {
      method: 'POST',
      headers: withSession ? headers({ 'Content-Type': 'application/json' }) : { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || ('error ' + r.status)); e.status = r.status; throw e; }
        return d;
      });
    });
  }

  function save(res) {
    store(KEY, res.session);
    store(SITES, JSON.stringify(res.sites || []));
    render();
    cfg.onChange(canWrite());
  }
  function locked() {
    var was = canWrite();
    store(KEY, null); store(SITES, null);
    render();
    if (was) cfg.onChange(false);
  }

  function unlock() {
    if (!here()) { notice('Editing works at ' + SITE_URL + ' (this copy is view-only).'); return Promise.resolve(false); }
    if (!supported()) { notice("This browser can't use Face ID passkeys."); return Promise.resolve(false); }
    return post('/auth/login/options').then(function (o) {
      return navigator.credentials.get({ publicKey: { challenge: enc.utf8(o.challenge), rpId: o.rpId, userVerification: 'required', timeout: 60000 } })
        .then(function (cred) {
          var r = cred.response;
          return post('/auth/login/verify', {
            challenge: o.challenge, id: enc.b64u(cred.rawId),
            clientDataJSON: enc.b64u(r.clientDataJSON), authenticatorData: enc.b64u(r.authenticatorData), signature: enc.b64u(r.signature)
          });
        });
    }).then(function (res) { save(res); return canWrite(); }, function (e) {
      if (e && e.name === 'NotAllowedError') return false;   // she cancelled the prompt
      notice(e && e.status === 401 ? "This device isn't set up yet. On a device that is, tap Editing on, then Add a device." : 'Unlock failed: ' + (e && e.message));
      return false;
    });
  }

  function setup(invite, label) {
    return post('/auth/register/options', { invite: invite }).then(function (o) {
      return navigator.credentials.create({ publicKey: {
        rp: { id: o.rpId, name: 'Family Holocron' },
        user: { id: enc.fromB64u(o.userId), name: label, displayName: label },
        challenge: enc.utf8(o.challenge),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        attestation: 'none', timeout: 60000
      } }).then(function (cred) {
        var r = cred.response;
        return post('/auth/register/verify', {
          invite: invite, challenge: o.challenge, id: enc.b64u(cred.rawId), label: label,
          alg: r.getPublicKeyAlgorithm(), publicKey: enc.b64u(r.getPublicKey()),
          clientDataJSON: enc.b64u(r.clientDataJSON), authenticatorData: enc.b64u(r.getAuthenticatorData())
        });
      });
    }).then(save);
  }

  function makeInvite() {
    return post('/auth/invite', {}, true).then(function (d) {
      return SITE_URL + location.pathname.replace(/^\//, '') + '#invite=' + d.invite;
    });
  }

  // ---- UI --------------------------------------------------------------------------------
  var CSS = '.fh-pill{position:fixed;left:max(12px,env(safe-area-inset-left));bottom:max(12px,env(safe-area-inset-bottom));z-index:60;' +
    'font:600 13px/1 system-ui,-apple-system,sans-serif;padding:9px 13px;border-radius:999px;border:1px solid rgba(128,128,128,.35);' +
    'background:rgba(20,22,30,.86);color:#eef1f7;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.25)}' +
    '.fh-pill.on{background:rgba(22,90,60,.9);border-color:rgba(80,220,150,.5)}' +
    '.fh-menu{position:fixed;left:max(12px,env(safe-area-inset-left));bottom:calc(max(12px,env(safe-area-inset-bottom)) + 44px);z-index:61;' +
    'background:#1b1e28;color:#eef1f7;border:1px solid rgba(128,128,128,.35);border-radius:14px;padding:6px;min-width:200px;box-shadow:0 10px 30px rgba(0,0,0,.4);font:14px system-ui,-apple-system,sans-serif}' +
    '.fh-menu button{display:block;width:100%;text-align:left;background:none;border:0;color:inherit;font:inherit;padding:11px 12px;border-radius:9px;cursor:pointer}' +
    '.fh-menu button:hover{background:rgba(255,255,255,.08)}' +
    '.fh-card{position:fixed;inset:0;z-index:70;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:16px}' +
    '.fh-card>div{background:#1b1e28;color:#eef1f7;border-radius:18px;padding:22px;max-width:380px;width:100%;font:15px/1.45 system-ui,-apple-system,sans-serif;box-shadow:0 20px 50px rgba(0,0,0,.5)}' +
    '.fh-card h2{margin:0 0 8px;font-size:19px}.fh-card p{margin:0 0 14px;color:#b7bfd0}' +
    '.fh-card input{width:100%;box-sizing:border-box;padding:11px 12px;border-radius:10px;border:1px solid #3a4052;background:#11131a;color:#eef1f7;font:inherit;margin-bottom:12px}' +
    '.fh-card button{width:100%;padding:13px;border-radius:12px;border:0;font:600 15px system-ui,-apple-system,sans-serif;cursor:pointer;margin-top:6px}' +
    '.fh-go{background:#33d68a;color:#06281a}.fh-no{background:transparent;color:#b7bfd0}';

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }

  function render() {
    if (!pill) return;
    var on = canWrite();
    pill.className = 'fh-pill' + (on ? ' on' : '');
    pill.textContent = on ? '🔓 Editing on' : (here() ? '🔒 View only · Unlock' : '🔒 View only');
    pill.setAttribute('aria-label', on ? 'Editing is on for this device. Open the menu.' : 'View only. Unlock editing with Face ID.');
    closeMenu();
  }
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }

  function notice(text) {
    var card = el('div', 'fh-card'), box = el('div');
    box.appendChild(el('p', null, text));
    var ok = el('button', 'fh-go', 'OK');
    ok.onclick = function () { card.remove(); };
    box.appendChild(ok); card.appendChild(box); document.body.appendChild(card);
  }

  function openMenu() {
    if (menu) return closeMenu();
    menu = el('div', 'fh-menu');
    var add = el('button', null, '➕ Add a device');
    add.onclick = function () {
      closeMenu();
      makeInvite().then(function (link) {
        var card = el('div', 'fh-card'), box = el('div');
        box.appendChild(el('h2', null, 'Invite a device'));
        box.appendChild(el('p', null, 'Open this link on the new phone or computer within 15 minutes. It works once.'));
        var input = el('input'); input.value = link; input.readOnly = true; box.appendChild(input);
        var share = el('button', 'fh-go', navigator.share ? 'Share link' : 'Copy link');
        share.onclick = function () {
          if (navigator.share) navigator.share({ title: 'Family Holocron', url: link }).catch(function () {});
          else { input.select(); try { navigator.clipboard.writeText(link); share.textContent = 'Copied'; } catch (e) {} }
        };
        var done = el('button', 'fh-no', 'Done');
        done.onclick = function () { card.remove(); };
        box.appendChild(share); box.appendChild(done); card.appendChild(box); document.body.appendChild(card);
      }, function (e) { if (e.status === 401) locked(); notice('Could not make an invite: ' + e.message); });
    };
    var lock = el('button', null, '🔒 Lock this device');
    lock.onclick = function () { closeMenu(); post('/auth/logout', {}, true).catch(function () {}).then(locked); };
    menu.appendChild(add); menu.appendChild(lock);
    document.body.appendChild(menu);
  }

  function inviteCard(code) {
    var card = el('div', 'fh-card'), box = el('div');
    box.appendChild(el('h2', null, 'Set up Face ID'));
    box.appendChild(el('p', null, 'This lets this device make changes on the family sites. Name it so you can tell devices apart.'));
    var input = el('input'); input.placeholder = "e.g. Steph's iPhone"; input.maxLength = 40; box.appendChild(input);
    var go = el('button', 'fh-go', 'Set up with Face ID');
    var later = el('button', 'fh-no', 'Not now');
    var clean = function () { history.replaceState(null, '', location.pathname + location.search); card.remove(); };
    go.onclick = function () {
      go.disabled = true; go.textContent = 'Waiting for Face ID…';
      setup(code, (input.value || 'Device').trim()).then(function () {
        clean(); notice('All set. This device can now make changes.');
      }, function (e) {
        go.disabled = false; go.textContent = 'Set up with Face ID';
        if (e && e.name === 'NotAllowedError') return;
        clean(); notice(e && e.status === 410 ? 'That invite has expired or was already used. Ask for a new one.' : 'Setup failed: ' + (e && e.message));
      });
    };
    later.onclick = clean;
    box.appendChild(go); box.appendChild(later); card.appendChild(box); document.body.appendChild(card);
  }

  function init(opts) {
    cfg.worker = (opts.worker || '').replace(/\/+$/, '');
    cfg.site = opts.site;
    if (opts.onChange) cfg.onChange = opts.onChange;
    var start = function () {
      var st = el('style'); st.textContent = CSS; document.head.appendChild(st);
      pill = el('button'); pill.type = 'button';
      pill.onclick = function () { canWrite() ? openMenu() : unlock(); };
      document.body.appendChild(pill);
      render();
      var m = /[#&]invite=([A-Za-z0-9_-]+)/.exec(location.hash);
      if (m && here() && supported()) inviteCard(m[1]);
      // A session can be ended elsewhere (device removed, logged out): check it quietly.
      if (token()) {
        fetch(cfg.worker + '/auth/me', { headers: headers() }).then(function (r) {
          if (r.status === 401) locked();
          else if (r.ok) r.json().then(function (d) { store(SITES, JSON.stringify(d.sites || [])); render(); });
        }).catch(function () {});
      }
    };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  }

  return { init: init, canWrite: canWrite, headers: headers, locked: locked, unlock: unlock };
})();
