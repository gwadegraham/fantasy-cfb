// Shaping helpers for the league scoreboard — the WHOLE FBS slate for a week,
// with the league's drafted teams marked up with their owner and the fantasy
// points that team has banked in that game.
//
// The slate itself is not league-specific: the ingest pulls every FBS game
// (`classification=fbs`, see routes/games.js), so a scoreboard is one indexed
// Game read plus an overlay. That overlay is the only part that differs per
// league, and it is what separates this page from any generic scores app —
// roughly a quarter of a week's games have somebody's name on them.
//
// Everything here is pure (no DB, no req/res) so the week/owner/points logic
// can be unit-tested without a Mongo harness. The route feeds it query results.

// The one exception to "pure": a shared constant, so the live/final cutoff
// here cannot drift from the one the live poller gates on.
const { MAX_GAME_MS } = require('./game-window');

// Fantasy points are re-scored on every live-poll tick (see
// modules/score-update.js doLiveUpdate), so a team's points for an
// in-progress game are already correct in weeklyScore — nothing here has to
// wait for a final, or recompute anything. One rule does wait inside the
// engine: Claunts' first-round exit pays only once the game is final
// (modules/scoring-detectors.js cfpFirstRoundLoss).

// { '<teamId>:<gameId>': points } for one league season+week. Keyed by BOTH ids
// because a team can appear in more than one week's entry and we only ever want
// the points earned in the game we're rendering.
//
// INCLUDING the Captain bonus. Scoring stores it on the week row
// (captainBonus, captainTeamId), not on the team's game entries, and adds it
// only to the week's total — so a game read straight off scoreByTeam showed a
// captained team's base points while the manager was paid N× them. Each of the
// captained team's games that week gets the bonus in proportion to its own
// base points, which is exactly how captainWeeklyBonus built it.
//
// A basketball row flagged `noModes` (a conference-tournament game) was not
// doubled, so it takes no share and is not part of the base it is split by.
// Football never sets the flag.
// A penalised loss (negative points) was not doubled either, so it takes no
// share and the base is the captained team's positive points only.
function captainShare(w, t) {
    if (!w.captainBonus || t.teamId == null || t.noModes || Number(t.teamId) !== Number(w.captainTeamId)) return 0;
    const pos = (x) => Math.max(0, Number(x.score) || 0);
    const base = (w.scoreByTeam || []).filter(x => !x.noModes && Number(x.teamId) === Number(w.captainTeamId))
        .reduce((sum, x) => sum + pos(x), 0);
    return base ? w.captainBonus * pos(t) / base : 0;
}

// `week` null = every week. The postseason slate passes null: scoring files
// bowl and CFP points under CFBD's postseason week numbers (week 1 for all of
// it so far), which collide with regular-season week 1. The map is keyed on
// team AND game id, so reading every entry cannot cross a regular-season score
// onto a bowl card — each game id belongs to exactly one game.
function pointsByTeamGame(users, season, week) {
    const out = {};
    (users || []).forEach(u => {
        const s = (u.seasons || []).find(x => Number(x.season) === Number(season));
        if (!s) return;
        (s.weeklyScore || [])
            .filter(w => week == null || Number(w.week) === Number(week))
            .forEach(w => {
                (w.scoreByTeam || []).forEach(t => {
                    if (t.teamId == null || t.gameId == null) return;
                    // To one decimal, as points are shown: a 1.7x multiplier
                    // over 1 + 2 base points is 0.7000000000000001 otherwise.
                    out[`${t.teamId}:${t.gameId}`] = Math.round(((t.score || 0) + captainShare(w, t)) * 10) / 10;
                });
            });
    });
    return out;
}

function initialsOf(first, last) {
    const a = (first || '').trim().charAt(0);
    const b = (last || '').trim().charAt(0);
    return (a + b).toUpperCase() || '?';
}

