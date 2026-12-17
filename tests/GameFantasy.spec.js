// The football game page's fantasy read (#506 Phase 3): GET
// /games/fantasy/:league/:gameId and the pure module behind it,
// modules/game-fantasy.js.
//
// What a manager reads off it: who has each side in the league being viewed,
// what the game banked them, and — before it is decided — what a win (or a
// loss) would pay, from the real scoring engine. And what it must never do:
// answer for a basketball league, whose franchises own basketball team ids
// that collide with football's (#489).

process.env.YEAR = '2026';

const express = require('express');
const request = require('supertest');
const { useMongo, mirrorUsers } = require('./helpers/mongo');
const Game = require('../models/game');
const User = require('../models/user');
const League = require('../models/league');
const scoring = require('../modules/scoring');
const { resolveConfig } = require('../modules/scoring-defaults');
const { sideRead, asResult, stakeFor } = require('../modules/game-fantasy');
const gamesRouter = require('../routes/games');

const SEASON = 2026;
const LEAGUE = 'graham-league';
const MICH = 130, MINN = 135, WMU = 2711, BSU = 68;

const app = express();
app.use('/games', gamesRouter);

useMongo();

const team = (id, school) => ({
    id, school, mascot: 'M', abbreviation: school.slice(0, 4).toUpperCase(), conference: 'Big Ten', color: '#000',
    logos: [], location: { venue_id: id, name: 'S', city: 'C', state: 'ST', zip: '0', latitude: 1, longitude: 1, capacity: 1, grass: true, dome: false }
});

// Michigan at Minnesota, a Big Ten game still to play; Boise State at
// Western Michigan, final.
async function seed() {
    await Game.insertMany([
        { id: 900, season: SEASON, week: 5, seasonType: 'regular', startDate: new Date(Date.now() + 86400000).toISOString(),
          startTimeTbd: false, neutralSite: false, conferenceGame: true, completed: false,
          homeId: MINN, homeTeam: 'Minnesota', homeConference: 'Big Ten', awayId: MICH, awayTeam: 'Michigan', awayConference: 'Big Ten' },
        { id: 901, season: SEASON, week: 4, seasonType: 'regular', startDate: '2026-09-26T19:00:00.000Z',
          startTimeTbd: false, neutralSite: false, conferenceGame: false, completed: true,
          homeId: WMU, homeTeam: 'Western Michigan', homeConference: 'Mid-American', homePoints: 7,
          awayId: BSU, awayTeam: 'Boise State', awayConference: 'Mountain West', awayPoints: 32 }
    ]);
    await User.create({
        firstName: 'Garrett', lastName: 'Graham', league: LEAGUE,
        seasons: [{ season: SEASON, franchiseName: 'Name, Image, & Sadness', teams: [team(MICH, 'Michigan'), team(BSU, 'Boise State')],
            weeklyScore: [{ week: 4, score: 1, scoreByTeam: [{ team: 'Boise State', teamId: BSU, gameId: 901, score: 1 }] }] }]
    });
    await User.create({
        firstName: 'Treyce', lastName: 'Williams', league: LEAGUE,
        seasons: [{ season: SEASON, franchiseName: 'Pig Pen Pity Party', teams: [team(MINN, 'Minnesota')], weeklyScore: [] }]
    });
    // Another league's manager owns Western Michigan. Nothing of theirs may appear.
    await User.create({
        firstName: 'Other', lastName: 'Person', league: 'claunts-league',
        seasons: [{ season: SEASON, franchiseName: 'Elsewhere', teams: [team(WMU, 'Western Michigan')],
            weeklyScore: [{ week: 4, score: 0, scoreByTeam: [{ team: 'Western Michigan', teamId: WMU, gameId: 901, score: 0 }] }] }]
    });
    // A basketball league whose franchise owns BASKETBALL team 130 — the same
    // number as football's Michigan.
    await League.create({ code: 'hoops-league', name: 'Hoop Dreams', sport: 'basketball' });
    await User.create({
        firstName: 'Hoops', lastName: 'Fan', league: 'hoops-league',
        seasons: [{ season: SEASON, franchiseName: 'Bracket Busters', teams: [team(MICH, 'Hoops 130')], weeklyScore: [] }]
    });
    await mirrorUsers();
}

beforeEach(async () => { gamesRouter.clearFantasyRosterCache(); await seed(); });

