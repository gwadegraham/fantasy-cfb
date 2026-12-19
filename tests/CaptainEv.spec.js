// Football Captain by expected value (modules/captain-ev.js): the picker's
// per-team numbers, the best bet, and — from 2027 — the default Captain as the
// best bet, frozen at the lock reminder or the lock so a rescore never re-picks.
//
// The roster below is built so the two rules disagree: team 2 (USC) has the
// better average so far (the old default), team 1 (Oregon) the better chance
// of winning this week (the new one). Same points for a win either way, so
// the only thing that separates them is the win probability.

jest.mock('web-push', () => ({
    setVapidDetails: jest.fn(),
    sendNotification: jest.fn(() => Promise.resolve({ statusCode: 201 }))
}));
jest.mock('../modules/scoring', () => {
    const actual = jest.requireActual('../modules/scoring');
    return Object.assign({}, actual, { getScoringConfig: jest.fn() });
});
process.env.VAPID_PUBLIC_KEY = 'test-public-key';
process.env.VAPID_PRIVATE_KEY = 'test-private-key';

const express = require('express');
const request = require('supertest');
const webpush = require('web-push');
const { useMongo } = require('./helpers/mongo');
const Account = require('../models/account');
const Franchise = require('../models/franchise');
const League = require('../models/league');
const SportSeason = require('../models/sportSeason');
const ScoringConfig = require('../models/scoringConfig');
const Game = require('../models/game');
const Team = require('../models/team');
const scoring = require('../modules/scoring');
const seasons = require('../modules/active-season');
const ev = require('../modules/captain-ev');
const { resolveCaptain } = require('../modules/captain');

useMongo();

const LEAGUE = 'graham-league';
const OREGON = 1, USC = 2, OPP_A = 90, OPP_B = 91;
const H = 3600 * 1000;

function fullTeam(id, school, season) {
    return {
        id, school, mascot: 'M', abbreviation: school.slice(0, 3).toUpperCase(), conference: 'Big Ten', classification: 'fbs',
        color: '#000', logos: ['http://x/logo.png'],
        location: { venue_id: id, name: 'Stadium', city: 'City', state: 'ST', zip: '00000', latitude: 1, longitude: 1, capacity: 100, grass: true, dome: false },
        seasons: [{ season, conference: 'Big Ten', spRating: 10 }]
    };
}

// USC first on the roster, so "first team" and "best average" both say USC.
const roster = (season) => [fullTeam(USC, 'USC', season), fullTeam(OREGON, 'Oregon', season)];
// USC averaged 20 a week so far, Oregon 5: the old default is USC.
const hotHandUsc = [{ week: 1, score: 25, seasonType: 'regular', scoreByTeam: [{ teamId: USC, score: 20 }, { teamId: OREGON, score: 5 }] }];

async function setup({ season, kickoff, captain = true, extra = {} }) {
    await League.create({ code: LEAGUE, name: 'Graham', sport: 'football' });
    await SportSeason.create({ sport: 'football', season, status: 'in-season' });
    await seasons.prime();
    await ScoringConfig.create({ league: LEAGUE, model: 'graham', engagementBySeason: { [String(season)]: { captainEnabled: captain } } });
    scoring.getScoringConfig.mockResolvedValue({ engagementBySeason: { [String(season)]: { captainEnabled: captain } } });
    await Team.create(roster(season));
    // Week 2: Oregon is an 80% favourite, USC a 30% underdog. Same kind of
    // game otherwise (home, non-conference, unranked opponent).
    const g = (id, home, away, awayTeam, wp) => ({
        id, season, week: 2, seasonType: 'regular', startDate: kickoff, startTimeTbd: false, neutralSite: false,
        conferenceGame: false, completed: false, homeId: home, homeTeam: home === OREGON ? 'Oregon' : 'USC',
        homeConference: 'Big Ten', awayId: away, awayTeam, awayConference: 'MAC', pregameWinProb: wp
    });
    await Game.create([g(201, OREGON, OPP_A, 'Opp A', 0.8), g(202, USC, OPP_B, 'Opp B', 0.3)]);
    const a = await Account.create({
        firstName: 'Ann', lastName: 'M', email: 'ann@example.invalid',
        pushSubscriptions: [{ endpoint: 'https://web.push.apple.com/ann', keys: { p256dh: 'k', auth: 'a' }, createdAt: new Date() }]
    });
    await Franchise.create({ accountId: a._id, league: LEAGUE,
        seasons: [Object.assign({ season, teams: roster(season), weeklyScore: hotHandUsc, cumulativeScore: 25 }, extra)] });
    return a;
}
const captainsOf = async (accountId, season) =>
    ((await Franchise.findOne({ accountId, league: LEAGUE }).lean()).seasons.find(s => s.season === season).captains) || [];

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    webpush.sendNotification.mockClear();
});
afterEach(() => { seasons._reset(); jest.restoreAllMocks(); });