// { <teamId>: owner } for one league season. A team is drafted by at most one
// manager, so a flat map is enough — no per-league nesting.
function ownersByTeam(users, season) {
    const out = {};
    (users || []).forEach(u => {
        const s = (u.seasons || []).find(x => Number(x.season) === Number(season));
        if (!s) return;
        const owner = {
            userId: String(u._id),
            name: `${u.firstName || ''} ${u.lastName || ''}`.trim(),
            firstName: u.firstName || '',
            franchise: s.franchiseName || null,
            color: u.color || null,
            avatarUrl: u.avatarUrl || null,
            initials: initialsOf(u.firstName, u.lastName)
        };
        (s.teams || []).forEach(t => { if (t && t.id != null) out[t.id] = owner; });
    });
    return out;
}

// Windows of a week's slate: [{ week, first, last }] in epoch ms, sorted.
// Built from the games themselves rather than the CFBD calendar so this costs
// no API call and can't disagree with what we'd actually render.
function weekWindows(games) {
    const by = new Map();
    (games || []).forEach(g => {
        const t = Date.parse(g.startDate);
        if (Number.isNaN(t) || g.week == null) return;
        const cur = by.get(g.week);
        if (!cur) by.set(g.week, { week: g.week, first: t, last: t });
        else { if (t < cur.first) cur.first = t; if (t > cur.last) cur.last = t; }
    });
    return [...by.values()].sort((a, b) => a.week - b.week);
}

// THE POSTSEASON IS ONE SLATE. CFBD numbers every bowl and every CFP round
// "week 1" (2024: 46 games, 15 Dec - 20 Jan), and even if it ever splits them
// the page shows a single "Postseason" tab, so the windows collapse into one
// regardless of week. null when no postseason game is on file yet.
function postseasonWindow(games) {
    let first = Infinity, last = -Infinity;
    (games || []).forEach(g => {
        // A Game row's startDate is a string; a hand-entered CFP kickoff
        // (models/cfpSchedule.js) is a Date, which Date.parse would cut to the
        // second.
        const t = g.startDate instanceof Date ? g.startDate.getTime() : Date.parse(g.startDate);
        if (Number.isNaN(t)) return;
        if (t < first) first = t;
        if (t > last) last = t;
    });
    return Number.isFinite(first) ? { week: POSTSEASON_KEY, first, last } : null;
}

// The key the postseason tab goes by, next to the regular weeks' numbers. A
// string, so it can never collide with a regular week — the postseason's own
// CFBD week (1) would.
const POSTSEASON_KEY = 'post';

// Which slate the scoreboard opens on, across both season types: the regular
// weeks in order, then the postseason as one more window after them. Same rules
// as the regular season alone (weekState, with the weekend hold), so Army-Navy
// holds until Monday 07:00 and the page then moves on to the bowls. The whole
// postseason counts as "live" from its first kickoff to its last, so the page
// stays on it through the quiet days between rounds.
function defaultSlate(regularWindows, postWindow, nowMs) {
    const windows = (regularWindows || []).concat(postWindow ? [postWindow] : []);
    const key = weekState(windows, nowMs, { hold: true }).week;
    if (key == null) return null;
    return key === POSTSEASON_KEY
        ? { seasonType: 'postseason', week: null }
        : { seasonType: 'regular', week: key };
}

// A postseason game is a CFP game or a bowl — the two chips under the
// Postseason tab. The bracket's game ids decide first (they're the scoring
// truth, modules/scoring-detectors.js); the notes are the fallback for rounds
// the stored bracket doesn't list yet. Today's bracket holds only the first
// round, and CFBD's notes for later rounds all say "College Football Playoff
// ..." — 2024 and 2025 both match the bracket 11 for 11. null off the
// postseason.
function postseasonKind(game, playoffIds) {
    if (!game || game.seasonType !== 'postseason') return null;
    if (playoffIds && playoffIds.has(game.id)) return 'playoff';
    return /playoff/i.test(game.notes || '') ? 'playoff' : 'bowl';
}

