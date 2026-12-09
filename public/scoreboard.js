// Game-day scoreboard: the whole FBS slate for a week, kickoff-ordered, with
// the league's drafted teams badged with their owner and live fantasy points.
//
// The server does the joining (GET /games/scoreboard/:league/:season/:week);
// this file owns three things the server can't: the filter chips, the day
// grouping, and the refresh loop.

// The key the server gives the one postseason slate (modules/league-scoreboard
// POSTSEASON_KEY). Every other slate is keyed by its regular week number.
var SB_POST = 'post';

var sbState = {
    // The slate on screen: a regular week's number, or SB_POST.
    key: null,
    week: null,
    weeks: [],
    weekMeta: [],
    weekRange: null,
    games: [],
    // null until the first slate lands or the viewer's remembered chip is read:
    // the default depends on whether this week has any league games (#640).
    filter: null,
    filterChosen: false,
    conf: '',
    // Postseason only: 'bowl' | 'playoff' | null (both). Applied BEFORE the
    // chips below it — it picks which games are in the slate at all, so "My
    // league" under "Playoffs" means our teams in the CFP.
    post: null,
    liveCount: 0,
    timer: null
};

// Refresh cadence. The live poller writes new scores every 10 seconds
// (modules/scheduler.js), so 10s here means "at most 10s behind the truth we
// have" — matching the two stages keeps either one from being the bottleneck.
// With nothing in progress there's nothing to be behind, so we back off hard.
//
// This costs our own dyno, not CFBD: the scoreboard endpoint is served from
// Mongo and makes no upstream call.
var LIVE_MS = 10000;
var IDLE_MS = 300000;

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
}

function sbApi(url) {
    return fetch(url, { headers: { Accept: 'application/json' } }).then(function (r) {
        if (!r.ok) throw new Error('Request failed: ' + r.status);
        return r.json();
    });
}

// ---- formatting -------------------------------------------------------------

function kickoff(startDate, tbd) {
    return window.ccKickoff.time(startDate, tbd, 'spaced');
}

// The heading a game is filed under. This needs the TBD flag as much as the
// kickoff line does: a TBD game is stored at midnight EASTERN, so read in the
// viewer's zone it opened a Friday heading of its own above the Saturday slate
// it belongs to (public/kickoff-day.js).
function dayKey(startDate, tbd) {
    return window.ccKickoff.dayKey(startDate, tbd);
}

// Q3 8:42 / OT. Periods past 4 are overtime — CFBD keeps counting (5 = OT1).
// Basketball plays halves: 2nd 8:43, then OT, 2OT (period 3 = OT1).
function isBasketball() { return typeof SPORT !== 'undefined' && SPORT === 'basketball'; }
function clockLabel(game) {
    if (game.period == null) return 'Live';
    var p = game.period;
    var qtr = isBasketball()
        ? (p === 1 ? '1st' : p === 2 ? '2nd' : (p > 3 ? (p - 2) : '') + 'OT')
        : (p <= 4 ? 'Q' + p : 'OT' + (p > 5 ? p - 4 : ''));
    return game.clock ? qtr + ' ' + game.clock : qtr;
}

// A game past its tip that neither feed has scored yet reads live by the
// clock alone (gameState in modules/hoops-league-scoreboard.js and
// modules/league-scoreboard.js) — tip-off running late, or a game the poller
// has not reached. Bare "Live" over two empty rows looked broken next to cards
// with a running score (#640), so say what is missing.
function scorePending(game) {
    return game.state === 'live' && game.home.points == null && game.away.points == null;
}

function stateLabel(game) {
    if (game.state === 'final') return 'Final';
    if (game.state === 'live') return clockLabel(game) + (scorePending(game) ? ' \u00b7 score pending' : '');
    return kickoff(game.startDate, game.startTimeTbd);
}

// ---- rendering --------------------------------------------------------------

// The manager's profile picture when they've set one, initials otherwise —
// the same fallback every other manager surface uses (standings, h2h-card,
// draft room). Cloudinary is asked for a face-cropped 48px so a 18px chip on a
// retina screen isn't downloading the full upload.
function ownerAvatarHtml(o) {
    if (o.avatarUrl) {
        var src = o.avatarUrl.indexOf('/upload/') !== -1
            ? o.avatarUrl.replace('/upload/', '/upload/c_fill,g_face,w_48,h_48,q_auto,f_auto/')
            : o.avatarUrl;
        return '<span class="sb-owner-chip"><img src="' + esc(src) + '" alt=""></span>';
    }
    var style = o.color ? ' style="background:' + esc(o.color) + '"' : '';
    return '<span class="sb-owner-chip sb-owner-initials"' + style + '>' + esc(o.initials) + '</span>';
}

