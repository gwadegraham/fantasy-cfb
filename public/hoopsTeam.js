// The basketball team page (#494). Renders GET /hoops/teams/:id/page.
//
// Built around how college basketball reads a team: the TEAM SHEET — wins
// and losses by quadrant, the selection committee's own view — and where
// the wins came from, because road wins are the currency. Each quadrant
// shows what a win there pays in this league, since that is the number a
// manager actually cares about.

(function () {
    var root = document.getElementById('hoops-team');
    if (!root) return;

    // Formatting, tabs, name fitting and loading come from the shared kit.
    var kit = window.ccSportPage;
    var esc = kit.esc, fixed = kit.fixed, record = kit.record;
    function venueMark(v) { return v === 'home' ? 'vs' : v === 'away' ? '@' : 'N'; }
    function won(g) { return g.us > g.them; }
    // A past season's page links on to the same season of each opponent.
    function teamHref(id) {
        return '/hoops/team/' + encodeURIComponent(id) + (data && data.past ? '?season=' + encodeURIComponent(data.season) : '');
    }
    // The season this page was asked for (?season=), or '' for the current one.
    var ASKED = (function () {
        var m = /[?&]season=(\d{4})(?:&|$)/.exec(window.location.search || '');
        return m ? m[1] : '';
    })();
    function seasonLabel(y) { return (y - 1) + '\u2013' + String(y).slice(-2); }

    // Every season this team has a schedule for (#659's backfill), newest
    // first. Links, not buttons: each season is its own page and URL.
    function seasonPills(d) {
        if (!d.seasons || d.seasons.length < 2) return '';
        return '<nav class="ht-seasons" aria-label="Season">' + d.seasons.map(function (y) {
            var href = '/hoops/team/' + encodeURIComponent(d.team.id) + (y === d.currentSeason ? '' : '?season=' + y);
            return '<a class="ht-season' + (y === d.season ? ' on' : '') + '" href="' + href + '"'
                + (y === d.season ? ' aria-current="page"' : '') + '>' + seasonLabel(y) + '</a>';
        }).join('') + '</nav>';
    }

    // A to-scale-in-spirit full court, drawn as thin strokes and stood on
    // end so one basket sits behind the name and half court runs along the
    // bottom of the hero. Coordinates are the source icon's 512-unit grid,
    // transposed.
    function court() {
        function end(m) {
            var X = function (x) { return m ? +(512 - x).toFixed(2) : x; };
            var sw = m ? 0 : 1;
            return '<path d="M' + X(8.35) + ' 128A128 128 0 0 ' + sw + ' ' + X(8.35) + ' 384"/>'
                + '<path d="M' + X(8.35) + ' 218.4H' + X(99.23) + 'M' + X(8.35) + ' 293.9H' + X(99.23) + '"/>'
                + '<path d="M' + X(84.08) + ' 218.4V293.9"/>'
                + '<path d="M' + X(99.23) + ' 218.4A37.75 37.75 0 0 ' + sw + ' ' + X(99.23) + ' 293.9"/>';
        }
        return '<svg class="ht-court" viewBox="97 0 318 512" fill="none" stroke="#fff" stroke-width="1.5" aria-hidden="true">'
            + '<g transform="matrix(0 1 1 0 0 0)">'
            + '<rect x="8.35" y="106.07" width="495.3" height="299.86"/>'
            + '<path d="M256 106.07V405.93"/><circle cx="256" cy="256" r="53.1"/>'
            + end(false) + end(true) + '</g></svg>';
    }

    // How the team plays, in two plain words (#542). Before this season has
    // enough games the tags describe LAST season's team, and say so.
    function styleTags(st) {
        if (!st || !st.tags || !st.tags.length) return '';
        return '<div class="ht-tags">' + st.tags.map(function (g) {
            return '<span class="ht-tag"' + (g.detail ? ' title="' + esc(g.detail) + '"' : '') + '>' + esc(g.label) + '</span>';
        }).join('')
            + (st.lastSeason ? '<span class="ht-tags-src">from ' + esc(st.label) + '</span>' : '')
            + '</div>';
    }

    function hero(d, done) {
        var t = d.team, pre = d.preseason;
        var conf = done.filter(function (g) { return g.conferenceGame; });
        var q1 = done.filter(function (g) { return g.quadrant === 1; });
        var chips = '';
        if (d.net) chips += '<span class="sp-chip" title="NET: NCAA">NET <b>#' + esc(d.net.rank) + '</b></span>';
        var tr = d.torvik;
        if (tr && tr.rank != null) {
            // Two rankings, both named (#639): T-Rank and the AP poll, the
            // number beside every name and in the ESPN preview. T-Rank is
            // TODAY's (the newest weekly snapshot) — it used to be the
            // October preseason import, a month stale by December. Neither
            // is what grades a quadrant (a Torvik/CBBD blend, then the NET),
            // which each Q chip shows, so the tip no longer claims T-Rank
            // sets them.
            chips += '<span class="sp-chip ht-trank"'
                + kit.qtipAttrs((tr.current ? 'T-Rank today.' : 'Preseason T-Rank.')
                    + ' Quadrants use the rank shown on each Q chip. AP is the poll.')
                + '>T-Rank <b>#' + esc(tr.rank) + '</b> <i class="ht-info" aria-hidden="true">ⓘ</i></span>';
        }
        if (d.apRank) chips += '<span class="sp-chip ht-ap">AP <b>#' + esc(d.apRank) + '</b></span>';
        if (pre && pre.projectedRecord) chips += '<span class="sp-chip">Torvik proj. <b>' + esc(pre.projectedRecord) + '</b></span>';
        var sub = [t.mascot, t.conference, t.venue].filter(Boolean).map(esc).join(' · ');
        var tags = styleTags(d.style);
        return '<section class="sp-hero team ht-hero"' + (t.color ? ' style="--team:' + esc(t.color) + '"' : '') + '>' + court()
            + '<div class="ht-id">' + (t.logo ? '<img class="ht-logo" src="' + esc(t.logo) + '" alt="">' : '')
            + '<div><div class="ht-school">' + esc(t.school).toUpperCase() + '</div>'
            + '<div class="ht-mascot">' + sub + '</div>'
            + (chips ? '<div class="ht-chips">' + chips + '</div>' : '') + tags + '</div></div>'
            + '<div class="ht-rec">'
            + '<div><div class="n">' + record(done) + '</div><div class="l">Overall</div></div>'
            + (t.conference ? '<div><div class="n">' + record(conf) + '</div><div class="l">' + esc(t.conference) + '</div></div>' : '')
            + (d.past ? '' : '<div><div class="n">' + record(q1) + '</div><div class="l">vs Q1</div></div>')
            + '</div></section>';
    }

    function ownerStrip(d, done, upcoming) {
        if (!d.owner) return '';
        var banked = done.reduce(function (s, g) { return s + (g.points || 0); }, 0);
        var vals = d.quadrantValues || {};
        var table = upcoming.reduce(function (s, g) { return s + (vals[g.quadrant] || 0); }, 0);
        // Not a game long past its tip with no final (cancelled, or a result
        // still to arrive), as Next up skips it: it would sit in the risk
        // all season.
        var now = Date.now();
        var risk = upcoming.filter(function (g) { return !(g.startDate && now - new Date(g.startDate).getTime() > STALE_TIP_MS); })
            .reduce(function (s, g) { return s + q4LossOf(d, g); }, 0);
        var q1Left = upcoming.filter(function (g) { return g.quadrant === 1; }).length;
        var name = d.owner.franchiseName || d.owner.name || d.owner.firstName || 'A manager';
        return '<div class="ht-own"><div class="who">On <b>' + esc(name) + '</b>’s roster'
            + (upcoming.length ? '<br><span class="sub">' + q1Left + ' Q1 game' + (q1Left === 1 ? '' : 's')
                + ' left · up to <b>+' + table + '</b> still on the table'
                + (risk ? ' · <span class="ht-loss">' + minus(Math.round(risk * 10) / 10) + '</span> if every Q4 is lost' : '') + '</span>' : '')
            + '</div><div class="pts"><div class="n" data-countup="' + banked + '" data-sign="+">' + (banked > 0 ? '+' : '') + banked + '</div><div class="l">pts banked</div></div></div>';
    }

    // "Dec 10" from the NET's Through Games day — stored as an Eastern
    // calendar day at UTC midnight, so it is read in UTC.
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    function netDay(iso) {
        var t = new Date(iso);
        return isNaN(t.getTime()) ? '' : MONTHS[t.getUTCMonth()] + ' ' + t.getUTCDate();
    }
    function wl(r) { return r ? r.w + '–' + r.l : '—'; }

    // The official NCAA team sheet (#533): NET rank and Quad 1-4 records as
    // ncaa.com shows them today. Credited, and kept apart from the tiles
    // above: NCAA re-sorts its quadrants daily on the current NET, while
    // ours are banked at the rank an opponent held when the game was played.
    function netSheet(d) {
        var n = d.net;
        if (!n) return '';
        var through = n.throughGames ? netDay(n.throughGames) : '';
        return '<h2 class="sp-h">Official NET<small>NET: NCAA' + (through ? ' · through ' + esc(through) : '') + '</small></h2>'
            + '<div class="sp-card ht-net"><div class="ht-net-c ht-net-rk"><b>#' + esc(n.rank) + '</b><small>NET</small></div>'
            + (n.quads || []).map(function (r, i) {
                return '<div class="ht-net-c"><b>' + wl(r) + '</b><small>Quad ' + (i + 1) + '</small></div>';
            }).join('') + '</div>'
            + '<p class="ht-explain">NCAA sorts its quadrants by today’s NET, so they shift as opponents rise and fall. The tiles above are banked at the rank an opponent held the week the game was played.</p>';
    }

    // The team sheet, phone-first: four tiles in a row — each quadrant's
    // record and what a win there pays — and ONE list under them, for the
    // tile that is selected. Four full lists side by side was the longest
    // stretch of the page on a phone.
    function sheet(d) {
        var vals = d.quadrantValues;
        var h = '<div class="ht-tiles" role="tablist" aria-label="Quadrants">';
        [1, 2, 3, 4].forEach(function (q) {
            var done = d.games.filter(function (g) { return g.quadrant === q && g.final; });
            var left = d.games.filter(function (g) { return g.quadrant === q && !g.final; }).length;
            // A Q4 win pays nothing, but a Q4 loss can cost (the league's
            // opt-in penalty): say that instead of "no pts".
            var lossQ4 = q === 4 && vals && typeof vals.q4Loss === 'number' && vals.q4Loss < 0;
            var lossTxt = lossQ4 ? String(vals.q4Loss).replace('-', '−') : '';
            var pay = vals && vals[q] != null
                ? (vals[q] ? '+' + vals[q] + (lossTxt ? ' / ' + lossTxt : ' a win') : lossTxt ? lossTxt + ' a loss' : 'no pts') : '';
            h += '<button type="button" role="tab" class="ht-tile ht-q' + q + (state.q === q ? ' on' : '') + '" data-q="' + q + '"'
                + ' aria-selected="' + (state.q === q) + '">'
                + '<span class="ht-tile-q">Q' + q + '</span>'
                + '<span class="ht-tile-wl">' + (done.length ? record(done) : '—') + '</span>'
                + '<span class="ht-tile-sub">' + (pay || '&nbsp;') + '</span>'
                + (left ? '<span class="ht-tile-left">' + left + ' left</span>' : '<span class="ht-tile-left">&nbsp;</span>')
                + '</button>';
        });
        h += '</div>';
        var games = d.games.filter(function (g) { return g.quadrant === state.q; });
        h += '<div class="sp-card ht-qlist">';
        if (!games.length) h += '<div class="sp-empty">No Q' + state.q + ' games on the schedule.</div>';
        games.forEach(function (g) { h += gameRow(d, g); });
        h += '</div><p class="ht-explain">Quadrants are the selection committee\'s yardstick: the opponent\'s rank, adjusted for where the game was played. Banked at time of play.</p>';
        return h;
    }

    function splits(done) {
        if (!done.length) return '';
        var by = function (v) { return record(done.filter(function (g) { return g.venue === v; })); };
        var streak = '', n = 0;
        for (var i = done.length - 1; i >= 0; i--) {
            var r = won(done[i]) ? 'W' : 'L';
            if (!streak) streak = r;
            if (r !== streak) break;
            n++;
        }
        var margin = done.reduce(function (s, g) { return s + g.us - g.them; }, 0) / done.length;
        var cell = function (n, l, cls) {
            return '<div class="ht-sp' + (cls ? ' ' + cls : '') + '"><div class="n">' + n + '</div><div class="l">' + l + '</div></div>';
        };
        return '<h2 class="sp-h">Splits</h2><div class="ht-splits">'
            + cell(by('home'), 'Home') + cell(by('away'), 'Road', 'road') + cell(by('neutral'), 'Neutral')
            + cell(record(done.slice(-10)), 'Last 10') + cell(streak + n, 'Streak')
            + cell((margin > 0 ? '+' : '') + margin.toFixed(1), 'Margin') + '</div>';
    }

    // Today's ratings (the newest weekly snapshot), else the preseason
    // import's — the same numbers as the T-Rank chip and the game tape.
    function efficiency(d) {
        var p = d.torvik;
        if (!p || p.adjOE == null || p.adjDE == null) return '';
        var pct = function (x) { return Math.max(2, Math.min(100, Math.round(x))); };
        var row = function (label, width, value, sub) {
            return '<div class="ht-eff-row"><span>' + label + '</span><div class="ht-bar"><i style="width:' + pct(width) + '%"></i></div>'
                + '<span class="v">' + value + '<small>' + sub + '</small></span></div>';
        };
        var of = p.ratedTeams ? ' of ' + p.ratedTeams : '';
        return '<h2 class="sp-h">Efficiency<small>' + (p.current ? 'Today' : 'Preseason') + ' · points per 100 possessions</small></h2><div class="sp-card ht-eff">'
            + row('Offense', (p.adjOE - 90) / 35 * 100, fixed(p.adjOE, 1), p.oeRank ? '#' + p.oeRank + of : '')
            + row('Defense', (125 - p.adjDE) / 35 * 100, fixed(p.adjDE, 1), p.deRank ? '#' + p.deRank + of : '')
            + row('Net', ((p.adjOE - p.adjDE) + 10) / 45 * 100, (p.adjOE >= p.adjDE ? '+' : '') + fixed(p.adjOE - p.adjDE, 1),
                p.barthag != null ? 'barthag ' + String(Math.round(p.barthag * 1000) / 1000).replace(/^0/, '') : '')
            + '<div class="ht-foot">Lower is better on defense.</div></div>';
    }

    // Dean Oliver's FOUR FACTORS: the four things that decide a basketball
    // game — shooting, turnovers, offensive rebounding, getting to the line.
    // Exactly those four, each named in plain words with what it measures,
    // ours against what opponents did. The edge marks the better side; for
    // turnovers lower is better, so the comparison flips.
    var FACTORS = [
        { key: 'efgPct', name: 'Shooting', what: 'Field-goal % with a three worth 1.5 makes', up: true },
        { key: 'tovRatio', name: 'Ball security', what: 'Turnovers per 100 possessions — lower is better', up: false, scale: 100 },
        { key: 'orbPct', name: 'Second chances', what: 'Share of their own misses they rebound', up: true },
        { key: 'ftRate', name: 'Getting to the line', what: 'Free throws tried per 100 shots', up: true }
    ];
    function fourFactors(s) {
        var t = s.team || {}, o = s.opponent || {};
        var h = '<div class="ht-ff">'
            + '<div class="ht-ff-head"><span></span><span>' + esc(state.school) + '</span><span>Opp.</span></div>';
        FACTORS.forEach(function (f) {
            var a = t[f.key], b = o[f.key];
            if (f.scale && a != null) a *= f.scale;
            if (f.scale && b != null) b *= f.scale;
            var better = a == null || b == null ? null : (f.up ? a > b : a < b);
            h += '<div class="ht-ff-row"><div><b>' + f.name + '</b><small>' + f.what + '</small></div>'
                + '<span' + (better === true ? ' class="edge"' : '') + '>' + fixed(a, 1) + '</span>'
                + '<span' + (better === false ? ' class="edge"' : '') + '>' + fixed(b, 1) + '</span></div>';
        });
        return h + '</div>';
    }

    // How they play, in four numbers that are not "factors": tempo, the
    // scoring rates both ways, and how much of the offence is threes.
    function style(s) {
        var t = s.team || {}, o = s.opponent || {};
        var chip = function (n, l) { return '<div class="ht-style-c"><b>' + n + '</b><small>' + l + '</small></div>'; };
        return '<div class="ht-style">'
            + chip(fixed(s.pace, 1), 'possessions per game')
            + chip(fixed(t.rating, 1), 'scored per 100')
            + chip(fixed(o.rating, 1), 'allowed per 100')
            + chip(t.threeRate != null ? fixed(t.threeRate, 0) + '%' : '—', 'of shots are threes')
            + '</div>';
    }

    function rotation(s) {
        var players = (s.players || []).filter(function (p) { return p.games > 0 && p.minutes > 0; })
            .sort(function (a, b) { return b.minutes / b.games - a.minutes / a.games; }).slice(0, 9);
        if (!players.length) return '';
        var per = function (p, k) { return p.games ? p[k] / p.games : null; };
        var top = {};
        ['points', 'rebounds', 'assists'].forEach(function (k) {
            top[k] = players.reduce(function (best, p) { return per(p, k) > per(best, k) ? p : best; }, players[0]).athleteId;
        });
        // "C. Boozer" on a phone, the full name where there is room — the
        // name column is what pushed the table off a 375px screen.
        var short = function (name) {
            var parts = String(name || '').trim().split(/\s+/);
            return parts.length > 1 ? parts[0].charAt(0) + '. ' + parts.slice(1).join(' ') : name;
        };
        var h = '<div class="ht-rot-wrap"><table class="ht-rot"><thead><tr><th>Player</th><th>MPG</th><th>PPG</th><th>RPG</th><th>APG</th><th class="wide">3P%</th><th>TS%</th></tr></thead><tbody>';
        players.forEach(function (p) {
            var c = function (k) { return '<td' + (top[k] === p.athleteId ? ' class="ht-lead"' : '') + '>' + fixed(per(p, k), 1) + '</td>'; };
            h += '<tr><td><span class="full">' + esc(kit.numbered(p, p.name)) + '</span><span class="short">' + esc(kit.numbered(p, short(p.name))) + '</span>'
                + (p.position ? '<span class="pos">' + esc(p.position) + '</span>' : '') + '</td>'
                + '<td>' + fixed(per(p, 'minutes'), 1) + '</td>' + c('points') + c('rebounds') + c('assists')
                + '<td class="wide">' + fixed(p.threePct, 1) + '</td><td>' + fixed(p.trueShootingPct, 1) + '</td></tr>';
        });
        return h + '</tbody></table></div>';
    }

    function stats(d) {
        var s = d.stats;
        if (!s || !s.games) {
            // Under its own heading like every other card on this tab: the
            // heading's margin is what spaces the cards, so without one this
            // sat flush against the Efficiency card above it.
            return '<h2 class="sp-h">Box scores</h2><div class="sp-card sp-empty">Box-score stats arrive once the season tips off, and refresh nightly.</div>';
        }
        return '<h2 class="sp-h">Style<small>' + esc(s.games) + ' games</small></h2>' + style(s)
            + '<h2 class="sp-h">Keys to the game<small>The four things that decide games</small></h2><div class="sp-card">' + fourFactors(s) + '</div>'
            + '<h2 class="sp-h">Rotation<small>Top nine by minutes per game</small></h2><div class="sp-card">' + rotation(s) + '</div>';
    }

    // Who arrived and who left before this season (#541): the transfer portal
    // and the recruiting class. College rosters turn over far more than
    // football's, so last season's numbers say less without it. CBBD files
    // both under the spring they happened in, a year before the season label.
    function stars(n) { return n ? '<span class="ht-to-st" title="' + n + '-star">' + n + '\u2605</span>' : ''; }
    function moveRow(m, dir) {
        var where = m.school
            ? (m.teamId != null ? '<a href="' + teamHref(m.teamId) + '">' + esc(m.school) + '</a>' : esc(m.school))
            : '<span class="ht-to-none">no school listed</span>';
        return '<li><span class="ht-to-nm">' + esc(m.name) + '</span>'
            + (m.position ? '<span class="ht-to-pos">' + esc(m.position) + '</span>' : '') + stars(m.stars)
            + '<span class="ht-to-wh">' + dir + ' ' + where + '</span></li>';
    }
    function moveList(title, list, count, dir) {
        var more = count - list.length;
        return '<div class="ht-to-col"><h3>' + title + '</h3>'
            + (list.length ? '<ul>' + list.map(function (m) { return moveRow(m, dir); }).join('') + '</ul>' : '<p class="ht-to-none">None</p>')
            + (more > 0 ? '<p class="ht-to-more">+' + more + ' more</p>' : '') + '</div>';
    }
    function turnover(d) {
        var tv = d.turnover;
        if (!tv) return '';
        var chip = function (n, l) { return '<div class="ht-style-c"><b>' + n + '</b><small>' + l + '</small></div>'; };
        var label = tv.season != null ? (tv.season - 1) + '\u2013' + String(tv.season).slice(-2) : '';
        return '<h2 class="sp-h">Roster turnover<small>Spring ' + esc(tv.fromYear) + ' portal and class, into ' + esc(label) + '</small></h2>'
            + '<div class="sp-card ht-to">'
            + '<div class="ht-style ht-to-sum">'
            + chip('+' + esc(tv.in), 'transfers in' + (tv.inTop ? ' \u00b7 ' + esc(tv.inTop) + ' four-star+' : ''))
            + chip('\u2212' + esc(tv.out), 'transfers out' + (tv.outTop ? ' \u00b7 ' + esc(tv.outTop) + ' four-star+' : ''))
            + chip(tv.classRank != null ? '#' + esc(tv.classRank) : '\u2014', 'recruiting class')
            + '</div>'
            + '<div class="ht-to-cols">'
            + moveList('Arrived', tv.arrivals || [], tv.in, 'from')
            + moveList('Left', tv.departures || [], tv.out, 'to')
            + '</div></div>';
    }

    // What a win would pay this league: "+5 if won", or in the viewer's
    // Captain week "+10 if won · 2×" (#635). Only the win is multiplied —
    // a loss penalty never is — and the server never marks a conference
    // tournament game as a Captain game.
    function isCaptain(d, g) { return !!(g.captain && d.captainMultiplier); }
    // "Your Captain this week" only of the week being played; any other
    // week is named, since a pick can sit a week ahead.
    function captainLabel(d, g) {
        return 'Your Captain ' + (d.captainPlayingWeek != null && Number(g.week) === Number(d.captainPlayingWeek)
            ? 'this week' : '· Week ' + esc(g.week));
    }
    // What a Q4 loss costs here (negative), or 0: the league's opt-in
    // penalty, only on a Q4 game, never doubled by the Captain (#643).
    function q4LossOf(d, g) {
        var vals = d.quadrantValues || {};
        return g.quadrant === 4 && typeof vals.q4Loss === 'number' && vals.q4Loss < 0 ? vals.q4Loss : 0;
    }
    function minus(n) { return String(n).replace('-', '−'); }
    // A game still to play: what a win pays, and on a penalised Q4 what a
    // loss costs — "+0" alone read as nothing at stake (#634).
    function ifWon(d, g) {
        var vals = d.quadrantValues || {};
        var v = g.quadrant && vals[g.quadrant];
        var loss = q4LossOf(d, g);
        var lossTxt = loss ? '<span class="ht-loss">' + minus(loss) + ' if lost</span>' : '';
        if (!v) return lossTxt;
        var win = !isCaptain(d, g) ? '+' + v + ' if won'
            : '+' + Math.round(v * d.captainMultiplier * 10) / 10 + ' if won · <b class="ht-cap" title="' + captainLabel(d, g) + '">'
                + esc(d.captainMultiplier) + '×</b>';
        return win + (lossTxt ? ' · ' + lossTxt : '');
    }

    // The next game, one tap from its preview: when, where, who, and what a
    // win there pays this manager's league.
    // A game more than this far past its tip with no final (cancelled, or
    // a result still to arrive) is not "next".
    var STALE_TIP_MS = 4 * 60 * 60 * 1000;
    function nextUp(d, now) {
        now = now == null ? Date.now() : now;
        // A game with no date yet is kept: new Date(null) is 1970, not "past".
        var startOf = function (x) { return x.startDate ? new Date(x.startDate).getTime() : NaN; };
        var g = d.games.filter(function (x) { return !x.final && !(now - startOf(x) > STALE_TIP_MS); })[0];
        if (!g) return '';
        var o = g.opponent;
        var pay = ifWon(d, g);
        var card = '<a class="sp-card ht-next" href="/hoops/game/' + encodeURIComponent(g.id) + '">'
            // Tipped and not final: it is being played, not "awaiting" anything.
            + '<div class="ht-next-when">' + (!g.startTimeTbd && now >= startOf(g) ? 'Under way' : 'Next up · ' + esc(kit.countdown(g, now))) + '</div>'
            + '<div class="ht-next-row"><span class="ht-next-opp"><span class="ht-v">' + venueMark(g.venue) + '</span>'
            + (o.rank ? '<span class="ht-rk">' + o.rank + '</span> ' : '')
            + (o.logo ? '<img class="sp-ologo" src="' + esc(o.logo) + '" alt="" onerror="this.remove()">' : '')
            + '<b>' + esc(o.school) + '</b></span>'
            + (g.quadrant ? qChip(d, g)
                : '<span class="ht-qt post">' + esc(g.tournament || 'Post') + '</span>')
            + (pay ? '<span class="ht-next-pay">' + pay + '</span>' : '') + '</div>'
            + (g.notes ? '<div class="ht-next-note">' + esc(g.notes) + '</div>' : '')
            + (isCaptain(d, g) ? '<div class="ht-next-cap">' + captainLabel(d, g) + '</div>' : '') + '</a>';
        // Its ESPN preview finds it by ESPN's game id (public/team-news.js).
        return window.ccTeamNews ? window.ccTeamNews.nextWrap(card, g.espnId) : card;
    }

    // ESPN headlines into whatever news slots are open: the News tab, or the
    // next game's preview row on the Resume.
    function news() {
        if (!window.ccTeamNews) return;
        window.ccTeamNews.paint(root, '/hoops/teams/' + encodeURIComponent(root.getAttribute('data-team-id')) + '/news');
    }

    // Where they sit in the conference, at a glance: the rows either side of
    // this team, with the full table one tap away on its own tab.
    var PEEK = 2;
    function standingsPeek(d) {
        if (!d.standings || !d.standings.length || !d.team.conference) return '';
        var at = -1;
        d.standings.forEach(function (r, i) { if (r.teamId === d.team.id) at = i; });
        if (at === -1) return '';
        var from = Math.max(0, Math.min(at - PEEK, d.standings.length - (PEEK * 2 + 1)));
        var rows = d.standings.slice(from, from + PEEK * 2 + 1);
        // Before anyone has played, the order is alphabetical, so a place
        // ("9th of 11" for UConn) would be invented. Say preseason instead.
        var place = played(d) ? ordinal(at + 1) + ' of ' + d.standings.length : 'Preseason';
        var h = '<h2 class="sp-h">' + esc(d.team.conference) + '<small>' + place + '</small></h2>'
            + '<div class="sp-card"><table class="ht-st"><thead><tr><th></th><th>Team</th><th>Conf</th><th>Overall</th></tr></thead><tbody>';
        rows.forEach(function (r, i) {
            h += standingsRow(d, r, from + i);
        });
        return h + '</tbody></table><button type="button" class="ht-peek-more" data-tab="conference">Full ' + esc(d.team.conference) + ' table</button></div>';
    }
    function ordinal(n) {
        var t = n % 100, s = n % 10;
        return n + (t >= 11 && t <= 13 ? 'th' : s === 1 ? 'st' : s === 2 ? 'nd' : s === 3 ? 'rd' : 'th');
    }
    function played(d) {
        return (d.standings || []).some(function (r) { return (r.w || 0) + (r.l || 0) > 0; });
    }
    function standingsRow(d, r, i) {
        return '<tr' + (r.teamId === d.team.id ? ' class="me"' : '') + '><td class="n">' + (played(d) ? i + 1 : '') + '</td>'
            + '<td class="s"><a href="' + teamHref(r.teamId) + '">' + (r.logo ? '<img src="' + esc(r.logo) + '" alt="">' : '') + esc(r.school) + '</a></td>'
            + '<td>' + r.confW + '–' + r.confL + '</td><td>' + r.w + '–' + r.l + '</td></tr>';
    }

    function standings(d) {
        if (!d.standings || !d.standings.length || !d.team.conference) return '';
        var h = '<div class="sp-card"><table class="ht-st"><thead><tr>'
            + '<th></th><th>Team</th><th>Conf</th><th>Overall</th></tr></thead><tbody>';
        d.standings.forEach(function (r, i) { h += standingsRow(d, r, i); });
        return h + '</tbody></table></div>';
    }

    // A non-D-I opponent has no basketball page; its name is plain text
    // rather than a link to "No such basketball team".
    function oppOpen(o) {
        return o.hasPage === false ? '<span class="opp">' : '<a class="opp" href="' + teamHref(o.id) + '">';
    }

    // The Q chip. The number beside the opponent's name is the AP poll; the
    // quadrant is graded on a different rank (the Torvik/CBBD blend, then
    // the NET), so the
    // chip carries that one — hover on a desktop, a tap on a phone — or a Q1
    // against a team outside the AP Top 25 is unexplained. The tap also says
    // what the quadrant means and pays (#639): the legend sat at the bottom
    // of the page, below the chips it explains.
    function qChip(d, g) {
        var qr = g.opponent && g.opponent.quadrantRank;
        // The line states the league's base value; on a Captain game the row
        // beside it reads the doubled one, so the tip says why they differ.
        var line = kit.quadrantLine(g.quadrant, d.quadrantValues, qr)
            + (isCaptain(d, g) && !g.final ? ' ' + d.captainMultiplier + '× as your Captain.' : '');
        var tip = kit.qtipAttrs(line,
            qr ? 'Q' + g.quadrant + ': opponent ranked #' + qr + ' (blended efficiency rank, then NET), adjusted for venue' : '');
        return '<span class="ht-qt' + (g.quadrant === 1 ? ' q1' : '') + '"' + tip + '>Q' + g.quadrant
            + '<i class="ht-info" aria-hidden="true">ⓘ</i></span>';
    }

    function gameRow(d, g) {
        var res = g.final
            ? '<span class="' + (won(g) ? 'sp-w' : 'sp-l') + '">' + (won(g) ? 'W' : 'L') + '</span> ' + g.us + '–' + g.them
            : ifWon(d, g);
        var pts = g.final && g.points != null ? (g.points > 0 ? '+' + g.points : String(g.points)) : '';
        var gameHref = '/hoops/game/' + encodeURIComponent(g.id);
        return '<div class="sp-gr' + (g.final ? '' : ' up') + '"><a class="d" href="' + gameHref + '">' + kit.dayOf(g) + '</a>'
            + oppOpen(g.opponent) + '<span class="nm"><span class="ht-v">' + venueMark(g.venue) + '</span>'
            + (g.opponent.rank ? '<span class="ht-rk">' + g.opponent.rank + '</span> ' : '')
            + (g.opponent.logo ? '<img class="sp-ologo" src="' + esc(g.opponent.logo) + '" alt="" loading="lazy" onerror="this.remove()">' : '')
            + '<span class="ht-school-nm" title="' + esc(g.opponent.school) + '"'
            + (g.opponent.abbreviation ? ' data-abbr="' + esc(g.opponent.abbreviation) + '"' : '') + '>'
            + esc(g.opponent.school) + '</span></span>'
            + (g.notes ? '<span class="note">' + esc(g.notes) + '</span>' : '') + (g.opponent.hasPage === false ? '</span>' : '</a>')
            + '<a class="res" href="' + gameHref + '">' + res + '</a>'
            + (g.quadrant ? qChip(d, g)
                : g.postseason ? '<span class="ht-qt post" title="Scored on the tournament ladder">' + esc(g.tournament || 'Post') + '</span>' : '<span class="ht-qt none"></span>')
            + '<span class="p' + (g.points ? '' : ' z') + '">' + pts + '</span></div>';
    }

    // Collapsed to what matters tonight — the last few results and the next
    // few games — with the full season one tap away.
    var RECENT = 5, NEXT = 3;
    function schedule(d) {
        var played = d.games.filter(function (g) { return g.final; });
        var ahead = d.games.filter(function (g) { return !g.final; });
        var shown = state.allGames ? d.games
            : played.slice(-RECENT).concat(ahead.slice(0, NEXT));
        var h = '<div class="sp-card sp-games">';
        var split = false;
        shown.forEach(function (g) {
            if (!g.final && !split) {
                split = true;
                h += '<div class="sp-gr div">Up next</div>';
            }
            h += gameRow(d, g);
        });
        h += '</div>';
        if (shown.length < d.games.length) {
            h += '<button type="button" class="sp-more" data-more="games">Full schedule · ' + d.games.length + ' games</button>';
        } else if (state.allGames && d.games.length > RECENT + NEXT) {
            h += '<button type="button" class="sp-more" data-more="games">Show less</button>';
        }
        return h;
    }

    // Page state: which tab, which quadrant, whether the full schedule is
    // open. The tab rides in the URL hash so back, refresh and a shared link
    // land where the reader was.
    var TABS = ['resume', 'schedule', 'stats', 'conference', 'news'];
    var state = { tab: 'resume', q: 1, allGames: false, school: '' };
    var data = null;

    // A past season was never played in a league and kept no quadrant ranks,
    // stats or news: its page is the schedule and the conference table.
    function tabsFor(d) {
        return (d.past ? PAST_TABS : TABS).filter(function (t) {
            return t !== 'conference' || (d.standings && d.standings.length && d.team.conference);
        });
    }
    var PAST_TABS = ['schedule', 'conference'];

    function tabFromHash(d) {
        var h = (window.location.hash || '').replace('#', '');
        var list = tabsFor(d);
        return list.indexOf(h) !== -1 ? h : list[0];
    }

    // With News as a fifth tab, the one conference whose name pushed the last
    // tab off a 375px phone (measured against all 32) is shortened, as
    // football's tab and the scoreboard filter already do.
    var CONF_SHORT = { 'Mountain West': 'MWC' };
    function confShort(conf) { return CONF_SHORT[conf] || conf || 'Conference'; }

    function tabs(d) {
        var label = { resume: 'Resume', schedule: 'Schedule', stats: 'Stats', conference: confShort(d.team.conference), news: 'News' };
        var list = tabsFor(d);
        return kit.tabs(list.map(function (t) { return [t, label[t]]; }), state.tab);
    }

    function panel(d, done) {
        if (state.tab === 'schedule') return schedule(d);
        if (state.tab === 'stats') return efficiency(d) + stats(d);
        if (state.tab === 'conference') return standings(d);
        if (state.tab === 'news') return window.ccTeamNews ? window.ccTeamNews.panel() : '';
        return nextUp(d) + sheet(d) + netSheet(d) + turnover(d) + splits(done) + standingsPeek(d);
    }

    // Scroll so the panel starts just under the sticky navbar and tabs.
    function toPanelTop() {
        var panel = root.querySelector('.ht-panel'), tabsEl = root.querySelector('.sp-tabs');
        var nav = document.getElementById('navbar');
        var cover = (nav ? nav.getBoundingClientRect().height : 0) + (tabsEl ? tabsEl.getBoundingClientRect().height : 0);
        window.scrollTo(0, Math.max(0, panel.getBoundingClientRect().top + window.pageYOffset - cover - 8));
    }

    function paintPanel() {
        var done = data.games.filter(function (g) { return g.final; });
        var tabsEl = root.querySelector('.sp-tabs');
        if (tabsEl) tabsEl.outerHTML = tabs(data);
        root.querySelector('.ht-panel').innerHTML = panel(data, done);
        fitSchools();
        news();
    }

    // A school name that would be cut off becomes its abbreviation.
    function fitSchools() { kit.fitNames(root, '.ht-school-nm[data-abbr]'); }

    function render(d) {
        data = d;
        state.school = d.team.school;
        state.tab = tabFromHash(d);
        // A finished season reads whole, not as "the last five".
        state.allGames = !!d.past;
        // Open on the most valuable quadrant that has games in it.
        var withGames = [1, 2, 3, 4].filter(function (q) { return d.games.some(function (g) { return g.quadrant === q; }); });
        state.q = withGames.length ? withGames[0] : 1;
        var done = d.games.filter(function (g) { return g.final; });
        var upcoming = d.games.filter(function (g) { return !g.final; });
        root.innerHTML = hero(d, done) + seasonPills(d) + ownerStrip(d, done, upcoming) + tabs(d)
            + '<div class="ht-panel" role="tabpanel">' + panel(d, done) + '</div>';
        var t = document.querySelector('title');
        if (t) t.setAttribute('data-league-title', d.team.school);
        if (window.ccLeague && window.ccLeague.paint) window.ccLeague.paint();
        fitSchools();
        kit.countUp(root);
        news();
    }

    root.addEventListener('click', function (e) {
        if (!data) return;
        var tab = e.target.closest('[data-tab]');
        if (tab) {
            state.tab = tab.getAttribute('data-tab');
            if (window.history && window.history.replaceState) window.history.replaceState(null, '', '#' + state.tab);
            paintPanel();
            // From the peek at the bottom of the Resume, the table would
            // otherwise open scrolled to wherever the peek was.
            if (tab.classList.contains('ht-peek-more')) toPanelTop();
            return;
        }
        var q = e.target.closest('[data-q]');
        if (q) {
            state.q = Number(q.getAttribute('data-q'));
            paintPanel();
            return;
        }
        if (e.target.closest('[data-more="games"]')) {
            state.allGames = !state.allGames;
            paintPanel();
        }
    });

    function load() {
        var id = root.getAttribute('data-team-id');
        return kit.load('/hoops/teams/' + encodeURIComponent(id) + '/page' + (ASKED ? '?season=' + ASKED : ''), render, root, 'team');
    }

    // Names are re-fitted when the room changes: a resize, or the webfont
    // swapping in. (The kit keeps the sticky tabs under the navbar.)
    window.addEventListener('resize', function () { if (data) fitSchools(); });
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
        document.fonts.ready.then(function () { if (data) fitSchools(); }).catch(function () {});
    }

    window.ccHoopsTeam = { render: render, ifWon: ifWon, load: load, state: state, netDay: netDay, styleTags: styleTags, turnover: turnover };
    load();
})();