// The scoreboard's own tail, for picking a default week only — deliberately
// NOT the game-window ceiling. "Is this slate still the current one" and "is
// this game still being played" are different questions, and widening the
// second to cover weather delays should not also change which week the page
// opens on.
const WEEK_TAIL_MS = 6 * 3600 * 1000;

// FOOTBALL'S WEEKEND HOLD. Past the tail, a finished slate stays the page's
// week until Monday 07:00 Central. Without it the app flipped to next week at
// ~3:30 AM Sunday (a 9:30 PM Saturday kickoff + the 6h tail), so anyone
// scrolling Saturday's scores or checking H2H results on Sunday afternoon
// landed on a week nobody had played yet. 07:00 Monday is the boundary the
// weekly recap already draws (its popup opens then, the push goes at 07:05),
// so "the weekend is over" means the same thing everywhere.
//
// Opt-in, not the default: basketball shares weekState, and its Monday-to-
// Sunday weeks have no weekend to hold over. Central explicitly, not the
// server's clock — the dyno runs in UTC.
const HOLD_ZONE = 'America/Chicago';
const HOLD_HOUR = 7;
const DAY_MS = 24 * 3600 * 1000;

// Epoch ms of a Central wall-clock time. The offset is read off the zone at
// that instant, which is exact for 07:00 — DST changes happen at 02:00.
function centralWallClock(y, m, d, h) {
    const guess = Date.UTC(y, m, d, h);
    const parts = {};
    new Intl.DateTimeFormat('en-US', {
        timeZone: HOLD_ZONE, hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric'
    }).formatToParts(new Date(guess)).forEach(p => { parts[p.type] = Number(p.value); });
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    return guess - (asUtc - guess);
}

// When a slate whose last kickoff is `lastMs` stops being the page's week:
// Monday 07:00 Central on or after that kickoff's Central date — but never
// before the ordinary tail, so a Monday-night opener (Labor Day) just uses the
// tail instead of holding a whole extra week.
function holdUntil(lastMs) {
    const ymd = new Date(lastMs).toLocaleDateString('en-CA', { timeZone: HOLD_ZONE });
    const day = new Date(`${ymd}T00:00:00Z`);
    const toMonday = (8 - day.getUTCDay()) % 7;       // Monday → 0
    const mon = new Date(day.getTime() + toMonday * DAY_MS);
    const monday7 = centralWallClock(mon.getUTCFullYear(), mon.getUTCMonth(), mon.getUTCDate(), HOLD_HOUR);
    return Math.max(lastMs + WEEK_TAIL_MS, monday7);
}

// Which week should the page open on? "The one you'd want on a Saturday":
//   1. a week currently in progress (first kickoff .. last kickoff + 6h)
//   2. with { hold: true }, a week whose weekend isn't over yet (see above)
//   3. otherwise the next week to come  — Tue-Thu sits between slates and
//      should look forward, not back at a settled week
//   4. otherwise the last week that happened (season over)
// The tail here is WEEK_TAIL_MS, not the game window — a slate stops being the
// current one on a schedule of its own, independent of how long one delayed
// game inside it is still being played.
function defaultWeek(windows, nowMs, opts) {
    return weekState(windows, nowMs, opts).week;
}

