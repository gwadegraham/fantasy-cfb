// Football weeks with no Captain (modules/captain-weeks.js).
//
// CFBD files conference championship week and Army–Navy week as REGULAR season,
// so the Captain rule ("regular season only") used to cover both. A league can
// now turn Captain off for title week (engagement.captainChampWeek = false), and
// Army–Navy week never has one. "Off" has to mean the same thing everywhere —
// no bonus in scoring, no pick in the picker (manager or admin), no tile, no
// reminder, nothing projected — so each consumer is pinned here.

process.env.YEAR = '2026';

const express = require('express');
const request = require('supertest');
const { useMongo, mirrorUsers } = require('./helpers/mongo');
const User = require('../models/user');
const Game = require('../models/game');
const ScoringConfig = require('../models/scoringConfig');
const usersRouter = require('../routes/users');
const scoringConfigRouter = require('../routes/scoringConfig');
const captainWeeks = require('../modules/captain-weeks');
const { captainFocusWeek } = require('../modules/captain');
const { expectedCaptain, applyEngagement, expectedH2H } = require('../modules/standings-projection');
const { captainFor } = require('../modules/game-fantasy');

const { isConferenceChampionship, championshipWeek, armyNavyWeek, captainOffWeeks, ARMY_ID, NAVY_ID } = captainWeeks;

const SEASON = 2026;
const LEAGUE = 'graham-league';
const UGA = 61, BAMA = 333, OSU = 194, IND = 84;

const reg = (week, extra) => Object.assign({ season: SEASON, week, seasonType: 'regular' }, extra);

// The real 2025 shape: title games and FCS/D-II/D-III playoff rounds share a week.
const SEASON_GAMES = [
    reg(13, { homeId: UGA, awayId: 1 }),
    reg(14, { notes: 'SEC Championship', homeId: BAMA, awayId: UGA }),
    reg(14, { notes: 'Big Ten Championship', homeId: OSU, awayId: IND }),
    reg(14, { notes: 'Big 12 Championship', homeId: 2641, awayId: 252 }),
    reg(14, { notes: 'FCS Championship - Second Round', homeId: 900, awayId: 901 }),
    reg(14, { notes: 'Division III Championship - Third Round', homeId: 902, awayId: 903 }),
    reg(15, { homeId: NAVY_ID, awayId: ARMY_ID }),
    reg(15, { notes: 'FCS Championship - Quarterfinals', homeId: 904, awayId: 905 }),
    { season: SEASON, week: 1, seasonType: 'postseason', notes: 'CFP National Championship', homeId: OSU, awayId: UGA }
];

describe('detection', () => {
    test('a conference title game, not an FCS / D-III playoff round or a postseason final', () => {
        expect(isConferenceChampionship(SEASON_GAMES[1])).toBe(true);
        expect(isConferenceChampionship(SEASON_GAMES[4])).toBe(false);
        expect(isConferenceChampionship(SEASON_GAMES[5])).toBe(false);
        expect(isConferenceChampionship(SEASON_GAMES[8])).toBe(false);
    });

    test('title week and Army–Navy week', () => {
        expect(championshipWeek(SEASON_GAMES)).toBe(14);
        expect(armyNavyWeek(SEASON_GAMES)).toBe(15);
    });

    test('a lone FCS/HBCU title game is not title week (SIAC is stored in week 12)', () => {
        const siac = [reg(12, { notes: 'SIAC Championship Game', homeId: 950, awayId: 951 })];
        expect(championshipWeek(siac)).toBeNull();
        expect(championshipWeek(SEASON_GAMES.concat(siac))).toBe(14);
    });

    test('a single stray note does not move title week', () => {
        const games = SEASON_GAMES.concat([reg(9, { notes: 'Commander-in-Chief\'s Trophy Championship', homeId: 1, awayId: 2 })]);
        expect(championshipWeek(games)).toBe(14);
    });

    test('nothing found before the title games are scheduled', () => {
        expect(championshipWeek([reg(3, { homeId: 1, awayId: 2 })])).toBeNull();
        expect(captainOffWeeks([], { captainChampWeek: false }).size).toBe(0);
    });
});

describe('captainOffWeeks', () => {
    test('Army–Navy week is always off; title week stays on by default', () => {
        expect([...captainOffWeeks(SEASON_GAMES, { captainEnabled: true })]).toEqual([15]);
        expect([...captainOffWeeks(SEASON_GAMES, { captainEnabled: true, captainChampWeek: true })]).toEqual([15]);
    });

    test('the league setting turns title week off', () => {
        expect([...captainOffWeeks(SEASON_GAMES, { captainChampWeek: false })].sort()).toEqual([14, 15]);
    });

    test('Army–Navy sharing title week never blocks the title week by itself', () => {
        const games = SEASON_GAMES.map(g => (g.homeId === NAVY_ID ? Object.assign({}, g, { week: 14 }) : g));
        expect(captainOffWeeks(games, {}).size).toBe(0);
    });
});