// The scoring engine's network-backed lookups, stubbed with what the
// scoring pass would read: Graham's default config, no poll, no bracket.
function stubEngine(over = {}) {
    jest.spyOn(scoring, 'cachedScoringConfig').mockResolvedValue(over.cfg || resolveConfig(LEAGUE, null));
    jest.spyOn(scoring, 'getRankingsForGame').mockResolvedValue(over.rankings || null);
    jest.spyOn(scoring, 'getBracketForGame').mockResolvedValue(null);
}
afterEach(() => { jest.restoreAllMocks(); });

describe('GET /games/fantasy/:league/:gameId', () => {
    test('a final: each side’s owner in THIS league, and what it banked', async () => {
        stubEngine();
        const res = await request(app).get(`/games/fantasy/${LEAGUE}/901`);
        expect(res.status).toBe(200);
        expect(res.body.final).toBe(true);
        expect(res.body.away).toMatchObject({ teamId: BSU, banked: 1, owner: { franchise: 'Name, Image, & Sadness', firstName: 'Garrett' } });
        // Western Michigan is owned only in the OTHER league.
        expect(res.body.home).toEqual({ teamId: WMU, owner: null, banked: null });
        // A decided game has no stakes, and never asks the engine.
        expect(res.body.away.ifWin).toBeUndefined();
        expect(scoring.cachedScoringConfig).not.toHaveBeenCalled();
    });

    test('a game to play: what a win pays each manager, from the real engine', async () => {
        stubEngine();
        const res = await request(app).get(`/games/fantasy/${LEAGUE}/900`);
        expect(res.status).toBe(200);
        const v = resolveConfig(LEAGUE, null).values;
        // A conference win in the stacking model: base + conference bonus.
        expect(res.body.away).toMatchObject({ teamId: MICH, owner: { franchise: 'Name, Image, & Sadness' }, ifWin: v.baseWin + v.confBonus, ifLoss: 0 });
        expect(res.body.home).toMatchObject({ teamId: MINN, owner: { franchise: 'Pig Pen Pity Party' }, ifWin: v.baseWin + v.confBonus, ifLoss: 0 });
        // Not scored yet is not zero.
        expect(res.body.away.banked).toBeNull();
    });

    test('a live game gets no stakes — the page only shows them before kickoff', async () => {
        stubEngine();
        await Game.updateOne({ id: 900 }, { period: 2, clock: '5:00', homePoints: 7, awayPoints: 3 });
        const res = await request(app).get(`/games/fantasy/${LEAGUE}/900`);
        expect(res.status).toBe(200);
        expect(res.body.away.owner.franchise).toBe('Name, Image, & Sadness');
        expect(res.body.away.ifWin).toBeUndefined();
        expect(scoring.cachedScoringConfig).not.toHaveBeenCalled();
    });

    test('the week’s poll counts: a win over a top-10 team pays its bonus', async () => {
        stubEngine({ rankings: { polls: [{ poll: 'AP Top 25', ranks: [{ rank: 4, school: 'Minnesota' }] }] } });
        const res = await request(app).get(`/games/fantasy/${LEAGUE}/900`);
        const v = resolveConfig(LEAGUE, null).values;
        expect(res.body.away.ifWin).toBe(v.baseWin + v.confBonus + v.rankedTop10Bonus);
        expect(res.body.home.ifWin).toBe(v.baseWin + v.confBonus);
    });

    test('a basketball league is refused, not answered with its own franchises', async () => {
        stubEngine();
        const res = await request(app).get('/games/fantasy/hoops-league/900');
        expect(res.status).toBe(404);
        expect(JSON.stringify(res.body)).not.toContain('Bracket Busters');
    });

    test('an unknown league and an unknown game are 404s; a junk id is a 400', async () => {
        stubEngine();
        expect((await request(app).get('/games/fantasy/no-such-league/900')).status).toBe(404);
        expect((await request(app).get(`/games/fantasy/${LEAGUE}/12345`)).status).toBe(404);
        expect((await request(app).get(`/games/fantasy/${LEAGUE}/abc`)).status).toBe(400);
    });

    test('a scoring lookup that fails costs the stakes, not the read', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(scoring, 'cachedScoringConfig').mockRejectedValue(new Error('config down'));
        const res = await request(app).get(`/games/fantasy/${LEAGUE}/900`);
        expect(res.status).toBe(200);
        expect(res.body.away.owner.franchise).toBe('Name, Image, & Sadness');
        expect(res.body.away.ifWin).toBeUndefined();
    });

    test('nobody rostered on either side: owners null, and the engine is never asked', async () => {
        stubEngine();
        await User.deleteMany({});
        await mirrorUsers();
        const res = await request(app).get(`/games/fantasy/${LEAGUE}/900`);
        expect(res.status).toBe(200);
        expect(res.body.away.owner).toBeNull();
        expect(res.body.home.owner).toBeNull();
        expect(scoring.cachedScoringConfig).not.toHaveBeenCalled();
    });
});

