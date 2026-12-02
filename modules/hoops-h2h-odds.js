// The basketball H2H win-probability bar's inputs (#310, PR 4 of the
// projection plan).
//
// Football's bar (routes/standings.js /h2h) reads, per week, per drafted team,
// per game, a { winProb, pointsIfWin } entry from the draft projection and
// hands them to h2h.matchupWinProb. Until this module, basketball had no such
// entry, so the route answered winP null (#553, 212ac72): a bar built from
// FINAL games alone read 100% / 0% for a side with one finished game against
// a side yet to play.
//
// This builds the same map from the basketball engine (modules/hoops-
// projection.js), in the same shape:
//
//   { [week]: { [teamId]: { [gameId]: { winProb, pointsIfWin, pointsIfLoss } } } }
//
// Pure: no database. The route owns the reads.
//
// ---- which probability, for which game ----
//
//   a game still to play   projectRemaining, the same numbers the Standings
//                          projection uses for that game, so the bar and the
//                          projected finish cannot tell two stories. Once
//                          the season has tipped (`current`): Torvik today,
//                          uncalibrated. Before: preseason ratings calibrated
//                          to the remaining-wins target (K = 30).
//   a game UNDER WAY       (tipped, not final) the odds its week's snapshot
//                          gave, as a final — not tonight's pull, which can
//                          land mid-game and move the "pre-game" number (the
//                          game page reads the same snapshot).
//   a FINAL game           the odds as they stood before it tipped: both
//                          sides' barthags from the Torvik snapshot its WEEK
//                          was graded on (`weekly`, frozen before the week's
//                          first tip), uncalibrated — the retrospective
//                          "pre-game odds" line on a finished card. With no
//                          snapshot for its week: projectHoopsTeam over the
//                          whole regular season on preseason ratings, the
//                          pre-season-calibrated odds (the old line).
//
// A game's odds use both sides from the SAME snapshot or neither: a side the
// week's snapshot lacks sends the game back to the engine's number.
//
// Points-if-win and points-if-loss are graded on the caller's CURRENT rank
// map (hoops-ranks ranksFor), the same map the engine grades on everywhere.
//
// ---- a game the engine does not project ----
//
// The engine leaves out a game whose opponent has no barthag (a non-D-I
// opponent, ~1.5 games a team a season, won 98.9% of the time). The bar
// cannot: a game on the card with no entry contributes NOTHING to its side,
// and a side whose only unplayed game is unprojected reads 0% against a side
// with a banked result — the exact 100/0 this replaces. So every card game
// the engine skipped gets an entry here, priced by the same engine: P(win) is
// NON_D1_WIN_RATE against an unrated opponent (0.5 if our own team is the
// unrated one), and its points come from the real scoring engine on the
// current ranks — which, against an unranked opponent, is a Q4 win (0 by
// default).

const {
    buildHoopsPoolContext, projectHoopsTeam, projectRemaining,
    pointsIfWin, pointsIfLoss, NON_D1_WIN_RATE, teamWinProb, venueOfGame, isDead
} = require('./hoops-projection');
const { dedupeListings, groupHoopsGamesByTeam } = require('./hoops-draft-projection');

function put(out, week, teamId, gameId, entry) {
    if (week == null || gameId == null) return;
    const byTeam = out[week] = out[week] || {};
    (byTeam[teamId] = byTeam[teamId] || {})[gameId] = entry;
}

