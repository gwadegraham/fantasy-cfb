// The Captain pick on a basketball league: what the picker shows, and whether
// a pick may be written. The routes (GET/PATCH /users/me/captain) branch here
// on a basketball league and keep their own auth, audit and response code.
//
// The lock is PER TEAM (Dec 2026): a week's Captain can change until the
// Captain's own team tips off, and only to a team that has not tipped off
// either — modules/hoops-modes.js teamLockMs / weekLockMs, where the rule is
// explained. Football keeps its first-kickoff lock. Games are read from
// `hoopsgames` — never `games`, whose ids collide with basketball's for 130
// teams. The TBD tip-off rule is explained in modules/hoops-modes.js.

const franchiseRepo = require('./franchise-repo');
const HoopsTeam = require('../models/hoopsTeam');
const { entryFor } = require('./roster-teams');
const { captainLockMs, captainWeekWindow, autoCaptainTeamId } = require('./captain');
const { seasonModeWeeks, captainGames, byWeek, teamLockMs, weekLockMs, playingUntilMs } = require('./hoops-modes');
const hoopsAp = require('./hoops-ap');

const Franchise = require('../models/franchise');
const League = require('../models/league');
const seasons = require('./active-season');
const { engagementForSeason } = require('./scoring-defaults');
const ScoringConfig = require('../models/scoringConfig');

const scoringPass = () => require('./hoops-scoring-pass');
const teamPage = () => require('./hoops-team-page');
const isFinalGame = (g) => scoringPass().isFinal({ status: g.status, homePoints: g.homePoints, awayPoints: g.awayPoints });

// ---- the frozen default ------------------------------------------------------
//
// A manager who never picks is doubled on the auto-captain: their best team
// over the weeks BEFORE this one (modules/captain.js). Football resolves that
// at scoring time and it never moves, because its weeks have gaps. Basketball
// weeks run back to back: last week's late Sunday game can finish — and move
// the averages — after this week has locked, so the default named in the lock
// reminder could differ from the team actually doubled.
//
// So on basketball the default is FROZEN, as a captains entry marked
// `auto: true`, at the earlier of: the lock reminder that names it
// (modules/push-notify.js), or the lock itself (freezeLockedWeeks, swept by
// the 30-minute captain-reminder job, for managers with no push device).
// Scoring then reads it like any pick (captainForWeek). A manual pick
// replaces it — PATCH drops the week's entry, auto or not — until the
// default team itself tips off (the per-team lock); after that nothing does.

// The pick for a week split into what the manager chose and the frozen
// default, so the picker can show a default as a default.
//
// A manual entry wins over an auto one for the same week, should both ever
// exist (a freeze racing a pick — see captainWrite).
function pickParts(captains, week) {
    const mine = (captains || []).filter(x => Number(x.week) === Number(week) && x.teamId != null);
    const manual = mine.find(x => !x.auto);
    if (manual) return { picked: Number(manual.teamId), frozenAuto: null };
    return mine.length ? { picked: null, frozenAuto: Number(mine[0].teamId) } : { picked: null, frozenAuto: null };
}

// The default as it stands now, from the weeks before `week`.
function autoNow(entry, teamIds, week) {
    const prior = ((entry && entry.weeklyScore) || []).filter(w => Number(w.week) < Number(week));
    return autoCaptainTeamId(teamIds.map(id => ({ id })), prior);
}

// The team a week's Captain lock follows: the manager's pick, else the
// frozen default, else the default as it stands now.
function effectiveCaptain(entry, teamIds, week) {
    const parts = pickParts(entry && entry.captains, week);
    if (parts.picked != null) return parts.picked;
    if (parts.frozenAuto != null) return parts.frozenAuto;
    return autoNow(entry, teamIds, week);
}