describe('modules/game-fantasy.js', () => {
    const game = { id: 7, homeId: 1, awayId: 2, homePoints: null, awayPoints: null, conferenceGame: true, seasonType: 'regular' };

    test('asResult fills in a result for either side and leaves the rest alone', () => {
        expect(asResult(game, 1, true)).toMatchObject({ homePoints: 1, awayPoints: 0, conferenceGame: true });
        expect(asResult(game, 1, false)).toMatchObject({ homePoints: 0, awayPoints: 1 });
        expect(asResult(game, 2, true)).toMatchObject({ homePoints: 0, awayPoints: 1 });
        expect(game.homePoints).toBeNull();          // not mutated
    });

    test('sideRead: banked comes from the team AND game key; absent is null, not 0', () => {
        const owners = { 1: { userId: 'u', firstName: 'G', name: 'G G', franchise: 'F', color: '#fff' } };
        expect(sideRead(game, 'home', owners, { '1:7': 0 })).toEqual({ teamId: 1, owner: { userId: 'u', firstName: 'G', name: 'G G', franchise: 'F' }, banked: 0 });
        expect(sideRead(game, 'home', owners, { '1:8': 5 }).banked).toBeNull();
        expect(sideRead(game, 'away', owners, { '2:7': 3 })).toEqual({ teamId: 2, owner: null, banked: null });
    });

    test('stakeFor asks the engine for the team as winner and as loser', () => {
        const evaluate = jest.fn((model, teamId, g) => (g.homePoints > g.awayPoints) === (teamId === g.homeId) ? 3 : 1);
        expect(stakeFor(evaluate, { model: 'graham' }, game, 1, null, null)).toEqual({ ifWin: 3, ifLoss: 1 });
        expect(evaluate.mock.calls[0][0]).toBe('graham');
        expect(evaluate.mock.calls[0][1]).toBe(1);
    });

    // The stakes are read before kickoff, on a game that is not final. Claunts'
    // first-round exit only pays on a final game, so the "if it lost" result
    // has to be marked final or the page would say a loss is worth nothing.
    test('Claunts first round, before kickoff: a loss is worth the exit points', () => {
        const { CLAUNTS_DEFAULTS } = require('../modules/scoring-defaults');
        const cfg = resolveConfig('claunts-league', null);
        const fr = {
            id: 9, homeId: 1, awayId: 2, homeTeam: 'A', awayTeam: 'B', homePoints: null, awayPoints: null,
            completed: false, seasonType: 'postseason', notes: 'College Football Playoff First Round Game',
            conferenceGame: false
        };
        expect(stakeFor(scoring.evaluate, cfg, fr, 2, {}, null))
            .toEqual({ ifWin: 0, ifLoss: CLAUNTS_DEFAULTS.cfpAppearance });
    });
});

describe('the roster read is shared for a few seconds (#526 QA)', () => {
    test('two reads inside the window make one roster read; a later one reads again', async () => {
        const franchiseRepo = require('../modules/franchise-repo');
        const spy = jest.spyOn(franchiseRepo, 'byLeagueAndSeason');
        const now = jest.spyOn(Date, 'now').mockReturnValue(1e12);
        try {
            const path = `/games/fantasy/${LEAGUE}/901`;
            expect((await request(app).get(path)).status).toBe(200);
            await request(app).get(path);
            expect(spy).toHaveBeenCalledTimes(1);
            now.mockReturnValue(1e12 + 21000);
            await request(app).get(path);
            expect(spy).toHaveBeenCalledTimes(2);
        } finally { spy.mockRestore(); now.mockRestore(); }
    });
});