// The avatar links to its manager, the same as every other manager surface
// (standings, h2h-card, CFP bracket, team page). It also carries the only
// answer to "whose is that?" on touch, where the title tooltip never appears.
//
// The points stay outside the link: they belong to the game, not the manager,
// and folding them in would make a 20px chip and its badge one wide target
// sitting between two others.
// The logged-in manager's account id — what an owner's userId carries — so
// their own badges stand out and "My teams" can find them (#638).
function sbViewerId() {
    try {
        var inner = (window.userState && userState.user_metadata && userState.user_metadata.metadata) || {};
        return inner.userId || window.localStorage.getItem('userId') || null;
    } catch (e) { return null; }
}
function isMine(side) {
    var me = sbViewerId();
    return !!(me && side && side.owner && String(side.owner.userId) === String(me));
}

// A game for "My teams": one of the viewer's teams is on it, or — for a CFP
// game whose sides aren't decided yet — can still reach it.
function involvesMe(g) {
    if (isMine(g.home) || isMine(g.away)) return true;
    var me = sbViewerId();
    return !!(me && (g.contenderOwners || []).indexOf(String(me)) !== -1);
}

function ownerHtml(side) {
    var o = side.owner;
    if (!o) return '';
    var pts = (o.points != null && o.points > 0) ? '<span class="sb-owner-pts">+' + o.points + '</span>' : '';
    var label = o.franchise ? o.franchise + ' (' + o.name + ')' : o.name;
    return '<span class="sb-owner' + (isMine(side) ? ' is-me' : '') + '">'
        + '<a class="sb-owner-link" href="/userHome?user=' + esc(o.userId) + '"'
        + ' title="' + esc(label) + '" aria-label="' + esc(label) + '">'
        + ownerAvatarHtml(o) + '</a>' + pts + '</span>';
}

function sideHtml(side, game, isWinner) {
    // A scheduled CFP game's undecided side ("BYU / Indiana winner"): a label,
    // not a team, so no logo, no link and nothing on the right.
    if (side.tbd) {
        return '<div class="sb-side is-tbd">'
            + '<i class="fa-solid fa-helmet-un sb-logo-fallback"></i>'
            + '<span class="sb-team sb-team-tbd">' + esc(side.team) + '</span>'
            + '<span class="sb-score"></span>'
            + '</div>';
    }
    var logo = side.logo
        ? '<img class="sb-logo" src="' + esc(side.logo) + '" alt="">'
        : '<i class="fa-solid fa-helmet-un sb-logo-fallback"></i>';
    var rank = side.rank ? '<span class="sb-rank">' + side.rank + '</span>' : '';
    // Records only while a game still lies ahead. The Record collection holds
    // today's record, not the one a team carried into a game five weeks ago, so
    // on a finished game it would quietly describe the wrong moment — and a
    // final score is the more interesting number anyway.
    var record = (side.record && game.state !== 'final')
        ? '<span class="sb-record">(' + esc(side.record) + ')</span>' : '';
    // A football beside the SCORE of the team with the ball, matching the My Team
    // cards. CFBD reports possession as the side ('home' / 'away'), which
    // modules/league-scoreboard.js resolves — the old comparison against a school
    // name never matched, so this never drew at all.
    //
    // Rendered on BOTH rows and merely hidden on the one without the ball, the
    // same way .sb-win handles the winner caret: the hidden twin keeps its box,
    // so the two rows' scores stay in a single column. Emitted only when someone
    // actually has the ball, so pre and final cards pay nothing for it.
    var anyBall = game.state === 'live' && !!(game.home.possession || game.away.possession);
    var poss = anyBall
        ? '<i class="fa-solid fa-football sb-poss' + (side.possession ? ' has-ball' : '') + '"'
            + (side.possession ? ' aria-label="Has possession"' : ' aria-hidden="true"') + '></i> '
        : '';

    // The right-hand slot is the score once there is one; before kickoff it
    // carries the spread, on the row of the team laying the points. That reads
    // as "Georgia Tech is giving 7" against the team it applies to, which the
    // old meta-line version ("Georgia Tech -7 · ESPN") had to spell out.
    // On a final, the score carries a caret marking the winner — the same
    // fa-caret-left the My Team cards use. It is rendered on BOTH rows and
    // hidden on the loser's rather than omitted, so the two scores stay in one
    // column instead of the winner's shifting left by the width of the icon.
    // Brightness alone marks the winner otherwise, and colour alone is not a
    // signal everyone receives.
    var trailing;
    if (game.state === 'final') {
        trailing = (side.points != null ? side.points : '')
            + '<i class="fa-solid fa-caret-left sb-win' + (isWinner ? ' is-win' : '') + '" aria-hidden="true"></i>'
            + (isWinner ? '<span class="sb-sr">Winner</span>' : '');
    } else if (side.points != null) {
        trailing = side.points;
    } else {
        trailing = (game.state === 'pre' && side.line)
            ? '<span class="sb-line">' + esc(side.line) + '</span>' : '';
    }

    return '<div class="sb-side' + (isWinner ? ' is-winner' : '') + (side.owner ? ' is-rostered' : '') + '">'
        + logo + rank
        + '<a class="sb-team" href="/team?team=' + side.id + '">' + esc(side.team) + '</a>'
        + record + ownerHtml(side)
        + '<span class="sb-score">' + poss + trailing + '</span>'
        + '</div>';
}