// Every mode week the manager plays, in order, with its Captain lock:
// { week, first, last, captainId, lockAt, open }. `first` is the manager's
// first tip (the default freezes by then); `lockAt` is the Captain's own
// tip (weekLockMs); `open` = the Captain can still change.
function weekStates(games, entry, teamIds, nowMs) {
    const weeks = byWeek(games);
    return Object.keys(weeks).map(Number).sort((a, b) => a - b).map(w => {
        const win = captainWeekWindow(weeks[w], teamIds);
        if (!win) return null;
        const captainId = effectiveCaptain(entry, teamIds, w);
        const lockAt = weekLockMs(weeks[w], teamIds, captainId);
        return { week: w, first: win.first, last: win.last, captainId, lockAt, open: nowMs < lockAt };
    }).filter(Boolean);
}

// Persist the default for one week — ONLY if the week has no entry at all.
// Atomic: the condition is in the filter, so a manual pick written a moment
// earlier, or a second freeze, is never overwritten. Returns true if written.
async function freezeAutoCaptain({ accountId, league, season, week, teamId }) {
    if (teamId == null) return false;
    const res = await Franchise.updateOne(
        { accountId, league, seasons: { $elemMatch: { season: Number(season), 'captains.week': { $ne: Number(week) } } } },
        { $push: { 'seasons.$.captains': { week: Number(week), teamId: Number(teamId), auto: true } } }
    );
    return !!res.modifiedCount;
}

// The lock sweep: every basketball league playing Captain, every manager,
// every mode week whose lock has passed with no entry — freeze the default.
// Runs from the captain-reminder job whether or not push is configured.
// Returns the number of defaults written.
async function freezeLockedWeeks(nowMs = Date.now()) {
    let frozen = 0;
    // Which leagues play basketball is the season cache's answer; with it
    // unprimed every league reads as football, so there is nothing to do
    // (and no query worth making).
    if (!seasons.primed()) return 0;
    const leagues = (await League.find({}, { code: 1, status: 1, _id: 0 }).lean())
        .filter(l => l.status !== 'archived' && seasons.sportForLeague(l.code) === 'basketball');
    for (const { code: league } of leagues) {
        const season = seasons.seasonForLeague(league);
        if (!Number.isFinite(season)) continue;
        const cfg = await ScoringConfig.findOne({ league }, { engagementBySeason: 1 }).lean();
        if (!engagementForSeason(cfg && cfg.engagementBySeason, season).captainEnabled) continue;
        const weeks = await seasonModeWeeks(season);
        const managers = await franchiseRepo.byLeagueAndSeason(league, season, { fields: ['league', 'seasons'] });
        for (const m of managers) {
            const entry = entryFor(m, season);
            const teamIds = scoringPass().rosterIds(entry);
            if (!teamIds.length) continue;
            const games = await captainGames(season, teamIds, weeks);
            for (const w of [...new Set(games.map(g => g.week))]) {
                const lock = captainLockMs(games.filter(g => g.week === w), teamIds);
                if (lock == null || nowMs < lock) continue;
                if ((entry.captains || []).some(c => Number(c.week) === Number(w))) continue;
                if (await freezeAutoCaptain({ accountId: m._id, league, season, week: w, teamId: autoNow(entry, teamIds, w) })) frozen++;
            }
        }
    }
    return frozen;
}

// Opponent ranks shown on the picker are the AP Top 25, as football's are —
// display only (modules/hoops-ap.js). The cap is a guard: AP stops at 25.
const RANK_SHOWN = 25;

async function teamNames(season, ids) {
    const list = [...new Set((ids || []).filter(id => id != null).map(Number))];
    if (!list.length) return {};
    const rows = await HoopsTeam.find({ season: Number(season), id: { $in: list } },
        { id: 1, school: 1, abbreviation: 1, _id: 0 }).lean();
    const out = {};
    rows.forEach(r => { out[r.id] = r; });
    return out;
}

