// "Coming up": which of her shows have a new episode airing in the next two weeks. DOM-free so it
// can be tested in Node (calendar.test.mjs); index.html paints it. Reads only display data
// (upcoming.json, show-meta.json) and her merged show list; never writes progress, so the
// three-place merge (page, Worker, home-hub) is untouched.
//
// Sources, best first:
//   upcoming.json  {from, to, shows: {id: [{season, ep, airDate, type}]}}, written nightly by
//                  scripts/check-new-seasons.mjs: every episode airing in the next three weeks,
//                  for her export shows and the ones she added.
//   show-meta.json nextAir: only the single next episode per show. Used when upcoming.json is
//                  missing, stale, or has nothing for a show.
// Spoiler-safe: episode numbers and dates only, never titles or overviews.
var TvCalendar = (function () {
  var DAY = 864e5;
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // 'YYYY-MM-DD' <-> a UTC-midnight timestamp, so day arithmetic never trips on DST.
  function toT(s) { var p = String(s).split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function toS(t) { return new Date(t).toISOString().slice(0, 10); }
  function addDays(s, n) { return toS(toT(s) + n * DAY); }

  // Shows the calendar follows: ones she is watching and hasn't put on hold, plus her Up next
  // list (a premiere there is worth knowing about). Finished and dropped shows stay quiet.
  function follows(g) {
    return (g.s === 'watching' && !g.dormant) || g.s === 'queue';
  }

  function isBehind(g, e, c) {
    if (g.season == null || g.season >= e.season) return false;
    var finishedPrev = g.season === e.season - 1 && c && c[g.season] && g.ep >= c[g.season];
    return !finishedPrev;
  }

  // Every episode of a followed show airing on [today, today + days - 1].
  // opts: {shows, upcoming, meta, counts (episode-counts.json), today:'YYYY-MM-DD', days:14}
  function episodes(opts) {
    var today = opts.today, days = opts.days || 14, last = addDays(today, days - 1);
    var up = (opts.upcoming && opts.upcoming.shows) || {};
    var fresh = !!(opts.upcoming && opts.upcoming.to && opts.upcoming.to >= today);
    var meta = opts.meta || {};
    var counts = opts.counts || {};
    var out = [];
    (opts.shows || []).forEach(function (g) {
      if (!follows(g)) return;
      var list = (fresh && up[g.id]) || [];
      var seen = {};
      var add = function (e, src) {
        if (!e || !e.airDate || e.airDate < today || e.airDate > last) return;
        var k = e.season + ':' + e.ep;
        if (seen[k]) return;
        seen[k] = 1;
        out.push({
          id: g.id, t: g.t, season: e.season, ep: e.ep, airDate: e.airDate,
          premiere: e.ep === 1, finale: e.type === 'finale', src: src,
          // She is still in an earlier season: say so, so a new episode does not read as "yours next".
          // Having finished the season just before it does not count as behind.
          behind: isBehind(g, e, counts[g.id])
        });
      };
      list.forEach(function (e) { add(e, 'upcoming'); });
      var m = meta[g.id];
      add(m && m.nextAir, 'meta');
    });
    out.sort(function (a, b) {
      return a.airDate < b.airDate ? -1 : a.airDate > b.airDate ? 1 : a.t.localeCompare(b.t) || a.season - b.season || a.ep - b.ep;
    });
    return out;
  }

  // Two rolling weeks starting today: [{date, dow, dayNum, month, label, isToday, isTomorrow, items}].
  function weeks(opts) {
    var eps = episodes(opts), today = opts.today, out = [[], []];
    for (var i = 0; i < 14; i++) {
      var date = addDays(today, i), d = new Date(toT(date));
      var day = {
        date: date, dow: DAYS[d.getUTCDay()], dayNum: d.getUTCDate(), month: MONTHS[d.getUTCMonth()],
        isToday: i === 0, isTomorrow: i === 1,
        label: i === 0 ? 'Tonight' : i === 1 ? 'Tomorrow' : DAYS[d.getUTCDay()] + ', ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate(),
        items: eps.filter(function (e) { return e.airDate === date; })
      };
      out[i < 7 ? 0 : 1].push(day);
    }
    return out;
  }

  // Which day to open on: tonight if anything airs, else the next day that has something.
  function firstBusy(week) {
    for (var i = 0; i < week.length; i++) if (week[i].items.length) return i;
    return 0;
  }

  // A short, warm line for the header. n = episodes this week.
  function summary(week) {
    var n = 0, shows = {};
    week.forEach(function (d) { d.items.forEach(function (e) { n++; shows[e.id] = 1; }); });
    var s = Object.keys(shows).length;
    if (!n) return 'A quiet week';
    return n + ' new episode' + (n === 1 ? '' : 's') + (s !== n ? ' across ' + s + ' show' + (s === 1 ? '' : 's') : '');
  }

  // Empty states: no new episodes is good news for the backlog, said kindly.
  var QUIET_DAY = [
    'Nothing new airs this day. A fine night for the backlog.',
    'No new episodes this day. As you wish: pick anything from Ready to watch.',
    'A quiet night on the schedule. Perfect for a rewatch.'
  ];
  var QUIET_WEEK = 'No new episodes this week. Your shows are resting, and Ready to watch has plenty.';
  function quietLine(date) {
    return QUIET_DAY[toT(date) / DAY % QUIET_DAY.length];
  }

  return { episodes: episodes, weeks: weeks, firstBusy: firstBusy, summary: summary, follows: follows,
    quietLine: quietLine, QUIET_WEEK: QUIET_WEEK, addDays: addDays };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TvCalendar;