describe('consumers that take the set', () => {
    const NOW = Date.parse('2099-12-01T00:00:00Z');
    const games = [
        reg(14, { homeId: BAMA, awayId: UGA, startDate: '2099-12-05T21:00:00Z' }),
        reg(15, { homeId: NAVY_ID, awayId: ARMY_ID, startDate: '2099-12-12T20:00:00Z' })
    ];

    test('captainFocusWeek skips an off week', () => {
        expect(captainFocusWeek(games, [BAMA, ARMY_ID], NOW, 0).week).toBe(14);
        expect(captainFocusWeek(games, [BAMA, ARMY_ID], NOW, 0, new Set([14])).week).toBe(15);
        expect(captainFocusWeek(games, [BAMA, ARMY_ID], NOW, 0, new Set([14, 15]))).toBeNull();
    });

    test('the projection adds no Captain in an off week', () => {
        const byWeek = { 13: [{ teamId: BAMA, games: [{ winProb: 1, pointsIfWin: 5 }] }],
                         14: [{ teamId: BAMA, games: [{ winProb: 1, pointsIfWin: 7 }] }] };
        expect(expectedCaptain(byWeek, 2)).toBe(12);
        expect(expectedCaptain(byWeek, 2, undefined, undefined, new Set([14]))).toBe(5);

        const m = [{ userId: 'a', projectedFinal: 0, byWeek }];
        applyEngagement(m, { captainEnabled: true, captainMultiplier: 2 }, { captainOffWeeks: new Set([14]) });
        expect(m[0].expCaptain).toBe(5);
    });

    test('the projected H2H matchup does not double the captain in an off week', () => {
        // Both sides captain their best team. A: one team, 6 -> 12. B: eight
        // 1-point teams, 8 -> 9. Doubled, A wins; undoubled (6 v 8), B does.
        const a = { userId: 'a', byWeek: { 14: [{ teamId: BAMA, games: [{ winProb: 1, pointsIfWin: 6 }] }] } };
        const b = { userId: 'b', byWeek: { 14: [1, 2, 3, 4, 5, 6, 7, 8].map(id => ({ teamId: id, games: [{ winProb: 1, pointsIfWin: 1 }] })) } };
        const mk = u => (u === 'a' ? a : b);
        const run = offWeeks => expectedH2H([mk('a'), mk('b')], ['a', 'b'], [14], 3, 0, undefined, true,
            { enabled: true, multiplier: 2, offWeeks });
        expect(run(undefined).a).toBeCloseTo(3);
        expect(run(new Set([14])).b).toBeCloseTo(3);
    });

    test('the game page shows no captain multiplier in an off week', () => {
        const franchise = { seasons: [{ season: SEASON, teams: [{ id: BAMA }], captains: [{ week: 14, teamId: BAMA }], weeklyScore: [] }] };
        const game = { week: 14, seasonType: 'regular' };
        const eng = { captainEnabled: true, captainMultiplier: 2 };
        expect(captainFor(franchise, SEASON, game, BAMA, eng)).toBe(2);
        expect(captainFor(franchise, SEASON, game, BAMA, eng, new Set([14]))).toBeNull();
    });
});