// The picker's state for the manager's basketball franchise in `league`.
// Returns { status, body } — the route sends it as is.
//
// Two weeks can be open at once: this week, while its Captain has yet to
// play, and next week, which has not started. The picker shows the earliest
// open week unless `week` asks for another open one, and lists them all in
// `openWeeks` so the manager can switch.
async function captainState({ userId, league, season, week = null, nowMs = Date.now() }) {
    const none = { season, sport: 'basketball', week: null, lockAt: null, teamId: null, locked: true };
    const user = await franchiseRepo.byAccountId(userId, { league });
    if (!user) return { status: 404, body: { message: 'User not found.' } };
    const entry = entryFor(user, season);
    const teamIds = entry ? scoringPass().rosterIds(entry) : [];
    if (!teamIds.length) return { status: 200, body: none };

    const weeks = await seasonModeWeeks(season);
    const games = await captainGames(season, teamIds, weeks);
    const states = weekStates(games, entry, teamIds, nowMs);
    // The weeks on offer: any under way whose Captain has yet to play, and
    // the next week to start. Weeks after that are open too, but offering
    // the whole rest of the season would bury the one that matters.
    const nextUp = states.find(s => nowMs < s.first);
    const open = states.filter(s => s.open && (nowMs >= s.first || s === nextUp));
    // The latest week that has locked and is still being played.
    const current = states.filter(s => !s.open && nowMs < playingUntilMs(s.last)).pop() || null;
    const focus = open.find(s => s.week === Number(week)) || open[0] || null;
    // Nothing left to pick: show the week being played, locked, the way
    // football's tile does.
    const target = focus || current;
    if (!target) return { status: 200, body: none };

    const weekGames = games.filter(g => Number(g.week) === target.week)
        .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
    const mine = new Set(teamIds);
    const oppIds = weekGames.flatMap(g => [g.homeId, g.awayId]).filter(id => id != null && !mine.has(Number(id)));
    const [names, apPolls, quads, values, cfg] = await Promise.all([
        teamNames(season, oppIds),
        hoopsAp.cachedPolls(season).catch(() => []),
        // The Q chip and what a win would pay, read the way the team page
        // reads them. Help for the pick, not the pick itself: a failed read
        // costs the chips, never the picker.
        teamPage().quadrantsForGames(season, weekGames.map(g => ({
            id: g.id, week: g.week, seasonType: 'regular', neutralSite: g.neutralSite,
            homeTeamId: g.homeId, awayTeamId: g.awayId,
            status: g.status, homePoints: g.homePoints, awayPoints: g.awayPoints
        }))).catch(err => {
            console.error(`hoops captain ${league}: quadrants not read: ${err.message}`);
            return {};
        }),
        teamPage().quadrantValues(league).catch(() => null),
        ScoringConfig.findOne({ league }, { engagementBySeason: 1 }).lean()
    ]);
    // A Captain pays its team's week this many times over (2 by default).
    const multiplier = engagementForSeason(cfg && cfg.engagementBySeason, season).captainMultiplier;
    // The poll in force when the week's first game tips.
    const tips = weekGames.map(g => Date.parse(g.startDate)).filter(Number.isFinite);
    const apRanks = hoopsAp.ranksAt(apPolls, tips.length ? Math.min(...tips) : Date.now());
    const rankOf = (id) => {
        const r = Number(apRanks[String(id)]);
        return Number.isInteger(r) && r >= 1 && r <= RANK_SHOWN ? r : null;
    };
    const slate = teamIds.map(tid => ({
        teamId: tid,
        // When this team stops being pickable as Captain this week, and
        // whether it already has. null = no game this week.
        lockAt: (() => { const t = teamLockMs(weekGames, tid); return t != null ? new Date(t).toISOString() : null; })(),
        played: (() => { const t = teamLockMs(weekGames, tid); return t != null && nowMs >= t; })(),
        games: weekGames
            .filter(g => Number(g.homeId) === tid || Number(g.awayId) === tid)
            .map(g => {
                const isHome = Number(g.homeId) === tid;
                const oppId = isHome ? g.awayId : g.homeId;
                const opp = names[oppId];
                const q = (quads[g.id] || {})[tid];
                return {
                    gameId: g.id,
                    opp: (opp && (opp.abbreviation || opp.school)) || (isHome ? g.awayTeam : g.homeTeam) || '',
                    oppRank: rankOf(oppId),
                    // Graded on T-Rank then NET, NOT the AP rank beside the
                    // name — so a Q1 can come against an unranked opponent.
                    quadrant: q ? q.quadrant : null,
                    quadrantRank: q ? q.rank : null,
                    // What a win would pay with this team as Captain — only
                    // while it is still to be won, so a locked week's total
                    // counts what is left.
                    winValue: q && values && !isFinalGame(g) && Number.isFinite(values[q.quadrant])
                        ? values[q.quadrant] * multiplier : null,
                    // What a loss would cost — NOT multiplied: a Captain
                    // never doubles a penalty (#643). 0 for a game with no
                    // penalty at stake; null when the league has the
                    // penalty off, so the picker says nothing about losses.
                    lossValue: q && values && !isFinalGame(g) && values.q4Loss < 0
                        ? (q.quadrant === 4 ? values.q4Loss : 0) : null,
                    // 'N' on a neutral floor, as My Team's Games drawer marks
                    // it — the quadrant beside it is graded on that venue.
                    ha: g.neutralSite ? 'N' : isHome ? 'vs' : '@',
                    // The real tip, or null when TBD. `day` is the instant the
                    // game locks a pick (its Eastern day's start when TBD), so
                    // the picker can still say WHICH day an untimed game is.
                    kickoff: g.tipoff,
                    day: g.startDate
                };
            })
    }));
    // Which team closes the pick — the Captain, when it plays this week —
    // named by the server, because a TBD tip has no kickoff for the client
    // to match the lock against.
    const lockTeamIds = teamLockMs(weekGames, target.captainId) != null
        ? [target.captainId]
        : teamIds.filter(tid => teamLockMs(weekGames, tid) === target.first);

    const parts = pickParts(entry.captains, target.week);
    const pick = parts.picked;
    const body = {
        season, sport: 'basketball',
        week: target.week,
        lockAt: new Date(target.lockAt).toISOString(),
        teamId: pick,
        locked: !target.open,
        // The manager's first tip has passed: the default is set, so the
        // Captain can be changed (to a team yet to play) but not cleared.
        started: nowMs >= target.first,
        openWeeks: open.map(s => s.week),
        slate, lockTeamIds,
        // The default that will be doubled if nothing is picked: frozen if
        // it has been (reminder sent, or locked), else as it stands now.
        autoTeamId: pick == null ? (parts.frozenAuto != null ? parts.frozenAuto : autoNow(entry, teamIds, target.week)) : null,
        // The default whether or not a pick overrides it, for the rule
        // notice (public/userHome.js uhCaptainRuleNotice).
        defaultTeamId: parts.frozenAuto != null ? parts.frozenAuto : autoNow(entry, teamIds, target.week)
    };
    // The week already being played, when the picker has moved on to the
    // next one: what is riding on it, pick or default.
    if (focus && current && current.week < focus.week) {
        const cur = pickParts(entry.captains, current.week);
        body.current = {
            week: current.week,
            teamId: cur.picked,
            autoTeamId: cur.picked == null ? (cur.frozenAuto != null ? cur.frozenAuto : autoNow(entry, teamIds, current.week)) : null
        };
    }
    return { status: 200, body };
}