function cardHtml(game) {
    var homeWon = game.state === 'final' && game.home.points > game.away.points;
    var awayWon = game.state === 'final' && game.away.points > game.home.points;

    // The spread used to live here; it now sits on the favoured team's own row
    // (see sideHtml), so the meta line is broadcast + weather only.
    var meta = [];
    if (game.outlet) meta.push(esc(game.outlet));
    if (game.weather && window.ccWeatherEmoji && window.ccWeatherEmoji[game.weather.emoji]) {
        meta.push(window.ccWeatherEmoji[game.weather.emoji]);
    }

    // Down-and-distance, live only — it comes free with the scoreboard poll
    // (modules/scoreboard.js) and only exists while a game is in progress.
    //
    // The last play description is deliberately NOT here. It is a full sentence,
    // routinely wider than a card, and in a forty-card grid it was noise next to
    // the one line that actually reads at a glance. The game detail page carries
    // the prose.
    // A CFP game CFBD hasn't listed yet (hand-entered schedule): the bowl on
    // its own line, since "TBD vs TBD" alone says nothing about which game it
    // is. No game page exists, so the card is not a link.
    if (game.placeholder) {
        // Highlighted only for an owner actually drawn on it; a card that is
        // in "My league" for a team that might still get there stays plain.
        return '<div class="sb-card sb-state-pre sb-placeholder' + (game.home.owner || game.away.owner ? ' is-league' : '') + '"'
            + ' data-slot="' + esc(game.slot) + '">'
            + '<div class="sb-card-head">'
            + '<span class="sb-state">' + esc(stateLabel(game)) + '</span>'
            + (meta.length ? '<span class="sb-meta">' + meta.join(' · ') + '</span>' : '')
            + '</div>'
            + sideHtml(game.away, game, false)
            + sideHtml(game.home, game, false)
            + (game.notes ? '<div class="sb-bowl-line">' + esc(game.notes) + '</div>' : '')
            + '</div>';
    }

    var live = game.situation
        ? '<div class="sb-live-line"><span class="sb-situation">' + esc(game.situation) + '</span></div>'
        : '';

    // A div, not an <a>. The card links to the game detail page AND each team
    // name links to that team — and an <a> inside an <a> is invalid HTML that
    // browsers "fix" by closing the outer one early, which drops every row out
    // of the card. The navigation lives in a delegated click handler instead.
    return '<div class="sb-card sb-state-' + game.state + (game.leagueGame ? ' is-league' : '') + '"'
        + ' data-game="' + game.id + '" role="link" tabindex="0"'
        + ' aria-label="' + esc(game.away.team + ' at ' + game.home.team) + '">'
        + '<div class="sb-card-head">'
        + '<span class="sb-state">' + esc(stateLabel(game)) + '</span>'
        + (meta.length ? '<span class="sb-meta">' + meta.join(' · ') + '</span>' : '')
        + '</div>'
        + sideHtml(game.away, game, awayWon)
        + sideHtml(game.home, game, homeWon)
        + live
        + '</div>';
}

// The chips filter the slate the browser already has — no refetch. A week is
// ~90 games and it all arrived in one response, so every filter is instant.
//
// Exactly ONE filter applies at a time: the three chips and the conference
// dropdown are a single choice, not a stack. Combining them mostly produced
// dead ends — "Top 25 + Sun Belt" is usually zero games, and the empty screen
// gives no hint which of the two to relax.
function slateGames() {
    if (sbState.key !== SB_POST || !sbState.post) return sbState.games;
    return sbState.games.filter(function (g) { return g.postseasonKind === sbState.post; });
}

function visibleGames() {
    var slate = slateGames();
    if (sbState.conf) {
        return slate.filter(function (g) {
            return g.home.conference === sbState.conf || g.away.conference === sbState.conf;
        });
    }
    return slate.filter(function (g) {
        if (sbState.filter === 'league') return g.leagueGame;
        if (sbState.filter === 'mine') return involvesMe(g);
        if (sbState.filter === 'top25') return g.ranked;
        return true;
    });
}

// The chip a viewer last picked, remembered per sport (a basketball and a
// football league share an origin, and "My league" means a different slate on
// each). Only the four chips: a conference is a one-off look, and its names
// do not carry from one sport to the other. Storage can throw (private mode,
// blocked site data), and the page works without it.
var SB_FILTERS = ['all', 'mine', 'league', 'top25'];
function sbFilterKey() { return 'sbFilter:' + (isBasketball() ? 'basketball' : 'football'); }
function savedFilter() {
    try {
        var v = window.localStorage.getItem(sbFilterKey());
        return SB_FILTERS.indexOf(v) !== -1 ? v : null;
    } catch (e) { return null; }
}
function saveFilter(filter) {
    try { window.localStorage.setItem(sbFilterKey(), filter); } catch (e) { /* not remembered, still applied */ }
}