describe('the arithmetic', () => {
    test('expected bonus = win chance × points if won × (multiplier − 1), summed over the week', () => {
        const slots = [
            { teamId: 1, games: [{ gameId: 10, winProb: 0.8, pointsIfWin: 3 }] },
            { teamId: 2, games: [{ gameId: 11, winProb: 0.5, pointsIfWin: 3 }, { gameId: 12, winProb: 0.5, pointsIfWin: 2 }] }
        ];
        const opts = ev.weekOptions(slots, [2, 1, 3], 2);
        expect(opts.map(o => [o.teamId, Number(o.expected.toFixed(2))])).toEqual([[2, 2.5], [1, 2.4], [3, 0]]);
        expect(opts[0].games).toEqual([{ gameId: 11, winProb: 0.5, winValue: 3 }, { gameId: 12, winProb: 0.5, winValue: 2 }]);
        // A 3× Captain adds twice the points.
        expect(ev.weekOptions(slots, [1], 3)[0].expected).toBeCloseTo(4.8);
        expect(ev.bestOption(opts)).toBe(2);
    });

    test('a tie goes to the earlier roster slot; a week nobody plays still names one', () => {
        expect(ev.bestOption([{ teamId: 5, expected: 1 }, { teamId: 4, expected: 1 }])).toBe(5);
        expect(ev.bestOption(ev.weekOptions([], [7, 8], 2))).toBe(7);
        expect(ev.bestOption([])).toBeNull();
    });

    test('a frozen default is scored like a pick; a manual entry wins over it', () => {
        expect(resolveCaptain([{ week: 2, teamId: OREGON, auto: true }], 2, roster(2027), hotHandUsc)).toBe(OREGON);
        expect(ev.pickParts([{ week: 2, teamId: OREGON, auto: true }], 2)).toEqual({ picked: null, frozenAuto: OREGON });
        expect(ev.pickParts([{ week: 2, teamId: OREGON, auto: true }, { week: 2, teamId: USC }], 2)).toEqual({ picked: USC, frozenAuto: null });
        expect(ev.evDefault(2026)).toBe(false);
        expect(ev.evDefault(2027)).toBe(true);
    });
});

describe('GET /users/me/captain', () => {
    const FUTURE = '2099-09-12T19:00:00.000Z';
    async function app(accountId) {
        const a = express();
        a.use(express.json());
        a.use((req, res, next) => {
            req.oidc = { isAuthenticated: () => true, user: { user_metadata: { metadata: { userId: String(accountId) } } } };
            next();
        });
        a.use('/users', require('../routes/users'));
        return a;
    }

    test('each team carries its win chance, win value and expected bonus; the best bet is named', async () => {
        const ann = await setup({ season: 2027, kickoff: FUTURE });
        const res = await request(await app(ann._id)).get('/users/me/captain?season=2027');
        expect(res.status).toBe(200);
        const by = Object.fromEntries(res.body.slate.map(s => [s.teamId, s]));
        expect(by[OREGON].games[0].winProb).toBe(0.8);
        expect(by[USC].games[0].winProb).toBe(0.3);
        expect(by[OREGON].games[0].winValue).toBeGreaterThan(0);
        expect(by[OREGON].expected).toBeCloseTo(0.8 * by[OREGON].games[0].winValue, 1);
        expect(res.body.bestTeamId).toBe(OREGON);
        // 2027: the default is the best bet, not the hot hand.
        expect(res.body).toMatchObject({ teamId: null, autoTeamId: OREGON });
    });

    test('before 2027 the default is still the best average so far', async () => {
        const ann = await setup({ season: 2026, kickoff: FUTURE });
        const res = await request(await app(ann._id)).get('/users/me/captain?season=2026');
        expect(res.body.bestTeamId).toBe(OREGON);
        expect(res.body.autoTeamId).toBe(USC);
    });

    test('a frozen default reads as a default, never as the manager\'s pick', async () => {
        const ann = await setup({ season: 2027, kickoff: FUTURE, extra: { captains: [{ week: 2, teamId: USC, auto: true }] } });
        const res = await request(await app(ann._id)).get('/users/me/captain?season=2027');
        expect(res.body).toMatchObject({ teamId: null, autoTeamId: USC });
    });
});