// Validate and apply a pick. Returns { status, body } for a refusal, or
// { status: 200, body, audit } after saving — the route records the audit
// row (its recordCaptain owns the wording).
//
// `via: 'admin'` is the commissioner's Captain Override (PATCH
// /users/:id/captain). It skips the tip-off lock — fixing a pick after a
// disputed lock is what the override is for, and football's skips its
// kickoff lock the same way — and nothing else: the week must still be a
// mode week, the team still on the roster, and the write is the same atomic
// one, so a pick still replaces a frozen default and never a default frozen
// for another week.
async function captainWrite({ userId, league, season, week, teamId, via = 'self', nowMs = Date.now() }) {
    const admin = via === 'admin';
    const weeks = await seasonModeWeeks(season);
    if (!Number.isInteger(week) || !weeks.includes(week)) {
        const span = weeks.length ? `weeks 1–${weeks[weeks.length - 1]}` : 'its scheduled weeks';
        return { status: 400, body: { message: `Captain applies to regular-season ${span} only.` } };
    }
    const ctx = await franchiseRepo.loadForWrite(userId, { league });
    if (!ctx || !ctx.franchise) return { status: 404, body: { message: 'User not found.' } };
    const franchise = ctx.franchise;
    const user = { _id: ctx.account._id, firstName: ctx.account.firstName,
                   lastName: ctx.account.lastName, league: franchise.league };
    const entry = (franchise.seasons || []).find(s => Number(s.season) === Number(season));
    if (!entry) return { status: 404, body: { message: 'No roster for that season.' } };
    const teamIds = scoringPass().rosterIds(entry);
    if (teamId != null && !teamIds.includes(teamId)) {
        return { status: 400, body: { message: admin ? 'That team is not on their roster.' : 'That team is not on your roster.' } };
    }
    // A frozen default is not the manager's pick: the audit says "was no one".
    const prevTeamId = pickParts(entry.captains, week).picked;
    const names = await teamNames(season, [teamId, prevTeamId]);
    // recordCaptain names teams off `season.teams`; a basketball roster is
    // refs, so it gets the two names it needs.
    const auditSeason = { teams: Object.values(names).map(t => ({ id: t.id, school: t.school })) };
    const auditBase = { user, season: auditSeason, seasonYear: season, week, teamId, prevTeamId, via: admin ? 'admin' : 'self' };

    if (!admin) {
        // The per-team lock (modules/hoops-modes.js weekLockMs): the current
        // Captain must not have tipped off, nor the team it changes to.
        const weekGames = await captainGames(season, teamIds, [week]);
        const win = captainWeekWindow(weekGames, teamIds);
        const refuse = (message, lockMs) => ({
            status: 409,
            body: { message },
            audit: Object.assign({ action: 'captain.locked', note: `locked at ${new Date(lockMs).toISOString()}` }, auditBase)
        });
        if (win) {
            const lockMs = weekLockMs(weekGames, teamIds, effectiveCaptain(entry, teamIds, week));
            if (nowMs >= lockMs) return refuse("That week's captain is locked — your Captain has tipped off.", lockMs);
            if (teamId == null) {
                // Clearing after the first tip would hand the week to a
                // default that may have played already.
                if (nowMs >= win.first) return refuse('Your first team has tipped off, so your Captain can be changed but not cleared.', win.first);
            } else {
                // A team with no game this week: pickable only until the
                // first tip, like a Captain with no game (weekLockMs).
                const own = teamLockMs(weekGames, teamId);
                const teamLock = own != null ? own : win.first;
                if (nowMs >= teamLock) {
                    const school = (names[teamId] && names[teamId].school) || 'That team';
                    return refuse(`${school} has already tipped off this week — pick a team that hasn't played yet.`, teamLock);
                }
            }
        }
    }
    // No backstop like football's "no kickoff time but a game is already
    // final": a basketball game always carries a startDate (the model
    // requires it), so a null lock means the manager has no game that week —
    // and then there is no result to pick after.
    //
    // ATOMIC, per week — not the loaded array saved back whole. The lock
    // sweep and the reminder freeze other weeks' defaults concurrently
    // (freezeAutoCaptain), and a whole-array save from this request's
    // snapshot would drop one written in between; a later sweep would then
    // freeze that week again, possibly on a different team.
    //
    // Pull this week, push the pick, then pull any AUTO entry for this week
    // that a freeze slipped in between the two — pickParts prefers a manual
    // entry anyway, so even that window cannot double the default.
    const where = { accountId: ctx.account._id, league, 'seasons.season': Number(season) };
    await Franchise.updateOne(where, { $pull: { 'seasons.$.captains': { week } } });
    if (teamId != null) {
        await Franchise.updateOne(where, { $push: { 'seasons.$.captains': { week, teamId } } });
        await Franchise.updateOne(where, { $pull: { 'seasons.$.captains': { week, auto: true } } });
    }
    const after = await Franchise.findOne(where, { seasons: { $elemMatch: { season: Number(season) } } }).lean();
    return {
        status: 200,
        body: { season, week, teamId, captains: (after.seasons[0].captains || []).map(c => ({ week: c.week, teamId: c.teamId, auto: c.auto })) },
        audit: Object.assign({ action: 'captain.set' }, auditBase)
    };
}

module.exports = { captainState, captainWrite, freezeAutoCaptain, freezeLockedWeeks, pickParts, autoNow, effectiveCaptain, weekStates, RANK_SHOWN };
