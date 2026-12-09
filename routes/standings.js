const express = require('express');
const { seasonForLeague } = require('../modules/active-season');
const franchiseRepo = require('../modules/franchise-repo');
const router = express.Router();
const Team = require('../models/team');
const Record = require('../models/record');
const Game = require('../models/game');
const Betting = require('../models/bettingLine');
const Draft = require('../models/draft');
const Ranking = require('../models/ranking');
const ScoringConfig = require('../models/scoringConfig');
const JobRun = require('../models/jobRun');
const { resolveConfig, engagementForSeason, overridesFromDoc } = require('../modules/scoring-defaults');
const { buildRankingProxy, buildPoolContext, projectTeamPoints } = require('../modules/draft-projection');
const { buildProjections, simulateTitleOdds, applyEngagement, attachBankedWeeks } = require('../modules/standings-projection');
const { buildAdvancedHighlights } = require('../modules/standings-highlights');
const { buildWeeklyRecaps, indexUpsets, indexHoopsResults, completedWeeks } = require('../modules/weekly-recap');
const { buildSeasonRecap } = require('../modules/season-recap');
const { buildFullSeasonRecap } = require('../modules/full-season-recap');
const { buildSeasonStory, postseasonGameIds, hex, inkOn } = require('../modules/season-story');
const CfpBracket = require('../models/cfpBracket');
// Shared with the classic standings table and My Team, so a tied placement reads
// the same everywhere.
const { competitionRanks } = require('../public/league-rank.js');
const { gameStatus, tipKey, byTip, matchupWinProb, H2H_MAX_WEEK, baseWeekScore,
        h2hRoster, pinnedH2HIds, computeH2HAwards, h2hWeekRange } = require('../modules/h2h');
const { findPoll } = require('../modules/scoring-detectors');
const { holdUntil } = require('../modules/league-scoreboard');
const { pickLogo } = require('../public/logo.js');
const { resolveCaptain, autoCaptainTeamId } = require('../modules/captain');
const captainWeeks = require('../modules/captain-weeks');
const { sportForLeague } = require('../modules/active-season');
const { selectedLeague } = require('../modules/league-selection');
const { hydrateRosters } = require('../modules/roster-teams');
const HoopsTeam = require('../models/hoopsTeam');
const hoopsH2H = require('../modules/hoops-h2h');
const HoopsGame = require('../models/hoopsGame');
const { hoopsProjByWeek, currentRankWeek } = require('../modules/hoops-h2h-odds');
const { TEAM_FIELDS: HOOPS_TEAM_FIELDS, GAME_FIELDS: HOOPS_GAME_FIELDS } = require('../modules/hoops-draft-projection');
const { buildHoopsProjections, hasForecast } = require('../modules/hoops-standings-projection');
const { ncaaField } = require('../modules/hoops-postseason-state');
const { seasonModeWeeks } = require('../modules/hoops-modes');
const hoopsRanks = require('../modules/hoops-ranks');
const hoopsAp = require('../modules/hoops-ap');
const { pickParts } = require('../modules/hoops-captain');

// The poll the PROJECTIONS should value a hypothetical ranked win against: the
// most recent regular-season poll on file.
//
// Draft grades and the draft board (routes/draft.js) deliberately do the
// opposite — they read week 1 and stay there — because a grade is a preseason
// judgment about a preseason roster and must not drift as the top 25 reshuffles.
// A projection is the opposite kind of claim: it forecasts what the REMAINING
// schedule is worth, so a team that climbed into the top 10 in October should
// have its wins valued at October's rank, not August's.
//
// Uses the engine's own findPoll rather than plucking 'AP Top 25' directly, so
// the projection prefers the Playoff Committee Rankings exactly when scoring
// does. Picking AP by hand meant that from the committee's first release onward,
// a projected "beat a ranked team" bonus could be worth something different than
// the same win actually banked. Returns null when no poll is stored, which
// buildRankingProxy answers with its SP+-derived stand-in.
async function projectionPoll(season) {
    const doc = await Ranking.findOne({ season, seasonType: 'regular' }).sort({ week: -1 }).lean();
    return findPoll(doc);
}

// The scoring jobs that actually refresh standings data, per sport (see
// modules/score-job.js, modules/live-poll.js, modules/hoops-scores-job.js and
// modules/hoops-live-poll.js). The live pollers are included so the "data as
// of" time advances during live play too.
//
// Basketball has a gap football does not: hoops-scores writes NO JobRun on a
// night with nothing to score, and hoops-live writes one only for a tick that
// landed a new final. So on a quiet stretch the badge shows the last night
// that actually did work. That is the honest "data as of" — nothing has
// changed since — not a stale reading.
const SCORING_JOBS = {
    football: ['daily-scores', 'saturday-scores', 'sunday-scores', 'live-scores'],
    basketball: ['hoops-scores', 'hoops-live']
};