// teams      every HoopsTeam row of the season (hoops-draft-projection
//            TEAM_FIELDS): the opponents' ratings come from here.
// games      the season's regular-season HoopsGame rows touching the drafted
//            teams (GAME_FIELDS plus homePoints/awayPoints and status).
// draftedIds the rostered team ids.
// cardGames  the games the H2H cards show (hoops-h2h gateGames shape: id,
//            week, homeId, awayId). Each gets an entry, projected or not.
// ranks      { teamId: rank } — the current ranks.
// cfg        the league's resolved scoring config.
// current    optional { teamId: { barthag } } — Torvik today.
// weekly     optional { week: { teamId: { barthag } } } — the snapshot each
//            week was graded on (hoops-ranks torvikFieldsForWeeks).
// nowMs      "now", for telling a game under way from one still to come.
function hoopsProjByWeek({ teams, games, draftedIds, cardGames, ranks, cfg, current, weekly, nowMs = Date.now() }) {
    const out = {};
    const pre = buildHoopsPoolContext(teams, { ranks, cfg });
    const ctx = current ? buildHoopsPoolContext(teams, { ranks, cfg, current }) : pre;
    const ids = new Set((draftedIds || []).map(String));
    const deduped = dedupeListings(games, teams);
    const byTeam = groupHoopsGamesByTeam(deduped.games, ids);
    const teamById = {};
    (teams || []).forEach(t => { teamById[String(t.id)] = t; });

    ids.forEach(id => {
        const team = teamById[id];
        if (!team) return;
        const sched = byTeam[id] || [];
        const full = projectHoopsTeam(team, sched, pre, { perGame: true });
        const live = projectRemaining(team, sched, ctx, { perGame: true });
        const remaining = new Set((live.perGame || []).map(pg => pg.gameId));
        const entry = (pg) => ({ winProb: pg.winProb, pointsIfWin: pg.pointsIfWin, pointsIfLoss: pg.pointsIfLoss });
        const gameById = {};
        sched.forEach(g => { gameById[g.id] = g; });
        // Finals take the odds their week's snapshot gave, else the
        // full-season preseason number; everything still to play takes the
        // remaining-schedule one.
        (full.perGame || []).forEach(pg => {
            if (remaining.has(pg.gameId)) return;
            const p = weekOdds(Number(id), gameById[pg.gameId], weekly && weekly[pg.week], ctx.homeOdds);
            put(out, pg.week, Number(id), pg.gameId, Object.assign(entry(pg), p === null ? {} : { winProb: p }));
        });
        (live.perGame || []).forEach(pg => {
            const game = gameById[pg.gameId];
            const tipped = game && game.startDate && new Date(game.startDate).getTime() <= nowMs;
            const p = tipped ? weekOdds(Number(id), game, weekly && weekly[pg.week], ctx.homeOdds) : null;
            put(out, pg.week, Number(id), pg.gameId, Object.assign(entry(pg), p === null ? {} : { winProb: p }));
        });
    });

    // Card games the engine skipped, EXCEPT the ones it skips on purpose: a
    // dead row (cancelled/postponed) and the stale half of a duplicate
    // listing — pricing those would hand a side a game it will never play.
    // What is left is a game with a missing rating (see the header).
    const rawById = {};
    (games || []).forEach(g => { rawById[g.id] = g; });
    const dropped = new Set(deduped.dropped);
    (cardGames || []).forEach(cg => {
        [cg.homeId, cg.awayId].forEach(tid => {
            if (tid == null || !ids.has(String(tid))) return;
            const have = out[cg.week] && out[cg.week][Number(tid)] && out[cg.week][Number(tid)][cg.id];
            if (have) return;
            const raw = rawById[cg.id];
            if (!raw || isDead(raw) || dropped.has(raw.id)) return;
            put(out, cg.week, Number(tid), cg.id, fallbackEntry(Number(tid), raw, ctx));
        });
    });
    return out;
}

// A finished game's pre-game odds from its week's snapshot, or null when
// the snapshot lacks either side.
function weekOdds(teamId, game, field, homeOdds) {
    if (!game || !field) return null;
    const oppId = Number(game.homeTeamId) === teamId ? game.awayTeamId : game.homeTeamId;
    const mine = field[String(teamId)], theirs = field[String(oppId)];
    if (!mine || !theirs) return null;
    return teamWinProb(mine.barthag, theirs.barthag, venueOfGame(teamId, game), homeOdds);
}

// One game the engine did not project, priced by the engine's own pieces.
function fallbackEntry(teamId, game, ctx) {
    const oppId = Number(game.homeTeamId) === teamId ? game.awayTeamId : game.homeTeamId;
    const mine = ctx.barthagById[String(teamId)];
    const theirs = ctx.barthagById[String(oppId)];
    let winProb;
    if (mine !== undefined && theirs !== undefined) winProb = teamWinProb(mine, theirs, venueOfGame(teamId, game), ctx.homeOdds);
    else if (mine !== undefined) winProb = NON_D1_WIN_RATE;
    else winProb = 0.5;
    return {
        winProb,
        pointsIfWin: pointsIfWin(teamId, game, ctx.ranks, ctx.cfg),
        pointsIfLoss: pointsIfLoss(teamId, game, ctx.ranks, ctx.cfg)
    };
}

// The week whose ranks the projection should grade on: the first week with
// a game still to play, else the last week with games. null with no games.
// `cardGames` are hoops-h2h gateGames rows, whose `completed` is isFinal.
function currentRankWeek(cardGames) {
    let first = null, last = null;
    (cardGames || []).forEach(g => {
        if (g.week == null) return;
        if (last === null || g.week > last) last = g.week;
        if (!g.completed && (first === null || g.week < first)) first = g.week;
    });
    return first !== null ? first : last;
}

module.exports = { hoopsProjByWeek, fallbackEntry, currentRankWeek };
