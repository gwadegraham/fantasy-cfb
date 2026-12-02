// The basketball game page (#503). Renders GET /hoops/games/:id/page.
//
// Scoreboard and setting first; then the fantasy read — each side's own
// quadrant and who banked what — because that is why a manager opens a
// game; then the four factors that explain the score, and the box.

(function () {
    var root = document.getElementById('hoops-game');
    if (!root) return;

    // Formatting, names, dates, tabs and loading come from the shared kit.
    var kit = window.ccSportPage;
    var esc = kit.esc, fixed = kit.fixed, pct = kit.pct, shortNames = kit.shortNames, countdown = kit.countdown;
    function ma(m, a) { return (m == null ? '—' : m) + '-' + (a == null ? '—' : a); }
    function abbr(t) { return t.abbreviation || t.school; }
    function teamLink(t, inner) {
        var season = data && data.game.past ? '?season=' + encodeURIComponent(data.game.season) : '';
        return t.hasPage ? '<a href="/hoops/team/' + encodeURIComponent(t.id) + season + '">' + inner + '</a>' : inner;
    }

    var state = { tab: 'summary', side: 'away', adv: false };
    // The Gamecast tab (public/hoopsGamecast.js): its play log, fetched apart
    // from the page, and what the viewer has chosen inside it.
    var gc = { plays: null, source: null, loading: false, gen: 0, chart: 'wp', pbp: 'all', open: {}, shot: null };
    // Drops the log so the next look fetches it whole. A reply to a request
    // made before the reset is from the old generation and is ignored.
    function resetPlays() { gc.plays = null; gc.source = null; gc.loading = false; gc.gen++; }
    // A play's identity for the splice check (modules/hoops-gamecast.js).
    var playKey = function (p) { return p ? [p.period, p.clock, p.text].join('|') : ''; };
    var data = null;

    function when(g) {
        var k = window.ccKickoff;
        var p = k && k.parts ? k.parts(g.startDate, g.startTimeTbd) : null;
        if (!p) return '';
        var day = p.monthShort + ' ' + p.day;
        if (g.final) return day;
        return day + (p.tbd ? ' · TBD' : ' · ' + k.time(g.startDate, g.startTimeTbd, 'spaced'));
    }

    function hero(d) {
        var g = d.game, H = d.home, A = d.away;
        // Venue, city, neutral site, then where it is on: "Kia Center · Orlando, FL · ESPN2".
        var place = [g.venue, [g.city, g.state].filter(Boolean).join(', '), g.neutralSite ? 'neutral site' : '', g.tv].filter(Boolean).map(esc).join(' · ');
        // Live: "LIVE · 2nd · 8:43" (OT periods named), from the poller (#505).
        var half = function (p) { return p === 1 ? '1st' : p === 2 ? '2nd' : p > 2 ? 'OT' + (p > 3 ? p - 2 : '') : ''; };
        var liveBits = g.live ? [half(g.period), g.clock].filter(Boolean).join(' · ') : '';
        var status = g.final ? 'Final' : d.rescheduled ? 'Rescheduled' : g.live ? 'Live' + (liveBits ? ' · ' + liveBits : '') : null;
        var meta = (status ? '<b' + (g.live ? ' class="live"' : '') + '>' + esc(status) + '</b>' + (!g.live && when(g) ? ' · ' + esc(when(g)) : '') : '<b>' + esc(countdown(g)) + '</b>')
            + (g.tournament ? ' · ' + esc(g.tournament) : g.notes ? ' · ' + esc(g.notes) : '')
            + (place ? '<br>' + place : '');
        // Live: team fouls this half and the bonus under each side, pinned
        // to the bottom so a two-line name cannot knock them out of line.
        var fouls = function (k) {
            var f = g.live && d.fouls && d.fouls[k];
            if (!f) return '';
            return '<div class="hg-fouls"><span>' + f.fouls + ' foul' + (f.fouls === 1 ? '' : 's') + '</span>'
                + (f.bonus ? '<b>' + (f.bonus === 'double' ? '2× Bonus' : 'Bonus') + '</b>' : '') + '</div>';
        };
        var side = function (t, k) {
            return '<div class="hg-side">' + teamLink(t, (t.logo ? '<img src="' + esc(t.logo) + '" alt="">' : '')
                // A one-word name too wide for its third of the board
                // ("MASSACHUSETTS") cannot wrap and ran into the score: it
                // falls back to the abbreviation, only when it clips (fitHero).
                + '<div class="hg-nm">' + (t.rank ? '<small>' + t.rank + '</small>' : '')
                + '<span class="hg-nm-t" title="' + esc(t.school).toUpperCase() + '"'
                + (t.abbreviation ? ' data-abbr="' + esc(t.abbreviation).toUpperCase() + '"' : '') + '>'
                + esc(t.school).toUpperCase() + '</span></div>')
                + (t.record || t.seed ? '<div class="hg-rec">' + [t.seed ? t.seed + ' seed' : '', t.record ? t.record.w + '–' + t.record.l : ''].filter(Boolean).join(' · ') + '</div>' : '')
                + fouls(k) + '</div>';
        };
        var scored = g.final || (g.live && H.points != null && A.points != null);
        var homeWon = scored && H.points > A.points;
        var tied = scored && H.points === A.points;              // live only; a tie dims nobody
        // Away on the left, home on the right — the scoreboard convention,
        // so "@" reads correctly — and the score in the same order. A live
        // score dims the side that is behind, as a final dims the loser.
        var score = scored
            ? '<span class="' + (homeWon ? 'lose' : '') + '">' + A.points + '</span><span class="dash">–</span>'
                + '<span class="' + (homeWon || tied ? '' : 'lose') + '">' + H.points + '</span>'
            : '<span class="vs">' + (g.neutralSite ? 'vs' : '@') + '</span>';
        return '<section class="sp-hero match hg-hero" style="--left:' + esc(A.color || '#343954') + ';--right:' + esc(H.color || '#343954') + '">'
            + '<div class="hg-meta">' + meta + '</div>'
            + '<div class="hg-board' + (g.live && d.fouls ? ' fouled' : '') + '">' + side(A, 'away') + '<div class="hg-score">' + score + '</div>' + side(H, 'home') + '</div>'
            + lineScore(d) + '</section>';
    }

    // Points by half. The box score's once it lands; before that (a live
    // game, or a final the batch has not reached) the scoreboard's own
    // lineScores, with the running score as the total.
    function lineScore(d) {
        var b = d.box, src = null;
        if (b && b.home && b.home.byPeriod && b.home.byPeriod.length && b.away && b.away.byPeriod) {
            src = { home: b.home.byPeriod, away: b.away.byPeriod, homeT: b.home.points, awayT: b.away.points };
        } else if (d.game.lines && (d.game.live || d.game.final)) {
            src = { home: d.game.lines.home, away: d.game.lines.away, homeT: d.home.points, awayT: d.away.points };
        }
        if (!src) return '';
        var n = Math.max(src.home.length, src.away.length);
        var cols = []; for (var i = 0; i < n; i++) cols.push(i);
        var label = function (i) { return i === 0 ? '1st' : i === 1 ? '2nd' : 'OT' + (i > 2 ? i - 1 : ''); };
        // The half being played, marked while the game is live.
        var now = d.game.live && d.game.period ? d.game.period - 1 : -1;
        var row = function (t, per, total) {
            return '<tr><td>' + esc(abbr(t)) + '</td>' + cols.map(function (i) {
                return '<td' + (i === now ? ' class="now"' : '') + '>' + (per[i] == null ? '–' : per[i]) + '</td>';
            }).join('') + '<td>' + (total == null ? '–' : total) + '</td></tr>';
        };
        return '<table class="sp-lines' + (d.game.live ? ' live' : '') + '"><tr><th></th>'
            + cols.map(function (i) { return '<th' + (i === now ? ' class="now"' : '') + '>' + label(i) + '</th>'; }).join('')
            + '<th>T</th></tr>' + row(d.away, src.away, src.awayT) + row(d.home, src.home, src.homeT) + '</table>';
    }

    // A side's Q chip. The numbers beside the names are the AP poll; the
    // quadrant is graded on the OPPONENT's rank in a different list (the
    // Torvik/CBBD blend, then the NET), which the chip carries — hover, or a
    // tap on a phone — so a Q1 against an unranked name explains itself.
    function qChip(d, t) {
        var opp = t === d.home ? d.away : d.home;
        var qr = opp && opp.quadrantRank;
        var tip = kit.qtipAttrs(kit.quadrantLine(t.quadrant, d.quadrantValues, qr),
            qr ? 'Q' + t.quadrant + ': opponent ranked #' + qr + ' (blended efficiency rank, then NET), adjusted for venue' : '');
        return '<span class="hg-q' + (t.quadrant === 1 ? ' q1' : '') + '"' + tip + '>Q' + t.quadrant + '</span>';
    }

    // Each side's own read of the game: the quadrant it was worth to THAT
    // team (Q1 for one side can be Q3 for the other) and who banked what.
    function fantasy(d) {
        var vals = d.quadrantValues;
        var card = function (t, won) {
            var q = t.quadrant ? qChip(d, t)
                : '<span class="hg-q post">' + esc(d.game.tournament || 'Post') + '</span>';
            var head = d.game.final
                ? q + (won ? 'win' : 'loss') + ' for <b>' + esc(t.school) + '</b>'
                : q + 'game for <b>' + esc(t.school) + '</b>';
            var foot = '';
            if (vals) {
                var who = t.owner ? esc(t.owner.franchiseName || t.owner.name || t.owner.firstName || 'a manager') : null;
                if (!who) foot = 'Not on a roster';
                // banked null = the nightly scoring has not reached this game
                // yet, which is not the same as banking 0.
                else if (d.game.final && t.banked == null) foot = who + ' · points post overnight';
                else if (d.game.final) foot = '<b data-countup="' + t.banked + '" data-sign="+">' + (t.banked > 0 ? '+' : '') + t.banked + '</b> for ' + who;
                else foot = (t.quadrant && vals[t.quadrant] ? '<b>+' + vals[t.quadrant] + '</b> if won, for ' : 'On ') + who + (t.quadrant && vals[t.quadrant] ? '' : '’s roster');
            }
            return '<div class="hg-fc">' + head + (foot ? '<span class="p">' + foot + '</span>' : '') + '</div>';
        };
        var awayWon = d.game.final && d.away.points > d.home.points;
        return '<div class="hg-fan">' + card(d.away, awayWon) + card(d.home, d.game.final && !awayWon) + '</div>';
    }

    // One comparison row, away left and home right, as football draws them:
    // each side's number, the better one marked, and a bar in each team's
    // own colour. `better` is 'high', 'low' or null (no better side). For
    // 'low' each bar is drawn from the OTHER side's number, so the longer
    // bar is always the better side rather than the bigger number.
    function vsRow(label, sub, aText, hText, a, h, better) {
        var num = function (v) { return typeof v === 'number' && isFinite(v); };
        var both = !!better && num(a) && num(h);
        var aBetter = both && a !== h ? (better === 'high' ? a > h : a < h) : null;
        var bars = '';
        if (both) {
            var wa = Math.abs(better === 'low' ? h : a), wh = Math.abs(better === 'low' ? a : h);
            // Shares of 100: flex-grow values that sum below 1 (two
            // percentages written as fractions) leave the bar half empty.
            var share = wa + wh > 0 ? wa / (wa + wh) : 0.5;
            bars = '<span class="bars"><i style="flex:' + Math.round(share * 1000) / 10 + ';background:' + state.colors.away + '"></i>'
                + '<i style="flex:' + Math.round((1 - share) * 1000) / 10 + ';background:' + state.colors.home + '"></i></span>';
        }
        return '<div class="sp-vs"><span class="l' + (aBetter === true ? ' edge' : '') + '">' + aText + '</span>'
            + '<span class="mid">' + label + (sub ? '<small>' + sub + '</small>' : '') + bars + '</span>'
            + '<span class="r' + (aBetter === false ? ' edge' : '') + '">' + hText + '</span></div>';
    }
    function vsHead(d) {
        return '<div class="sp-vs-head"><span>' + esc(abbr(d.away)) + '</span><span></span><span>' + esc(abbr(d.home)) + '</span></div>';
    }

    // Plain words, as on the team page.
    var FACTORS = [
        { key: 'efgPct', name: 'Shooting', what: 'eFG%', better: 'high' },
        { key: 'tovPct', name: 'Ball security', what: 'turnovers per 100', better: 'low' },
        { key: 'orbPct', name: 'Second chances', what: 'off. rebound %', better: 'high' },
        { key: 'ftRate', name: 'Getting to the line', what: 'FT rate', better: 'high' }
    ];
    function factors(d) {
        var a = d.box.away, h = d.box.home;
        return vsHead(d) + FACTORS.map(function (f) {
            var x = a[f.key], y = h[f.key];
            if (x == null || y == null) return '';
            return vsRow(f.name, f.what, fixed(x, 1), fixed(y, 1), x, y, f.better);
        }).join('');
    }

    // [label, text, the number the bar compares, which way is better]. The
    // shooting lines read "22-52" but compare on the percentage.
    var rate = function (m, a) { return a ? m / a : null; };
    var TEAM_STATS = [
        ['Field goals', function (s) { return ma(s.fgMade, s.fgAtt); }, function (s) { return rate(s.fgMade, s.fgAtt); }, 'high'],
        ['Threes', function (s) { return ma(s.threeMade, s.threeAtt); }, function (s) { return rate(s.threeMade, s.threeAtt); }, 'high'],
        ['Free throws', function (s) { return ma(s.ftMade, s.ftAtt); }, function (s) { return rate(s.ftMade, s.ftAtt); }, 'high'],
        ['Rebounds', null, 'rebounds', 'high'],
        ['Assists', null, 'assists', 'high'],
        ['Turnovers', null, 'turnovers', 'low'],
        ['Points in the paint', null, 'paintPoints', 'high'],
        ['Fast-break points', null, 'fastBreakPoints', 'high'],
        ['Points off turnovers', null, 'pointsOffTurnovers', 'high'],
        ['Largest lead', null, 'largestLead', 'high'],
        ['Offensive rebounds', null, 'offRebounds', 'high'],
        ['Steals', null, 'steals', 'high'],
        ['Blocks', null, 'blocks', 'high'],
        ['Fouls', null, 'fouls', 'low']
    ];
    function teamStats(d) {
        return TEAM_STATS.map(function (r) {
            var val = typeof r[2] === 'function' ? r[2] : function (s) { return s[r[2]]; };
            var txt = r[1] || function (s) { return fixed(s[r[2]], 0); };
            var a = val(d.box.away), h = val(d.box.home);
            return vsRow(r[0], null, txt(d.box.away), txt(d.box.home), a == null ? null : Number(a), h == null ? null : Number(h), r[3]);
        }).join('');
    }

    function leaders(d) {
        var stat = [['Points', 'points'], ['Rebounds', 'rebounds'], ['Assists', 'assists']];
        var h = '<div class="sp-leaders">';
        stat.forEach(function (s) {
            h += '<div class="sp-ld"><div class="k">' + s[0] + '</div>';
            [['away', d.away], ['home', d.home]].forEach(function (pair) {
                var ps = (d.box[pair[0]].players || []).slice();
                if (!ps.length) return;
                var names = shortNames(ps);
                var top = ps.sort(function (a, b) { return (b[s[1]] || 0) - (a[s[1]] || 0); })[0];
                h += '<div class="sp-ld-row"><span>' + esc(kit.numbered(top, names[top.name])) + ' <small>' + esc(abbr(pair[1])) + '</small></span><b>' + fixed(top[s[1]], 0) + '</b></div>';
            });
            h += '</div>';
        });
        return h + '</div>';
    }

    // The box's columns. Basic fits a phone; Advanced is every per-game
    // line CBBD sends and scrolls sideways, the name pinned on the left.
    // [header, value(p) -> text, title]. Percents and ratings arrive as
    // percents per game (modules/hoops-box-score.js), shown as sent.
    var n0 = function (k) { return function (p) { return fixed(p[k], 0); }; };
    var n1 = function (k) { return function (p) { return fixed(p[k], 1); }; };
    var BASIC = [['Min', n0('minutes')], ['Pts', n0('points')], ['Reb', n0('rebounds')], ['Ast', n0('assists')],
        ['3PT', function (p) { return ma(p.threeMade, p.threeAtt); }], ['FG', function (p) { return ma(p.fgMade, p.fgAtt); }]];
    var ADVANCED = [['Min', n0('minutes')], ['Pts', n0('points')], ['Reb', n0('rebounds')],
        ['OR', n0('offRebounds'), 'Offensive rebounds'], ['DR', n0('defRebounds'), 'Defensive rebounds'],
        ['Ast', n0('assists')], ['Stl', n0('steals')], ['Blk', n0('blocks')], ['TO', n0('turnovers'), 'Turnovers'],
        ['PF', n0('fouls'), 'Personal fouls'],
        ['FG', function (p) { return ma(p.fgMade, p.fgAtt); }], ['2PT', function (p) { return ma(p.twoMade, p.twoAtt); }],
        ['3PT', function (p) { return ma(p.threeMade, p.threeAtt); }], ['FT', function (p) { return ma(p.ftMade, p.ftAtt); }],
        ['eFG%', n1('efgPct'), 'Effective field-goal %'], ['TS%', n1('tsPct'), 'True shooting %'],
        ['Usg%', n1('usage'), 'Usage: share of possessions used'],
        ['ORtg', n1('offRating'), 'Points produced per 100 possessions'], ['DRtg', n1('defRating'), 'Points allowed per 100 possessions'],
        ['Net', n1('netRating'), 'Offensive minus defensive rating'], ['GmSc', n1('gameScore'), 'Game score: one-number performance']];

    function boxTable(d) {
        var team = d[state.side], s = d.box[state.side];
        var ps = (s.players || []).slice().sort(function (a, b) { return (b.starter - a.starter) || ((b.minutes || 0) - (a.minutes || 0)); });
        if (!ps.length) return '<div class="sp-card sp-empty">No player lines for ' + esc(team.school) + '.</div>';
        var names = shortNames(ps);
        var high = Math.max.apply(null, ps.map(function (p) { return p.points || 0; }));
        var cols = state.adv ? ADVANCED : BASIC, span = cols.length + 1;
        var mode = function (adv, label) {
            return '<button type="button" data-adv="' + (adv ? 1 : 0) + '" class="' + (state.adv === adv ? 'on' : '') + '">' + label + '</button>';
        };
        var h = '<div class="hg-box-mode">' + mode(false, 'Basic') + mode(true, 'Advanced')
            + (state.adv ? '<span class="hint">Scroll sideways for more →</span>' : '') + '</div>'
            + '<div class="sp-card' + (state.adv ? ' hg-box-scroll' : '') + '"><table class="hg-box' + (state.adv ? ' adv' : '') + '"><tr><th>Player</th>'
            + cols.map(function (c) { return '<th' + (c[2] ? ' title="' + esc(c[2]) + '"' : '') + '>' + c[0] + '</th>'; }).join('') + '</tr>';
        var bench = false;
        if (ps[0].starter) h += '<tr class="grp"><td colspan="' + span + '"><span>Starters</span></td></tr>';
        ps.forEach(function (p) {
            if (!p.starter && !bench) { bench = true; h += '<tr class="grp"><td colspan="' + span + '"><span>Bench</span></td></tr>'; }
            h += '<tr><td>' + esc(kit.numbered(p, names[p.name])) + (p.position ? '<span class="pos">' + esc(p.position) + '</span>' : '') + '</td>'
                + cols.map(function (c) {
                    return '<td' + (c[0] === 'Pts' && p.points === high && high > 0 ? ' class="hi"' : '') + '>' + c[1](p) + '</td>';
                }).join('') + '</tr>';
        });
        return h + '</table></div>';
    }

    // ---- shot chart: a played game -------------------------------------

    // One team's field-goal attempts on a half court, basket at the top, to
    // scale (feet; 50 wide, 47 deep; the men's 22.15-ft arc and 22-ft
    // corners, as the preview court draws them). Made shots are the team's
    // colour, misses an open ring. Server-side the attempts are already
    // folded onto this end (modules/hoops-shots.js).
    var ZONES = [['rim', 'At the rim'], ['jumper', 'Jumpers'], ['three_pointer', 'Threes']];
    function halfCourt() {
        return '<path d="M0 0H50M0 0V47M50 0V47M0 47H50"/>'
            + '<rect x="19" y="0" width="12" height="19"/>'
            + '<path d="M19 19A6 6 0 0 0 31 19"/><path d="M19 19A6 6 0 0 1 31 19" stroke-dasharray="1 1"/>'
            + '<path d="M3 0V7.79M47 0V7.79M3 7.79A22.15 22.15 0 0 0 47 7.79"/>'
            + '<path d="M21 5.25A4 4 0 0 0 29 5.25"/>'
            + '<path d="M22 4H28"/><circle cx="25" cy="5.25" r=".75"/>'
            + '<path d="M19 47A6 6 0 0 1 31 47"/>';
    }
    function shotTip(s, names) {
        var half = function (p) { return p === 1 ? '1st' : p === 2 ? '2nd' : p > 2 ? (p === 3 ? 'OT' : (p - 2) + 'OT') : ''; };
        return (s.shooter ? (names[s.shooter] || s.shooter) + ' · ' : '') + (s.made ? 'made' : 'missed')
            + (s.range === 'three_pointer' ? ' 3' : '') + (s.period ? ' · ' + half(s.period) + (s.clock ? ' ' + s.clock : '') : '');
    }
    function shotChart(d) {
        var team = d[state.side], list = d.shots[state.side] || [];
        var color = (state.colors && state.colors[state.side]) || '#F4F6FB';
        var names = shortNames(list.map(function (s) { return { name: s.shooter || '' }; }));
        // Misses drawn first, so a make on the same spot sits on top.
        var idx = list.map(function (s, i) { return i; });
        var ordered = idx.filter(function (i) { return !list[i].made; }).concat(idx.filter(function (i) { return list[i].made; }));
        var dots = ordered.map(function (i) {
            var s = list[i], tip = shotTip(s, names);
            return s.made
                ? '<circle class="mk" data-k="' + i + '" cx="' + s.x + '" cy="' + s.y + '" r=".95" fill="' + esc(color) + '"><title>' + esc(tip) + '</title></circle>'
                : '<circle class="ms" data-k="' + i + '" cx="' + s.x + '" cy="' + s.y + '" r=".6"><title>' + esc(tip) + '</title></circle>';
        }).join('');
        var made = list.filter(function (s) { return s.made; }).length;
        var rows = ZONES.map(function (z) {
            var att = list.filter(function (s) { return s.range === z[0]; });
            var m = att.filter(function (s) { return s.made; }).length;
            return '<div class="hg-sz"><span>' + z[1] + '</span><b>' + m + '-' + att.length + '</b><small>'
                + (att.length ? Math.round(100 * m / att.length) + '%' : '—') + '</small></div>';
        }).join('');
        var total = d.shots.attempts && d.shots.attempts[state.side];
        var foot = total && total > list.length
            ? '<p class="hg-shot-foot">' + list.length + ' of ' + total + ' attempts charted.</p>' : '';
        return '<div class="sp-card hg-shots">'
            + '<div class="hg-shot-head"><b>' + esc(team.school) + '</b><span>' + made + '-' + list.length + ' FG'
            + (list.length ? ' · ' + Math.round(100 * made / list.length) + '%' : '') + '</span></div>'
            + '<div class="hg-shot-wrap"><svg class="hg-shot-floor" viewBox="-1 -1 52 49" role="img" aria-label="' + esc(team.school) + ' shot chart: '
            + made + ' of ' + list.length + ' made">'
            + '<g class="ln" fill="none">' + halfCourt() + '</g>' + dots + '</svg></div>'
            // Phones have no hover: a tap names the nearest shot here.
            + '<p class="hg-shot-tip" aria-live="polite">Tap a dot to see the shot.</p>'
            + '<div class="hg-shot-key"><span><i class="mk" style="background:' + esc(color) + '"></i>Made</span><span><i class="ms"></i>Missed</span></div>'
            + '<div class="hg-szs">' + rows + '</div>' + foot + '</div>';
    }

    // ---- preview: a game still to play ----------------------------------

    // The matchup predictor, drawn as a court the way football's is drawn
    // as a field: each team's colour in its own lane (away left, home right)
    // and the ball sitting at the home side's win probability measured from
    // the away end — football's rule, so the two read the same. The court is
    // to scale (94 x 50 ft; 19-ft lane, 12 wide; the men's 22.15-ft three).
    function court(colors) {
        var end = function (m) {
            var X = function (x) { return m ? 94 - x : x; };
            var lane = m ? 'x="75" ' : 'x="0" ';
            return '<rect ' + lane + 'y="19" width="19" height="12" fill="' + (m ? colors.home : colors.away) + '" fill-opacity=".85"/>'
                + '<circle cx="' + X(19) + '" cy="25" r="6"/>'
                // Corner threes run 22 ft from the basket, 3 ft in from each
                // sideline, until they meet the 22.15-ft arc at x = 7.79.
                + '<path d="M' + X(0) + ' 3H' + X(7.79) + 'M' + X(0) + ' 47H' + X(7.79) + '"/>'
                + '<path d="M' + X(7.79) + ' 3A22.15 22.15 0 0 ' + (m ? 0 : 1) + ' ' + X(7.79) + ' 47"/>'
                + '<circle cx="' + X(5.25) + '" cy="25" r=".9"/>';
        };
        return '<svg class="hg-court" viewBox="0 0 94 50" preserveAspectRatio="none" aria-hidden="true" fill="none"'
            + ' stroke="rgba(255,255,255,.8)" stroke-width=".5">'
            + '<rect x=".25" y=".25" width="93.5" height="49.5"/><path d="M47 0V50"/><circle cx="47" cy="25" r="6"/>'
            + end(false) + end(true) + '</svg>';
    }
    function winProbability(d) {
        var p = d.preview && d.preview.homeWinProb;
        if (p == null) return '';
        var a = 1 - p;
        var label = d.game.live ? 'Pregame win probability' : 'Matchup predictor';
        return '<h2 class="sp-h">' + label + '</h2><div class="sp-card hg-wp">'
            + '<div class="hg-floor" role="img" aria-label="' + esc(d.away.school) + ' ' + pct(a) + '%, ' + esc(d.home.school) + ' ' + pct(p) + '%"'
            + ' style="--wp:' + p + '">' + court(state.colors)
            // A white line across the floor at the ball, as football's field
            // marks it, so the ball reads even on an orange lane.
            + '<span class="hg-mark" aria-hidden="true"></span><span class="hg-ball" aria-hidden="true">🏀</span></div>'
            + '<div class="hg-wp-head"><span><b>' + pct(a) + '%</b> <span class="nm">' + esc(d.away.school) + '</span></span>'
            + '<span><span class="nm">' + esc(d.home.school) + '</span> <b>' + pct(p) + '%</b></span></div>'
            // No source name in the copy: players do not need to know where
            // a number came from. Which ratings, though, they do.
            + '<div class="hg-wp-foot">From '
            + ({ today: 'today’s', week: 'this week’s' }[d.preview.ratingsAsOf] || 'preseason') + ' ratings'
            + (d.game.neutralSite ? ', neutral floor' : ', with home court')
            + (d.game.live ? ', before tip-off — not updated during the game' : '') + '.</div></div>';
    }

    // What is on the line for the managers. Two rostered sides make it a
    // head-to-head between two managers — the most interesting thing about
    // the game to them — so that gets its own framing.
    function stakes(d) {
        var vals = d.quadrantValues;
        if (!vals) return '';
        var p = d.preview && d.preview.homeWinProb;
        var line = function (t, winP) {
            var v = t.quadrant ? vals[t.quadrant] : null;
            var owner = t.owner ? esc(t.owner.franchiseName || t.owner.name || t.owner.firstName || 'A manager') : null;
            var q = t.quadrant ? qChip(d, t)
                : '<span class="hg-q post">' + esc(d.game.tournament || 'Post') + '</span>';
            if (!owner) return '<div class="hg-st-row">' + q + '<span class="who"><b>' + esc(t.school) + '</b> · not on a roster</span></div>';
            // A win that pays nothing (Q4) says so, rather than "+0, expected +0"
            // — and when the league charges a Q4 loss, the loss is the stake.
            if (v === 0) {
                var loss = t.quadrant === 4 && typeof vals.q4Loss === 'number' && vals.q4Loss < 0 ? vals.q4Loss : 0;
                return '<div class="hg-st-row">' + q + '<span class="who"><b>' + owner + '</b> · ' + esc(t.school) + '</span>'
                    + (loss
                        ? '<span class="pts loss">' + String(loss).replace('-', '−') + ' if lost<small>a Q4 win pays 0</small></span>'
                        : '<span class="pts zero">no points<small>a Q' + t.quadrant + ' win</small></span>')
                    + '</div>';
            }
            // A league can pay a Q4 win AND charge a Q4 loss: say both.
            var lossQ4 = t.quadrant === 4 && typeof vals.q4Loss === 'number' && vals.q4Loss < 0
                ? String(vals.q4Loss).replace('-', '−') + ' if lost' : '';
            var exp = v != null && winP != null ? '<small>expected +' + (Math.round(v * winP * 10) / 10) + (lossQ4 ? ' · ' + lossQ4 : '') + '</small>'
                : lossQ4 ? '<small>' + lossQ4 + '</small>' : '';
            return '<div class="hg-st-row">' + q + '<span class="who"><b>' + owner + '</b> · ' + esc(t.school) + '</span>'
                + '<span class="pts">' + (v != null ? '+' + v : 'ladder') + exp + '</span></div>';
        };
        var both = d.home.owner && d.away.owner;
        var none = !d.home.owner && !d.away.owner;
        if (none) return '';
        return '<h2 class="sp-h">' + (both ? 'Manager matchup' : 'Fantasy stakes') + '<small>Points at stake</small></h2>'
            + '<div class="sp-card hg-stakes">' + line(d.away, p == null ? null : 1 - p) + line(d.home, p) + '</div>';
    }

    function rec(r) { return r ? r.w + '–' + r.l : '—'; }

    // Side by side, away left and home right like the scoreboard. `better`
    // names which way is good so the stronger side can be marked.
    function tape(d) {
        var A = d.preview.away, H = d.preview.home;
        if (!A || !H) return '';
        // Today's T-Rank and efficiencies only when BOTH sides have them;
        // otherwise both sides' preseason numbers, so a row never marks an
        // edge between December and October.
        var cur = !!(A.torvik && A.torvik.current && H.torvik && H.torvik.current);
        var rA = cur ? A.torvik : A.preseason, rH = cur ? H.torvik : H.preseason;
        var rows = [
            ['T-Rank', rA && rA.rank, rH && rH.rank, 'low', function (v) { return '#' + v; }],
            ['Record', A.record, H.record, null, rec],
            ['Conference', A.confRecord, H.confRecord, null, rec],
            ['vs Q1', A.q1Record, H.q1Record, null, rec],
            ['On the road', A.roadRecord, H.roadRecord, null, rec],
            ['Offense', rA && rA.adjOE, rH && rH.adjOE, 'high', function (v) { return fixed(v, 1); }],
            ['Defense', rA && rA.adjDE, rH && rH.adjDE, 'low', function (v) { return fixed(v, 1); }]
        ];
        if (A.stats && H.stats) {
            rows.push(['Points per game', A.stats.ppg, H.stats.ppg, 'high', function (v) { return fixed(v, 1); }]);
            rows.push(['Allowed per game', A.stats.oppPpg, H.stats.oppPpg, 'low', function (v) { return fixed(v, 1); }]);
            rows.push(['Pace', A.stats.pace, H.stats.pace, null, function (v) { return fixed(v, 1); }]);
            rows.push(['Shooting (eFG%)', A.stats.efgPct, H.stats.efgPct, 'high', function (v) { return fixed(v, 1); }]);
            rows.push(['Turnovers / 100', A.stats.tovPct, H.stats.tovPct, 'low', function (v) { return fixed(v, 1); }]);
            rows.push(['Off. rebound %', A.stats.orbPct, H.stats.orbPct, 'high', function (v) { return fixed(v, 1); }]);
            rows.push(['FT rate', A.stats.ftRate, H.stats.ftRate, 'high', function (v) { return fixed(v, 1); }]);
        }
        var out = vsHead(d);
        rows.forEach(function (r) {
            var a = r[1], h = r[2];
            if (a == null && h == null) return;
            // Records ("6–2") are not one number, so they get no bar.
            out += vsRow(r[0], null, a == null ? '—' : r[4](a), h == null ? '—' : r[4](h),
                typeof a === 'number' ? a : null, typeof h === 'number' ? h : null, r[3]);
        });
        // No source name: players do not need to know where a number came from.
        var src = A.stats && H.stats ? (cur ? 'Ratings and stats: this season' : 'Ratings: preseason · stats: this season')
            : (cur ? 'Season stats arrive after tip-off' : 'Preseason ratings · season stats arrive after tip-off');
        return '<h2 class="sp-h">Tale of the tape<small>' + src + '</small></h2><div class="sp-card">' + out + '</div>';
    }

    function form(d) {
        var row = function (t, side) {
            if (!side) return '';
            var chips = side.last5.map(function (g) {
                return '<span class="sp-wl ' + (g.won ? 'w' : 'l') + '" title="' + (g.won ? 'W' : 'L') + ' ' + g.us + '–' + g.them
                    + (g.venue === 'away' ? ' at ' : g.venue === 'neutral' ? ' vs ' : ' vs ') + esc(g.opponent) + '">' + (g.won ? 'W' : 'L') + '</span>';
            }).join('');
            var streak = side.streak ? (side.streak.won ? 'W' : 'L') + side.streak.n : '';
            return '<div class="hg-form-row"><span class="nm">' + esc(abbr(t)) + '</span><span class="chips">'
                + (chips || '<small>No games yet</small>') + '</span><span class="sk">' + streak + '</span></div>';
        };
        if (!d.preview.away && !d.preview.home) return '';
        return '<h2 class="sp-h">Recent form<small>Last five, oldest first</small></h2><div class="sp-card hg-form">'
            + row(d.away, d.preview.away) + row(d.home, d.preview.home) + '</div>';
    }

    function keyPlayers(d) {
        var col = function (t, side) {
            if (!side || !side.topScorers.length) return '';
            var names = shortNames(side.topScorers);
            return '<div class="hg-kp"><div class="k">' + esc(t.school) + '</div>' + side.topScorers.map(function (p) {
                return '<div class="sp-ld-row"><span>' + esc(kit.numbered(p, names[p.name])) + (p.position ? ' <small>' + esc(p.position) + '</small>' : '') + '</span>'
                    + '<b>' + fixed(p.ppg, 1) + '</b></div><div class="hg-kp-sub">' + fixed(p.rpg, 1) + ' reb · ' + fixed(p.apg, 1) + ' ast</div>';
            }).join('') + '</div>';
        };
        var a = col(d.away, d.preview.away), h = col(d.home, d.preview.home);
        if (!a && !h) return '';
        return '<h2 class="sp-h">Key players<small>Points per game, this season</small></h2><div class="hg-kps">' + a + h + '</div>';
    }

    function meetings(d) {
        var m = d.preview.meetings;
        if (!m || !m.length) return '';
        return '<h2 class="sp-h">Earlier this season</h2><div class="sp-card sp-games">' + m.map(function (g) {
            var homeWon = g.homeScore > g.awayScore;
            var p = window.ccKickoff && window.ccKickoff.parts ? window.ccKickoff.parts(g.startDate, g.startTimeTbd) : null;
            return '<a class="sp-gr hg-meet" href="/hoops/game/' + encodeURIComponent(g.id) + '"><span class="d">' + (p ? p.monthShort + ' ' + p.day : '') + '</span>'
                + '<span class="opp">' + esc(abbr(homeWon ? d.home : d.away)) + ' won ' + Math.max(g.homeScore, g.awayScore) + '–' + Math.min(g.homeScore, g.awayScore)
                + (g.notes ? '<span class="note">' + esc(g.notes) + '</span>' : '') + '</span></a>';
        }).join('') + '</div>';
    }

    // "Dec 10" from the NET's Through Games day — an Eastern calendar day
    // stored at UTC midnight, so it is read in UTC.
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    function netDay(iso) {
        var t = new Date(iso);
        return isNaN(t.getTime()) ? '' : MONTHS[t.getUTCMonth()] + ' ' + t.getUTCDate();
    }

    // Both teams' official NCAA NET and Quad 1-4 records as ncaa.com shows
    // them today (#533), credited. Nothing before the NET first publishes.
    function netCard(d) {
        if (!d.away.net && !d.home.net) return '';
        var n = d.away.net || d.home.net;
        var through = n.throughGames ? netDay(n.throughGames) : '';
        var row = function (t) {
            var x = t.net;
            return '<div class="hg-net-row"><span class="nm">' + esc(abbr(t)) + '</span>'
                + '<b class="rk">' + (x ? '#' + esc(x.rank) : '—') + '</b>'
                + [0, 1, 2, 3].map(function (i) {
                    return '<span class="q"><small>Q' + (i + 1) + '</small>' + (x && x.quads && x.quads[i] ? rec(x.quads[i]) : '—') + '</span>';
                }).join('') + '</div>';
        };
        return '<h2 class="sp-h">Official NET<small>NET: NCAA' + (through ? ' · through ' + esc(through) : '') + '</small></h2>'
            + '<div class="sp-card hg-net">' + row(d.away) + row(d.home) + '</div>';
    }

    // An old listing of a game that moved (#498): send them to the real one.
    function moved(d) {
        var r = d.rescheduled, k = window.ccKickoff;
        var p = k && k.parts ? k.parts(r.startDate, r.startTimeTbd) : null;
        return '<p class="hg-moved">This listing is out of date. The game was played '
            + (p ? 'on ' + esc(p.monthShort + ' ' + p.day) + ' ' : 'on another date ')
            + '— <a href="/hoops/game/' + encodeURIComponent(r.id) + '">see the result</a>.</p>';
    }

    function preview(d) {
        if (d.rescheduled) return moved(d);
        if (!d.preview) return '';
        return winProbability(d) + stakes(d) + tape(d) + netCard(d) + form(d) + keyPlayers(d) + meetings(d);
    }

    function noBox(d) {
        // Box scores are pulled in a nightly batch (05:00 Central), as football's are.
        // The nightly batch looks back 3 days; past that, a game with no box
        // will not get one, and "check back in the morning" would be untrue.
        var old = Date.now() - new Date(d.game.startDate).getTime() > 3 * 24 * 60 * 60 * 1000;
        var text = !d.game.final ? 'The box score arrives after the final.'
            : old ? 'There’s no box score for this game.'
            : 'The box score lands overnight — check back in the morning.';
        return '<div class="sp-card sp-empty">' + text + '</div>';
    }

    function tabs(d) {
        if (!d.box && !d.shots && !d.gamecast) return '';
        // Four tabs only fit a 375px phone with the short labels.
        var four = d.gamecast && d.box && d.shots;
        var list = d.gamecast ? [['gamecast', 'Gamecast'], ['summary', 'Summary']] : [['summary', 'Summary']];
        if (d.box) list.push(['box', four ? 'Box' : 'Box score']);
        if (d.shots) list.push(['shots', four ? 'Shots' : 'Shot chart']);
        return kit.tabs(list, state.tab);
    }

    // ---- gamecast --------------------------------------------------------

    function gamecastPanel(d) {
        if (!gc.plays) {
            loadPlays();
            return '<div class="sp-card sp-empty">Loading plays…</div>';
        }
        var key = window.ccHoopsGamecast.latestShot(gc.plays);
        var animate = key !== gc.shot;
        gc.shot = key;
        return window.ccHoopsGamecast.panel(Object.assign({ gcSource: gc.source }, d), gc.plays, state.colors,
            { chart: gc.chart, pbp: gc.pbp, open: gc.open, animate: animate });
    }

    function playsUrl(since) {
        return '/hoops/games/' + encodeURIComponent(root.getAttribute('data-game-id')) + '/plays' + (since ? '?since=' + since : '');
    }
    // The log is fetched when the tab is first opened, then topped up with
    // each live refresh: `since` brings only the newest plays (and a few
    // before them, which ESPN still corrects).
    function loadPlays(since) {
        if (gc.loading) return Promise.resolve();
        gc.loading = true;
        var gen = gc.gen;
        var done = function () { if (gen === gc.gen) gc.loading = false; };
        return window.fetch(playsUrl(since), { headers: { Accept: 'application/json' } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (b) {
                if (gen !== gc.gen) return;
                done();
                // Nothing usable (ESPN down, a 500): keep what is on screen.
                // An empty log is retried by the next refresh.
                if (!b || !Array.isArray(b.plays) || !b.source) {
                    if (!gc.plays) { gc.plays = []; if (state.tab === 'gamecast' && data) paintPanel(); }
                    return;
                }
                var partial = !!since && !!gc.plays && gc.plays.length > 0;
                // The plays before the tail must still be the ones held: a
                // different source (the final switching ESPN for CBBD), or ESPN
                // inserting or removing a play further back, means start again.
                if (partial && (b.source !== gc.source || (b.from > 0 && b.check !== playKey(gc.plays[b.from - 1])))) {
                    resetPlays();
                    return loadPlays();
                }
                gc.plays = partial ? gc.plays.slice(0, b.from).concat(b.plays) : b.plays;
                gc.source = b.source;
                if (state.tab === 'gamecast' && data) paintPanel(true);
            })
            .catch(function () {
                done();
                if (gen === gc.gen && !gc.plays) { gc.plays = []; if (state.tab === 'gamecast' && data) paintPanel(); }
            });
    }

    function panel(d) {
        var seg = function (key) {
            var t = d[key];
            return '<button type="button" data-side="' + key + '" class="' + (state.side === key ? 'on' : '') + '">'
                + (t.logo ? '<img src="' + esc(t.logo) + '" alt="">' : '') + esc(t.school) + '</button>';
        };
        var segs = '<div class="sp-seg">' + seg('away') + seg('home') + '</div>';
        if (state.tab === 'gamecast' && d.gamecast) return gamecastPanel(d);
        if (state.tab === 'shots' && d.shots) return segs + shotChart(d) + espnNote(d, d.shots, true);
        // A live game keeps its preview under the stats; one with no box
        // yet is all preview.
        var after = d.game.live ? '<div class="hg-preview">' + preview(d) + '</div>' : '';
        if (!d.box) return d.game.live ? after : noBox(d);
        if (state.tab === 'box') return segs + boxTable(d) + espnNote(d, d.box);
        // The four factors explain a final; ESPN's lines carry only one of
        // them, so a stand-in box waits for CBBD's.
        var keys = d.game.final && d.box.source !== 'espn' ? factors(d) : '';
        var stats = '<h2 class="sp-h">Team stats' + (d.box.pace ? '<small>' + fixed(d.box.pace, 0) + ' possessions</small>' : '') + '</h2><div class="sp-card">' + teamStats(d) + '</div>';
        var top = '<h2 class="sp-h">Leaders</h2>' + leaders(d);
        // Mid-game the question is who is going off: leaders first, then
        // the fourteen team rows.
        return (keys.length > vsHead(d).length ? '<h2 class="sp-h">Keys to the game<small>Why it ended ' + d.away.points + '–' + d.home.points + '</small></h2><div class="sp-card">' + keys + '</div>' : '')
            + (d.game.live ? top + stats : stats + top) + espnNote(d, d.box) + after;
    }

    // Lines from ESPN stand in until CBBD's post-game data is stored
    // (modules/hoops-espn-live.js); say so, and that they will change.
    // A final's box always gets CBBD's; its chart only for a drafted team
    // (modules/hoops-shots.js), so the chart's note promises nothing.
    function espnNote(d, src, chart) {
        if (!src || src.source !== 'espn') return '';
        return '<p class="hg-src">' + (d.game.live ? 'Live stats from ESPN.'
            : chart ? 'Shot chart from ESPN.' : 'Early stats from ESPN. The official box score replaces them overnight.') + '</p>';
    }

    // `keepScroll`: new plays arriving keep the play list where it was.
    function paintPanel(keepScroll) {
        state.pick = null;            // a new tab or side starts with nothing picked
        var list = keepScroll === true ? root.querySelector('.hg-pbp-list') : null;
        var top = list ? list.scrollTop : 0;
        var t = root.querySelector('.sp-tabs');
        if (t) t.outerHTML = tabs(data);
        var host = root.querySelector('.hg-panel');
        if (!host) return;
        host.innerHTML = panel(data);
        if (top && root.querySelector('.hg-pbp-list')) root.querySelector('.hg-pbp-list').scrollTop = top;
    }

    // Each side's name at full length, or its abbreviation where the full
    // one would overflow its column. Re-run on resize and once the
    // Graduate webfont lands, since both change the width it needs.
    function fitHero() { kit.fitNames(root, '.hg-nm-t[data-abbr]'); }
    var heroWatched = false;
    function watchHero() {
        if (heroWatched) return;
        heroWatched = true;
        var t;
        window.addEventListener('resize', function () { clearTimeout(t); t = setTimeout(fitHero, 120); });
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitHero);
    }

    // `keep`: a live refresh repaints with the viewer's tab, team and box
    // mode left as they were, rather than snapping back to the defaults.
    function render(d, keep) {
        var refreshing = keep === true && !!data;
        // A live refresh repaints everything; what the viewer was looking at
        // inside the panel — the shot they tapped, how far the Advanced box
        // is scrolled — goes back where it was.
        var scroller = refreshing ? root.querySelector('.hg-box-scroll') : null;
        var scrollLeft = scroller ? scroller.scrollLeft : 0;
        var pick = refreshing ? state.pick : null;
        var pbpList = refreshing ? root.querySelector('.hg-pbp-list') : null;
        var pbpTop = pbpList ? pbpList.scrollTop : 0;
        // The game just went final: its log may now come from CBBD.
        if (refreshing && data.game.live && d.game.final) resetPlays();
        data = d;
        var h = (window.location.hash || '').replace('#', '');
        if (!refreshing || (state.tab === 'box' && !d.box) || (state.tab === 'shots' && !d.shots) || (state.tab === 'gamecast' && !d.gamecast)) {
            // A live game opens on its Gamecast; a final on its Summary.
            state.tab = h === 'box' && d.box ? 'box' : h === 'shots' && d.shots ? 'shots'
                : (h === 'gamecast' || (!h && d.game.live)) && d.gamecast ? 'gamecast' : 'summary';
        }
        // Open the box on the viewer's own team; failing that, the one side
        // somebody rosters; otherwise the left-hand (away) side, so the toggle
        // reads in the scoreboard's order.
        var mine = function (t) { return !!(t.owner && t.owner.mine); };
        state.colors = kit.matchColors(d.away, d.home);
        if (!refreshing) {
            state.side = mine(d.home) ? 'home' : mine(d.away) ? 'away'
                : (d.home.owner && !d.away.owner ? 'home' : 'away');
        }
        // A live game with ESPN's lines gets the box and chart tabs, its
        // preview kept under the Summary.
        root.innerHTML = d.game.final
            ? hero(d) + fantasy(d) + netCard(d) + tabs(d) + '<div class="hg-panel" role="tabpanel">' + panel(d) + '</div>'
            : d.game.live && (d.box || d.shots || d.gamecast)
                ? hero(d) + tabs(d) + '<div class="hg-panel" role="tabpanel">' + panel(d) + '</div>'
                : hero(d) + '<div class="hg-preview">' + preview(d) + '</div>';
        var title = document.querySelector('title');
        if (title) title.setAttribute('data-league-title', abbr(d.away) + (d.game.neutralSite ? ' vs ' : ' at ') + abbr(d.home));
        if (window.ccLeague && window.ccLeague.paint) window.ccLeague.paint();
        kit.countUp(root);
        fitHero();
        watchHero();
        if (scrollLeft && root.querySelector('.hg-box-scroll')) root.querySelector('.hg-box-scroll').scrollLeft = scrollLeft;
        if (pbpTop && root.querySelector('.hg-pbp-list')) root.querySelector('.hg-pbp-list').scrollTop = pbpTop;
        state.pick = null;
        var floor = root.querySelector('.hg-shot-floor');
        if (pick && floor && pick.side === state.side && d.shots) {
            var k = (d.shots[state.side] || []).findIndex(function (s) {
                return s.period === pick.period && s.clock === pick.clock && s.x === pick.x && s.y === pick.y;
            });
            if (k > -1) pickShot(floor, k);
        }
    }

    // A tap on the chart: the nearest shot within a few feet, since a dot is
    // far smaller than a fingertip. Measured in court feet off the SVG's own
    // box, so it holds at any width.
    function tapShot(e, svg) {
        var list = (data.shots && data.shots[state.side]) || [];
        var box = svg.getBoundingClientRect();
        if (!list.length || !box.width) return;
        var vb = (svg.getAttribute('viewBox') || '').split(/\s+/).map(Number);   // x y w h
        var x = vb[0] + (e.clientX - box.left) * vb[2] / box.width;
        var y = vb[1] + (e.clientY - box.top) * vb[3] / box.height;
        var best = -1, bestD = 3;
        list.forEach(function (s, i) {
            var dd = Math.sqrt((s.x - x) * (s.x - x) + (s.y - y) * (s.y - y));
            if (dd <= bestD) { best = i; bestD = dd; }
        });
        pickShot(svg, best);
    }

    // Mark one shot (or none): ring it, dim the rest, and label it beside the
    // dot, with the same words under the court for screen readers.
    function pickShot(svg, k) {
        var list = (data.shots && data.shots[state.side]) || [];
        var wrap = svg.parentNode, out = root.querySelector('.hg-shot-tip');
        Array.prototype.forEach.call(svg.querySelectorAll('.sel, .ring'), function (n) {
            if (n.classList.contains('ring')) n.parentNode.removeChild(n); else n.classList.remove('sel');
        });
        var old = wrap.querySelector('.hg-shot-label');
        if (old) wrap.removeChild(old);
        var s = list[k];
        // Kept so a live refresh can put the same shot back (render).
        state.pick = s ? { side: state.side, period: s.period, clock: s.clock, x: s.x, y: s.y } : null;
        svg.classList.toggle('picked', !!s);
        if (out) out.classList.toggle('on', !!s);
        if (!s) { if (out) out.textContent = 'Tap a dot to see the shot.'; return; }
        var names = shortNames(list.map(function (p) { return { name: p.shooter || '' }; }));
        var dot = svg.querySelector('[data-k="' + k + '"]');
        if (dot) dot.classList.add('sel');
        var ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        ring.setAttribute('class', 'ring'); ring.setAttribute('cx', s.x); ring.setAttribute('cy', s.y); ring.setAttribute('r', '1.9');
        svg.appendChild(ring);
        var tip = shotTip(s, names);
        if (out) out.textContent = tip;
        var who = s.shooter ? (names[s.shooter] || s.shooter) : (s.made ? 'Made' : 'Missed');
        var what = tip.indexOf(' · ') > -1 && s.shooter ? tip.slice(tip.indexOf(' · ') + 3) : tip;
        var label = document.createElement('div');
        label.className = 'hg-shot-label' + (s.y < 9 ? ' below' : '');
        label.innerHTML = esc(who) + (s.shooter ? '<small>' + esc(what) + '</small>' : '');
        // Where the dot is, as a share of the chart; kept inside its edges.
        var vb = (svg.getAttribute('viewBox') || '-1 -1 52 49').split(/\s+/).map(Number);
        var at = (100 * (s.x - vb[0]) / vb[2]) + '%';
        label.style.left = at;
        label.style.top = (100 * (s.y - vb[1]) / vb[3]) + '%';
        wrap.appendChild(label);
        // Kept inside the court's edges — in percent and px together, so it
        // stays beside the dot when the phone rotates.
        var half = Math.ceil(label.offsetWidth / 2) + 4;
        if (half > 4) label.style.left = 'clamp(' + half + 'px, ' + at + ', calc(100% - ' + half + 'px))';
    }

    // Advanced box: a tap on a value lights its row and column (a name, just
    // the row; a header, just the column) so a number can be read across 21
    // columns. The NEXT tap anywhere in the table only clears it — never
    // moves it — so there is always a way back to a clean table.
    function highlight(cell) {
        var table = cell.closest('table');
        var lit = table.querySelectorAll('.hl-col, .hl-row, .hl-x');
        if (table.classList.contains('hl')) {
            table.classList.remove('hl');
            Array.prototype.forEach.call(lit, function (n) { n.classList.remove('hl-col', 'hl-row', 'hl-x'); });
            return;
        }
        var row = cell.parentNode;
        if (row.classList.contains('grp')) return;            // Starters / Bench
        var col = cell.cellIndex, header = cell.tagName === 'TH';
        if (header && col === 0) return;                      // "Player": nothing to light
                              // "Player": nothing to light
        var rows = Array.prototype.filter.call(table.rows, function (r) { return !r.classList.contains('grp'); });
        if (col > 0) rows.forEach(function (r) { if (r.cells[col]) r.cells[col].classList.add('hl-col'); });
        if (!header) row.classList.add('hl-row');
        if (col > 0 && !header) cell.classList.add('hl-x');
        table.classList.add('hl');
    }

    root.addEventListener('click', function (e) {
        if (!data) return;
        var floor = e.target.closest('.hg-shot-floor');
        if (floor) { tapShot(e, floor); return; }
        var advCell = e.target.closest('.hg-box.adv th, .hg-box.adv td');
        if (advCell) { highlight(advCell); return; }
        var adv = e.target.closest('[data-adv]');
        if (adv) {
            state.adv = adv.getAttribute('data-adv') === '1';
            paintPanel();
            return;
        }
        var chart = e.target.closest('[data-gc-chart]');
        if (chart) { gc.chart = chart.getAttribute('data-gc-chart'); paintPanel(true); return; }
        var which = e.target.closest('[data-gc-pbp]');
        if (which) { gc.pbp = which.getAttribute('data-gc-pbp'); paintPanel(); return; }
        var per = e.target.closest('[data-gc-per]');
        if (per) {
            var k = Number(per.getAttribute('data-gc-per'));
            gc.open[k] = per.getAttribute('aria-expanded') !== 'true';
            paintPanel(true);
            return;
        }
        var tab = e.target.closest('[data-tab]');
        if (tab) {
            state.tab = tab.getAttribute('data-tab');
            if (window.history && window.history.replaceState) window.history.replaceState(null, '', '#' + state.tab);
            paintPanel();
            return;
        }
        var side = e.target.closest('[data-side]');
        if (side) {
            state.side = side.getAttribute('data-side');
            paintPanel();
        }
    });

    function url() { return '/hoops/games/' + encodeURIComponent(root.getAttribute('data-game-id')) + '/page'; }
    function load() {
        return kit.load(url(), function (d) { render(d); schedule(d); }, root, 'game');
    }

    // A live game refreshes itself, as football's game page does: the score,
    // the clock and points by half come from the live poller, so this reads
    // our own API only — no CBBD call. Paused while the tab is hidden, and
    // caught up the moment it is shown again. Stops once the game is final.
    var LIVE_MS = 15000;
    var timer = null;
    function schedule(d) {
        clearTimeout(timer);
        if (!d || !d.game || !d.game.live || document.hidden) return;
        timer = setTimeout(refresh, LIVE_MS);
    }
    function refresh() {
        return window.fetch(url(), { headers: { Accept: 'application/json' } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                if (d && d.game) {
                    render(d, true);
                    schedule(d);
                    // The Gamecast tops up its log alongside the page.
                    if (state.tab === 'gamecast' && gc.plays && d.game.live) loadPlays(gc.plays.length);
                } else schedule(data);
            })
            // A failed refresh keeps the page as it was and tries again.
            .catch(function () { schedule(data); });
    }
    document.addEventListener('visibilitychange', function () {
        if (document.hidden) { clearTimeout(timer); return; }
        if (data && data.game && data.game.live) refresh();
    });

    window.ccHoopsGame = { render: render, load: load, state: state, shortNames: shortNames, countdown: countdown, netDay: netDay };
    load();
})();