// The same pick, plus WHICH of the branches answered.
//
// `live` separates "this slate is being played right now" from "this is the
// next one up" / "this is where the season ended", which defaultWeek's single
// number cannot express — Wednesday of week 4 and Saturday of week 4 both come
// back as 4. Anything reporting on a FINISHED week needs the difference: the
// standings highlights hold last week's winner while a slate is live, and
// letting go of it the moment the tail passes is what "wait until the weekend
// is over" means in practice. A held week is NOT live — nobody is playing it.
function weekState(windows, nowMs, { hold = false } = {}) {
    if (!windows || !windows.length) return { week: null, live: false };
    const live = windows.find(w => nowMs >= w.first && nowMs <= w.last + WEEK_TAIL_MS);
    if (live) return { week: live.week, live: true };
    if (hold) {
        // The most recent slate to finish — windows are week-ordered, and a
        // week's kickoffs come after the previous week's.
        const done = windows.filter(w => w.last + WEEK_TAIL_MS < nowMs);
        const latest = done[done.length - 1];
        if (latest && nowMs < holdUntil(latest.last)) return { week: latest.week, live: false };
    }
    const next = windows.find(w => w.first > nowMs);
    if (next) return { week: next.week, live: false };
    return { week: windows[windows.length - 1].week, live: false };
}

// A game's display state. `completed` is authoritative for finals; anything
// kicked off and not final reads as live. The game window keeps a stuck
// `completed` flag (CFBD occasionally never flips one) from showing a Tuesday
// game as live all week — it falls back to "final" once the window passes.
//
// Shared with the live poller on purpose: past this same ceiling the poller
// stops fetching, so a card that stayed "live" any longer would be showing a
// running clock over a score that had quietly stopped moving.
function gameState(game, nowMs) {
    if (game.completed) return 'final';
    // A TBD kickoff's startDate is a placeholder — midnight EASTERN on the game
    // date, not a time anyone plays at. Comparing it to the clock walks the card
    // through 'live' at 11 PM the night before and into 'final' by mid-morning,
    // so the game would sit there reading Final with no score. It has not
    // happened (CFBD firms every time before the date arrives, and the weekly
    // schedule refresh in update-enrichment-job.js pulls that down), but that
    // makes this a bug waiting on one missed job run. No kickoff = not started.
    if (game.startTimeTbd) return 'pre';
    const start = Date.parse(game.startDate);
    if (Number.isNaN(start) || start > nowMs) return 'pre';
    return (nowMs - start) <= MAX_GAME_MS ? 'live' : 'final';
}

// Short labels for the conference filter. CFBD gives us only full names — there
// is no abbreviation on Game or Team, and no conferences collection — and the
// long ones ("American Athletic", "FCS Independents") push the dropdown past
// the edge of a phone.
//
// A map rather than a CFBD /conferences fetch on purpose: the scoreboard route
// is a pure DB read that a browser hits every 30 seconds, and a network call
// behind it would buy a dropdown label at the cost of a new failure mode. Only
// names too long for the control are listed; everything shorter (ACC, SEC,
// Big 12, Pac-12, MEAC…) is already its own best label and falls through
// unchanged — including any conference a realignment invents.
const CONFERENCE_ABBR = Object.freeze({
    'American Athletic': 'AAC',
    'Coastal Athletic': 'CAA',
    'Conference USA': 'CUSA',
    'FBS Independents': 'FBS Ind',
    'FCS Independents': 'FCS Ind',
    'Mid-American': 'MAC',
    'Mountain West': 'MWC'
});

function conferenceLabel(name) {
    return CONFERENCE_ABBR[name] || name;
}

// The conferences that belong to the league's universe, from the Team docs on
// the slate. `!== 'fcs'` rather than `=== 'fbs'` for the same reason
// modules/team-scope.js does it: docs predating the classification field all
// came from CFBD's /teams/fbs endpoint, so an absent value means FBS.
// { <teamId>: 'W-L' } from the Record docs for the season. 0-0 is a real record
// and is reported as one — every team on a slate has a Record doc, so this never
// leaves one row badged and its opponent bare.
//
// This is the season record AS OF NOW, not as it stood in the week being viewed.
// That is only correct for a game that hasn't finished, which is why the card
// shows the record on upcoming and in-progress games and the final score on
// everything else (see sideHtml in public/scoreboard.js). A finished game's
// story is its score; the record that mattered going into it is history we don't
// store.
function recordsByTeam(recordDocs) {
    const out = {};
    (recordDocs || []).forEach(r => {
        if (!r || r.teamId == null || !r.total) return;
        const w = r.total.wins || 0;
        const l = r.total.losses || 0;
        const t = r.total.ties || 0;
        out[r.teamId] = t ? `${w}-${l}-${t}` : `${w}-${l}`;
    });
    return out;
}