// Opens on "My league" (#640): "All" is ~300 basketball games a week, most of
// them nobody here owns, including non-D1 opponents. A remembered chip wins —
// unless it is one that would open on nothing: a week with no league games (a
// viewer in no league, a bowl week) opens on "All", and so does a remembered
// "My teams" in a week none of the viewer's teams play. Otherwise one tap on a
// chip would strand every later visit on "No games match this filter."
// Re-decided on every week change until the viewer picks a chip.
function defaultFilter(games) {
    var list = games || [];
    var league = list.some(function (g) { return g.leagueGame; });
    var saved = savedFilter();
    if (saved === 'mine') {
        return list.some(involvesMe) ? 'mine' : 'all';
    }
    if (saved && saved !== 'league') return saved;
    return league ? 'league' : 'all';
}

// Laces (Dribbles on a hoops league) over an empty or failed slate. Standing
// still: nothing is loading any more.
function sbMascot(pose) {
    if (!window.ccMascot) return '';
    return '<div class="ccm-empty-mascot" aria-hidden="true">'
        + window.ccMascot.html({ size: 'full', pose: pose, sport: isBasketball() ? 'basketball' : 'football' }) + '</div>';
}

function render() {
    var container = document.getElementById('scoreboard-content');
    var games = visibleGames();

    if (!games.length) {
        // An empty week and an over-narrow filter are different problems, and
        // telling someone their filter is wrong when the week simply has no
        // games sends them hunting for a chip to un-click. Championship week
        // sits empty until the matchups are known, so this is a real state.
        var msg = sbState.games.length
            ? 'No games match this filter.'
            : (sbState.key === SB_POST ? 'No postseason games scheduled yet.' : 'No games scheduled this week.');
        // The mascot only stands in for a truly empty week; a filter miss is the
        // viewer's own doing and stays a plain line.
        container.innerHTML = (sbState.games.length ? '' : sbMascot('cheer')) + '<p class="sb-empty">' + msg + '</p>';
        return;
    }

    // Games arrive kickoff-ordered, but the heading a game files under is NOT a
    // function of that order any more: a TBD game is keyed in Eastern and a
    // firm one in the viewer's zone. For a viewer west of Eastern a late Friday
    // kickoff (9 PM Pacific = 04:00Z) sorts after a Saturday TBD placeholder at
    // the same instant while keying as Friday, and a run-length grouping would
    // then open "Saturday" twice with a "Friday" wedged between them. Grouping
    // into buckets in first-seen order keeps the sequence and cannot split a day.
    var order = [];
    var buckets = {};
    games.forEach(function (g) {
        var day = dayKey(g.startDate, g.startTimeTbd);
        if (!buckets[day]) { buckets[day] = ''; order.push(day); }
        buckets[day] += cardHtml(g);
    });
    var html = order.map(function (day) {
        return '<h2 class="sb-day">' + esc(day) + '</h2><div class="sb-grid">' + buckets[day] + '</div>';
    }).join('');

    container.innerHTML = html;
}

// "Aug 29 - Sep 1", or a single date when the whole slate lands on one day.
function weekDateLabel(range) {
    if (!range) return '';
    var opts = { month: 'short', day: 'numeric' };
    var first = new Date(range.first);
    var last = new Date(range.last);
    if (isNaN(first) || isNaN(last)) return '';
    var a = first.toLocaleDateString('en-US', opts);
    var b = last.toLocaleDateString('en-US', opts);
    return a === b ? a : a + ' \u2013 ' + b;
}

// Two controls for the same job, one shown per screen size (CSS decides which):
// a strip of every week where there is room to lay the season out, and the
// arrows-plus-picker on a phone, where a strip would cost a row of height and
// still need swiping. Both are always rendered, so neither can go stale in the
// moment the viewport crosses the breakpoint.
// "Oct 6 - 10" when a week sits inside one month, "Aug 29 - Sep 7" when it
// straddles two, "Dec 12" for a one-day week. Short enough to sit under a
// "Week 6" without widening the button.
function weekDateShort(range) {
    if (!range) return '';
    var opts = { month: 'short', day: 'numeric' };
    var a = new Date(range.first), b = new Date(range.last);
    if (isNaN(a) || isNaN(b)) return '';
    var first = a.toLocaleDateString('en-US', opts);
    if (a.toDateString() === b.toDateString()) return first;
    if (a.getMonth() === b.getMonth()) {
        return first + ' \u2013 ' + b.getDate();
    }
    return first + ' \u2013 ' + b.toLocaleDateString('en-US', opts);
}

// "Week 6", or "Postseason" for the bowl slate.
function slateLabel(key) {
    return key === SB_POST ? 'Postseason' : 'Week ' + key;
}

// data-week / option values are strings; regular keys are numbers.
function parseKey(v) {
    if (v === SB_POST) return SB_POST;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
}