describe('with the database', () => {
    useMongo();
    beforeEach(() => captainWeeks.clearCache());

    async function seedGames() {
        await Game.create(SEASON_GAMES.map((g, i) => Object.assign({
            id: 1000 + i, startDate: '2099-12-05T21:00:00Z', startTimeTbd: false, neutralSite: false,
            conferenceGame: false, homeTeam: 'H', awayTeam: 'A', completed: false
        }, g)));
    }

    test('captainOffWeeksForLeague reads the league\'s saved setting', async () => {
        await seedGames();
        await ScoringConfig.create({ league: LEAGUE, model: 'graham',
            engagementBySeason: { [SEASON]: { captainEnabled: true, captainChampWeek: false } } });
        expect([...await captainWeeks.captainOffWeeksForLeague(LEAGUE, SEASON)].sort()).toEqual([14, 15]);
        captainWeeks.clearCache();
        expect([...await captainWeeks.captainOffWeeksForLeague('other-league', SEASON)]).toEqual([15]);
    });

    describe('the picker routes', () => {
        const FUTURE = '2099-12-05T21:00:00.000Z';
        let user;

        function team(id, school) {
            return { id, school, mascot: 'M', abbreviation: school.slice(0, 3), conference: 'SEC', color: '#000', logos: ['x.png'],
                location: { venue_id: id, name: 'V', city: 'C', state: 'ST', zip: '1', latitude: 1, longitude: 1, capacity: 1, grass: true, dome: false } };
        }

        async function seed({ champWeek }) {
            user = await User.create({ firstName: 'Ann', lastName: 'Test', league: LEAGUE,
                seasons: [{ season: SEASON, teams: [team(BAMA, 'Alabama'), team(ARMY_ID, 'Army')], weeklyScore: [], cumulativeScore: 0 }] });
            await mirrorUsers();
            await Game.create([
                { id: 1, season: SEASON, week: 14, seasonType: 'regular', notes: 'SEC Championship', startDate: FUTURE, startTimeTbd: false,
                  neutralSite: true, conferenceGame: false, homeId: BAMA, homeTeam: 'Alabama', awayId: UGA, awayTeam: 'Georgia', completed: false },
                ...['Big Ten Championship', 'ACC Championship'].map((notes, i) => ({ id: 10 + i, season: SEASON, week: 14, seasonType: 'regular',
                  notes, startDate: FUTURE, startTimeTbd: false, neutralSite: true, conferenceGame: false,
                  homeId: 700 + i, homeTeam: 'H', awayId: 710 + i, awayTeam: 'A', completed: false })),
                { id: 2, season: SEASON, week: 15, seasonType: 'regular', startDate: '2099-12-12T20:00:00.000Z', startTimeTbd: false,
                  neutralSite: true, conferenceGame: false, homeId: NAVY_ID, homeTeam: 'Navy', awayId: ARMY_ID, awayTeam: 'Army', completed: false }
            ]);
            await ScoringConfig.create({ league: LEAGUE, model: 'graham',
                engagementBySeason: { [SEASON]: { captainEnabled: true, captainMultiplier: 2, captainChampWeek: champWeek } } });
        }

        function appAs(roles, self) {
            const a = express();
            a.use(express.json());
            a.use((req, res, next) => {
                req.oidc = { isAuthenticated: () => true, user: { name: 'X', user_metadata: { roles,
                    metadata: self ? { userId: String(user._id) } : undefined } } };
                next();
            });
            a.use('/users', usersRouter);
            return a;
        }

        beforeEach(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); });
        afterEach(() => jest.restoreAllMocks());

        test('title week on: the tile offers title week', async () => {
            await seed({ champWeek: true });
            const res = await request(appAs([], true)).get('/users/me/captain?season=' + SEASON);
            expect(res.body.week).toBe(14);
        });

        test('title week off: the tile skips it, and Army–Navy too — nothing left', async () => {
            await seed({ champWeek: false });
            const res = await request(appAs([], true)).get('/users/me/captain?season=' + SEASON);
            expect(res.body.week).toBeNull();
        });

        test('a manager cannot pick in an off week', async () => {
            await seed({ champWeek: false });
            const off = await request(appAs([], true)).patch('/users/me/captain').send({ season: SEASON, week: 14, teamId: BAMA });
            expect(off.status).toBe(400);
            const an = await request(appAs([], true)).patch('/users/me/captain').send({ season: SEASON, week: 15, teamId: ARMY_ID });
            expect(an.status).toBe(400);
            const fr = await (require('../models/franchise')).findOne({ accountId: user._id }).lean();
            expect(fr.seasons[0].captains || []).toEqual([]);
        });

        test('a pick made before the switch can still be cleared', async () => {
            await seed({ champWeek: false });
            const Franchise = require('../models/franchise');
            await Franchise.updateOne({ accountId: user._id }, { $set: { 'seasons.0.captains': [{ week: 14, teamId: BAMA }] } });
            const res = await request(appAs([], true)).patch('/users/me/captain').send({ season: SEASON, week: 14, teamId: null });
            expect(res.status).toBe(200);
            const fr = await Franchise.findOne({ accountId: user._id }).lean();
            expect(fr.seasons[0].captains).toEqual([]);
        });

        test('nor can an admin set one for them', async () => {
            await seed({ champWeek: false });
            const res = await request(appAs(['Admin'], false)).patch(`/users/${user._id}/captain`)
                .send({ season: SEASON, week: 15, teamId: ARMY_ID });
            expect(res.status).toBe(400);
        });

        test('title week on: the pick goes through', async () => {
            await seed({ champWeek: true });
            const res = await request(appAs([], true)).patch('/users/me/captain').send({ season: SEASON, week: 14, teamId: BAMA });
            expect(res.status).toBe(200);
        });
    });

    describe('PATCH /scoring-config/:league/engagement', () => {
        const TOKEN = 'captain-weeks-spec-token';
        let prev;
        beforeAll(() => { prev = process.env.INTERNAL_API_TOKEN; process.env.INTERNAL_API_TOKEN = TOKEN; });
        afterAll(() => { if (prev === undefined) delete process.env.INTERNAL_API_TOKEN; else process.env.INTERNAL_API_TOKEN = prev; });
        const app = express();
        app.use(express.json());
        app.use('/scoring-config', scoringConfigRouter);
        const save = body => request(app).patch(`/scoring-config/${LEAGUE}/engagement`).set('X-Internal-Token', TOKEN)
            .send(Object.assign({ season: String(SEASON), captainEnabled: true }, body));
        const stored = async () => (await ScoringConfig.findOne({ league: LEAGUE }).lean()).engagementBySeason[SEASON];

        test('stores the title-week setting', async () => {
            const res = await save({ captainChampWeek: false });
            expect(res.status).toBe(200);
            expect(res.body.captainChampWeek).toBe(false);
            expect((await stored()).captainChampWeek).toBe(false);
        });

        test('absent (basketball\'s form, an older page) means on', async () => {
            await save({});
            expect((await stored()).captainChampWeek).toBe(true);
        });
    });
});