function fbsConferenceNames(teamDocs) {
    const set = new Set();
    (teamDocs || []).forEach(t => {
        if (t && t.conference && t.classification !== 'fcs') set.add(t.conference);
    });
    return set;
}

// Conferences present in a slate, for the filter dropdown. Derived from the
// games rather than a static list so it can never offer a conference with no
// games that week (or miss one after realignment). Sorted by the label the
// dropdown actually shows, so the list reads in the order it displays.
//
// `fbsConferences` narrows the list to the league's own universe. Week 1 puts a
// dozen FCS conferences on the slate purely because FCS teams are the paid
// opponents — filtering by "Patriot" would surface the single game a Patriot
// League team travelled to lose, which is not a cut anyone wants. Omit the
// argument to keep every conference (the FCS side of a game still renders; it
// just isn't something you can filter the slate down to).
function conferenceList(games, fbsConferences) {
    const set = new Set();
    (games || []).forEach(g => {
        if (g.homeConference) set.add(g.homeConference);
        if (g.awayConference) set.add(g.awayConference);
    });
    let names = [...set];
    if (fbsConferences) names = names.filter(n => fbsConferences.has(n));
    return names
        .map(name => ({ name, label: conferenceLabel(name) }))
        .sort((a, b) => a.label.localeCompare(b.label));
}

// First and last kickoff of one week, for the date range under the week label.
// Read off the same windows the week picker uses, so the dates can never
// describe a different slate than the one on screen.
function weekRangeOf(windows, week) {
    const w = (windows || []).find(x => x.week === week);
    if (!w) return null;
    return { first: new Date(w.first).toISOString(), last: new Date(w.last).toISOString() };
}

// Every week with its dates, for the week picker. The strip labels each button
// with its own range, so the client needs all of them rather than just the one
// being viewed.
function weekList(windows) {
    return (windows || []).map(w => ({
        week: w.week,
        first: new Date(w.first).toISOString(),
        last: new Date(w.last).toISOString()
    }));
}

// "Georgia Tech -7" -> which side is laying the points, and the number itself.
//
// Parsed from the END rather than split on '-': plenty of teams carry a hyphen
// in their name (Bethune-Cookman, Arkansas-Pine Bluff), and splitting on the
// separator attributes the line to "Bethune". CFBD always formats this as
// "<team> <signed number>", so anchoring on the trailing number is exact.
//
// The number is normalised through parseFloat so "Troy -16.0" renders as -16
// while "-16.5" keeps its half point.
function spreadSideOf(formattedSpread, game) {
    if (!formattedSpread) return null;
    const m = /^(.*?)\s+([+-]?\d+(?:\.\d+)?)$/.exec(String(formattedSpread).trim());
    if (!m) return null;

    const named = m[1].trim().toLowerCase();
    const line = String(parseFloat(m[2]));
    if (named === String(game.homeTeam || '').toLowerCase()) return { side: 'home', line };
    if (named === String(game.awayTeam || '').toLowerCase()) return { side: 'away', line };
    // A book naming a team differently from CFBD is a line we can't attribute to
    // a row, and a spread on the wrong team is worse than no spread at all.
    return null;
}

