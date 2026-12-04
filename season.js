// Seasonal looks: the same Thanksgiving and Christmas looks as the Home Hub
// (conflagarationman/home-hub: hub_assets/season.css and _hub_season() in status_server.py).
// The game tracker carries its own copy (game-tracker/season.js). Keep the dates the same in all
// three places.
//
// Dates (Jonny, 2026-11-19): Christmas runs November 1 through January 1, except that
// Thanksgiving takes the Thursday a week before US Thanksgiving through Thanksgiving Day.
// ?season=thanksgiving, ?season=christmas or ?season=off previews a look any day of the year.
//
// Decoration only. It sets <html data-season>, adds a soft glow and a few falling leaves or
// snowflakes behind the page (z-index -1, so never over a card), a harvest ribbon or a bulb strand
// along the top of the sticky header bar (a background layer of .appbar, so it moves with the bar
// and can't sit over anything), and an emoji after the title. It never uses body::before or
// ::after, which korok.js's forest skins own. Falling things are ::before content, not text, and
// stand still under prefers-reduced-motion. The date logic is DOM-free and tested in
// season.test.mjs. Nothing is stored or synced: progress.json, the Worker and the hub are untouched.
var TVSeason = (function () {
  // US Thanksgiving: the 4th Thursday of November.
  function thanksgivingDay(year) {
    var first = new Date(year, 10, 1).getDay();
    return 1 + (4 - first + 7) % 7 + 21;
  }
  function season(date) {
    var y = date.getFullYear(), m = date.getMonth(), d = date.getDate();
    if (m === 10) {
      var t = thanksgivingDay(y);
      if (d >= t - 7 && d <= t) return 'thanksgiving';
    }
    if (m === 10 || m === 11 || (m === 0 && d === 1)) return 'christmas';
    return '';
  }
  // null when the URL says nothing; '' for ?season=off.
  function fromQuery(search) {
    var m = /[?&]season=(off|thanksgiving|christmas)\b/.exec(search || '');
    return m ? (m[1] === 'off' ? '' : m[1]) : null;
  }

  var CSS = [
    '.season-glow,.season-fx{position:fixed;inset:0;z-index:-1;pointer-events:none}',
    '.season-fx{overflow:hidden}',
    '.season-fx i{position:absolute;top:-8vh;display:block;font-style:normal;line-height:1;animation:season-fall linear infinite}',
    '.season-fx i:nth-child(1){left:4%;font-size:22px;animation-duration:19s;animation-delay:-3s}',
    '.season-fx i:nth-child(2){left:15%;font-size:16px;animation-duration:24s;animation-delay:-14s}',
    '.season-fx i:nth-child(3){left:27%;font-size:20px;animation-duration:21s;animation-delay:-8s}',
    '.season-fx i:nth-child(4){left:38%;font-size:14px;animation-duration:27s;animation-delay:-20s}',
    '.season-fx i:nth-child(5){left:50%;font-size:18px;animation-duration:22s;animation-delay:-1s}',
    '.season-fx i:nth-child(6){left:61%;font-size:24px;animation-duration:25s;animation-delay:-11s}',
    '.season-fx i:nth-child(7){left:72%;font-size:15px;animation-duration:20s;animation-delay:-17s}',
    '.season-fx i:nth-child(8){left:83%;font-size:21px;animation-duration:23s;animation-delay:-6s}',
    '.season-fx i:nth-child(9){left:88%;font-size:17px;animation-duration:26s;animation-delay:-23s}',
    '@keyframes season-fall{0%{transform:translate(0,0) rotate(0deg)}50%{transform:translate(28px,58vh) rotate(160deg)}100%{transform:translate(-12px,118vh) rotate(320deg)}}',
    '@media (prefers-reduced-motion:reduce){.season-fx i,.appbar::before,.appbar::after{animation:none!important}',
    '  .season-fx i:nth-child(odd){top:18%}.season-fx i:nth-child(3n){top:52%}.season-fx i:nth-child(4n){top:78%}',
    // Standing still, the first one rested on the "Rebuilt from…" caption on a laptop. It waits up
    // behind the header bar instead (the other eight stay in view).
    '  .season-fx i:nth-child(1){top:8%}}',
    // Thanksgiving: warm harvest light, a thin harvest ribbon, a few leaves.
    'html[data-season="thanksgiving"] .season-glow{background:radial-gradient(60% 42% at 12% 0%,rgba(255,140,40,.24),transparent 62%),radial-gradient(52% 38% at 88% 6%,rgba(200,60,50,.18),transparent 60%),radial-gradient(46% 34% at 62% 96%,rgba(230,170,60,.16),transparent 62%)}',
    'html[data-season] h1::after{margin-left:.3em;font-size:.85em}',
    'html[data-season="thanksgiving"] .appbar{background:linear-gradient(90deg,#c8453a,#e8822a,#e9b44c,#8a9a3b,#e8822a,#c8453a) 0 0/100% 5px no-repeat,var(--bg)}',
    'html[data-season="thanksgiving"] h1::after{content:"\\1F983"}',
    'html[data-season="thanksgiving"] .season-fx i{opacity:.75}',
    'html[data-season="thanksgiving"] .season-fx i::before{content:"\\1F342"}',
    'html[data-season="thanksgiving"] .season-fx i:nth-child(3n)::before{content:"\\1F341"}',
    // Christmas: red and pine light, a strand of bulbs, slow snowflakes.
    'html[data-season="christmas"] .season-glow{background:radial-gradient(60% 42% at 12% 0%,rgba(220,50,60,.20),transparent 62%),radial-gradient(52% 38% at 88% 6%,rgba(40,160,90,.20),transparent 60%),radial-gradient(46% 34% at 62% 96%,rgba(150,200,240,.14),transparent 62%)}',
    // Christmas design pass (2026-11-28, same drawings as the hub): a wire that swags between C9
    // bulbs in the bar's top padding (two groups dim out of step) and a drawn six-armed snowflake.
    'html[data-season="christmas"] .appbar{background:url(data:image/svg+xml,<svg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%27120%27%20height=%2726%27%20viewBox=%270%200%20120%2026%27><path%20d=%27M0%203Q30%2015%2060%203Q90%2015%20120%203%27%20fill=%27none%27%20stroke=%27%235f7a62%27%20stroke-width=%271.5%27/><rect%20x=%2713%27%20y=%276.6%27%20width=%274%27%20height=%273.4%27%20rx=%271%27%20fill=%27%23667c69%27/><rect%20x=%2743%27%20y=%276.6%27%20width=%274%27%20height=%273.4%27%20rx=%271%27%20fill=%27%23667c69%27/><rect%20x=%2773%27%20y=%276.6%27%20width=%274%27%20height=%273.4%27%20rx=%271%27%20fill=%27%23667c69%27/><rect%20x=%27103%27%20y=%276.6%27%20width=%274%27%20height=%273.4%27%20rx=%271%27%20fill=%27%23667c69%27/></svg>) 0 0/92px 20px repeat-x,var(--bg)}',
    'html[data-season="christmas"] .appbar::before,html[data-season="christmas"] .appbar::after{content:"";position:absolute;left:0;right:0;top:0;height:20px;pointer-events:none;background:url(data:image/svg+xml,<svg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%27120%27%20height=%2726%27%20viewBox=%270%200%20120%2026%27><path%20d=%27M15%2010c-3.4%200-4.6%203.4-4.2%206.2.4%202.8%202.6%205.6%204.2%207.6%201.6-2%203.8-4.8%204.2-7.6.4-2.8-.8-6.2-4.2-6.2z%27%20fill=%27%23ff4d5e%27/><ellipse%20cx=%2713.4%27%20cy=%2714%27%20rx=%271.1%27%20ry=%272%27%20fill=%27%23fff%27%20opacity=%27.55%27/><path%20d=%27M75%2010c-3.4%200-4.6%203.4-4.2%206.2.4%202.8%202.6%205.6%204.2%207.6%201.6-2%203.8-4.8%204.2-7.6.4-2.8-.8-6.2-4.2-6.2z%27%20fill=%27%23ffc94a%27/><ellipse%20cx=%2773.4%27%20cy=%2714%27%20rx=%271.1%27%20ry=%272%27%20fill=%27%23fff%27%20opacity=%27.55%27/></svg>) 0 0/92px 20px repeat-x;--glow:rgba(255,120,110,.75);filter:drop-shadow(0 0 3px var(--glow)) brightness(1);animation:season-chase 3s ease-in-out infinite}',
    'html[data-season="christmas"] .appbar::after{background-image:url(data:image/svg+xml,<svg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%27120%27%20height=%2726%27%20viewBox=%270%200%20120%2026%27><path%20d=%27M45%2010c-3.4%200-4.6%203.4-4.2%206.2.4%202.8%202.6%205.6%204.2%207.6%201.6-2%203.8-4.8%204.2-7.6.4-2.8-.8-6.2-4.2-6.2z%27%20fill=%27%233fd47e%27/><ellipse%20cx=%2743.4%27%20cy=%2714%27%20rx=%271.1%27%20ry=%272%27%20fill=%27%23fff%27%20opacity=%27.55%27/><path%20d=%27M105%2010c-3.4%200-4.6%203.4-4.2%206.2.4%202.8%202.6%205.6%204.2%207.6%201.6-2%203.8-4.8%204.2-7.6.4-2.8-.8-6.2-4.2-6.2z%27%20fill=%27%235aa8ff%27/><ellipse%20cx=%27103.4%27%20cy=%2714%27%20rx=%271.1%27%20ry=%272%27%20fill=%27%23fff%27%20opacity=%27.55%27/></svg>);--glow:rgba(110,200,255,.75);animation-delay:-1.5s}',
    '@keyframes season-chase{50%{filter:drop-shadow(0 0 1px var(--glow)) brightness(.55)}}',
    'html[data-season="christmas"] h1::after{content:"\\1F384"}',
    'html[data-season="christmas"] .season-fx i{color:#fff;opacity:.8;text-shadow:0 0 6px rgba(160,200,255,.9)}',
    'html[data-season="christmas"] .season-fx i::before{content:"";display:block;width:1em;height:1em;background:currentColor;-webkit-mask:url(data:image/svg+xml,<svg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%2024%2024%27><g%20fill=%27none%27%20stroke=%27%23000%27%20stroke-width=%271.7%27%20stroke-linecap=%27round%27><path%20d=%27M12%201.5v21M12%205%209.5%202.5M12%205l2.5-2.5M12%2019l-2.5%202.5M12%2019l2.5%202.5M12%208.5l-3-2M12%208.5l3-2M12%2015.5l-3%202M12%2015.5l3%202%27%20transform=%27rotate%280%2012%2012%29%27/><path%20d=%27M12%201.5v21M12%205%209.5%202.5M12%205l2.5-2.5M12%2019l-2.5%202.5M12%2019l2.5%202.5M12%208.5l-3-2M12%208.5l3-2M12%2015.5l-3%202M12%2015.5l3%202%27%20transform=%27rotate%2860%2012%2012%29%27/><path%20d=%27M12%201.5v21M12%205%209.5%202.5M12%205l2.5-2.5M12%2019l-2.5%202.5M12%2019l2.5%202.5M12%208.5l-3-2M12%208.5l3-2M12%2015.5l-3%202M12%2015.5l3%202%27%20transform=%27rotate%28120%2012%2012%29%27/></g></svg>) center/contain no-repeat;mask:url(data:image/svg+xml,<svg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%2024%2024%27><g%20fill=%27none%27%20stroke=%27%23000%27%20stroke-width=%271.7%27%20stroke-linecap=%27round%27><path%20d=%27M12%201.5v21M12%205%209.5%202.5M12%205l2.5-2.5M12%2019l-2.5%202.5M12%2019l2.5%202.5M12%208.5l-3-2M12%208.5l3-2M12%2015.5l-3%202M12%2015.5l3%202%27%20transform=%27rotate%280%2012%2012%29%27/><path%20d=%27M12%201.5v21M12%205%209.5%202.5M12%205l2.5-2.5M12%2019l-2.5%202.5M12%2019l2.5%202.5M12%208.5l-3-2M12%208.5l3-2M12%2015.5l-3%202M12%2015.5l3%202%27%20transform=%27rotate%2860%2012%2012%29%27/><path%20d=%27M12%201.5v21M12%205%209.5%202.5M12%205l2.5-2.5M12%2019l-2.5%202.5M12%2019l2.5%202.5M12%208.5l-3-2M12%208.5l3-2M12%2015.5l-3%202M12%2015.5l3%202%27%20transform=%27rotate%28120%2012%2012%29%27/></g></svg>) center/contain no-repeat}',
    'html[data-season="christmas"] .season-fx i{text-shadow:none!important;opacity:.55!important;filter:drop-shadow(0 0 2px rgba(160,200,255,.6))}',
    'html[data-season="christmas"] .season-fx i:nth-child(even)::before{-webkit-mask:none;mask:none;border-radius:50%;width:.45em;height:.45em;filter:blur(1px)}',
    'html[data-season="christmas"] .season-fx i:nth-child(even){opacity:.4!important}',
    // This site's light theme is a toggle (<html data-theme="light">), not the system setting.
    'html[data-theme="light"][data-season="christmas"] .season-fx i{color:#3f7fc4;opacity:.95;filter:drop-shadow(0 0 2px rgba(255,255,255,.95))}'
  ].join('\n');

  function apply(doc, loc, now) {
    var q = fromQuery(loc.search);
    var s = q !== null ? q : season(now);
    if (!s) return '';
    doc.documentElement.setAttribute('data-season', s);
    var st = doc.createElement('style');
    st.textContent = CSS;
    doc.head.appendChild(st);
    var add = function () {
      var glow = doc.createElement('div'); glow.className = 'season-glow';
      var fx = doc.createElement('div'); fx.className = 'season-fx';
      fx.innerHTML = new Array(10).join('<i></i>');
      [glow, fx].forEach(function (el) { el.setAttribute('aria-hidden', 'true'); doc.body.prepend(el); });
    };
    if (doc.body) add(); else doc.addEventListener('DOMContentLoaded', add);
    return s;
  }

  if (typeof document !== 'undefined' && typeof location !== 'undefined') apply(document, location, new Date());
  return { season: season, fromQuery: fromQuery, thanksgivingDay: thanksgivingDay };
})();
