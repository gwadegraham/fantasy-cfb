// What needs a manager right now, for the phone widget: a Captain they have
// not picked, and their teams' games.

const Game = require('../models/game');
const Team = require('../models/team');
const HoopsTeam = require('../models/hoopsTeam');
const franchiseRepo = require('./franchise-repo');
const captainWeeks = require('./captain-weeks');
const { captainFocusWeek } = require('./captain');
const { pickParts, weekStates } = require('./hoops-captain');
const { seasonModeWeeks, captainGames } = require('./hoops-modes');
const { rosterIds } = require('./hoops-scoring-pass');
const { seasonOf } = require('../public/season-of.js');
const { pickLogo } = require('../public/logo.js');

// A lock further off than this is not worth the front of a home screen.
const CAPTAIN_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;
// How long the picker stays on a football week after its last kickoff
// (routes/users.js): the widget must not ask for a week it does not show yet.
const CAPTAIN_WEEK_GRACE_MS = 6 * 60 * 60 * 1000;
// More than either size draws, so games that start before the phone refreshes
// again still leave some to show.
const MAX_GAMES = 8;

// The soonest week whose Captain can still be picked and has not been, as
// { sport, lockAt, path }, or null. The weeks and locks are the picker's own
// (GET /users/me/captain); a default the app filled in is not a pick.
async function captainNeeded({ accountId, league, sport, season, nowMs }) {
    const user = await franchiseRepo.byAccountId(accountId, { league });
    const entry = seasonOf(user, season);
    const ids = entry ? rosterIds(entry) : [];
    if (!ids.length) return null;
    const unpicked = (week) => pickParts(entry.captains, week).picked == null;

    let lockMs = null;
    if (sport === 'basketball') {
        const games = await captainGames(season, ids, await seasonModeWeeks(season));
        const states = weekStates(games, entry, ids, nowMs);
        const nextUp = states.find(s => nowMs < s.first);
        const open = states.filter(s => s.open && (nowMs >= s.first || s === nextUp) && unpicked(s.week));
        if (open.length) lockMs = Math.min(...open.map(s => s.lockAt));
    } else {
        const games = await Game.find(
            { season, seasonType: 'regular', $or: [{ homeId: { $in: ids } }, { awayId: { $in: ids } }] },
            { week: 1, seasonType: 1, homeId: 1, awayId: 1, startDate: 1, startTimeTbd: 1, _id: 0 }
        ).lean();
        const off = await captainWeeks.captainOffWeeksForLeague(league, season);
        const week = captainFocusWeek(games, ids, nowMs, CAPTAIN_WEEK_GRACE_MS, off);
        if (week && nowMs < week.first && unpicked(week.week)) lockMs = week.first;
    }
    if (lockMs == null || lockMs - nowMs > CAPTAIN_AHEAD_MS) return null;
    return {
        sport,
        lockAt: new Date(lockMs).toISOString(),
        path: `/userHome?user=${accountId}&league=${encodeURIComponent(league)}#captain`
    };
}

// A game with no time yet is stored as midnight Eastern, which would put it
// ahead of everything else that day; it goes after the day's timed games.
const orderMs = (g) => new Date(g.startDate).getTime() + (g.startTimeTbd ? 23 * 60 * 60 * 1000 : 0);

// Each league's open games as one list, live first then soonest, with the
// names and logos the widget draws. `leagues` are { sport, season, ids, open }.
// A game shared by two leagues is listed once.
async function nowGames(leagues) {
    const seen = new Set();
    const picked = leagues.flatMap(l => l.open.map(g => ({ g, l })))
        .sort((a, b) => (b.g.state === 'live') - (a.g.state === 'live')
            || orderMs(a.g) - orderMs(b.g))
        .filter(({ g, l }) => {
            const key = l.sport + g.id;
            return !seen.has(key) && seen.add(key);
        }).slice(0, MAX_GAMES);

    const teams = {};
    await Promise.all(leagues.map(async ({ sport, season }) => {
        const ids = picked.filter(p => p.l.sport === sport).flatMap(p => [p.g.homeId, p.g.awayId]);
        if (!ids.length) return;
        const fields = { id: 1, abbreviation: 1, logos: 1, _id: 0 };
        const rows = await (sport === 'basketball'
            ? HoopsTeam.find({ season, id: { $in: ids } }, fields)
            : Team.find({ id: { $in: ids } }, fields)).lean();
        rows.forEach(t => { teams[sport + t.id] = t; });
    }));

    return picked.map(({ g, l }) => {
        const side = (which) => {
            const t = teams[l.sport + g[which + 'Id']] || {};
            const points = g[which + 'Points'];
            return {
                name: g[which + 'Team'], short: t.abbreviation || g[which + 'Team'],
                logo: pickLogo(t.logos) || null, points: points == null ? null : points
            };
        };
        const home = l.ids.map(Number).includes(Number(g.homeId));
        const live = g.state === 'live';
        return {
            sport: l.sport,
            // The game's own page: /scoreboard opens on whichever league was viewed last.
            path: (l.sport === 'basketball' ? '/hoops/game/' : '/game/') + g.id,
            live,
            period: live && g.period != null ? g.period : null,
            startDate: new Date(g.startDate).toISOString(),
            startTimeTbd: !!g.startTimeTbd,
            at: !home && !g.neutralSite,
            mine: side(home ? 'home' : 'away'),
            opponent: side(home ? 'away' : 'home')
        };
    });
}

module.exports = { captainNeeded, nowGames };