// Does `which` side ('home' | 'away') have the ball?
//
// CFBD's /scoreboard reports possession as the SIDE — literally "home" or
// "away" — not a team name. The original check here was
// `game.possession === team`, comparing that against a school name, so it was
// never true and the possession marker never rendered on any surface. Verified
// against a live game: { possession: "away", home: "Buffalo Bulls", ... }.
//
// A team-name match is still accepted as a fallback, so a future payload that
// does send a name keeps working rather than silently going blank again.
function hasPossession(possession, which, team) {
    if (!possession) return false;
    const p = String(possession).toLowerCase();
    if (p === 'home' || p === 'away') return p === which;
    return possession === team;
}

function sideOf(game, which, ctx) {
    const id = which === 'home' ? game.homeId : game.awayId;
    const team = which === 'home' ? game.homeTeam : game.awayTeam;
    const conference = which === 'home' ? game.homeConference : game.awayConference;
    const points = which === 'home' ? game.homePoints : game.awayPoints;
    const meta = ctx.teams[id] || {};
    const owner = ctx.owners[id] || null;

    return {
        id,
        team,
        conference: conference || null,
        abbr: meta.abbr || null,
        logo: meta.logo || null,
        rank: ctx.ranks[team] || null,
        record: ctx.records[id] || null,
        line: ctx.spread && ctx.spread.side === which ? ctx.spread.line : null,
        points: points != null ? points : null,
        possession: hasPossession(game.possession, which, team),
        owner: owner ? {
            userId: owner.userId,
            name: owner.name,
            firstName: owner.firstName,
            franchise: owner.franchise,
            color: owner.color,
            avatarUrl: owner.avatarUrl,
            initials: owner.initials,
            points: ctx.points[`${id}:${game.id}`] != null ? ctx.points[`${id}:${game.id}`] : null
        } : null
    };
}

// One game, shaped for the client. Deliberately narrow — the full Game doc
// carries box scores, ELO and player stats that a scoreboard row never shows,
// and a 90-game slate is not the place to ship them.
function shapeGame(game, ctx) {
    const state = gameState(game, ctx.nowMs);
    const line = ctx.lines[game.id] || null;
    // Resolved once and handed to both sides, so only the favoured row carries
    // the number.
    const sideCtx = Object.assign({}, ctx, {
        spread: line ? spreadSideOf(line.formattedSpread, game) : null
    });
    const home = sideOf(game, 'home', sideCtx);
    const away = sideOf(game, 'away', sideCtx);

    return {
        id: game.id,
        week: game.week,
        seasonType: game.seasonType,
        postseasonKind: postseasonKind(game, ctx.playoffIds),
        startDate: game.startDate,
        startTimeTbd: !!game.startTimeTbd,
        neutralSite: !!game.neutralSite,
        state,
        period: state === 'live' ? (game.period != null ? game.period : null) : null,
        clock: state === 'live' ? (game.clock || null) : null,
        // Gated on `live` like period/clock: a card that is pre or final has no
        // use for down-and-distance, and shipping it would only give the client
        // something it has to remember not to draw.
        //
        // `lastPlay` is deliberately NOT shipped here. The situation alone is
        // what reads at a glance in a forty-card grid; the full play description
        // belongs on the game detail page, which has the room for it.
        situation: state === 'live' ? (game.situation || null) : null,
        outlet: game.outlet || null,
        weather: game.weather && game.weather.emoji ? {
            emoji: game.weather.emoji,
            condition: game.weather.condition || null,
            temp: game.weather.temp != null ? game.weather.temp : null
        } : null,
        notes: game.notes || null,
        venue: game.venue || null,
        home,
        away,
        spread: line ? (line.formattedSpread || null) : null,
        overUnder: line ? (line.overUnder != null ? line.overUnder : null) : null,
        ranked: !!(home.rank || away.rank),
        leagueGame: !!(home.owner || away.owner)
    };
}