describe('picking over a default', () => {
    const FUTURE = '2099-09-12T19:00:00.000Z';
    const AuditLog = require('../models/auditLog');
    async function app(accountId) {
        const a = express();
        a.use(express.json());
        a.use((req, res, next) => {
            req.oidc = { isAuthenticated: () => true, user: { user_metadata: { metadata: { userId: String(accountId) } } } };
            next();
        });
        a.use('/users', require('../routes/users'));
        return a;
    }
    const frozen = { captains: [{ week: 2, teamId: OREGON, auto: true }] };

    test('a pick replaces the frozen default; the audit row does not call the default a pick', async () => {
        const ann = await setup({ season: 2027, kickoff: FUTURE, extra: frozen });
        const res = await request(await app(ann._id)).patch('/users/me/captain').send({ season: 2027, week: 2, teamId: USC });
        expect(res.status).toBe(200);
        expect((await captainsOf(ann._id, 2027)).map(c => [c.teamId, !!c.auto])).toEqual([[USC, false]]);
        const row = await AuditLog.findOne({ action: 'captain.set' }).lean();
        expect(row.meta.prevTeamId).toBeNull();
        expect(row.summary).not.toContain('was');
    });

    test('clearing a pick leaves the default in place, and the picker names it again', async () => {
        const ann = await setup({ season: 2027, kickoff: FUTURE, extra: frozen });
        const a = await app(ann._id);
        await request(a).patch('/users/me/captain').send({ season: 2027, week: 2, teamId: USC });
        // The default was replaced by the pick; clearing it leaves no entry,
        // and the sweep or reminder freezes the default again.
        await request(a).patch('/users/me/captain').send({ season: 2027, week: 2, teamId: null });
        expect(await captainsOf(ann._id, 2027)).toEqual([]);

        // A default frozen with no pick ever made: clearing (a stale tap) keeps it.
        await Franchise.updateOne({ accountId: ann._id }, { $set: { 'seasons.0.captains': frozen.captains } });
        await request(a).patch('/users/me/captain').send({ season: 2027, week: 2, teamId: null });
        expect((await captainsOf(ann._id, 2027)).map(c => [c.teamId, c.auto])).toEqual([[OREGON, true]]);

        // While a pick is set, the state still names the default.
        await request(a).patch('/users/me/captain').send({ season: 2027, week: 2, teamId: USC });
        const got = await request(a).get('/users/me/captain?season=2027');
        expect(got.body).toMatchObject({ teamId: USC, autoTeamId: OREGON });
    });
});

describe('title week', () => {
    const FUTURE = '2099-12-05T19:00:00.000Z';
    test('a conference title game is worth its win, not 0', async () => {
        const ann = await setup({ season: 2027, kickoff: FUTURE });
        // USC's week-2 game becomes the Big Ten title game; Oregon's stays a
        // regular game at 80%. USC is the 90% favourite in the title game.
        await Game.updateOne({ id: 202 }, { $set: { notes: 'Big Ten Championship', neutralSite: true, conferenceGame: true,
            awayConference: 'Big Ten', pregameWinProb: 0.9 } });
        const slots = await ev.captainOptions({ league: LEAGUE, season: 2027, teamIds: [USC, OREGON], week: 2 });
        const usc = slots.options.find(o => o.teamId === USC);
        expect(usc.games).toHaveLength(1);
        expect(usc.games[0].winProb).toBeCloseTo(0.9);
        expect(usc.expected).toBeGreaterThan(0);
        expect(slots.best).toBe(USC);
        expect(ann).toBeTruthy();
    });
});

