// Tonight: the look of Steph's log since 2026-12. A poster deck of what she could put on right now, one
// big button, and a page that dims itself late in the evening.
//
// THE OLD PAGE IS KEPT, ON PURPOSE, so this can be rolled back:
//   - one device: "Use the old look" at the foot of the page (localStorage tv_look = classic|tonight)
//   - everyone:   set EVERYONE below to 'classic' (it beats what each device saved; '' = let them choose)
//   - one visit:  index.html?look=classic
// It only draws. Every tap goes through the same functions as the old cards (markWatched, markFinished,
// undo, openRecap...), so progress, sync, the Worker and the hub are untouched.
//
// Spoiler rule: numbers only. Never an episode title, and never anything past her next episode.
//
// Loaded in <head> so the look is set before first paint. The first block is DOM-free and tested in
// Node (tonight.test.mjs). Styles: tonight.css, all scoped to html[data-look="tonight"].
var Tonight = (function () {
  'use strict';
  var DEFAULT_LOOK = 'tonight';
  var EVERYONE = '';
  var KEY = 'tv_look', DECK = 8, EAGER = 2, ROWS = 3, AWAY_MS = 30 * 60 * 1000;

  function pickLook(query, stored, everyone) {
    var m = /[?&]look=(classic|tonight)\b/.exec(query || '');
    if (m) return m[1];
    if (everyone) return everyone;
    return stored === 'classic' || stored === 'tonight' ? stored : DEFAULT_LOOK;
  }
  // 9 PM to 5 AM: most of her logging is 10 PM to 2 AM.
  function isNight(hour) { return hour >= 21 || hour < 5; }
  // The deck holds still while she uses it (marking a show would otherwise re-sort it to the front under
  // her thumb). Shows already there keep their place, `keep` says which may stay, new ones join the end.
  function settle(before, ready, keep, size) {
    var out = before.filter(function (id) { return ready.indexOf(id) >= 0 || keep(id); });
    var room = size - out.filter(function (id) { return ready.indexOf(id) >= 0; }).length;   // a show that is only kept takes no ready show's place
    ready.forEach(function (id) { if (room > 0 && out.indexOf(id) < 0) { out.push(id); room--; } });
    return out;
  }
  // Is (season, ep) the end of that season? Only with a known count and nothing later in it still to air.
  function endsSeason(counts, season, ep, upcoming) {
    if (!counts || !counts[season] || ep !== counts[season]) return false;   // past a stale count is not another finale
    return !(upcoming && upcoming.season === season && upcoming.ep > ep);
  }
  // The badge on a poster: her show has something that aired in the last week and is ahead of her.
  function badge(last, g, today) {
    if (!last || !/^\d{4}-\d\d-\d\d$/.test(last.airDate) || last.season == null || g.season == null || g.ep == null) return '';
    if (!(last.season > g.season || (last.season === g.season && last.ep > g.ep))) return '';
    var day = function (s) { var p = s.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5; };
    var ago = day(today) - day(last.airDate);
    if (ago < 0 || ago > 7) return '';
    if (last.season > g.season) return 'New season';
    return ago === 0 ? 'New today' : ago === 1 ? 'New yesterday' : 'New this week';
  }
  var api = { DEFAULT_LOOK: DEFAULT_LOOK, pickLook: pickLook, isNight: isNight, settle: settle, endsSeason: endsSeason, badge: badge };
  if (typeof document === 'undefined') return api;

  // ─── Which look, and night ────────────────────────────
  var root = document.documentElement, $ = function (id) { return document.getElementById(id); };
  function stored() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  // A stylesheet that didn't arrive (scripts wait for it, so this is known here) means the old look.
  function styled() { return getComputedStyle(document.documentElement).getPropertyValue('--look-css').trim() === '2'; }
  var bare = !styled(), look = bare ? 'classic' : pickLook(location.search, stored(), EVERYONE);
  function on() { return look === 'tonight'; }
  function tick() {
    root.toggleAttribute('data-night', on() && isNight(new Date().getHours()));
    var tc = $('theme-color');
    if (tc && root.getAttribute('data-theme') !== 'light') tc.setAttribute('content', root.hasAttribute('data-night') ? '#07080d' : '#12141c');
  }
  root.setAttribute('data-look', look);
  tick();
  setInterval(tick, 60000);
  function setLook(name) {
    moving = stale = false; pending = null;
    look = name;
    try { localStorage.setItem(KEY, name); } catch (e) {}
    root.setAttribute('data-look', name);
    tick(); paintSwitch(); placeOverview(); wLast = ''; render(); window.scrollTo(0, 0);
  }
  function paintSwitch() { var b = $('look-switch'); if (b && !EVERYONE) b.textContent = on() ? 'Use the old look' : 'Use the new look'; }
  function find(open) {
    root.toggleAttribute('data-find', open);
    $('find-toggle').setAttribute('aria-expanded', String(open));
    if (open) { window.scrollTo(0, 0); $('search').focus(); } else clearFilters();
  }

  // ─── Paint ────────────────────────────────────────────
  var deck = [], cur = null, touched = false, acted = {}, curtain = {}, shows = {}, drawn = null, epDrawn = '', listsOpen = false, hiddenAt = 0;
  var spot = function (g) { return g.season + ':' + g.ep; };
  var closed = function (g) { return !!g && curtain[g.id] === spot(g); };   // undo or an edit moves her spot, which opens it again
  var poster = function (g, size) { return POSTERS[g.id] ? 'https://image.tmdb.org/t/p/' + size + POSTERS[g.id] : ''; };

  // Records arrive by sync and are written into HTML below, so only plain numbers get this far.
  function sound(g) { return [g.id, g.season, g.ep].every(function (n) { return n == null || Number.isFinite(n); }) && g.id != null; }
  // A custom show's episode count may be stale: only the page's own rollover rule can say its season is over.
  function ends(g, season, ep) {
    return g.custom ? nextEpisode(Object.assign({}, g, { season: season, ep: ep })).season > season : endsSeason(EPISODE_COUNTS[g.id], season, ep, upcomingEpisode(g));
  }
  function paint(ready, paused, all, filtering) {
    pending = null; stale = false;
    tick();
    $('tonight').hidden = filtering;
    if (filtering) { moving = false; return; }
    shows = {};
    all = all.filter(sound); ready = ready.filter(sound);
    all.forEach(function (g) { shows[g.id] = g; });
    var ids = ready.map(function (g) { return g.id; });
    deck = settle(touched ? deck : [], ids, function (id) { return touched && acted[id] && shows[id] && shows[id].s === 'watching' && !shows[id].dormant; }, DECK);
    if (deck.indexOf(cur) < 0 || !touched) cur = deck.length ? deck[0] : null;
    paintDeck();
    paintNow();
    paintRows(ready.filter(function (g) { return deck.indexOf(g.id) < 0; }), paused.length);
  }
  function paintDeck() {
    var el = $('tn-deck'), key = deck.map(function (id) { return id + (POSTERS[id] || ''); }).join();
    if (key !== drawn) {
      // Catching up can add a ready show. Keep the current snap target and its animation.
      var append = drawn && key.indexOf(drawn + ',') === 0;
      var start = append ? el.childElementCount : 0;
      var html = deck.slice(start).map(function (id, k) {
        var g = shows[id], src = poster(g, 'w342'), color = posterColor(g.t);
        return '<button type="button" class="tn-p" data-id="' + id + '" data-fkey="tnp-' + id + '" aria-label="' + esc(g.t) + '"><span class="tn-letter" style="background:' + color + '18;color:' + color + '">' + esc(g.t) + '</span>'
          + (src ? '<img src="' + esc(src) + '" alt="" width="342" height="513" decoding="async"' + (start + k < EAGER ? ' fetchpriority="high"' : ' loading="lazy" fetchpriority="low"') + ' onerror="this.remove()"><span class="tn-shade"></span>' : '')
          + '<span class="tn-new"></span><span class="tn-stamp" aria-hidden="true">WATCHED</span><span class="tn-cur a"></span><span class="tn-cur b"></span><span class="tn-end"><b>The end</b><span></span></span></button>';
      }).join('');
      if (append) el.insertAdjacentHTML('beforeend', html);
      else {
        var replacing = !!el.querySelector('button');
        el.innerHTML = html;
        if (replacing && cur != null) center(cur, true);
      }
      drawn = key;
      // The poster she is looking at and the one peeking in come first; the rest load as she swipes.
      for (var i = start; i < Math.min(EAGER, el.children.length); i++) {
        var img = el.children[i].querySelector('img');
        if (img && img.decode) img.decode().catch(function () {});
      }
    }
    el.querySelectorAll('.tn-p').forEach(paintPoster);
  }
  function paintPoster(p) {
    var g = shows[p.dataset.id], fin = closed(g), counts = EPISODE_COUNTS[g.id];
    var last = (SHOW_META[g.id] || {}).lastAired, b = badge(last, g, todayStr());
    if (b && loadDismissed().includes(releaseKey({ id: g.id, season: last.season, ep: last.ep }))) b = '';   // dismissed in the old look
    p.classList.toggle('fin', fin);
    p.querySelector('.tn-new').textContent = b;
    if (fin) p.querySelector('.tn-end span').textContent = 'Season ' + g.season + (counts && counts[g.season] ? ', ' + counts[g.season] + ' episodes' : '');
  }
  function paintNow() {
    var g = shows[cur], big = $('tn-big');
    $('tn-now').classList.toggle('none', !g);
    $('tn-tools').hidden = !g;
    if (!g) {
      $('tn-title').textContent = "You're all caught up";
      $('tn-ep').textContent = 'Nothing waiting tonight.';
      $('tn-dots').innerHTML = ''; big.hidden = true; epDrawn = '';
      return;
    }
    var fin = closed(g), caught = isCaughtUp(g), n = nextEpisode(g), counts = EPISODE_COUNTS[g.id], up = upcomingEpisode(g), html, act = 'watch';
    if (caught && !isWaiting(g)) { html = '<b>That was the last one</b>'; act = 'finish'; }
    else if (caught) { html = '<b>' + (fin ? 'Season ' + g.season + ' finished' : 'Caught up') + '</b>' + (up ? ' S' + esc(up.season) + ' E' + esc(up.ep) + ' airs ' + esc(fmtDateShort(up.airDate)) : ''); act = 'next'; }
    else if (fin) { html = '<b>Season ' + g.season + ' finished</b>'; act = deck.length < 2 ? 'open' : 'next'; }
    else {
      var on1 = watchServices(g)[0];
      html = 'Next: <b class="tn-roll">S' + n.season + ' E' + n.ep + '</b>' + (on1 ? ' on ' + esc(on1) : '') + (ends(g, n.season, n.ep) ? ', the finale' : '');
    }
    var key = cur + ':' + html;
    if (key !== epDrawn) {
      $('tn-title').textContent = g.t;
      $('tn-ep').innerHTML = html;
      if (epDrawn.indexOf(cur + ':') === 0) { var r = $('tn-ep').querySelector('.tn-roll'); if (r) r.classList.add('in'); }
      epDrawn = key;
    }
    var season = act === 'watch' ? n.season : g.season, total = counts && counts[season], done = act === 'watch' ? n.ep - 1 : g.ep;
    $('tn-dots').innerHTML = total && total <= 30 ? Array.from({ length: total }, function (_, i) { return '<i' + (i < done ? ' class="on"' : '') + '></i>'; }).join('') : '';
    big.hidden = act === 'next' && deck.length < 2;
    big.dataset.act = act;
    big.textContent = act === 'watch' ? '✓ I watched this, bitch!' : act === 'finish' ? '✓ Mark finished' : act === 'open' ? 'Start the next season' : 'Next show';
    if ($('tn-recap')) $('tn-recap').hidden = !(act === 'watch' && g.season != null && g.ep != null && getTmdbId(g.id));
  }
  function paintRows(rest, onHold) {
    $('tn-also').hidden = !rest.length;
    $('tn-rows').innerHTML = rest.slice(0, ROWS).map(function (g) {
      var n = nextEpisode(g), src = poster(g, 'w92');
      return '<div class="tn-row"><button type="button" class="tn-row-go" data-tool="episodes" data-id="' + g.id + '"><span class="tn-mini">' + (src ? '<img src="' + esc(src) + '" alt="" width="34" height="50" loading="lazy" onerror="this.remove()">' : '') + '</span><span><b>' + esc(g.t)
        + '</b><small>Next: S' + n.season + ' E' + n.ep + '</small></span></button><button type="button" class="tn-tick" data-fkey="tnt-' + g.id + '" data-tick="' + g.id + '" aria-label="I watched ' + esc(g.t) + ' S' + n.season + ' E' + n.ep + '">✓</button></div>';
    }).join('');
    var more = Math.max(0, rest.length - ROWS), all = $('all-toggle');
    all.setAttribute('aria-expanded', String(listsOpen));
    all.querySelector('.lbl').textContent = listsOpen ? 'Hide the full list' : 'Everything I follow' + (more || onHold ? ' (' + [more ? more + ' more ready' : '', onHold ? onHold + ' on hold' : ''].filter(Boolean).join(', ') + ')' : '');
  }

  // ─── Moves ────────────────────────────────────────────
  function calm() { return matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function card(id) { return document.querySelector('.tn-p[data-id="' + id + '"]'); }
  function center(id, quick) {
    var d = $('tn-deck'), p = card(id);
    if (p) d.scrollTo({ left: p.offsetLeft - (d.clientWidth - p.offsetWidth) / 2, behavior: quick || calm() ? 'instant' : 'smooth' });
  }
  function watched(id) {
    touched = true; acted[id] = 1;
    markWatched(id, function (g) {
      if (!sound(g)) return render();
      if (ends(g, g.season, g.ep)) curtain[id] = spot(g);
      if (id !== cur) return render();   // a row can move into the deck
      shows[id] = g;
      var p = card(id);
      if (!closed(g) && !calm()) {
        var stamp = p.querySelector('.tn-stamp');
        stamp.replaceWith(stamp.cloneNode(true));   // restart without forcing layout
        p.classList.add('go');
      }
      paintPoster(p); paintNow();
      // Save and undo are synchronous. Give the feedback a frame before updating the rest.
      if (isCaughtUp(g) || listsOpen) pending = render;
      else if (!pending) pending = renderWatched;
      if (!refresh) refresh = requestAnimationFrame(function () {
        refresh = requestAnimationFrame(function () { refresh = 0; flush(); });
      });
    });
  }
  function reopen(id) { delete curtain[id]; paintDeck(); paintNow(); }
  function nextShow() {
    var i = deck.indexOf(cur), n = deck.length;
    for (var k = 1; k <= n; k++) { var id = deck[(i + k) % n]; if (!closed(shows[id]) && !isCaughtUp(shows[id])) return center(id); }
    if (closed(shows[cur]) && !isCaughtUp(shows[cur])) return reopen(cur);   // nothing else is waiting: carry on with this one
    center(deck[(i + 1) % n]);
  }
  // A link to a show elsewhere on the page (the calendar): true if the deck could bring it forward.
  function go(id) {
    if (!on() || $('tonight').hidden || deck.indexOf(id) < 0) return false;
    touched = true;
    window.scrollTo({ top: 0, behavior: calm() ? 'instant' : 'smooth' });
    center(id);
    return true;
  }
  // Equal pitches and symmetric end padding put the first and last snaps at the limits.
  var moving = false, refresh = 0, pending = null;
  var stale = false;   // another device's changes are in, but not on screen yet
  api.deferRefresh = function (fn) {
    if (moving) { pending = fn; stale = true; }
    return moving;
  };
  // A tap means what she can see. If a sync is waiting, show it first; then a tap in the deck or the rows
  // only counts if the words she tapped under still say the same thing. The full list's cards wait for a second tap.
  function current(e) {
    if (!stale) return;
    var b = e.target.closest('#tonight button'), row = b && b.dataset.tick;
    if (!b && !e.target.closest('.card')) return;
    var says = function () {
      if (!row) return cur + '|' + epDrawn + '|' + $('tn-big').dataset.act;
      var t = document.querySelector('.tn-tick[data-tick="' + row + '"]');
      return t && t.getAttribute('aria-label');
    };
    var before = says();
    moving = false; flush();   // the next scroll event turns moving back on
    if (b && says() === before) return;
    e.stopPropagation(); e.preventDefault();
  }
  function flush() {
    if (moving || !pending) return;
    var fn = pending; pending = null;
    fn();
  }
  function selectCenter() {
    var d = $('tn-deck'), range = d.scrollWidth - d.clientWidth;
    if (!range || deck.length < 2) return;
    var i = Math.round((deck.length - 1) * d.scrollLeft / range);
    var id = deck[Math.max(0, Math.min(deck.length - 1, i))];
    if (id !== cur) { cur = id; touched = true; paintNow(); }
  }
  function settled() {
    moving = false;
    if (on() && !$('tonight').hidden) selectCenter();
    flush();
  }
  // The words change as the next poster crosses the middle: one small paint in a box that keeps its size.
  function watchDeck(d) {
    var nativeEnd = 'onscrollend' in d, timer, held = false, frame = 0;
    d.addEventListener('scroll', function () {
      if (!frame) frame = requestAnimationFrame(function () { frame = 0; if (moving && on() && !$('tonight').hidden) selectCenter(); });
    }, { passive: true });
    function afterPause() {
      clearTimeout(timer);
      if (moving && !held) timer = setTimeout(settled, 100);
    }
    if (nativeEnd) {
      d.addEventListener('scroll', function () { moving = true; }, { passive: true });
      return d.addEventListener('scrollend', settled);
    }
    d.addEventListener('scroll', function () { moving = true; afterPause(); }, { passive: true });
    // Older Safari can pause while a finger stays down. Native panning cancels pointers.
    function touch(e) { held = !!e.targetTouches.length; afterPause(); }
    ['touchstart', 'touchend', 'touchcancel'].forEach(function (name) {
      d.addEventListener(name, touch, { passive: true });
    });
  }
  function tap(e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.id === 'look-switch') return setLook(on() ? 'classic' : 'tonight');
    if (b.id === 'find-toggle') return find(!root.hasAttribute('data-find'));
    if (b.id === 'all-toggle') { listsOpen = !listsOpen; root.toggleAttribute('data-lists', listsOpen); return render(); }
    if (b.id === 'tn-big') return b.dataset.act === 'watch' ? watched(cur) : b.dataset.act === 'finish' ? markFinished(cur) : b.dataset.act === 'open' ? reopen(cur) : nextShow();
    if (b.dataset.tick) return watched(Number(b.dataset.tick));
    var id = Number(b.dataset.id) || cur;
    if (b.classList.contains('tn-p')) {
      if (id !== cur) return center(id);
      if (closed(shows[id])) return reopen(id);
      return openEpisodes(id);
    }
    if (b.dataset.tool === 'recap') openRecap(id);
    else if (b.dataset.tool === 'episodes') openEpisodes(id);
    else if (b.dataset.tool === 'edit') openEdit(id);
  }
  api.start = function () {
    if (bare) return ['tonight', 'find-toggle', 'all-toggle', 'find-any', 'look-switch'].forEach(function (id) { if ($(id)) $(id).style.display = 'none'; });
    paintSwitch();
    document.addEventListener('click', current, true);
    document.addEventListener('click', tap);
    watchDeck($('tn-deck'));
    // Capture: the day button is redrawn by its own handler before a bubbling listener would see it.
    $('cal-strip').addEventListener('click', function (e) { if (e.target.closest('.cal-d')) $('coming-up').classList.add('picked'); }, true);
  };
  // Back after a while: a fresh evening, so let the deck re-sort.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    tick();
    if (document.querySelector('dialog[open]')) return;   // never redraw behind something she has open
    if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) { touched = false; acted = {}; curtain = {}; drawn = null; if (on() && SH.length) renderKeepingPosition(); }
  });

  api.on = on; api.paint = paint; api.go = go; api.setLook = setLook;
  api.lists = function () { return !on() || listsOpen; };
  return api;
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Tonight;