// Before kickoff, a team that is its manager's captain this week says what a
// win is worth with the multiplier — only while it IS the captain.
describe('the Captain note on the stakes', () => {
    const Franchise = require('../models/franchise');
    const captainCfg = (on = true) => resolveConfig(LEAGUE, { engagementBySeason: { [SEASON]: { captainEnabled: on, captainMultiplier: 2 } } });
    const setCaptain = (teamId) => Franchise.updateOne(
        { league: LEAGUE, 'seasons.franchiseName': 'Name, Image, & Sadness' },
        { $set: { 'seasons.$.captains': [{ week: 5, teamId }] } });
    const read = () => request(app).get(`/games/fantasy/${LEAGUE}/900`).then(r => r.body);

    test('the captained side carries the multiplier — a manual pick, or the auto-captain scoring would pay', async () => {
        stubEngine({ cfg: captainCfg() });
        await setCaptain(MICH);
        const body = await read();
        expect(body.away.captain).toEqual({ multiplier: 2 });      // Michigan: Garrett's pick
        expect(body.home.captain).toEqual({ multiplier: 2 });      // Minnesota: Treyce's only team, so his auto-captain
    });

    test('change the captain and the note goes away on the next read — no stale cache', async () => {
        stubEngine({ cfg: captainCfg() });
        await setCaptain(MICH);
        expect((await read()).away.captain).toEqual({ multiplier: 2 });
        await setCaptain(BSU);
        expect((await read()).away.captain).toBeUndefined();
    });

    test('Captain off in this league: no note', async () => {
        stubEngine({ cfg: captainCfg(false) });
        await setCaptain(MICH);
        expect((await read()).away.captain).toBeUndefined();
    });
});

describe('captainFor', () => {
    const { captainFor } = require('../modules/game-fantasy');
    const f = { seasons: [{ season: SEASON, teams: [{ id: MICH }], captains: [{ week: 5, teamId: MICH }], weeklyScore: [] }] };
    const eng = { captainEnabled: true, captainMultiplier: 3 };
    test('the pick for the game\'s week, at the league\'s multiplier', () => {
        expect(captainFor(f, SEASON, { week: 5, seasonType: 'regular' }, MICH, eng)).toBe(3);
    });
    test('another week\'s pick does not count', () => {
        const other = { seasons: [{ season: SEASON, teams: [{ id: MICH }, { id: BSU }], captains: [{ week: 4, teamId: MICH }], weeklyScore: [] }] };
        expect(captainFor(other, SEASON, { week: 5, seasonType: 'regular' }, BSU, eng)).toBeNull();     // auto falls to the first team, Michigan
    });
    test('no Captain in the postseason, as in scoring', () => {
        expect(captainFor(f, SEASON, { week: 5, seasonType: 'postseason' }, MICH, eng)).toBeNull();
    });
    test('no franchise for that season: no note', () => {
        expect(captainFor({ seasons: [] }, SEASON, { week: 5 }, MICH, eng)).toBeNull();
    });
    test('no franchise at all, or no engagement settings: no note', () => {
        expect(captainFor(null, SEASON, { week: 5 }, MICH, eng)).toBeNull();
        expect(captainFor(f, SEASON, { week: 5 }, MICH, null)).toBeNull();
    });
    test('Captain on with no multiplier set is the default x2, as scoring uses', () => {
        // (and a season with no weekly rows yet, as in week 1)
        const fresh = { seasons: [{ season: SEASON, teams: [{ id: MICH }], captains: [{ week: 5, teamId: MICH }] }] };
        expect(captainFor(fresh, SEASON, { week: 5 }, MICH, { captainEnabled: true })).toBe(2);
    });
    test('prior weeks feed the auto-captain; postseason rows are left out, as in scoring', () => {
        const two = { seasons: [{ season: SEASON, teams: [{ id: MICH }, { id: BSU }], weeklyScore: [
            { week: 3, scoreByTeam: [{ teamId: BSU, score: 9 }, { teamId: MICH, score: 1 }] },
            { week: 1, season: 'postseason', scoreByTeam: [{ teamId: MICH, score: 50 }] }] }] };
        expect(captainFor(two, SEASON, { week: 5 }, BSU, eng)).toBe(3);
        expect(captainFor(two, SEASON, { week: 5 }, MICH, eng)).toBeNull();
    });
});

describe('a postponed game, past its date with no period (#526 QA)', () => {
    beforeEach(async () => {
        await Game.updateOne({ id: 900 }, { $set: { startDate: new Date(Date.now() - 6 * 3600e3).toISOString() } });
    });
    test('works out no stakes, and shares the roster read like a live game', async () => {
        stubEngine();
        const franchiseRepo = require('../modules/franchise-repo');
        const spy = jest.spyOn(franchiseRepo, 'byLeagueAndSeason');
        const body = (await request(app).get(`/games/fantasy/${LEAGUE}/900`)).body;
        await request(app).get(`/games/fantasy/${LEAGUE}/900`);
        expect(body.away.ifWin).toBeUndefined();
        expect(scoring.getRankingsForGame).not.toHaveBeenCalled();
        expect(spy).toHaveBeenCalledTimes(1);
    });
});