// The honest "data as of" time for the standings: the most recent SUCCESSFUL
// scoring run. Unlike user.lastUpdated — which is bumped by unrelated writes
// (roster toggles, draft/season assignment, new managers) and isn't gated on job
// success — this only moves when a scoring job actually completed. Returns the
// run record, or null if no scoring job has ever succeeded.
//
// Read for the VIEWED league's sport: `?league=`, else the selected league.
// Before #575 it read football's jobs for everyone, so a basketball league's
// badge moved when football scored and stood still when hoops-scores ran.
//
// `running` says whether a scoring job is in flight right now (the badge's mascot
// bounces while it is). Only runs started in the last RUNNING_WINDOW_MS count: a
// job that crashed mid-run never flips its row off 'running', and without the
// window that stale row would keep the mascot busy until the TTL reaped it.
// The live pollers are left out: football's writes a 'running' row every 10s
// tick of a game day, so a page load that landed mid-tick would show "scoring
// in progress" long after the tick ended (the badge reads this once, on load).
// hoops-live is left out for the same reason, to keep the two sports alike.
const RUNNING_WINDOW_MS = 15 * 60 * 1000;
const LIVE_JOBS = ['live-scores', 'hoops-live'];
router.get('/last-updated', async (req, res) => {
    try {
        const league = (typeof req.query.league === 'string' && req.query.league) || await selectedLeague(req);
        const jobs = SCORING_JOBS[sportForLeague(league)] || SCORING_JOBS.football;
        const [run, inFlight] = await Promise.all([
            JobRun.findOne(
                { jobName: { $in: jobs }, status: 'success' },
                { finishedAt: 1, startedAt: 1, jobName: 1, week: 1, seasonType: 1, season: 1 },
                { sort: { finishedAt: -1 } }
            ).lean(),
            JobRun.exists({
                jobName: { $in: jobs.filter(j => !LIVE_JOBS.includes(j)) }, status: 'running',
                startedAt: { $gte: new Date(Date.now() - RUNNING_WINDOW_MS) }
            })
        ]);
        res.json(run ? { ...run, running: !!inFlight } : null);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Lightweight "is H2H on for this league/season?" — reads ONLY the config doc,
// not the heavy /h2h payload (schedule + win-prob compute). The client uses this
// to pick the standings layout before first paint, so an H2H league doesn't
// flash the classic table while the full payload loads.
router.get('/h2h/:league/:season/enabled', async (req, res) => {
    try {
        const cfg = await ScoringConfig.findOne({ league: req.params.league }).lean();
        const eng = engagementForSeason(cfg && cfg.engagementBySeason, req.params.season);
        res.json({ enabled: !!eng.h2hEnabled });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Advanced league highlights that need data the Standings payload doesn't carry
// (records/xWins, games+rankings, draft order). Read-only; returns cards in the
// same shape the client's buildHighlightsHtml renders.
router.get('/highlights/:league/:season', async (req, res) => {
    try {
        const league = req.params.league;
        // `season` is the raw path param (a string); `seasonNum` is the Number.
        // seasons.season is stored as an int — Mongoose casts the string when it
        // is a FILTER value, but a projection is not cast, so $elemMatch below
        // must use seasonNum. (An older comment here claimed users stored the
        // season as a string. They never did.)
        const season = req.params.season;
        const seasonNum = Number(season);
        const scoreKey = league === 'graham-league' ? 'cumulativeScoreV2' : 'cumulativeScoreV1';

        // Drafted teams across the league's rosters.
        //
        // $elemMatch the ONE season we render. A user doc is ~103KB across four
        // seasons and this route reads exactly one of them, so without the
        // projection 86% of what crosses the wire is discarded on arrival — and
        // the Atlas M0 tier meters this route in bytes, not queries. Safe because
        // every consumer resolves the season the same way (see the `.find` on
        // seasons below, and modules/h2h.js / weekly-recap.js): none of them
        // looks at a prior season.
        const users = await franchiseRepo.byLeagueAndSeason(league, seasonNum,
            { fields: ['firstName', 'lastName', 'seasons'] });
        const draftedIds = new Set();
        const draftedNames = new Set();
        const metaById = {};
        const metaByName = {};
        users.forEach(u => {
            const s = (u.seasons || []).find(x => String(x.season) === String(season));
            ((s && s.teams) || []).forEach(t => {
                draftedIds.add(Number(t.id));
                draftedNames.add(t.school);
                const meta = { id: t.id, mascot: t.mascot, school: t.school, logos: t.logos };
                metaById[t.id] = meta;
                metaByName[t.school] = meta;
            });
        });

        // Fantasy points each owner banked from a team in a given game, keyed
        // gameId -> { teamName -> points } (for the Biggest Upset detail line).
        const fantasyByGameId = {};
        users.forEach(u => {
            const s = (u.seasons || []).find(x => String(x.season) === String(season));
            ((s && s.weeklyScore) || []).forEach(wk => {
                (wk.scoreByTeam || []).forEach(st => {
                    if (st.gameId == null || st.team == null) return;
                    (fantasyByGameId[st.gameId] || (fantasyByGameId[st.gameId] = {}))[st.team] = st.score || 0;
                });
            });
        });
        const idList = [...draftedIds];
        if (!idList.length) return res.json([]);

        // Per-team season score in this league's model (for Draft Steal).
        //
        // Subfield projection, NOT $elemMatch: a team's `seasons` entry carries
        // the full per-season scoring record (~6KB of the 9KB doc) and we want
        // two numbers out of it. Projecting the paths keeps every season element
        // present but strips them to what is read here.
        const teams = await Team.find({ id: { $in: idList } },
            { id: 1, 'seasons.season': 1, 'seasons.cumulativeScoreV1': 1, 'seasons.cumulativeScoreV2': 1 });
        const scoreById = {};
        teams.forEach(t => {
            const s = (t.seasons || []).find(x => Number(x.season) === seasonNum);
            if (s) scoreById[t.id] = s[scoreKey] || 0;
        });

        // Records (actual wins + expected wins) for drafted teams.
        const records = (await Record.find({ year: seasonNum, teamId: { $in: idList } },
            { teamId: 1, team: 1, expectedWins: 1, total: 1, _id: 0 }).lean())
            .map(r => ({ teamId: r.teamId, team: r.team, expectedWins: r.expectedWins, total: r.total }));

        // Draft pick order (for Draft Steal).
        //
        // Every pick embeds the WHOLE team document it was made on — including
        // that team's `seasons` (5.8KB) and `weeklyScore` (1.2KB) — so a 60-pick
        // draft doc is 495KB and this route reads four fields off it. See
        // draftStealCard in modules/standings-highlights.js: `p.overall` and
        // `p.team`, and `p.team` is only ever handed to logoImg (logos) and
        // teamLabel (mascot, school).
        const draft = await Draft.findOne({ league: league, season: seasonNum },
            { 'picks.overall': 1, 'picks.team.id': 1, 'picks.team.school': 1,
              'picks.team.mascot': 1, 'picks.team.logos': 1 });
        const picks = (draft && draft.picks) || [];

        // Regular-season games involving drafted teams + betting spreads by game
        // (for Biggest Upset).
        const games = await Game.find(
            { season: seasonNum, seasonType: 'regular', $or: [{ homeId: { $in: idList } }, { awayId: { $in: idList } }] },
            { id: 1, week: 1, homeTeam: 1, awayTeam: 1, homePoints: 1, awayPoints: 1, completed: 1, _id: 0 }
        );
        const betting = await Betting.find({ season: seasonNum, seasonType: 'regular' },
                // `lines` carries every provider's complete line (moneylines,
                // over/under, opening numbers). Both readers want one number:
                // the DraftKings spread, or the first provider's as a fallback.
                { id: 1, 'lines.provider': 1, 'lines.spread': 1, _id: 0 }).lean();
        const spreadByGameId = {};
        betting.forEach(b => {
            const lines = b.lines || [];
            const line = lines.find(l => l.provider === 'DraftKings') || lines[0];
            if (line && typeof line.spread === 'number') spreadByGameId[b.id] = line.spread;
        });

        res.json(buildAdvancedHighlights({ records, metaById, picks, scoreById, games, spreadByGameId, draftedNames, metaByName, fantasyByGameId }));
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Forward-looking analytics: projected final points + Monte-Carlo title odds
// Round a title probability to a precision the simulation can actually stand
// behind. At N=20000 the standard error near the middle of the range is about
// 0.3 points, so a tenth of a percent there is noise being printed as fact —
// whole numbers it is. Below 1% the error is far smaller (0.07 points at 0.9%),
// and that is the range where a tenth is the whole message: a manager who is at
// 0.9% should not be told they are at 1%, and certainly not rounded back to the
// flat 0% this change exists to get rid of.
function displayOdds(p) {
    const pct = p * 100;
    return pct >= 1 ? Math.round(pct) : Math.round(pct * 10) / 10;
}

// Football's H2H week range, derived exactly as the scoring pass derives it
// (h2h computeH2HAwards): regular-season games involving a rostered team, up
// to H2H_MAX_WEEK, cut by h2hWeekRange. `games` is the projection route's
// read, which is that same set.
function footballH2HWeeks(games) {
    const byWeek = {};
    (games || []).forEach(g => {
        if (g.seasonType && g.seasonType !== 'regular') return;
        if (g.week == null || g.week > H2H_MAX_WEEK) return;
        (byWeek[g.week] = byWeek[g.week] || []).push(g);
    });
    return h2hWeekRange(byWeek, { maxWeek: H2H_MAX_WEEK });
}

// The /projections payload rows, shared by both sports so a basketball
// league answers exactly football's shape.
function projectionRows(managers, odds) {
    const ranked = managers.slice().sort((a, b) => b.projectedFinal - a.projectedFinal);
    return ranked.map((m, i) => ({
        userId: m.userId, name: m.name, franchise: m.franchise,
        avatarUrl: m.avatarUrl, initials: m.initials, color: m.color,
        banked: m.banked, projectedFinal: m.projectedFinal,
        titleOdds: displayOdds(odds[m.userId]),
        projectedRank: i + 1,
        // Surfaced so the tile can explain where a projection comes from —
        // and so a league without these modes on reads a plain 0.
        expCaptain: Math.round((m.expCaptain || 0) * 10) / 10,
        expH2H: Math.round((m.expH2H || 0) * 10) / 10
    }));
}

// A BASKETBALL league's projected finish and title odds (#310 PR 5). The
// model is modules/hoops-standings-projection.js; this owns the reads, which
// come from hoopsteams / hoopsgames ONLY — 130 basketball team ids are also
// football ids, so a football read here would hand a roster someone else's
// schedule.
async function hoopsProjections(league, season) {
    const empty = { league, season, managers: [] };
    // Slimmed to ids, as football's is: a roster ref is { id, sport }. Plus
    // the weekly rows + captains for the week under way (attachBankedWeeks).
    const users = await franchiseRepo.projectionManagers(league, season, { refs: true, weekly: true });
    const { rosterIds, isFinal } = require('../modules/hoops-scoring-pass');
    users.forEach(u => (u.seasons || []).forEach(s => { s.rosterIds = rosterIds(s); }));
    const ids = [...new Set(users.flatMap(u => ((u.seasons || [])[0] || {}).rosterIds || []))];
    if (!ids.length) return empty;

    // One round of reads. The games are every seasonType: the regular
    // season for the remaining schedule, the conference tournament and the
    // NCAA rows for what is already decided. The NCAA field is the whole
    // tournament's teams (67 rows at most) — a rostered team missing from it
    // is out.
    const [ratings, cfgDoc, games, ncaaRows, modeWeeks, torvikNow] = await Promise.all([
        HoopsTeam.find({ season }, HOOPS_TEAM_FIELDS).lean(),
        ScoringConfig.findOne({ league }).lean(),
        HoopsGame.find({ season, $or: [{ homeTeamId: { $in: ids } }, { awayTeamId: { $in: ids } }] },
            Object.assign({}, HOOPS_GAME_FIELDS, { homePoints: 1, awayPoints: 1 })).lean(),
        HoopsGame.find({ season, tournament: /^\s*ncaa\s*$/i }, { homeTeamId: 1, awayTeamId: 1, tournament: 1, _id: 0 }).lean(),
        seasonModeWeeks(season),
        // Torvik today, the newest weekly snapshot, once the season has
        // tipped: what the games are rated on. A failed read falls back to
        // the preseason ratings, never a 500.
        hoopsRanks.torvikInSeason(season).catch(err => {
            console.error(`[standings] hoops Torvik snapshot for ${season}: ${err.message}`);
            return null;
        })
    ]);
    // Points-if-win grade on the CURRENT ranks: the week being played.
    const rankWeek = currentRankWeek(games
        .filter(g => String(g.seasonType || '').toLowerCase() === 'regular')
        .map(g => ({ week: g.week, completed: isFinal(g) })));
    const ranked = rankWeek == null ? { ranks: {} } : await hoopsRanks.ranksFor(season, rankWeek).catch(err => {
        console.error(`[standings] hoops ranks for ${season} wk${rankWeek}: ${err.message}`);
        return { ranks: {} };
    });

    const cfg = resolveConfig(league, overridesFromDoc(cfgDoc));
    const managers = buildHoopsProjections({ users, ratings, games, field: ncaaField(ncaaRows),
        ranks: ranked.ranks, cfg, season, current: torvikNow ? torvikNow.byTeam : undefined });
    if (!managers.length || !hasForecast(managers)) return empty;

    // Captain and H2H forward, on basketball's mode weeks (1..L, no 16-week
    // cap) — engagementBySeason, the per-season entry, as football reads it.
    const last = modeWeeks.length ? modeWeeks[modeWeeks.length - 1] : -1;
    const engagement = engagementForSeason(cfgDoc && cfgDoc.engagementBySeason, season);
    // scheduleWeeks: the round robin is numbered over the whole season, as
    // the real basketball H2H (hoops-h2h, computeH2HAwards weeks) numbers it.
    // pinnedIds: the stored pin, else the ids SORTED — the order the real
    // pass derives before anything is pinned (h2h h2hManagerIds), so the
    // projected round robin is the one that will be played.
    const pinned = pinnedH2HIds(cfgDoc, season) || managers.map(m => m.userId).sort();
    // h2hExact: the week under way counts its banked points and its chosen
    // captain, and a tie pays h2hTieBonus — the matchup as the scorer
    // settles it and the card shows it (standings-projection expectedH2H).
    // The banked total is the H2H one: modeWeekBase leaves the conference
    // tournament out, and the captain is resolved as basketball scores it.
    attachBankedWeeks(managers, users, season, {
        weekBase: hoopsH2H.modeWeekBase,
        captainOf: engagement.captainEnabled ? (s, w) => {
            const parts = pickParts(s.captains, w);
            if (parts.picked != null) return parts.picked;
            if (parts.frozenAuto != null) return parts.frozenAuto;
            const prior = (s.weeklyScore || []).filter(e => e.season !== 'postseason' && Number(e.week) < Number(w));
            return autoCaptainTeamId((s.rosterIds || []).map(id => ({ id })), prior);
        } : null
    });
    const engOpts = { pinnedIds: pinned, maxWeek: last, captainMaxWeek: last, scheduleWeeks: modeWeeks, h2hExact: true };
    applyEngagement(managers, engagement, engOpts);
    const odds = simulateTitleOdds(managers, 20000, Object.assign({ engagement }, engOpts));
    return { league, season, managers: projectionRows(managers, odds) };
}

// A short cache for /projections. The basketball answer costs ~0.5 s of
// event-loop CPU (a 20,000-sim Monte Carlo over ~2,000 games a sim; football's
// ~170 ms plus seconds of Mongo on a busy tier), so a
// handful of members opening Standings together would queue seconds of
// work. Keyed by league + season — the whole answer is a function of those
// and the database — and held 60 s, so a scoring write shows within a
// minute. An in-flight computation is shared too (the promise is cached).
// Off under Jest, where specs change data between requests; the cache's own
// spec switches it on.
const PROJECTION_TTL_MS = 60 * 1000;
const projectionCache = { enabled: process.env.NODE_ENV !== 'test', entries: new Map() };
function cachedProjection(key, compute) {
    if (!projectionCache.enabled) return compute();
    const hit = projectionCache.entries.get(key);
    if (hit && Date.now() - hit.at < PROJECTION_TTL_MS) return hit.promise;
    const promise = compute();
    projectionCache.entries.set(key, { at: Date.now(), promise });
    // A failure is not cached.
    promise.catch(() => { if (projectionCache.entries.get(key) && projectionCache.entries.get(key).promise === promise) projectionCache.entries.delete(key); });
    return promise;
}
router.projectionCache = projectionCache;

// per manager for a league + season. Reuses the draft-grade projection engine
// on each rostered team's REMAINING schedule. Read-only.
// A FOOTBALL league's projected finish and title odds. Reuses the draft-grade
// projection engine on each rostered team's REMAINING schedule.
async function footballProjections(league, season) {
    // Aggregated rather than $elemMatch'd, to reshape the roster on the
    // server. seasons.teams stores the FULL team object per pick (that is
    // how the draft persists them), so six managers came to 106KB — 90KB of
    // it logos, venues, alt names and colours the projection never reads. It
    // needs the team id; everything else it looks up in teamsById. On an M0
    // tier, where latency tracks bytes, that one query cost 1.67 SECONDS for
    // six documents. $elemMatch cannot slim a subdocument, only select it.
    //
    // The pipeline itself now lives in modules/franchise-repo.js, so it can
    // answer from either accounts+franchises or users (#313 phase 2).
    // `weekly`: the weekly rows + captains of the week under way, for the
    // H2H term (attachBankedWeeks).
    const users = await franchiseRepo.projectionManagers(league, season, { weekly: true });
    if (!users.length) return { league, season, managers: [] };

    // All four reads at once. Against an M0 tier these are seconds rather
    // than milliseconds — latency tracks bytes — so awaiting them in a line
    // paid for each in turn. `games` needs the rostered ids, which is why
    // `users` is fetched first; now that it is 3KB instead of 106KB, that
    // first hop costs ~100ms rather than 1.7s.
    //
    // Team subfield projection rather than $elemMatch: seasonVal() in
    // modules/draft-projection.js falls back to `season - 1` when the current
    // season has no value yet, so the prior season's elements have to survive
    // the projection. These are every seasons.* path that file reads.
    // Scoped to rostered teams: the projection only ever walks a manager's own
    // teams, so the rest of the slate was 300 documents read and thrown away.
    const rosteredIds = [...new Set(users.flatMap(u =>
        ((u.seasons || [])[0] || {}).teams ? u.seasons[0].teams.map(t => t.id) : []))]
        .filter(id => id != null);

    const [teams, cfgDoc, pollDoc, games] = await Promise.all([
        Team.find({}, {
            id: 1, school: 1, alternateNames: 1, conference: 1,
            'seasons.season': 1, 'seasons.spRating': 1, 'seasons.expectedWins': 1,
            'seasons.conference': 1, 'seasons.cfpMakeOdds': 1, 'seasons.cfpChampOdds': 1
        }).lean(),
        ScoringConfig.findOne({ league }).lean(),
        Ranking.findOne({ season, seasonType: 'regular' }).sort({ week: -1 }).lean(),
        rosteredIds.length ? Game.find(
            { season, seasonType: 'regular',
              $or: [{ homeId: { $in: rosteredIds } }, { awayId: { $in: rosteredIds } }] },
            { id: 1, season: 1, seasonType: 1, week: 1, neutralSite: 1, conferenceGame: 1, notes: 1,
              completed: 1, homeId: 1, homeTeam: 1, homeConference: 1, homePoints: 1,
              awayId: 1, awayTeam: 1, awayConference: 1, awayPoints: 1,
              pregameWinProb: 1 }).lean() : []
    ]);
    const teamsById = {};
    teams.forEach(t => { teamsById[String(t.id)] = t; });

    // pregameWinProb is what makes projectTeamPoints use CFBD's real pre-game
    // number instead of estimating from the SP+ gap. /standings/h2h has always
    // projected it; this route did not, so the same game got two different
    // probabilities on one page. Leaving it out is not a local error either:
    // the calibrator subtracts CFBD-sourced expected wins from the target
    // before scaling the rest, so an unfetched field moves games it isn't on.
    //
    const gamesByTeam = {};
    games.forEach(g => {
        const h = String(g.homeId), a = String(g.awayId);
        if (teamsById[h]) (gamesByTeam[h] = gamesByTeam[h] || []).push(g);
        if (teamsById[a]) (gamesByTeam[a] = gamesByTeam[a] || []).push(g);
    });

    const cfg = resolveConfig(league, overridesFromDoc(cfgDoc));
    const rankings = buildRankingProxy(season, teamsById, findPoll(pollDoc));
    const poolCtx = buildPoolContext(teamsById, season);
    const managers = buildProjections(users, teamsById, gamesByTeam, cfg, rankings, poolCtx, season);
    // Forward-looking only: if the regular season has no games left (season
    // complete / not yet scheduled), the "projection" would just be actuals
    // plus a stray postseason term — hide it. Client renders nothing.
    if (!managers.length || !managers.some(m => m.remainingCount > 0)) {
        return { league, season, managers: [] };
    }

    // Captain and H2H are part of the score the scoring job actually writes,
    // so they belong in a projection of the FINAL score. Banked points
    // already include them; without this the forward half did not, which
    // understated every graham-league manager by 35-50 points.
    //
    // pinnedIds matters: the round robin is positional, so the projection has
    // to pair managers the same way the scoring job will. Passing the pinned
    // list keeps the projected matchups and the real ones in step.
    //
    // scheduleWeeks matters for the same reason: the round robin is
    // numbered over the season's WHOLE H2H week range (computeH2HAwards
    // derives it with h2hWeekRange), so week 8 is round 8 mod N. Pairing
    // only the weeks still to play restarted the rotation at the current
    // week and projected opponents nobody would actually face. Graham
    // approved the fix for football mid-season (#310 follow-up).
    //
    // h2hExact: the week under way counts what each manager has already
    // banked in it and the captain already chosen, and a tie pays the
    // configured tie bonus — the matchup as the scorer settles it and the
    // matchup card shows it (standings-projection expectedH2H). Before, the
    // in-progress week was decided on its remaining games alone.
    //
    // Before anything is pinned, the ids run in SORTED order, as the real
    // pass derives them (h2h h2hManagerIds). Football leagues mid-season are
    // pinned, so this only matters for a new season's first week.
    const engagement = engagementForSeason(cfgDoc && cfgDoc.engagementBySeason, season);
    attachBankedWeeks(managers, users, season, {
        weekBase: baseWeekScore,
        captainOf: engagement.captainEnabled ? (s, w) => {
            const prior = (s.weeklyScore || []).filter(e => e.season !== 'postseason' && Number(e.week) < Number(w));
            return resolveCaptain(s.captains, w, s.teams, prior);
        } : null
    });
    // captainOffWeeks: title week (if the league turned it off) and Army–Navy
    // carry no Captain (modules/captain-weeks.js), so none is projected there.
    const engOpts = { pinnedIds: pinnedH2HIds(cfgDoc, season) || managers.map(m => m.userId).sort(), maxWeek: H2H_MAX_WEEK,
        scheduleWeeks: footballH2HWeeks(games), h2hExact: true,
        captainOffWeeks: engagement.captainEnabled ? await captainWeeks.captainOffWeeksFor(season, engagement) : undefined };
    applyEngagement(managers, engagement, engOpts);

    // 20000, not 5000. The odds used to cluster at 0 and 90-100, where a
    // Monte-Carlo estimate is naturally steady; putting real uncertainty on
    // the postseason moved everyone into the middle, which is exactly where
    // the sampling error is worst. At p=0.65 and N=5000 the same unchanged
    // board came back 76.7% one request and 79.0% the next — a visible
    // flicker on refresh, and enough to swap two adjacent managers. 20000
    // quarters the variance for ~170ms, against a route that already spends
    // seconds in Mongo.
    const odds = simulateTitleOdds(managers, 20000, Object.assign({ engagement }, engOpts));
    return { league, season, managers: projectionRows(managers, odds) };
}

router.get('/projections/:league/:season', async (req, res) => {
    try {
        const league = req.params.league;
        const season = Number(req.params.season);
        // Cached 60 s per league + season, both sports (see cachedProjection).
        const compute = sportForLeague(league) === 'basketball'
            ? () => hoopsProjections(league, season)
            : () => footballProjections(league, season);
        res.json(await cachedProjection(`${league}:${season}`, compute));
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// The recap's game inputs for a BASKETBALL league (#558). Its own read, never
// the football one below: 130 basketball team ids are also football ids
// (#489), so looking a hoops roster up in `games` hands it someone else's
// schedule. hoopsgames has no `completed` (status is the discriminator), no
// betting lines and no weather, and the upset story is a seed upset or a Q1
// win rather than a beaten spread — see indexHoopsResults.
async function hoopsRecapInputs(users, seasonNum) {
    // Rosters are stored as teamRefs; resolve them so the recap can name and
    // badge a team (its scoreByTeam rows carry an id and no school).
    await hydrateRosters(users, seasonNum);
    const ids = new Set();
    users.forEach(u => {
        const s = (u.seasons || []).find(x => Number(x.season) === seasonNum);
        ((s && s.teams) || []).forEach(t => ids.add(Number(t.id)));
    });
    const idList = [...ids];
    if (!idList.length) return { upsetByGameId: {}, weatherByGameId: {}, completeWeeks: null };
    const [games, apPolls] = await Promise.all([
        HoopsGame.find(
            { season: seasonNum, $or: [{ homeTeamId: { $in: idList } }, { awayTeamId: { $in: idList } }] },
            { id: 1, week: 1, startDate: 1, startTimeTbd: 1, status: 1, homeTeamId: 1, awayTeamId: 1,
              homeTeam: 1, awayTeam: 1, homePoints: 1, awayPoints: 1, homeSeed: 1, awaySeed: 1, _id: 0 }
        ).lean(),
        hoopsAp.cachedPolls(seasonNum).catch(err => {
            console.error(`[recap] hoops AP polls for ${seasonNum}: ${err.message}`);
            return [];
        })
    ]);
    return {
        upsetByGameId: indexHoopsResults(games, (teamId, at) => hoopsAp.rankAt(apPolls, teamId, at)),
        weatherByGameId: {},
        completeWeeks: completedWeeks(games, new Date(), 'basketball')
    };
}

// The football recap inputs, shared by the weekly and the regular-season
// recap: an upset index over the drafted teams' completed regular-season games
// (DraftKings spread, the week's poll for "#3 Georgia"), their weather, and
// which weeks have fully kicked off. One read of games, lines and polls.
async function footballRecapInputs(users, seasonNum) {
    const season = String(seasonNum);
    // Upset index: drafted teams' completed regular-season games + spreads,
    // so a rostered underdog win can flavor that week's narrative.
    const draftedIds = new Set();
    users.forEach(u => {
        const s = (u.seasons || []).find(x => String(x.season) === String(season));
        ((s && s.teams) || []).forEach(t => draftedIds.add(Number(t.id)));
    });
    const idList = [...draftedIds];
    let upsetByGameId = {};
    let weatherByGameId = {};
    let completeWeeks = null;
    if (idList.length) {
        const allGames = await Game.find(
            { season: seasonNum, $or: [{ homeId: { $in: idList } }, { awayId: { $in: idList } }] },
            { id: 1, week: 1, seasonType: 1, startDate: 1, startTimeTbd: 1, homeTeam: 1, awayTeam: 1, homePoints: 1, awayPoints: 1, completed: 1, homeId: 1, awayId: 1, weather: 1, _id: 0 }
        );
        const games = allGames.filter(g => g.completed && g.seasonType === 'regular');

        // A week is "complete" for recap purposes once every drafted-team
        // game in that week has kicked off — i.e. the current time is past
        // the last game's start. This keeps the popup from firing mid-week
        // when early games (Thursday/Friday) finish before the Saturday
        // slate even starts.
        // The rule itself is in modules/weekly-recap.js (completedWeeks),
        // including why a TBD kickoff blocks its week rather than dating it.
        completeWeeks = completedWeeks(allGames, new Date());
        const betting = await Betting.find({ season: seasonNum, seasonType: 'regular' },
            // `lines` carries every provider's complete line (moneylines,
            // over/under, opening numbers). Both readers want one number:
            // the DraftKings spread, or the first provider's as a fallback.
            { id: 1, 'lines.provider': 1, 'lines.spread': 1, _id: 0 }).lean();
        const spreadByGameId = {};
        betting.forEach(b => {
            const lines = b.lines || [];
            const line = lines.find(l => l.provider === 'DraftKings') || lines[0];
            if (line && typeof line.spread === 'number') spreadByGameId[b.id] = line.spread;
        });

        // The week's poll (committee once published, else AP — findPoll), so
        // the upset narrative can name the beaten team's rank ("upset of #3
        // Georgia") as every other page shows it. Each Ranking doc is one week.
        const rankByWeek = {};
        const rankings = await Ranking.find({ season: seasonNum, seasonType: 'regular' }, { week: 1, polls: 1, _id: 0 });
        rankings.forEach(rk => {
            const ap = findPoll(rk);
            if (!ap) return;
            const byTeam = (rankByWeek[rk.week] = rankByWeek[rk.week] || {});
            (ap.ranks || []).forEach(r => { if (r.school != null && r.rank != null) byTeam[r.school] = r.rank; });
        });

        upsetByGameId = indexUpsets(games, spreadByGameId, rankByWeek);

        allGames.forEach(g => {
            if (g.weather && g.weather.emoji) weatherByGameId[g.id] = g.weather;
        });
    }

    return { upsetByGameId, weatherByGameId, completeWeeks };
}

// Per-manager Weekly Recap: one "here's your week" card per played week for a
// single manager — score, rank + movement, vs league average, MVP team, and a
// one-line narrative. Same math as League Highlights, scoped to one user, plus
// a layered upset narrative when a rostered team won as a betting underdog.
// Read-only. The compute lives in modules/weekly-recap.js so a future recap
// EMAIL can reuse it unchanged.
router.get('/recap/:league/:season/:userId', async (req, res) => {
    try {
        const league = req.params.league;
        const userId = req.params.userId;

        // `latest` (used by the weekly popup) resolves to the ACTIVE season only
        // (the league's season) — never a fallback to the most recent scored season,
        // which used to surface last year's finish during the new preseason.
        //
        // Whether that season has anything to recap is buildWeeklyRecaps' call: it
        // only counts weeks the league has actually played, so the preseason
        // returns an empty list and the popup stays silent until week one is in the
        // books. Checking "the active season has a weeklyScore entry" here instead
        // fired too early — the nightly job seeds a zero-point entry for every
        // manager as soon as a week's games exist.
        let season = req.params.season;
        if (season === 'latest') season = String(seasonForLeague(league));
        const seasonNum = Number(season);

        // Whole league for the target season: the nested teams + weeklyScore are
        // needed for rank/average, but only for THIS season — buildWeeklyRecaps
        // resolves one season entry and never looks back (modules/weekly-recap.js).
        // Dropping the other three seasons takes the read from ~620KB to ~100KB.
        const users = await franchiseRepo.byLeagueAndSeason(league, seasonNum,
            { fields: ['firstName', 'lastName', 'avatarUrl', 'color', 'seasons'] });
        const user = users.find(u => String(u._id) === String(userId));
        if (!user) return res.json({ league, season: seasonNum, userId, recaps: [] });

        if (sportForLeague(league) === 'basketball') {
            const inputs = await hoopsRecapInputs(users, seasonNum);
            const recap = buildWeeklyRecaps(Object.assign({ user, leagueUsers: users, season, sport: 'basketball' }, inputs));
            const name = `${user.firstName || ''} ${user.lastName ? user.lastName[0] + '.' : ''}`.trim();
            return res.json({ league, ...recap, name });
        }

        const { upsetByGameId, weatherByGameId, completeWeeks } = await footballRecapInputs(users, seasonNum);
        const recap = buildWeeklyRecaps({ user, leagueUsers: users, season, upsetByGameId, completeWeeks, weatherByGameId });
        const name = `${user.firstName || ''} ${user.lastName ? user.lastName[0] + '.' : ''}`.trim();
        res.json({ league, ...recap, name });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Regular Season Recap: one manager's whole regular season as a story, ready
// once the season's CFP bracket is stored (Selection Sunday). Football only.
// The bracket is read FIRST, by itself: the popup asks for this on every page
// load in December until it has been seen, and before Selection Sunday the
// answer is a single small lookup, not the league's rosters.
router.get('/season-recap/:league/:season/:userId', async (req, res) => {
    try {
        const { league, userId } = req.params;
        let season = req.params.season;
        if (season === 'latest') season = String(seasonForLeague(league));
        const seasonNum = Number(season);
        const empty = { league, season: seasonNum, userId, ready: false, slides: [] };
        if (sportForLeague(league) === 'basketball' || !Number.isFinite(seasonNum)) return res.json(empty);

        const bracket = await CfpBracket.findOne({ season: seasonNum }, { participants: 1, _id: 0 }).lean();
        if (!bracket || !(bracket.participants || []).length) return res.json(empty);

        const users = await franchiseRepo.byLeagueAndSeason(league, seasonNum,
            { fields: ['firstName', 'lastName', 'avatarUrl', 'color', 'seasons'] });
        const user = users.find(u => String(u._id) === String(userId));
        if (!user) return res.json(empty);

        const { upsetByGameId } = await footballRecapInputs(users, seasonNum);
        const recap = buildSeasonRecap({ user, leagueUsers: users, season: seasonNum, bracket, upsetByGameId });
        res.json({ league, ...recap });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Season Recap: one manager's WHOLE season (bowls and CFP included) as a
// story, ready once the stored CFP bracket names a national champion.
// Football only. Like the Regular Season Recap, the bracket is read first and
// alone: until the title game is final the answer is one small lookup.
router.get('/full-season-recap/:league/:season/:userId', async (req, res) => {
    try {
        const { league, userId } = req.params;
        let season = req.params.season;
        if (season === 'latest') season = String(seasonForLeague(league));
        const seasonNum = Number(season);
        const empty = { league, season: seasonNum, userId, ready: false, slides: [] };
        if (sportForLeague(league) === 'basketball' || !Number.isFinite(seasonNum)) return res.json(empty);

        const bracket = await CfpBracket.findOne({ season: seasonNum }, { champion: 1, 'games.gameId': 1, 'games.bowlName': 1, _id: 0 }).lean();
        if (!bracket || !bracket.champion || bracket.champion.teamId == null) return res.json(empty);

        const users = await franchiseRepo.byLeagueAndSeason(league, seasonNum,
            { fields: ['firstName', 'lastName', 'avatarUrl', 'color', 'seasons'] });
        const user = users.find(u => String(u._id) === String(userId));
        if (!user) return res.json(empty);

        const champTeam = await Team.findOne({ id: bracket.champion.teamId }, { logos: 1, color: 1, _id: 0 }).lean();
        const championLogo = champTeam ? pickLogo(champTeam.logos) : null;
        const recap = buildFullSeasonRecap({ user, leagueUsers: users, season: seasonNum, bracket, championLogo });
        // The full-screen story's league-relative extras (ladder, draft,
        // nemesis, awards). A stored draft is optional; without one the draft
        // slide and Bench Mob simply drop out.
        const draft = await Draft.findOne({ league, season: seasonNum },
            { picks: 1, totalRounds: 1, _id: 0 }).lean();
        // What each postseason game was called, for the Postseason MVP
        // slide's background: the bracket names the playoff games, the
        // schedule's notes name every other bowl.
        const gameNames = {};
        (bracket && bracket.games || []).forEach(g => { if (g.bowlName) gameNames[g.gameId] = g.bowlName; });
        const postIds = [...new Set(postseasonGameIds(user, seasonNum))].filter(id => !gameNames[id]);
        if (postIds.length) {
            (await Game.find({ id: { $in: postIds } }, { id: 1, notes: 1, _id: 0 }).lean())
                .forEach(g => { if (g.notes) gameNames[g.id] = g.notes; });
        }
        const story = buildSeasonStory({ recap, user, leagueUsers: users, season: seasonNum, bracket, draft, gameNames });
        if (story && champTeam) {
            story.champion.color = hex(champTeam.color);
            story.champion.ink = inkOn(champTeam.color);
            // The slide sets the logo on a cream ring, so it needs the
            // light-background variant (Indiana's dark one is a white IU).
            story.champion.ringLogo = pickLogo(champTeam.logos, { dark: false }) || null;
        }
        res.json({ league, ...recap, story });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Head-to-head weekly win-bonus view (GitHub #230), per-league opt-in. A
// round-robin schedule pairs managers each regular week; the higher weekly
// total wins a flat bonus that folds into the season total. Read-only and
// computed from the stored weeklyScore, so it works on historical seasons too
// (for proposing the format to a league). `enabled` reflects the league config;
// the data is returned regardless so it can be previewed before turning on.
router.get('/h2h/:league/:season', async (req, res) => {
    try {
        const league = req.params.league;
        const season = req.params.season;
        const seasonNum = Number(season);

        // Standings-only mode returns just the ranked managers, skipping the
        // matchup win-prob work (all-teams + all-games loads + projections +
        // schedule build). The client fetches the full payload separately for
        // the matchup cards, so the standings table paints without waiting on it.
        // The default (no param) response is unchanged — My Team also consumes it.
        //
        // ?allGames=<week> asks for EVERY game each manager's teams played in
        // one settled week — the card's "Show all games" button. A final card
        // otherwise lists only the games that scored. It loads on demand, not
        // in the payload: a basketball manager's ten teams play two or three
        // games a week, so carrying every 0-point row for every week would add
        // well over a thousand rows a season that almost nobody opens. It rides
        // the fast path (no projections) and builds only the week asked for.
        const allGamesWeek = /^\d+$/.test(String(req.query.allGames || '')) ? Number(req.query.allGames) : null;
        const fastOnly = req.query.standingsOnly === '1' || req.query.standingsOnly === 'true';
        const standingsOnly = fastOnly || allGamesWeek != null;

        const cfgDoc = await ScoringConfig.findOne({ league }).lean();
        // Engagement is per-season: resolve H2H on/off + win bonus for THIS season
        // (a season with no entry is off), so one season's setting never leaks.
        const eng = engagementForSeason(cfgDoc && cfgDoc.engagementBySeason, season);
        const winBonus = eng.h2hWinBonus;
        const tieBonus = eng.h2hTieBonus;

        // .lean(): the handler only reads plain fields (no doc methods/virtuals),
        // so skip Mongoose hydration of these heavy weeklyScore docs. And
        // $elemMatch the rendered season — h2hRoster and
        // modules/h2h.js all resolve exactly one season entry, so the other three
        // were pure transfer cost against a tier that meters bytes.
        const users = await franchiseRepo.byLeagueAndSeason(league, seasonNum,
            { fields: ['firstName', 'lastName', 'avatarUrl', 'color', 'seasons'] });

        // A BASKETBALL league plays the same H2H off different inputs
        // (modules/hoops-h2h.js): its games from `hoopsgames`, its weeks the
        // whole regular season (no 16-week cap, Christmas included), and a
        // matchup total that leaves out conference-tournament points. Read
        // through the same helper the banking pass uses, so this table and
        // the banked bonus cannot disagree. The rosters are refs, resolved
        // into `teams` here because everything below reads that.
        const isHoops = sportForLeague(league) === 'basketball';
        let hoopsIn = null;
        if (isHoops) {
            await hydrateRosters(users, seasonNum);
            // The full payload also reads what the win-probability bar's
            // projection needs (same query, wider fields); the fast path
            // draws no bar, so it reads exactly what it always did.
            hoopsIn = await hoopsH2H.h2hInputs({ users, season: seasonNum, withProjection: !standingsOnly });
        }
        const maxWeek = isHoops ? hoopsIn.maxWeek : H2H_MAX_WEEK;
        const weekBase = isHoops ? hoopsH2H.modeWeekBase : baseWeekScore;
        const isRegular = w => w.season !== 'postseason' && w.week <= maxWeek;
        const round = v => Math.round(v * 10) / 10;
        // Deterministic manager ordering — the pairing schedule is positional, so
        // this must match what the scoring-time pass used (modules/h2h.js). Once
        // a week has settled that pass PINS the list, and reading the same pin
        // here is what keeps the rendered matchups identical to the banked ones
        // after any membership change.
        const pinnedIds = pinnedH2HIds(cfgDoc, season);
        const ids = h2hRoster(users, season, pinnedIds);
        const idSet = new Set(ids);
        const meta = {}, totals = {}, teamDetail = {}, caps = {}, baseAll = {}, seasonById = {};
        // teamDetail is keyed per (team, game) so a doubleheader keeps both
        // results apart. scoreByTeam only started carrying gameId in 2024, so
        // older entries key on the team alone — one row per team, as before.
        const detailKey = (teamId, gameId) => gameId == null ? String(teamId) : teamId + ':' + gameId;
        const draftedSet = new Set();
        users.forEach(u => {
            const s = (u.seasons || []).find(x => String(x.season) === String(season));
            // Same membership rule as h2hManagerIds: a roster is enough, so a
            // drafted league shows its matchups before the first game.
            if (!s || !((s.weeklyScore || []).length || (s.teams || []).length)) return;
            const id = String(u._id);
            if (!idSet.has(id)) return;
            // The season's points with EVERY H2H bonus stripped back out (baseWeekScore
            // removes h2hBonus but keeps captainBonus, and this runs over every
            // stored week — including 15+/postseason, which the H2H pass itself
            // never touches).
            //
            // baseAll is what the total is built from, not cumulativeScore. The
            // two agree whenever cumulativeScore === the sum of the weekly rows,
            // which is the invariant updateCumulativeScores maintains — but a
            // scoring pass that rewrites weekly rows and dies before re-running
            // the bonus + cumulative steps breaks it, and then
            // `cumulative + bonus - banked` counts the same win TWICE. That is
            // not hypothetical: on 14 Sep 2026 three managers in graham-league
            // carried a week-2 win inside cumulativeScore that was no longer on
            // the weekly row, and the standings showed them 3 points high while
            // the weekly recap — which reads the rows — showed them 3 low.
            // Building from the rows makes this total self-consistent: every
            // term now comes from the same place.
            baseAll[id] = (s.weeklyScore || []).reduce((sum, e) => sum + baseWeekScore(e), 0);

            // Report the drift, in the one direction that means damage.
            //
            // cumulativeScore BELOW the rows is ordinary and self-correcting:
            // applyH2HBonuses raises the weekly rows and updateCumulativeScores
            // re-sums them a moment later, so any read in between sees it.
            //
            // ABOVE the rows is the broken state — cumulativeScore is holding
            // points the weekly rows no longer justify, which is what a pass that
            // rewrote the rows and then died leaves behind. The render no longer
            // depends on cumulativeScore, so this is diagnostic rather than
            // load-bearing: the page is right, the database still isn't.
            const storedSum = (s.weeklyScore || []).reduce((sum, e) => sum + (e.score || 0), 0);
            if ((s.cumulativeScore || 0) - storedSum > 0.05) {
                console.warn(`[standings] cumulativeScore drift for ${league}/${season} user ${id}: `
                    + `stored ${s.cumulativeScore} exceeds the weekly rows (${round(storedSum)}) `
                    + `by ${round((s.cumulativeScore || 0) - storedSum)}. A scoring pass rewrote the `
                    + `weekly rows without re-running applyH2HBonuses + updateCumulativeScores. `
                    + `Standings render from the rows and are correct; run a full scoring pass to repair the stored total.`);
            }
            const logoBy = {}, abbrBy = {};
            const roster = (s.teams || []).map(t => { const logo = pickLogo(t.logos) || null; logoBy[t.id] = logo; abbrBy[t.id] = t.abbreviation || null; draftedSet.add(t.id); return { id: t.id, school: t.school, abbr: t.abbreviation || null, logo }; });
            meta[id] = {
                userId: id,
                name: `${u.firstName || ''} ${u.lastName ? u.lastName[0] + '.' : ''}`.trim(),
                franchise: s.franchiseName || null,
                avatarUrl: u.avatarUrl || null, color: u.color || null,
                initials: (((u.firstName || '')[0] || '') + ((u.lastName || '')[0] || '')).toUpperCase(),
                cumulative: s.cumulativeScore || 0,
                teams: roster
            };
            const tw = {}, twTeams = {};
            (s.weeklyScore || []).forEach(e => {
                if (!isRegular(e)) return;
                const w = e.week;
                // BASE total (score minus any bonus already banked into it), so a
                // week's own bonus never feeds back into deciding that week.
                tw[w] = (tw[w] || 0) + weekBase(e);
                // Keyed per GAME, because a team can play twice in one API
                // week — CFBD has no week 0, it folds the opening weekend into
                // week 1 (12 draftable teams in 2026, 8 in 2025). Summing those
                // into one row produced a two-game total labelled with one
                // game's opponent. Entries from before scoreByTeam carried a
                // gameId still aggregate per team, the way they always have.
                const byGame = twTeams[w] || (twTeams[w] = {});
                (e.scoreByTeam || []).forEach(st => {
                    // Not part of the matchup (basketball's conference
                    // tournament games) — out of the total, so off the card.
                    if (st.noModes) return;
                    const k = detailKey(st.teamId, st.gameId);
                    if (!byGame[k]) byGame[k] = { teamId: st.teamId, gameId: st.gameId == null ? null : st.gameId, school: st.team, abbr: abbrBy[st.teamId] || null, logo: logoBy[st.teamId] || null, score: 0 };
                    byGame[k].score += (st.score || 0);
                });
            });
            totals[id] = tw;
            teamDetail[id] = twTeams;
            caps[id] = {};
            (s.captains || []).forEach(c => { if (c && c.week != null) caps[id][c.week] = c.teamId; });
            seasonById[id] = s;
        });
        if (!ids.length) return res.json({ league, season: seasonNum, sport: isHoops ? 'basketball' : 'football', enabled: eng.h2hEnabled, winBonus, tieBonus, weeks: [], managers: [], schedule: [] });

        // Game status for in-progress weeks: whether each rostered team's game is
        // final / live / upcoming, and which weeks are fully complete. Pairings
        // are computed over the FIXED regular-season range so a week's matchup is
        // stable whether or not it's been scored yet.
        const draftedIds = [...draftedSet];

        // ONE games read, not two. The card data (H2H weeks) and the projection
        // input (whole season) were separate queries over the same $or filter —
        // 575 and 576 documents, 128KB + 191KB, 3.5s of the 6.6s this route
        // spent. Against an M0 tier that meters bytes, fetching the same games
        // twice with different field sets is the single most expensive thing
        // here, and the projection model itself is 11ms.
        //
        // The fast path still reads the narrow set: standingsOnly renders cards
        // with no win-probability bar, so it needs neither the projection fields
        // nor the weeks past the H2H range.
        const CARD_FIELDS = { id: 1, week: 1, startDate: 1, startTimeTbd: 1, completed: 1,
            homeId: 1, homeTeam: 1, homePoints: 1, awayId: 1, awayTeam: 1, awayPoints: 1,
            liveHomeWinProb: 1, weather: 1, _id: 0 };
        const PROJECTION_FIELDS = { season: 1, seasonType: 1, neutralSite: 1, conferenceGame: 1,
            notes: 1, homeConference: 1, awayConference: 1, pregameWinProb: 1 };
        const gameFilter = { season: seasonNum, seasonType: 'regular',
            $or: [{ homeId: { $in: draftedIds } }, { awayId: { $in: draftedIds } }] };
        const allGames = isHoops ? hoopsIn.games : (draftedIds.length ? await Game.find(
            standingsOnly ? { ...gameFilter, week: { $lte: H2H_MAX_WEEK } } : gameFilter,
            standingsOnly ? CARD_FIELDS : { ...CARD_FIELDS, ...PROJECTION_FIELDS }
        ).lean() : []);
        // Cards only ever show H2H weeks; the projections want the whole season
        // (see the calibration note at the projection block below).
        const games = allGames.filter(g => g.week != null && g.week <= maxWeek);
        // Opponent rankings, read from the SAME poll the scorer reads (the
        // Playoff Committee's, else AP — see scoring-detectors findPoll). So a
        // rank on a card means that win pays the ranked bonus, and a week with
        // only a Coaches Poll stored shows no ranks at all rather than numbers
        // that won't match what the week actually scores. Keyed by team NAME,
        // the same join rankValue makes.
        // Loaded on BOTH paths now. These two reads are ~370ms combined, and
        // without them a fast-path card would label an opponent 'Oklahoma' and
        // then swap it to 'OU' when the full payload arrived — a worse flicker
        // than the skeleton bar this staging is designed around.
        // Football's polls only: a basketball rank is a NET/Torvik number keyed
        // by id, and the card's opponent rank is a football-poll idea.
        const pollDoc = isHoops ? null : await projectionPoll(seasonNum);
        // Each card's rank comes from ITS week's poll, as scoring reads it
        // (getRankingsForGame: the game week's doc). Reading the latest poll for
        // every week labelled a week-11 opponent with its week-12 rank: Nov 2026,
        // Arkansas vs South Carolina showed #21 though SC was #17 that week and
        // the win scored at #17. A week with no poll on file (games further
        // ahead than the newest poll) falls back to the latest one.
        const latestRankByName = {};
        ((pollDoc && pollDoc.ranks) || []).forEach(r => { if (r && r.school) latestRankByName[r.school] = r.rank; });
        const rankByWeek = {};
        if (!isHoops) {
            const weekDocs = await Ranking.find({ season: seasonNum, seasonType: 'regular' }, { week: 1, polls: 1, _id: 0 }).lean();
            weekDocs.forEach(doc => {
                const poll = findPoll(doc);
                if (!poll) return;
                const byName = (rankByWeek[doc.week] = {});
                poll.ranks.forEach(r => { if (r && r.school) byName[r.school] = r.rank; });
            });
        }
        const rankOf = (week, name) => ((rankByWeek[week] || latestRankByName)[name]) || null;
        // Opponent abbreviations (opponents aren't always rostered, so look them
        // up from the Team collection).
        const oppAbbrById = {};
        const gameTeamIds = [...new Set(games.flatMap(g => [g.homeId, g.awayId]).filter(x => x != null))];
        if (gameTeamIds.length) {
            // The sport's own team table: 130 basketball ids are also football
            // ids, and a football abbreviation on a basketball opponent is wrong.
            const tdocs = isHoops
                ? await HoopsTeam.find({ season: seasonNum, id: { $in: gameTeamIds } }, { id: 1, abbreviation: 1, _id: 0 }).lean()
                : await Team.find({ id: { $in: gameTeamIds } }, { id: 1, abbreviation: 1, _id: 0 }).lean();
            tdocs.forEach(td => { oppAbbrById[td.id] = td.abbreviation || null; });
        }
        // Projected pre-game win probability per matchup, from the same SP+ model
        // the draft-grade / standings projections use. For finished weeks it's a
        // retrospective "what were the odds"; for the in-progress week it drives
        // the live win-probability bar. Only drafted teams are projected, but all
        // teams load so opponents' SP+ is available for the pool context.
        const projByWeek = {};
        // Basketball's per-game entries come from its own engine
        // (modules/hoops-h2h-odds.js), in the same { week: { team: { game } } }
        // shape, so everything below — pre-game line, live bar, Captain —
        // reads them exactly as it reads football's. Before #310's PR 4 the
        // basketball bar was switched off (winP null): with no projection, a
        // live bar was built from final games alone and read 100% / 0%.
        if (!standingsOnly && draftedIds.length && isHoops) {
            // Every team's rating (the opponents' barthags), and the CURRENT
            // ranks the quadrants are graded on — the week being played, the
            // same ranksFor the scorer and the Captain picker read.
            const rankWeek = currentRankWeek(hoopsIn.games);
            // Torvik today (once the season has tipped) rates the games
            // still to play; a game already tipped or played takes its
            // week's snapshot, for the drafted teams and their opponents
            // only. One aggregate is shared by both reads. Any read failing
            // falls back to preseason ratings, never a 500.
            const nowMs = Date.now();
            const tippedWeeks = [...new Set((hoopsIn.games || [])
                .filter(g => g.completed || (g.startDate && new Date(g.startDate).getTime() <= nowMs)).map(g => g.week))];
            const cardTeamIds = [...new Set((hoopsIn.games || []).flatMap(g => [g.homeId, g.awayId]))];
            const torvikFail = (what) => (err) => {
                console.error(`[standings] hoops Torvik ${what} for ${seasonNum}: ${err.message}`);
                return null;
            };
            const torvikWeeksP = hoopsRanks.torvikWeeks(seasonNum, Number.MAX_SAFE_INTEGER);
            const [hoopsTeams, ranked, torvikNow, torvikWeekly] = await Promise.all([
                HoopsTeam.find({ season: seasonNum }, HOOPS_TEAM_FIELDS).lean(),
                // Guarded like the Captain picker's read: a rank failure grades
                // every game Q4 (a worse bar), never a 500 for the payload.
                rankWeek == null ? { ranks: {} } : hoopsRanks.ranksFor(seasonNum, rankWeek).catch(err => {
                    console.error(`[standings] hoops ranks for ${seasonNum} wk${rankWeek}: ${err.message}`);
                    return { ranks: {} };
                }),
                torvikWeeksP.then(weeks => hoopsRanks.torvikInSeason(seasonNum, { weeks })).catch(torvikFail('snapshot')),
                torvikWeeksP.then(weeks => hoopsRanks.torvikFieldsForWeeks(seasonNum, tippedWeeks, { teamIds: cardTeamIds, weeks }))
                    .catch(torvikFail('weekly snapshots'))
            ]);
            Object.assign(projByWeek, hoopsProjByWeek({
                teams: hoopsTeams, games: hoopsIn.rows || [], draftedIds, cardGames: hoopsIn.games,
                ranks: ranked.ranks, cfg: resolveConfig(league, overridesFromDoc(cfgDoc)),
                current: torvikNow ? torvikNow.byTeam : undefined, weekly: torvikWeekly || undefined, nowMs
            }));
        }
        if (!standingsOnly && draftedIds.length && !isHoops) {
            // Same projection as /projections, and for the same reason: this feeds
            // the same projectTeamPoints / buildPoolContext, whose seasonVal()
            // falls back to `season - 1` — so keep every season element, stripped
            // to the paths that file actually reads.
            const allTeams = await Team.find({}, {
                id: 1, school: 1, alternateNames: 1, conference: 1,
                'seasons.season': 1, 'seasons.spRating': 1, 'seasons.expectedWins': 1,
                'seasons.conference': 1, 'seasons.cfpMakeOdds': 1, 'seasons.cfpChampOdds': 1
            }).lean();
            const teamsById = {};
            allTeams.forEach(t => { teamsById[String(t.id)] = t; });
            // Already read above — the same $or over the same season, which is
            // why the two queries were merged. Whole-season, NOT the current
            // week: calibrateToExpectedWins inside projectTeamPoints scales a
            // team's SP+ fallback probabilities so they sum to its season
            // expected-wins target, so handing it one week's games would
            // calibrate a single game against a full season and return nonsense.
            const regGames = allGames;
            const gamesByTeam = {};
            regGames.forEach(g => {
                [g.homeId, g.awayId].forEach(tid => {
                    if (draftedSet.has(tid)) (gamesByTeam[tid] = gamesByTeam[tid] || []).push(g);
                });
            });
            const cfg = resolveConfig(league, overridesFromDoc(cfgDoc));
            // Latest poll, same as the standings projection. The H2H win probs
            // for ALREADY-PLAYED weeks are retrospective, so strictly they'd want
            // that week's own poll — but they're a "what were the odds" garnish,
            // and the live bar on the in-progress week is what this actually
            // drives. One poll read beats one per week.
            const rankings = buildRankingProxy(seasonNum, teamsById, pollDoc);
            const poolCtx = buildPoolContext(teamsById, seasonNum);
            draftedIds.forEach(tid => {
                const team = teamsById[String(tid)];
                if (!team) return;
                const proj = projectTeamPoints(team, gamesByTeam[tid] || [], poolCtx, rankings, cfg, seasonNum, { perGame: true });
                // { [week]: { [teamId]: { [gameId]: proj } } } — nested by game
                // rather than flat by team. Keying by team alone meant a team's
                // second game in an API week silently overwrote its first, so
                // half of that team's week never reached the odds.
                (proj.perGame || []).forEach(pg => {
                    if (pg.week == null || pg.gameId == null) return;
                    const byTeam = projByWeek[pg.week] = projByWeek[pg.week] || {};
                    (byTeam[tid] = byTeam[tid] || {})[pg.gameId] = { winProb: pg.winProb, pointsIfWin: pg.pointsIfWin };
                });
            });
        }

        // EVERY game a rostered team plays that week, in kickoff order. This
        // used to keep one game per team per week, which silently dropped the
        // other half of a doubleheader — and picked the survivor by document
        // order, so which game showed was effectively arbitrary.
        const gameTW = {};
        games.forEach(g => {
            [g.homeId, g.awayId].forEach(tid => {
                if (!draftedSet.has(tid)) return;
                const m = gameTW[tid] || (gameTW[tid] = {});
                (m[g.week] = m[g.week] || []).push(g);
            });
        });
        Object.values(gameTW).forEach(byWeek => Object.values(byWeek).forEach(list =>
            list.sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')))));
        const gamesOf = (teamId, w) => (gameTW[teamId] && gameTW[teamId][w]) || [];
        const gameById = {};
        games.forEach(g => { gameById[g.id] = g; });

        // The captain doubles a team for the week, and that doubling is already
        // folded into the weekly total the card shows — so the win bar has to
        // count it too, or the number and the bar tell different stories.
        //
        // Resolved with resolveCaptain, NOT the raw `captains` array: a manager
        // who never picks still gets an auto-captain at scoring time (their best
        // team, or the first rostered one in week 1). Reading only explicit picks
        // would leave the bar disagreeing with the score for everyone who didn't
        // set one.
        const capEnabled = !!eng.captainEnabled;
        const capMult = eng.captainMultiplier || 2;
        const capCache = {};
        const captainOf = (id, w) => {
            if (!capEnabled) return null;
            const key = id + ':' + w;
            if (key in capCache) return capCache[key];
            const s = seasonById[id];
            if (!s) return (capCache[key] = null);
            const prior = (s.weeklyScore || []).filter(e => e.season !== 'postseason' && Number(e.week) < Number(w));
            if (isHoops) {
                // Basketball resolves the way its scoring pass does
                // (modules/hoops-scoring-pass.js): a manual pick, else the
                // default FROZEN at the lock, else a fresh auto-captain.
                // resolveCaptain takes the first entry for the week, which
                // can be the frozen auto row when a manual pick sits beside it.
                const parts = pickParts(s.captains, w);
                return (capCache[key] = parts.picked != null ? parts.picked
                    : parts.frozenAuto != null ? parts.frozenAuto
                    : autoCaptainTeamId(s.teams, prior));
            }
            return (capCache[key] = resolveCaptain(s.captains, w, s.teams, prior));
        };
        const isCaptain = (id, w, teamId) => {
            const c = captainOf(id, w);
            return c != null && Number(c) === Number(teamId);
        };
        // A projection entry with the captain's multiplier applied to its points.
        // A basketball entry's pointsIfLoss (the opt-in bad-loss penalty) is
        // NOT multiplied: the captain doubles positive points only
        // (captainWeeklyBonus). Football's entries carry none, so its object
        // is the same two fields as ever.
        const capped = (id, w, teamId, e) => {
            if (!(e && isCaptain(id, w, teamId))) return e;
            const out = { winProb: e.winProb, pointsIfWin: e.pointsIfWin * capMult };
            if (e.pointsIfLoss != null) out.pointsIfLoss = e.pointsIfLoss;
            return out;
        };
        // A team's DISPLAYED points for the matchup card, with the captain's
        // multiplier applied.
        //
        // scoring.js never folds the captain bonus into the per-team scores — it
        // banks it as a separate `captainBonus` on the week — so scoreByTeam
        // holds raw, un-doubled values. The card meanwhile stamps a "★2×" badge
        // on the captain (public/h2h-card.js), which asserts the number beside
        // it is doubled. It wasn't, so the badge was telling a small lie and the
        // team rows summed short of the matchup total above them.
        //
        // Doubling here reconciles the card exactly: the headline is
        // baseWeekScore, which INCLUDES captainBonus and excludes the H2H win
        // bonus, so rows + captain multiplier == headline. Measured across every
        // scored week in the league. Note that means no H2H bonus line belongs
        // on this card — that bonus is not in the number it totals to.
        //
        // A penalised loss shows as scored: it was not doubled.
        const displayScore = (id, w, teamId, raw) => (raw != null && raw > 0 && isCaptain(id, w, teamId))
            ? raw * capMult : raw;
        // A team's scored points for ONE game. The legacy per-team fallback is
        // only safe when that team played once that week — otherwise it would
        // report the same two-game total against each of the two rows.
        const scoredFor = (id, w, teamId, gameId) => {
            const detail = (teamDetail[id] && teamDetail[id][w]) || {};
            return detail[detailKey(teamId, gameId)]
                || (gamesOf(teamId, w).length === 1 ? detail[String(teamId)] : null)
                || null;
        };
        const now = Date.now();

        // Which weeks have settled, the pairings, and each manager's result —
        // from the SAME function the scoring job uses to bank the bonus, so the
        // table and cumulativeScore can never tell different stories.
        const { awards, weeks: h2hWeeks, weekFinal, finalWeeks, currentWeek, schedule: scheduleAll } = computeH2HAwards(isHoops
            ? { users, games, season, winBonus, tieBonus, maxWeek, pinnedIds, weeks: hoopsIn.weeks, weekBase }
            : { users, games, season, winBonus, tieBonus, maxWeek: H2H_MAX_WEEK, pinnedIds });

        // Records + win bonus count FINAL weeks only (an in-progress week has no
        // decided winner yet).
        const rec = {};
        ids.forEach(id => {
            const a = { wins: 0, losses: 0, ties: 0, bonus: 0, pointsFor: 0, pointsAgainst: 0 };
            Object.values(awards[id] || {}).forEach(x => {
                if (x.result === 'W') a.wins++; else if (x.result === 'L') a.losses++; else a.ties++;
                a.bonus += x.bonus; a.pointsFor += x.for; a.pointsAgainst += x.against;
            });
            rec[id] = a;
        });
        const managers = ids.filter(id => meta[id]).map(id => ({
            ...meta[id],
            wins: rec[id].wins, losses: rec[id].losses, ties: rec[id].ties,
            record: `${rec[id].wins}-${rec[id].losses}-${rec[id].ties}`,
            h2hBonus: rec[id].bonus,
            pointsFor: round(rec[id].pointsFor), pointsAgainst: round(rec[id].pointsAgainst),
            // Base points for every stored week (15+/postseason included) plus the
            // bonus computed live above. Built from the weekly rows rather than
            // cumulativeScore so a stale cumulative cannot double-count a win —
            // see the note where baseAll is filled. Identical arithmetic to the
            // old `cumulative + bonus - banked` whenever the two agree.
            adjustedTotal: round((baseAll[id] || 0) + rec[id].bonus)
        })).sort((a, b) => b.adjustedTotal - a.adjustedTotal);
        // Competition ranking, so managers level on points share a placement (and
        // the client can render "T-2") instead of being split by array position —
        // which before kickoff, with everyone on 0, is just the DB's document
        // order. The sort above still sets display order.
        competitionRanks(managers, m => m.adjustedTotal)
            .forEach((r, i) => Object.assign(managers[i], { rank: r.rank, tie: r.tie }));

        // Standings-only: the ranked table is ready; return before the matchup
        // win-prob build (which needs the projections skipped above).

        // Rows go in tip order (modules/h2h.js byTip), finished weeks included,
        // so a card doesn't reshuffle the moment its week settles. The sort key
        // rides on the row only for the sort; it is not part of the payload.
        const dropTip = ({ tip, ...row }) => row;
        // Home/away beside the opponent. A basketball neutral floor is "N",
        // the mark the Captain picker and the team page use (#639) — CBBD
        // still names a home side there, which read as "@ PUR" on this card.
        // Football keeps vs/@ as it always has.
        const haOf = (g, isHome) => (isHoops && g.neutralSite) ? 'N' : (isHome ? 'vs' : '@');
        // Schedule payload: final weeks + the current in-progress week. Final
        // weeks show scored contributing teams; the current week shows each
        // rostered team's live game status (final / live / kickoff time).
        const finalRows = (id, w) => Object.values((teamDetail[id] && teamDetail[id][w]) || {})
            .map(t => {
                // Opponent + final CFB score for the retrospective sub-line (same
                // source the live week uses), so past matchup rows aren't bare.
                // The row knows its own game; only legacy rows (no gameId) fall
                // back to the team's single game that week.
                const g = t.gameId != null ? gameById[t.gameId] : gamesOf(t.teamId, w)[0];
                let opp = '', ha = 'vs', gameScore = null, oppRank = null;
                if (g) {
                    const isHome = g.homeId === t.teamId;
                    const oppName = isHome ? g.awayTeam : g.homeTeam;
                    opp = oppAbbrById[isHome ? g.awayId : g.homeId] || oppName || '';
                    oppRank = rankOf(w, oppName);
                    ha = haOf(g, isHome);
                    if (g.completed && g.homePoints != null && g.awayPoints != null) {
                        gameScore = `${isHome ? g.homePoints : g.awayPoints}–${isHome ? g.awayPoints : g.homePoints}`;
                    }
                }
                return { teamId: t.teamId, school: t.school, abbr: t.abbr, logo: t.logo, score: round(displayScore(id, w, t.teamId, t.score)), status: 'final', captain: isCaptain(id, w, t.teamId), opp, ha, oppRank, gameScore, gameId: g ? g.id : null, tip: tipKey(g) };
            });
        const teamsFinal = (id, w) => finalRows(id, w).sort(byTip).map(dropTip);
        // The kickoff INSTANT, not a rendered string. This used to format here
        // with no timeZone, so it came out in the dyno's zone (UTC) — every
        // kickoff five hours late, and night games landing on the wrong weekday
        // entirely. Every other date in the app renders in Central; the client
        // now does that for these too, off the ISO. null = time not yet firm.
        const kickAt = (g) => (!g || !g.startDate || g.startTimeTbd) ? null : g.startDate;
        // flatMap, not map: a team with two games that week gets a row for each,
        // so neither is hidden and the footer's game count is honest. A team with
        // no game contributes nothing (a bye).
        const liveRows = (id, w) => (meta[id].teams || []).flatMap(t => gamesOf(t.id, w).map(g => {
            const st = gameStatus(g, now);
            const scored = scoredFor(id, w, t.id, g.id);
            const isHome = g.homeId === t.id;
            const oppId = isHome ? g.awayId : g.homeId;
            const oppName = isHome ? g.awayTeam : g.homeTeam;
            const opp = oppAbbrById[oppId] || oppName || '';
            let gameScore = null;
            if (g.homePoints != null && g.awayPoints != null) {
                gameScore = `${isHome ? g.homePoints : g.awayPoints}–${isHome ? g.awayPoints : g.homePoints}`;
            }
            return { teamId: t.id, school: t.school, abbr: t.abbr, logo: t.logo, score: scored ? round(displayScore(id, w, t.id, scored.score)) : null, status: st, kickoff: st === 'scheduled' ? kickAt(g) : null, opp, ha: haOf(g, isHome), oppRank: rankOf(w, oppName), gameScore, gameId: g.id, captain: isCaptain(id, w, t.id), tip: tipKey(g) };
        }));
        const teamsLive = (id, w) => liveRows(id, w).sort(byTip).map(dropTip);
        // EVERY game a manager's teams played in a settled week (?allGames):
        // the rostered-team view the live week uses, so a game that scored
        // nothing is a row too, with its score read as 0 once final. Any scored
        // row that view cannot place (a legacy entry with no gameId on a
        // two-game week) is kept from the scored list, so "all" never shows
        // fewer games than the default.
        const teamsAll = (id, w) => {
            const rows = liveRows(id, w);
            const seen = new Set(rows.map(r => r.teamId + ':' + r.gameId));
            finalRows(id, w).forEach(r => { if (!seen.has(r.teamId + ':' + r.gameId)) rows.push(r); });
            return rows.map(r => (r.status === 'final' && r.score == null) ? { ...r, score: 0 } : r)
                .sort(byTip).map(dropTip);
        };

        // Projected pre-game odds for a matchup: each manager's teams that play
        // that week, run through the win-probability model. Integer percents that
        // sum to 100 (or null when neither side has a projectable game).
        // Basketball's projection runs over every stored row (whole-season
        // calibration), which includes an overdue listing the card hides — so
        // its pre-game line keeps to the games the card actually shows.
        const entriesFor = (id, w) => (meta[id].teams || [])
            .flatMap(t => Object.entries((projByWeek[w] && projByWeek[w][t.id]) || {})
                .filter(([gid]) => !isHoops || gameById[gid])
                .map(([, e]) => capped(id, w, t.id, e)));
        // Live odds recompute as the week plays out: a team whose game is already
        // FINAL contributes its actual scored points as a certainty; a LIVE game
        // with in-progress scores uses the current fantasy points (from the
        // scoreboard poller) as near-certainty; teams still to play keep their
        // projected win-prob × points-if-win. The bar shifts as games unfold.
        const liveEntriesFor = (id, w) => (meta[id].teams || []).flatMap(t => gamesOf(t.id, w).map(g => {
            const st = gameStatus(g, now);
            if (st === 'final') {
                const s = scoredFor(id, w, t.id, g.id);
                // A basketball final can bank NEGATIVE points (the bad-loss
                // penalty), which pointsIfWin floors at 0 — so it rides as a
                // certain loss worth that score instead. Football keeps its
                // entry exactly as it was.
                if (isHoops && s && s.score < 0) return capped(id, w, t.id, { winProb: 0, pointsIfWin: 0, pointsIfLoss: s.score });
                return capped(id, w, t.id, { winProb: 1, pointsIfWin: s ? s.score : 0 });
            }
            if (st === 'live') {
                if (g.liveHomeWinProb != null) {
                    const isHome = g.homeId === t.id;
                    const wp = isHome ? g.liveHomeWinProb : 1 - g.liveHomeWinProb;
                    const p = projByWeek[w] && projByWeek[w][t.id] && projByWeek[w][t.id][g.id];
                    const ptsIfWin = p ? p.pointsIfWin : 0;
                    return capped(id, w, t.id, { winProb: Math.max(0.001, Math.min(0.999, wp)), pointsIfWin: ptsIfWin });
                }
                const s = scoredFor(id, w, t.id, g.id);
                if (s && s.score != null) {
                    return capped(id, w, t.id, { winProb: 0.95, pointsIfWin: s.score });
                }
            }
            const p = projByWeek[w] && projByWeek[w][t.id] && projByWeek[w][t.id][g.id];
            if (!p) return null;
            const e = { winProb: p.winProb, pointsIfWin: p.pointsIfWin };
            if (p.pointsIfLoss != null) e.pointsIfLoss = p.pointsIfLoss;
            return capped(id, w, t.id, e);
        })).filter(Boolean);
        const oddsFrom = (ea, eb) => {
            const r = matchupWinProb(ea, eb);
            if (!r) return null;
            const pa = Math.round(r.a * 100);
            return { a: pa, b: 100 - pa };
        };
        const oddsFor = (a, b, w) => oddsFrom(entriesFor(a, w), entriesFor(b, w));
        const liveOddsFor = (a, b, w) => oddsFrom(liveEntriesFor(a, w), liveEntriesFor(b, w));
        // `unplayed` covers both the in-progress week and the weeks still to
        // come: neither has a decided winner, and both want the per-team view
        // that shows kickoff times rather than the scored-teams-only one.
        const gameFor = (a, b, w, unplayed, upcoming) => {
            const sa = round((totals[a] || {})[w] || 0), sb = round((totals[b] || {})[w] || 0);
            const all = !unplayed && w === allGamesWeek
                ? { aAll: teamsAll(a, w), bAll: teamsAll(b, w) } : null;
            return {
                ...all,
                aId: a, aScore: sa, aTeams: unplayed ? teamsLive(a, w) : teamsFinal(a, w),
                bId: b, bScore: sb, bTeams: unplayed ? teamsLive(b, w) : teamsFinal(b, w),
                winner: unplayed ? null : (sa > sb ? 'a' : (sb > sa ? 'b' : 'tie')),
                // The fast path has no projections, so it must not answer odds
                // AT ALL. It is not enough that projByWeek is empty: for an
                // unplayed week liveOddsFor goes through liveEntriesFor, which
                // builds entries straight from the scored results — a FINAL game
                // contributes { winProb: 1, pointsIfWin: <points scored> } and
                // never consults a projection. So on a Saturday where one
                // manager's teams have finished and the other's have not yet
                // kicked off, the fast payload would answer a real, confident,
                // WRONG bar (100% / 0%) and then flip to the true number seconds
                // later. A wrong bar is worse than no bar, which is the whole
                // premise of the skeleton.
                //
                //
                // Basketball answers odds from its own engine now (see the
                // projByWeek block): every card game has an entry, so a side
                // whose games are all still to play is projected rather than
                // read as 0. A finished week's bar still comes from `winner`
                // on the card; its winP is the retrospective pre-game line.
                winP: standingsOnly ? null : (unplayed ? liveOddsFor(a, b, w) : oddsFor(a, b, w)),
                final: !unplayed,
                upcoming: !!upcoming
            };
        };
        // EVERY derived H2H week, not just the played ones. The pairings are
        // deterministic (positional round-robin over the pinned roster), so a
        // week that hasn't happened yet is fully knowable: opponent, kickoff
        // times, and pre-game odds. Emitting only final-plus-current is what
        // left My Team's "Full schedule" drawer empty in week 1 — there was
        // nothing to list once the featured week was pulled out — and limited
        // the Standings week picker to weeks already behind you.
        const schedWeeks = h2hWeeks.slice().sort((a, b) => a - b);
        // Has a ball actually been kicked off in this week yet? `currentWeek` only
        // means "the first week that hasn't settled", which is true of week 1 all
        // preseason — so on its own it marked every matchup LIVE with an "In
        // progress · N games to play" footer weeks before anyone played. The
        // per-game status was always right (rows showed kickoff times, not LIVE);
        // it was the week-level flag that never asked.
        //
        // A TBD kickoff reads as 'scheduled' and so can never start a week by
        // itself, which is correct — nobody knows when it begins.
        const startedByWeek = {};
        games.forEach(g => {
            if (g.week == null) return;
            if (gameStatus(g, now) !== 'scheduled') startedByWeek[g.week] = true;
        });
        let featuredWeek = currentWeek || (finalWeeks.length ? finalWeeks[finalWeeks.length - 1] : (schedWeeks[schedWeeks.length - 1] || null));
        // Football's weekend hold, the same rule /games/current-week answers with
        // (league-scoreboard weekState). `currentWeek` moves on the moment a
        // week settles, which is overnight Saturday, so Sunday-afternoon readers
        // were featured next week's unplayed matchups. Until Monday 07:00 CT,
        // and only while the next slate hasn't kicked off, feature the week that
        // just finished. `currentWeek` itself is untouched: it still drives the
        // live flag and scheduleComplete.
        if (!isHoops && currentWeek != null && !startedByWeek[currentWeek] && finalWeeks.length) {
            const lastFinal = finalWeeks[finalWeeks.length - 1];
            const kicks = games.filter(g => g.week === lastFinal && !g.startTimeTbd)
                .map(g => Date.parse(g.startDate)).filter(Number.isFinite);
            if (kicks.length && now < holdUntil(Math.max(...kicks))) featuredWeek = lastFinal;
        }
        // The fast path builds ONE week — the one actually on screen. Every other
        // week is a card behind the week picker, and the picker's own list still
        // ships (schedWeeks), so the client can render the current matchups at
        // ~2.5s and swap in the full set when the heavy payload lands.
        //
        // winP is forced null on this path (see gameFor) — that null is the
        // client's cue to draw a skeleton bar.
        const weeksToBuild = allGamesWeek != null
            ? schedWeeks.filter(w => w === allGamesWeek)
            : standingsOnly
            ? schedWeeks.filter(w => w === featuredWeek)
            : schedWeeks;
        const schedule = weeksToBuild.map(w => {
            const live = (w === currentWeek) && !weekFinal[w] && !!startedByWeek[w];
            const upcoming = !weekFinal[w] && !live;
            return { week: w, final: !!weekFinal[w], upcoming, games: (scheduleAll[w] || []).filter(([a, b]) => meta[a] && meta[b]).map(([a, b]) => gameFor(a, b, w, live || upcoming, upcoming)) };
        });
        let currentWeekOut = currentWeek;

        // Dev-only preview of the in-progress states (non-production). Doctors the
        // latest week so the pre-kickoff and mixed live views can be seen on a
        // finished season: ?h2hSim=pregame (nothing started) | mixed (some final,
        // some live, some upcoming).
        if (req.query.h2hSim && process.env.NODE_ENV !== 'production' && schedule.length) {
            const mode = String(req.query.h2hSim);
            const w = schedule.find(x => x.week === featuredWeek) || schedule[schedule.length - 1];
            w.final = false;
            const doctor = (arr) => (arr || []).map((t, j) => {
                const status = mode === 'pregame' ? 'scheduled' : (j === 0 ? 'final' : (j === 1 ? 'live' : 'scheduled'));
                return { teamId: t.teamId, school: t.school, abbr: t.abbr, logo: t.logo, status, score: status === 'final' ? t.score : null, kickoff: status === 'scheduled' ? new Date(Date.now() + 864e5).toISOString() : null, opp: j % 2 ? 'UGA' : 'ARK', ha: j % 2 ? '@' : 'vs', gameScore: status === 'final' ? '31–20' : null, captain: j === 0 };
            });
            // Live odds from the doctored slate: final games lock their actual
            // points, everything else is a neutral coin-flip projection — so the
            // bar reflects the same live computation the real current week uses.
            const liveEnt = (teams) => (teams || []).map(t => t.status === 'final'
                ? { winProb: 1, pointsIfWin: t.score || 0 }
                : { winProb: 0.5, pointsIfWin: 18 });
            w.games.forEach(g => {
                g.final = false; g.winner = null;
                g.aTeams = doctor(g.aTeams); g.bTeams = doctor(g.bTeams);
                const sum = (teams) => round(teams.filter(t => t.status === 'final').reduce((s, t) => s + (t.score || 0), 0));
                g.aScore = sum(g.aTeams); g.bScore = sum(g.bTeams);
                g.winP = mode === 'pregame' ? g.winP : oddsFrom(liveEnt(g.aTeams), liveEnt(g.bTeams));
            });
            featuredWeek = w.week; currentWeekOut = w.week;
        }

        // No H2H week is left to play. The client uses this to bring the lower
        // Rivalry Games section back for the postseason — it stays hidden while
        // matchups are live so the two senses of "head to head" never share the
        // page. Derived AFTER the sim block, so ?h2hSim (which fakes a live
        // week) still reads as mid-season.
        const scheduleComplete = !!(schedWeeks.length && !currentWeekOut);

        // `partial` says the win-probability bars are not in this payload and a
        // fuller one is worth waiting for — the client draws skeleton bars and
        // re-renders when it arrives. Absent/false means these cards are final.
        res.json({ league, season: seasonNum, sport: isHoops ? 'basketball' : 'football', enabled: eng.h2hEnabled, winBonus, tieBonus, weeks: schedWeeks, featuredWeek, currentWeek: currentWeekOut, scheduleComplete, managers, schedule, partial: fastOnly || undefined });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

module.exports = router;