describe('freezing the default', () => {
    const KICK = '2027-09-11T16:00:00.000Z';
    const LOCK = Date.parse(KICK);

    test('once the week locks, the best bet is frozen as an auto entry, once', async () => {
        const ann = await setup({ season: 2027, kickoff: KICK });
        expect(await ev.freezeLockedWeeks(LOCK - H)).toBe(0);           // not locked yet
        expect(await ev.freezeLockedWeeks(LOCK + H)).toBe(1);
        expect(await ev.freezeLockedWeeks(LOCK + 2 * H)).toBe(0);       // already frozen
        expect((await captainsOf(ann._id, 2027)).map(c => [c.week, c.teamId, c.auto])).toEqual([[2, OREGON, true]]);
    });

    test('a finished game still counts: a late sweep picks from the whole week', async () => {
        const ann = await setup({ season: 2027, kickoff: KICK });
        await Game.updateMany({}, { $set: { completed: true, homePoints: 0, awayPoints: 30 } });
        expect(await ev.freezeLockedWeeks(LOCK + 10 * H)).toBe(1);
        expect((await captainsOf(ann._id, 2027))[0].teamId).toBe(OREGON);
    });

    test('a manual pick is never replaced', async () => {
        const ann = await setup({ season: 2027, kickoff: KICK, extra: { captains: [{ week: 2, teamId: USC }] } });
        expect(await ev.freezeLockedWeeks(LOCK + H)).toBe(0);
        expect((await captainsOf(ann._id, 2027)).map(c => [c.teamId, !!c.auto])).toEqual([[USC, false]]);
    });

    test('nothing before 2027', async () => {
        const kick26 = '2026-09-12T16:00:00.000Z';
        const ann = await setup({ season: 2026, kickoff: kick26 });
        expect(await ev.freezeLockedWeeks(Date.parse(kick26) + H)).toBe(0);
        expect(await captainsOf(ann._id, 2026)).toEqual([]);
    });

    test('Captain off: nothing frozen', async () => {
        const ann = await setup({ season: 2027, kickoff: KICK, captain: false });
        expect(await ev.freezeLockedWeeks(LOCK + H)).toBe(0);
        expect(await captainsOf(ann._id, 2027)).toEqual([]);
    });

    test('a week that locked more than the window ago is left alone', async () => {
        const ann = await setup({ season: 2027, kickoff: KICK });
        expect(await ev.freezeLockedWeeks(LOCK + ev.FREEZE_WINDOW_MS + H)).toBe(0);
        expect(await captainsOf(ann._id, 2027)).toEqual([]);
    });
});

describe('the lock reminder', () => {
    const KICK = '2027-09-11T16:00:00.000Z';
    const push = require('../modules/push-notify');
    const body = () => webpush.sendNotification.mock.calls.map(c => JSON.parse(c[1]).body).join(' | ');

    test('2027: names the best bet and freezes it', async () => {
        const ann = await setup({ season: 2027, kickoff: KICK });
        await push.notifyCaptainLocks(Date.parse(KICK) - 2 * H);
        expect(body()).toContain('Oregon');
        expect((await captainsOf(ann._id, 2027)).map(c => [c.week, c.teamId, c.auto])).toEqual([[2, OREGON, true]]);
    });

    test('2026: names the best average so far and freezes nothing', async () => {
        const kick26 = '2026-09-12T16:00:00.000Z';
        const ann = await setup({ season: 2026, kickoff: kick26 });
        await push.notifyCaptainLocks(Date.parse(kick26) - 2 * H);
        expect(body()).toContain('USC');
        expect(await captainsOf(ann._id, 2026)).toEqual([]);
    });
});