// The Bowls / Playoffs row exists only on the postseason slate.
function renderPostFilter() {
    var row = document.querySelector('.sb-post-filters');
    if (!row) return;
    var isPost = sbState.key === SB_POST;
    row.hidden = !isPost;
    row.querySelectorAll('.sb-post-chip').forEach(function (c) {
        var on = isPost && c.getAttribute('data-post') === sbState.post;
        c.classList.toggle('is-active', on);
        c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
}

function renderWeekNav() {
    var weeks = sbState.weeks || [];
    var label = sbState.key != null ? slateLabel(sbState.key) : 'No games';

    document.querySelectorAll('.week-label-name').forEach(function (el) {
        el.textContent = label;
    });
    document.querySelectorAll('.week-dates').forEach(function (el) {
        el.textContent = weekDateLabel(sbState.weekRange);
    });

    var sel = document.getElementById('week-select');
    if (!weeks.length) {
        sel.innerHTML = '<option>' + label + '</option>';
        sel.disabled = true;
    } else {
        sel.innerHTML = weeks.map(function (w) {
            return '<option value="' + w + '">' + slateLabel(w) + '</option>';
        }).join('');
        sel.value = String(sbState.key);
        sel.disabled = false;
    }

    document.getElementById('week-strip').innerHTML = (sbState.weekMeta || []).map(function (m) {
        var on = m.key === sbState.key;
        return '<button type="button" class="sb-week' + (on ? ' is-active' : '') + '"'
            + ' data-week="' + m.key + '" aria-pressed="' + (on ? 'true' : 'false') + '">'
            + '<span class="sb-week-n">' + slateLabel(m.key) + '</span>'
            + '<span class="sb-week-d">' + esc(weekDateShort(m)) + '</span>'
            + '</button>';
    }).join('');

    var i = weeks.indexOf(sbState.key);
    document.getElementById('week-prev').disabled = i <= 0;
    document.getElementById('week-next').disabled = i < 0 || i >= weeks.length - 1;

    renderPostFilter();
    centerActiveWeek();
    syncStickyTop();
}

// Keep the chosen week in view without letting the browser scroll the PAGE to
// get there — scrollIntoView on a horizontally scrolling strip will happily
// move the document too, which on this page means jumping away from the games.
// Setting scrollLeft directly only ever moves the strip.
function centerActiveWeek() {
    var strip = document.getElementById('week-strip');
    var active = strip.querySelector('.sb-week.is-active');
    if (!active) return;
    var target = active.offsetLeft - (strip.clientWidth / 2) + (active.offsetWidth / 2);
    strip.scrollLeft = Math.max(0, target);
}

// Paints whichever of the four controls is the active filter, and only that
// one. A chosen conference is shown by the select itself carrying the active
// styling, with no chip lit — otherwise "All" would sit highlighted next to a
// dropdown reading "SEC", which claims two filters are on at once.
function renderFilterState() {
    var sel = document.getElementById('conf-filter');
    var confActive = !!sbState.conf;
    sel.classList.toggle('is-active', confActive);
    document.querySelectorAll('.sb-chip').forEach(function (c) {
        var on = !confActive && c.getAttribute('data-filter') === sbState.filter;
        c.classList.toggle('is-active', on);
        c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
}

// Options are { name, label }: the value stays the full conference name the
// games carry, while the label is the short form that fits the control.
function renderConfOptions(conferences) {
    var sel = document.getElementById('conf-filter');
    var keep = sel.value;
    var list = conferences || [];
    sel.innerHTML = '<option value="">Conference</option>'
        + list.map(function (c) {
            return '<option value="' + esc(c.name) + '">' + esc(c.label) + '</option>';
        }).join('');
    // A conference the new week has no games in falls back to "all" rather than
    // leaving the chip row claiming a filter that matches nothing.
    sel.value = list.some(function (c) { return c.name === keep; }) ? keep : '';
    if (keep && !sel.value) sbState.filter = 'all';
    sbState.conf = sel.value;
    renderFilterState();
}

// Two copies of the status line exist — one in the desktop header, one in the
// phone week row — and only ever one is displayed. Update both.
function renderLiveCount() {
    var text = sbState.liveCount
        ? sbState.liveCount + (sbState.liveCount === 1 ? ' game live' : ' games live')
        : '';
    document.querySelectorAll('.sb-live-count').forEach(function (el) {
        el.hidden = !sbState.liveCount;
        el.textContent = text;
    });
}

// ---- data -------------------------------------------------------------------

// `key` is a regular week number, SB_POST for the postseason, or null for "the
// slate the server would open on". The postseason is named by its season type
// alone: it is one slate whatever CFBD weeks it spans.
function sbUrl(key, live) {
    var post = key === SB_POST;
    var base = (isBasketball() ? '/hoops/games/scoreboard/' : '/games/scoreboard/')
        + LEAGUE_CODE + '/' + APP_YEAR + (key != null && !post ? '/' + key : '');
    var q = [];
    if (post) q.push('seasonType=postseason');
    if (live) q.push('live=1');
    return base + (q.length ? '?' + q.join('&') : '');
}

// `jumpToCurrent` is set by the first paint and by the week nav — both are
// arrivals at a slate nobody has looked at yet. A REFRESH that falls back to a
// full reload must not pass it: yanking the page around under someone who is
// reading a different part of the slate is exactly what this flag guards.
//
// `prevGames` is passed only by a refresh that fell back to a full load: it is
// the slate as it stood before, so the scores that moved in between can still
// be marked. Every other caller is an arrival, and an arrival is not news.
function loadWeek(key, jumpToCurrent, prevGames) {
    return sbApi(sbUrl(key, false)).then(function (data) {
        // A route that predates slate keys (the hoops scoreboard) answers with
        // week numbers only, which are the keys.
        var newKey = data.key !== undefined ? data.key : data.week;
        // Leaving the postseason drops its Bowls / Playoffs choice; coming back
        // starts on the whole postseason again.
        if (newKey !== sbState.key) sbState.post = null;
        sbState.key = newKey;
        sbState.week = data.week;
        // The payload carries each week with its dates; the arrows only need the
        // keys, so keep both rather than mapping on every keystroke.
        sbState.weekMeta = (data.weeks || []).map(function (m) {
            return m.key !== undefined ? m : Object.assign({ key: m.week }, m);
        });
        sbState.weeks = sbState.weekMeta.map(function (m) { return m.key; });
        sbState.weekRange = data.weekRange || null;
        sbState.games = data.games || [];
        sbState.liveCount = data.liveCount || 0;
        if (!sbState.filterChosen) sbState.filter = defaultFilter(slateGames());
        renderWeekNav();
        renderConfOptions(data.conferences);
        renderLiveCount();
        render();
        if (prevGames) markChangesSafely(prevGames, sbState.games);
        if (jumpToCurrent) scrollToCurrent();
        scheduleRefresh();
    }).catch(function (err) {
        console.error('Scoreboard load failed:', err);
        document.getElementById('scoreboard-content').innerHTML =
            sbMascot('icepack') + '<p class="sb-empty">Couldn\'t load the slate. Try refreshing.</p>';
    });
}

// Land on what's still to come rather than on last Saturday's finals.
//
// Live games first; failing that, the next kickoff. Anchoring only on live
// games was too narrow — something is actually in progress for a few hours a
// week, and every other hour the page opened on results five days old. "First
// game that isn't over" is the same answer during a slate and a useful one
// outside it. A week that is entirely upcoming lands on its own first card,
// i.e. the top, which is where it should be anyway.
//
// Deferred until document.fonts.ready: Poppins loads asynchronously, and when
// it swaps in, ~90 cards each change height by a hair. Measured before the swap
// the target was ~470px off, which put the games near the bottom of the screen
// instead of under the filter row. Waiting for final text metrics lands it
// exactly.
//
// Instant, not smooth — this is an anchor jump on first paint, and animating
// 4,000px of slate is both slow and disorienting. Nothing to animate also means
// nothing for prefers-reduced-motion to object to.
function scrollToCurrent() {
    var run = function () {
        var content = document.getElementById('scoreboard-content');
        var card = document.querySelector('.sb-card.sb-state-live')
            || document.querySelector('.sb-card.sb-state-pre');

        // When the card we're aiming at opens its day, aim at the day heading
        // instead — landing on a bare "5:00 PM" with THURSDAY hidden behind the
        // filter row loses the one bit of context the jump was for. Mid-day
        // targets keep the card itself: scrolling back to the heading would bury
        // the game under everything already played that day.
        var target = card;
        if (card) {
            var grid = card.parentElement;
            if (!card.previousElementSibling && grid && grid.previousElementSibling
                && grid.previousElementSibling.classList.contains('sb-day')) {
                target = grid.previousElementSibling;
            }
        } else {
            // Nothing left to play — a past week, or a filter that matches only
            // finals. There is no "next game" to anchor on, so the top of the
            // slate is the answer; leaving the old scroll depth in place would
            // strand the reader mid-list in a slate they've never seen.
            target = content && content.firstElementChild;
        }
        if (!target) return;

        var stuck = document.querySelector('.sb-filter-bar');
        var offset = (stuck ? stuck.getBoundingClientRect().height : 0)
            + weekBarHeightPx() + stickyTopPx() + 12;
        var y = target.getBoundingClientRect().top + window.scrollY - offset;
        window.scrollTo(0, Math.max(0, y));
    };
    // No requestAnimationFrame here on purpose. rAF does not fire in a hidden
    // tab, so opening this page in a background tab (cmd-click, a restored
    // session) either never jumped at all or lurched much later when the tab was
    // finally focused. getBoundingClientRect forces layout synchronously, so
    // measuring straight after the font swap is already accurate.
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
        document.fonts.ready.then(run).catch(run);
    } else {
        run();
    }
}

// Patch one card in place rather than re-rendering the list. A full innerHTML
// rewrite every 30s throws away the user's scroll position and flickers the
// whole page — on the one screen someone leaves open for three hours.
function patchCard(game) {
    var card = document.querySelector('[data-game="' + game.id + '"]');
    if (!card) return false;
    var fresh = document.createElement('div');
    fresh.innerHTML = cardHtml(game);
    var next = fresh.firstChild;
    card.className = next.className;
    card.innerHTML = next.innerHTML;
    return true;
}

// ---- live motion ------------------------------------------------------------
//
// A patched card used to change silently: 14 became 21 and nothing said so,
// which on a page of forty cards meant nobody noticed. Now the score ticks up
// and the card glows — in the owner's colour when it's a league team, since
// "one of OURS just scored" is the thing this page is open for. A game going
// final settles: the caret slides in and the card gets a brief green edge.
// See public/live-motion.js for the rules (nothing animates on arrival).
function markChanges(prevGames, nextGames) {
    var lm = window.ccLiveMotion;
    if (!lm) return;
    var changes = lm.scoreChanges(prevGames, nextGames);
    var byId = {};
    nextGames.forEach(function (g) { byId[g.id] = g; });

    changes.scored.forEach(function (c) {
        var card = document.querySelector('[data-game="' + c.id + '"]');
        if (!card) return;
        var rows = card.querySelectorAll('.sb-side');
        var row = rows[c.side === 'away' ? 0 : 1];
        if (!row) return;
        var owner = byId[c.id] && byId[c.id][c.side] && byId[c.id][c.side].owner;
        var color = owner ? (owner.color || 'var(--cc-amber)') : 'var(--cc-muted-2)';
        lm.countTo(row.querySelector('.sb-score'), c.from, c.to);
        lm.pulse(row, 'sb-scored', color);
        lm.pulse(card, owner ? 'sb-flash-league' : 'sb-flash', color);
    });

    changes.finals.forEach(function (id) {
        var card = document.querySelector('[data-game="' + id + '"]');
        if (card) lm.pulse(card, 'sb-went-final');
    });
}

// Motion is decoration. A throw in it must never reach the refresh loop: in
// loadWeek's path it would show "Couldn't load the slate" and stop refreshing
// for good, and in the patch path it would skip the cache sync below and replay
// the same score every tick.
function markChangesSafely(prevGames, nextGames) {
    try {
        markChanges(prevGames, nextGames);
    } catch (err) {
        console.error('Scoreboard motion failed:', err);
    }
}

function refresh() {
    if (sbState.key == null) return Promise.resolve();

    return sbApi(sbUrl(sbState.key, true)).then(function (data) {
        var live = data.games || [];
        var wasLive = sbState.liveCount;
        sbState.liveCount = data.liveCount || 0;
        renderLiveCount();

        // A game that just kicked off has no card yet (it rendered as "pre"),
        // and one that just went final drops out of the live response with its
        // card still showing a clock. Either way the slate's shape changed, so
        // take the full payload instead of patching.
        var before = sbState.games.slice();
        var missing = live.some(function (g) { return !patchCard(g); });
        if (missing || sbState.liveCount !== wasLive) return loadWeek(sbState.key, false, before);
        markChangesSafely(before, live);

        // Keep the cached copy in step so a filter change doesn't repaint stale
        // scores from the last full load.
        live.forEach(function (g) {
            var i = sbState.games.findIndex(function (x) { return x.id === g.id; });
            if (i > -1) sbState.games[i] = g;
        });
        scheduleRefresh();
    }).catch(function (err) {
        console.error('Scoreboard refresh failed:', err);
        scheduleRefresh();
    });
}

function scheduleRefresh() {
    clearTimeout(sbState.timer);
    // A hidden tab is a phone in a pocket — nothing to update, and waking every
    // 30s to do it is the kind of thing that shows up in someone's battery
    // screen. The visibilitychange handler catches up on the way back.
    if (document.hidden) return;
    sbState.timer = setTimeout(refresh, sbState.liveCount ? LIVE_MS : IDLE_MS);
}

function loadLastUpdated() {
    sbApi('/standings/last-updated?league=' + encodeURIComponent(LEAGUE_CODE)).then(function (run) {
        if (!run) return;
        var when = new Date(run.finishedAt || run.startedAt);
        if (isNaN(when)) return;
        var label = 'Updated ' + when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        document.querySelectorAll('.sb-updated').forEach(function (el) {
            el.textContent = label;
        });
    }).catch(function () { /* the badge is a nicety, not worth a toast */ });
}

// ---- wiring -----------------------------------------------------------------

// The navbar is sticky with a height that changes between phone and desktop, so
// the filter row's own sticky offset is measured rather than hardcoded.
//
// Floor, not round: half a pixel too FAR down leaves a hairline of scrolling
// content visible between the navbar and the filter row, while half a pixel too
// high just tucks under an opaque navbar and is invisible. The CSS pairs this
// with an upward box-shadow in the page colour to cover the seam either way.
function stickyTopPx() {
    var nav = document.getElementById('navbar');
    return nav ? Math.floor(nav.getBoundingClientRect().height) : 0;
}
// Whichever week control is on screen — the strip on a wide screen, the arrows
// and picker on a phone — is sticky, and the filter row pins below it. Only one
// is ever displayed, so this measures the visible one and CSS offsets the
// filters by it. Published as a variable because CSS cannot measure the height
// of an element it has itself set to display:none.
//
// Floor for the same reason stickyTopPx does: half a pixel short tucks the
// filter row under the control, half a pixel long shows a hairline of scrolling
// content between them.
function weekBarHeightPx() {
    var els = [document.getElementById('week-strip'), document.querySelector('.week-nav')];
    for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el && getComputedStyle(el).display !== 'none') {
            return Math.floor(el.getBoundingClientRect().height);
        }
    }
    return 0;
}
function syncStickyTop() {
    var root = document.documentElement.style;
    root.setProperty('--sb-sticky-top', stickyTopPx() + 'px');
    root.setProperty('--sb-weeks-h', weekBarHeightPx() + 'px');
}

// The game a tap on the slate opens: the id on the card it landed in. A
// scheduled CFP card (cardHtml's placeholder branch) carries none — there is
// no game page yet — so a tap on it opens nothing.
function cardGameId(target) {
    var card = target && target.closest ? target.closest('.sb-card') : null;
    return card && card.hasAttribute('data-game') ? card.getAttribute('data-game') : null;
}

document.addEventListener('DOMContentLoaded', function () {
    syncStickyTop();
    window.addEventListener('resize', syncStickyTop);
    // The navbar carries the brand wordmark in a webfont, so its height changes
    // when that font swaps in — an offset measured at DOMContentLoaded can be
    // stale by the time anyone scrolls.
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
        document.fonts.ready.then(syncStickyTop).catch(function () {});
    }

    document.querySelectorAll('.sb-chip').forEach(function (chip) {
        chip.addEventListener('click', function () {
            // Picking a chip drops any conference: one filter at a time.
            sbState.filter = chip.getAttribute('data-filter');
            sbState.filterChosen = true;
            saveFilter(sbState.filter);
            sbState.conf = '';
            document.getElementById('conf-filter').value = '';
            renderFilterState();
            render();
            // A filter rewrites the whole list, so the scroll depth that landed
            // on the next kickoff in the full slate lands on nothing in
            // particular in the filtered one. Re-anchor for the same reason the
            // first paint does.
            scrollToCurrent();
        });
    });

    // Delegated so it survives every re-render and every patched card. A click
    // on a team name is that team's link, not the card's — the card only claims
    // clicks nobody else wanted.
    var content = document.getElementById('scoreboard-content');
    function openGame(target) {
        var id = cardGameId(target);
        if (id == null) return;
        // Through ccLeague: game pages are football-only, and a basketball
        // league's ids collide with football ones.
        window.ccLeague.open('/game/' + id);
    }
    content.addEventListener('click', function (e) {
        if (e.target.closest('a')) return;
        openGame(e.target);
    });
    content.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        if (!e.target.classList || !e.target.classList.contains('sb-card')) return;
        e.preventDefault();
        openGame(e.target);
    });

    document.getElementById('conf-filter').addEventListener('change', function () {
        var had = sbState.conf;
        sbState.conf = this.value;
        // Clearing a conference lands on "All". Picking the placeholder while a
        // CHIP is active is not a clear of anything — it must leave that chip
        // alone rather than silently resetting the filter the user did choose.
        if (!sbState.conf && had) sbState.filter = 'all';
        // Any pick here is the viewer's own choice; the default must stop
        // second-guessing it on the next week change.
        sbState.filterChosen = true;
        renderFilterState();
        render();
        scrollToCurrent();
    });

    // Delegated: the strip is rebuilt on every week change.
    document.getElementById('week-strip').addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.sb-week') : null;
        if (!btn) return;
        var w = parseKey(btn.getAttribute('data-week'));
        if (w != null && w !== sbState.key) loadWeek(w, true);
    });

    document.getElementById('week-select').addEventListener('change', function () {
        var w = parseKey(this.value);
        if (w != null && w !== sbState.key) loadWeek(w, true);
    });

    // Bowls / Playoffs: tap one to narrow the postseason to it, tap it again to
    // see both. Only the slate changes, so the chip below keeps whatever the
    // viewer picked — unless they never picked one, in which case it is
    // re-decided for the narrower slate (a bowls-only slate may have no league
    // games, and "My league" would open on nothing).
    document.querySelectorAll('.sb-post-chip').forEach(function (chip) {
        chip.addEventListener('click', function () {
            var v = chip.getAttribute('data-post');
            sbState.post = sbState.post === v ? null : v;
            if (!sbState.filterChosen) sbState.filter = defaultFilter(slateGames());
            renderPostFilter();
            renderFilterState();
            render();
            scrollToCurrent();
        });
    });

    document.getElementById('week-prev').addEventListener('click', function () {
        var i = sbState.weeks.indexOf(sbState.key);
        if (i > 0) loadWeek(sbState.weeks[i - 1], true);
    });
    document.getElementById('week-next').addEventListener('click', function () {
        var i = sbState.weeks.indexOf(sbState.key);
        if (i > -1 && i < sbState.weeks.length - 1) loadWeek(sbState.weeks[i + 1], true);
    });

    document.addEventListener('visibilitychange', function () {
        if (document.hidden) clearTimeout(sbState.timer);
        else refresh();
    });

    loadWeek(null, true);
    loadLastUpdated();
});