// A CFP game that is scheduled but not yet listed by CFBD (modules/cfp-schedule.js
// placeholderGames), shaped like a game card. Always "pre": it has no score and
// no game page to open, so `placeholder` tells the client not to link it. A
// side is either a known team — drawn like any other, owner badge included —
// or a label for the game that decides it ("BYU / Indiana winner").
function placeholderSide(side, ctx) {
    if (!side || side.teamId == null) {
        return {
            id: null, team: (side && side.label) || 'TBD', tbd: true, conference: null, abbr: null,
            logo: null, rank: null, record: null, line: null, points: null, possession: false, owner: null
        };
    }
    const id = side.teamId;
    const meta = ctx.teams[id] || {};
    const owner = ctx.owners[id] || null;
    return {
        id,
        team: side.school,
        conference: meta.conference || null,
        abbr: meta.abbr || null,
        logo: meta.logo || null,
        rank: ctx.ranks[side.school] || null,
        record: ctx.records[id] || null,
        line: null,
        points: null,
        possession: false,
        owner: owner ? {
            userId: owner.userId,
            name: owner.name,
            firstName: owner.firstName,
            franchise: owner.franchise,
            color: owner.color,
            avatarUrl: owner.avatarUrl,
            initials: owner.initials,
            points: null
        } : null
    };
}

function shapePlaceholder(p, ctx) {
    const away = placeholderSide(p.sides[0], ctx);
    const home = placeholderSide(p.sides[1], ctx);
    // Managers with a team that can still reach this game, drawn or not. The
    // filters use it: a "Texas / Boise State winner" side is still a league
    // game when Texas is owned.
    const contenderOwners = [...new Set((p.contenders || [])
        .map(id => ctx.owners[id])
        .filter(Boolean)
        .map(o => String(o.userId)))];
    return {
        id: `cfp-${p.slot}`,
        placeholder: true,
        slot: p.slot,
        week: null,
        seasonType: 'postseason',
        postseasonKind: 'playoff',
        startDate: p.startDate,
        startTimeTbd: false,
        neutralSite: true,
        state: 'pre',
        period: null,
        clock: null,
        situation: null,
        outlet: p.outlet || null,
        weather: null,
        // "CFP Quarterfinal · Fiesta Bowl"; the title game's bowl name is
        // already in its round label, so it isn't said twice.
        notes: (p.bowlName && !String(p.roundLabel || '').toLowerCase().includes(p.bowlName.toLowerCase())
            ? [p.roundLabel, p.bowlName] : [p.roundLabel]).filter(Boolean).join(' · '),
        venue: p.venue || null,
        home,
        away,
        spread: null,
        overUnder: null,
        ranked: !!(home.rank || away.rank),
        contenderOwners,
        leagueGame: !!(home.owner || away.owner) || contenderOwners.length > 0
    };
}

// The slate, kickoff-ordered. Ties broken by game id so two servers rendering
// the same slate can't disagree on row order (an unstable sort would make the
// client's diff-and-patch refresh reshuffle rows that didn't change).
function shapeGames(games, ctx, placeholders) {
    return (games || [])
        .map(g => shapeGame(g, ctx))
        .concat((placeholders || []).map(p => shapePlaceholder(p, ctx)))
        .sort((a, b) => {
            const ta = Date.parse(a.startDate) || 0;
            const tb = Date.parse(b.startDate) || 0;
            // A placeholder's id is a string ("cfp-QF1"), where subtraction is
            // NaN; those ties fall to a string compare.
            return ta - tb || (a.id - b.id) || String(a.id).localeCompare(String(b.id));
        });
}

module.exports = {
    pointsByTeamGame, captainShare, ownersByTeam, weekWindows, defaultWeek, weekState, holdUntil,
    gameState, conferenceList, conferenceLabel, fbsConferenceNames, weekRangeOf,
    recordsByTeam, spreadSideOf, weekList, shapeGame, shapeGames, shapePlaceholder, initialsOf, hasPossession,
    postseasonWindow, defaultSlate, postseasonKind, POSTSEASON_KEY,
    CONFERENCE_ABBR, WEEK_TAIL_MS, MAX_GAME_MS
};
