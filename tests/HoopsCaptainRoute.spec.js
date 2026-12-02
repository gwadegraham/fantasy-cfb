// GET/PATCH /users/me/captain on a basketball league.
//
// The manager here plays BOTH sports — one account, a football franchise and
// a basketball franchise — because that is the case an unscoped read gets
// wrong: Franchise.findOne({ accountId }) hands back whichever Mongo finds
// first. The league comes from the viewer's selection (the cc_league cookie),
// as GET /users/:id reads it.
//
// The football franchise rosters team 1 too, and a football game exists for
// team 1 in week 1 of "2027": 130 basketball ids are also football ids, so a
// lock read from `games` would be real and wrong rather than empty.

jest.mock('web-push', () => ({ setVapidDetails: jest.fn(), sendNotification: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { useMongo } = require('./helpers/mongo');
const Account = require('../models/account');
const Franchise = require('../models/franchise');
const League = require('../models/league');
const SportSeason = require('../models/sportSeason');
const HoopsGame = require('../models/hoopsGame');
const HoopsTeam = require('../models/hoopsTeam');
const HoopsApRank = require('../models/hoopsApRank');
const hoopsAp = require('../modules/hoops-ap');
const Game = require('../models/game');
const AuditLog = require('../models/auditLog');
const seasons = require('../modules/active-season');
const usersRouter = require('../routes/users');

useMongo();

const HOOPS = 'hoops-league';
const FOOTBALL = 'graham-league';
const SEASON = 2027;

// Week 1 is far in the future, so it never locks under the test's clock.
// Team 1's Tuesday game is TBD; team 2's Thursday game is firm.
const TUE_TBD = '2099-11-03T05:00:00.000Z';
const THU_FIRM = '2099-11-06T00:30:00.000Z';
// Week 2 is in the past: locked.
const PAST = '2020-01-07T00:00:00.000Z';

let gid = 500;
const hg = (week, homeId, startDate, o = {}) => Object.assign({
    id: ++gid, season: SEASON, week, seasonType: 'regular', status: 'scheduled',
    startDate, startTimeTbd: false, homeTeamId: homeId, awayTeamId: 90, homeTeam: `Team ${homeId}`, awayTeam: 'Opp'
}, o);

function footballTeam(id, school) {
    return { id, school, mascot: 'M', abbreviation: 'GRD', conference: 'SEC', color: '#000', logos: ['x.png'],
        location: { venue_id: id, name: 'S', city: 'C', state: 'ST', zip: '0', latitude: 1, longitude: 1, capacity: 1, grass: true, dome: false } };
}

let account, app;
const cookie = (league) => `cc_league=${league}`;

beforeEach(async () => {
    await League.create([
        { code: HOOPS, name: 'Hardwood Heroes', sport: 'basketball' },
        { code: FOOTBALL, name: 'Graham League', sport: 'football' }
    ]);
    await SportSeason.create([
        { sport: 'football', season: 2026, status: 'in-season' },
        { sport: 'basketball', season: SEASON, status: 'in-season' }
    ]);
    await seasons.prime();

    account = await Account.create({ firstName: 'Ann', lastName: 'Two', email: 'ann@example.invalid' });
    await Franchise.create([
        { accountId: account._id, league: HOOPS, seasons: [{ season: SEASON, teamRefs: [{ id: 1, sport: 'basketball' }, { id: 2, sport: 'basketball' }] }] },
        { accountId: account._id, league: FOOTBALL, seasons: [{ season: SEASON, teams: [] }, { season: 2026, teams: [footballTeam(7, 'Gridiron')] }] }
    ]);
    await HoopsTeam.create([
        { id: 1, season: SEASON, school: 'Hoops One' },
        { id: 2, season: SEASON, school: 'Hoops Two' },
        { id: 90, season: SEASON, school: 'Opponent', abbreviation: 'OPP', preseason: { rank: 3 } }
    ]);
    // The picker shows the AP rank, never the T-Rank (3, above) that grades
    // quadrants. The week reads the poll in force at its FIRST tip: the
    // second poll (dated between the week's first game and its Thursday
    // one) must not be used, or the picker would show #1, not #10.
    hoopsAp.clearCache();
    await HoopsApRank.create([
        { season: SEASON, seasonType: 'regular', week: 1, pollDate: new Date('2099-10-19T00:00:00Z'), teamId: 90, rank: 10 },
        { season: SEASON, seasonType: 'regular', week: 2, pollDate: new Date('2099-11-05T00:00:00Z'), teamId: 90, rank: 1 }
    ]);
    await HoopsGame.create([
        hg(1, 1, TUE_TBD, { startTimeTbd: true }),
        hg(1, 2, THU_FIRM),
        hg(2, 1, PAST),
        // A conference tournament game in week 1 — not a mode game, so it
        // neither sets the lock nor appears on the slate.
        hg(1, 2, '2099-11-02T05:00:00.000Z', { conferenceGame: true, gameNotes: 'Big East Tournament - 1st Round' })
    ]);
    // The football franchise's own 2026 week 3, far in the future.
    await Game.create({ id: 2, season: 2026, week: 3, seasonType: 'regular', startDate: '2099-09-19T19:30:00Z',
        startTimeTbd: false, neutralSite: false, conferenceGame: false,
        homeId: 7, homeTeam: 'Gridiron', awayId: 8, awayTeam: 'Other', completed: false });
    await Game.create({ id: 1, season: SEASON, week: 1, seasonType: 'regular', startDate: '2020-01-01T00:00:00Z',
        startTimeTbd: false, neutralSite: false, conferenceGame: false,
        homeId: 1, homeTeam: 'Football One', awayId: 3, awayTeam: 'Football Three', completed: true });

    app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.oidc = { isAuthenticated: () => true, user: { user_metadata: { roles: [], metadata: { league: 'gg', userId: String(account._id) } } } };
        next();
    });
    app.use('/users', usersRouter);
    jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { seasons._reset(); jest.restoreAllMocks(); });

describe('GET /users/me/captain on a basketball league', () => {
    test("the week's lock is the first tip-off, a TBD one included", async () => {
        const res = await request(app).get('/users/me/captain').set('Cookie', cookie(HOOPS));
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ sport: 'basketball', season: SEASON, week: 1, locked: false, teamId: null });
        // Football's rule would skip the TBD Tuesday for the firm Thursday.
        expect(res.body.lockAt).toBe(TUE_TBD);
        expect(res.body.lockTeamIds).toEqual([1]);
        const one = res.body.slate.find(s => s.teamId === 1);
        expect(one.games).toHaveLength(1);
        expect(one.games[0]).toMatchObject({ opp: 'OPP', ha: 'vs', kickoff: null, day: TUE_TBD, oppRank: 10 });
        // The conference tournament game is not on team 2's slate.
        expect(res.body.slate.find(s => s.teamId === 2).games).toHaveLength(1);
    });

    test('each game carries its quadrant (venue-adjusted) and what a win pays as Captain', async () => {
        require('../modules/hoops-team-page').clearRankCache();
        // Ranked 60 on the list quadrants are graded on: Q2 at home, Q1 on the road.
        await HoopsTeam.create({ id: 91, season: SEASON, school: 'Road Opp', abbreviation: 'ROD', preseason: { rank: 60 } });
        await HoopsGame.create(hg(1, 91, '2099-11-07T00:30:00.000Z', { awayTeamId: 1, homeTeam: 'Road Opp', awayTeam: 'Team 1' }));
        await HoopsGame.create(hg(1, 2, '2099-11-08T00:30:00.000Z', { awayTeamId: 91, awayTeam: 'Road Opp' }));
        const res = await request(app).get('/users/me/captain').set('Cookie', cookie(HOOPS));
        const games = (id) => res.body.slate.find(s => s.teamId === id).games;
        // #3 at home is Q1 — graded on the preseason rank, not the AP #10 shown.
        expect(games(1)[0]).toMatchObject({ opp: 'OPP', quadrant: 1, quadrantRank: 3, winValue: 10 });
        expect(games(1)[1]).toMatchObject({ opp: 'ROD', ha: '@', quadrant: 1, quadrantRank: 60, winValue: 10 });
        // The same opponent at home: Q2, paying 3 x the Captain's 2.
        expect(games(2).find(g => g.opp === 'ROD')).toMatchObject({ ha: 'vs', quadrant: 2, winValue: 6 });
        // A final game has nothing left to win: no value toward the total.
        await HoopsGame.updateOne({ homeTeamId: 2, awayTeamId: 91 }, { $set: { status: 'final', homePoints: 70, awayPoints: 60 } });
        const done = await request(app).get('/users/me/captain').set('Cookie', cookie(HOOPS));
        expect(done.body.slate.find(s => s.teamId === 2).games.find(g => g.opp === 'ROD')).toMatchObject({ quadrant: 2, winValue: null });
        // On a neutral floor the same #60 is a Q2 and reads 'N', not '@'.
        await HoopsGame.updateMany({ homeTeamId: 91 }, { $set: { neutralSite: true } });
        const again = await request(app).get('/users/me/captain').set('Cookie', cookie(HOOPS));
        expect(again.body.slate.find(s => s.teamId === 1).games[1]).toMatchObject({ opp: 'ROD', ha: 'N', quadrant: 2, winValue: 6 });
    });

    test('with the Q4 loss penalty on, each game says what a loss costs, never doubled', async () => {
        require('../modules/hoops-team-page').clearRankCache();
        // Ranked 300: a Q4 at home.
        await HoopsTeam.create({ id: 92, season: SEASON, school: 'Low Opp', abbreviation: 'LOW', preseason: { rank: 300 } });
        await HoopsGame.create(hg(1, 2, '2099-11-08T00:30:00.000Z', { awayTeamId: 92, awayTeam: 'Low Opp' }));
        const ScoringConfig = require('../models/scoringConfig');
        // Penalty off (the default): no loss line at all.
        const off = await request(app).get('/users/me/captain').set('Cookie', cookie(HOOPS));
        expect(off.body.slate.find(s => s.teamId === 2).games.find(g => g.opp === 'LOW')).toMatchObject({ quadrant: 4, lossValue: null });
        await ScoringConfig.create({ league: HOOPS, model: 'hoops', enabled: ['badLoss'] });
        const on = await request(app).get('/users/me/captain').set('Cookie', cookie(HOOPS));
        // −2, not the Captain's −4 (#643); a Q1 game risks nothing.
        expect(on.body.slate.find(s => s.teamId === 2).games.find(g => g.opp === 'LOW')).toMatchObject({ quadrant: 4, winValue: 0, lossValue: -2 });
        expect(on.body.slate.find(s => s.teamId === 1).games[0]).toMatchObject({ quadrant: 1, lossValue: 0 });
    });

    test('a failed quadrant or config read costs the chips, never the picker', async () => {
        const teamPage = require('../modules/hoops-team-page');
        jest.spyOn(teamPage, 'quadrantsForGames').mockRejectedValue(new Error('ranks down'));
        jest.spyOn(teamPage, 'quadrantValues').mockRejectedValue(new Error('config down'));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const res = await request(app).get('/users/me/captain').set('Cookie', cookie(HOOPS));
        expect(res.status).toBe(200);
        const g = res.body.slate.find(s => s.teamId === 1).games[0];
        expect(g).toMatchObject({ opp: 'OPP', oppRank: 10, quadrant: null, winValue: null });
    });

    test('a football selection still gets the football picker', async () => {
        const res = await request(app).get('/users/me/captain?season=2026').set('Cookie', cookie(FOOTBALL));
        expect(res.status).toBe(200);
        expect(res.body.sport).toBeUndefined();
        // The FOOTBALL franchise's week — the basketball one has no 2026.
        expect(res.body.week).toBe(3);
        expect(res.body.slate.map(s => s.teamId)).toEqual([7]);
    });

    test('a football pick lands on the football franchise', async () => {
        const res = await request(app).patch('/users/me/captain').set('Cookie', cookie(FOOTBALL))
            .send({ season: 2026, week: 3, teamId: 7 });
        expect(res.status).toBe(200);
        const football = await Franchise.findOne({ accountId: account._id, league: FOOTBALL }).lean();
        expect(football.seasons.find(s => s.season === 2026).captains.map(c => c.teamId)).toEqual([7]);
        const hoops = await Franchise.findOne({ accountId: account._id, league: HOOPS }).lean();
        expect(hoops.seasons[0].captains).toBeUndefined();
    });
});

describe('PATCH /users/me/captain on a basketball league', () => {
    const patch = (body) => request(app).patch('/users/me/captain').set('Cookie', cookie(HOOPS)).send(body);

    test('saves the pick on the BASKETBALL franchise', async () => {
        const res = await patch({ week: 1, teamId: 2 });
        expect(res.status).toBe(200);
        const hoops = await Franchise.findOne({ accountId: account._id, league: HOOPS }).lean();
        expect(hoops.seasons[0].captains).toEqual([{ week: 1, teamId: 2, _id: expect.anything() }]);
        const football = await Franchise.findOne({ accountId: account._id, league: FOOTBALL }).lean();
        expect(football.seasons[0].captains).toBeUndefined();
        const row = await AuditLog.findOne({ action: 'captain.set' }).lean();
        expect(row.summary).toContain('Hoops Two');

        const after = await request(app).get('/users/me/captain').set('Cookie', cookie(HOOPS));
        expect(after.body.teamId).toBe(2);
    });

    test('refuses once the first tip-off has passed, and records the attempt', async () => {
        const res = await patch({ week: 2, teamId: 1 });
        expect(res.status).toBe(409);
        expect(await AuditLog.countDocuments({ action: 'captain.locked' })).toBe(1);
    });

    test('a team that is not on the basketball roster is refused', async () => {
        expect((await patch({ week: 1, teamId: 90 })).status).toBe(400);
    });

    test('a week outside the regular season is refused', async () => {
        const res = await patch({ week: 9, teamId: 1 });
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/weeks 1–2/);
    });

    test('a frozen default shows as a default, and a pick before the lock replaces it', async () => {
        await Franchise.updateOne({ accountId: account._id, league: HOOPS },
            { $set: { 'seasons.0.captains': [{ week: 1, teamId: 1, auto: true }] } });
        const shown = await request(app).get('/users/me/captain').set('Cookie', cookie(HOOPS));
        expect(shown.body).toMatchObject({ week: 1, teamId: null, autoTeamId: 1 });

        expect((await patch({ week: 1, teamId: 2 })).status).toBe(200);
        const hoops = await Franchise.findOne({ accountId: account._id, league: HOOPS }).lean();
        expect(hoops.seasons[0].captains.map(c => [c.week, c.teamId, !!c.auto])).toEqual([[1, 2, false]]);
        // The audit names no previous pick: a default was not their choice.
        const row = await AuditLog.findOne({ action: 'captain.set' }).lean();
        expect(row.summary).not.toContain('(was');
    });

    test('a default frozen for another week between load and save survives the pick', async () => {
        // The lock sweep freezes week 2's default while this request is
        // between reading the franchise and writing week 1's pick.
        const repo = require('../modules/franchise-repo');
        const { freezeAutoCaptain } = require('../modules/hoops-captain');
        const real = repo.loadForWrite;
        jest.spyOn(repo, 'loadForWrite').mockImplementation(async (...a) => {
            const ctx = await real(...a);
            await freezeAutoCaptain({ accountId: account._id, league: HOOPS, season: SEASON, week: 2, teamId: 1 });
            return ctx;
        });
        expect((await patch({ week: 1, teamId: 2 })).status).toBe(200);
        const hoops = await Franchise.findOne({ accountId: account._id, league: HOOPS }).lean();
        expect(hoops.seasons[0].captains.map(c => [c.week, c.teamId, !!c.auto]).sort()).toEqual([[1, 2, false], [2, 1, true]]);
    });

    test('clearing a pick', async () => {
        await patch({ week: 1, teamId: 2 });
        expect((await patch({ week: 1, teamId: null })).status).toBe(200);
        const hoops = await Franchise.findOne({ accountId: account._id, league: HOOPS }).lean();
        expect(hoops.seasons[0].captains).toEqual([]);
    });
});

describe('the week being played, once the picker has moved on', () => {
    const { captainState } = require('../modules/hoops-captain');

    test('reports what is riding on it, pick or default', async () => {
        // Weeks run back to back, so the picker offers the next week as soon
        // as this one locks — and says what this one is carrying.
        await HoopsGame.deleteMany({});
        await HoopsGame.create([
            hg(1, 1, '2026-11-03T05:00:00.000Z', { startTimeTbd: true }),
            hg(1, 2, '2026-11-06T00:30:00.000Z'),
            hg(2, 1, '2026-11-10T00:30:00.000Z')
        ]);
        const now = Date.parse('2026-11-04T12:00:00Z');
        const out = await captainState({ userId: account._id, league: HOOPS, season: SEASON, nowMs: now });
        expect(out.body).toMatchObject({ week: 2, locked: false });
        expect(out.body.current).toEqual({ week: 1, teamId: null, autoTeamId: 1 });

        // A week whose default has played but which was then changed to a
        // team still to play is locked the same way once that team plays.
        await Franchise.updateOne({ accountId: account._id, league: HOOPS },
            { $set: { 'seasons.0.captains': [{ week: 1, teamId: 2 }] } });
        const later = Date.parse('2026-11-06T01:00:00Z');
        const picked = await captainState({ userId: account._id, league: HOOPS, season: SEASON, nowMs: later });
        expect(picked.body.week).toBe(2);
        expect(picked.body.current).toEqual({ week: 1, teamId: 2, autoTeamId: null });
    });

    test("a picked Captain that has not played keeps its week open, with the next week offered too", async () => {
        await HoopsGame.deleteMany({});
        await HoopsGame.create([
            hg(1, 1, '2026-11-03T05:00:00.000Z', { startTimeTbd: true }),
            hg(1, 2, '2026-11-06T00:30:00.000Z'),
            hg(2, 1, '2026-11-10T00:30:00.000Z'),
            // Week 3 is open as well, but only the next week to start is offered.
            hg(3, 1, '2026-11-17T00:30:00.000Z')
        ]);
        await Franchise.updateOne({ accountId: account._id, league: HOOPS },
            { $set: { 'seasons.0.captains': [{ week: 1, teamId: 2 }] } });
        const now = Date.parse('2026-11-04T12:00:00Z');
        const notOffered = await captainState({ userId: account._id, league: HOOPS, season: SEASON, week: 3, nowMs: now });
        expect(notOffered.body.week).toBe(1);
        const out = await captainState({ userId: account._id, league: HOOPS, season: SEASON, nowMs: now });
        expect(out.body).toMatchObject({ week: 1, locked: false, started: true, teamId: 2, openWeeks: [1, 2], lockTeamIds: [2] });
        expect(out.body.lockAt).toBe('2026-11-06T00:30:00.000Z');
        expect(out.body.current).toBeUndefined();
        const next = await captainState({ userId: account._id, league: HOOPS, season: SEASON, week: 2, nowMs: now });
        expect(next.body).toMatchObject({ week: 2, locked: false, started: false, openWeeks: [1, 2] });
    });

    test('after the last week locks, that week is shown locked', async () => {
        await HoopsGame.deleteMany({});
        await HoopsGame.create([hg(1, 1, '2026-11-03T05:00:00.000Z', { startTimeTbd: true })]);
        const out = await captainState({ userId: account._id, league: HOOPS, season: SEASON, nowMs: Date.parse('2026-11-03T12:00:00Z') });
        expect(out.body).toMatchObject({ week: 1, locked: true });
        expect(out.body.current).toBeUndefined();
    });

    test('season over, or no roster: nothing to show', async () => {
        const over = await captainState({ userId: account._id, league: HOOPS, season: SEASON, nowMs: Date.parse('2100-01-01') });
        expect(over.body.week).toBeNull();
        const none = await captainState({ userId: account._id, league: HOOPS, season: 2030 });
        expect(none.body.week).toBeNull();
        const nobody = await captainState({ userId: '64f539d45cf0433f3b6a6a1e', league: HOOPS, season: SEASON });
        expect(nobody.status).toBe(404);
    });
});

describe('Captain Override (admin) is scoped to one league', () => {
    test('two franchises and no league named: refused, nothing written', async () => {
        const admin = express();
        admin.use(express.json());
        admin.use((req, res, next) => {
            req.oidc = { isAuthenticated: () => true, user: { user_metadata: { roles: ['Admin'], metadata: {} } } };
            next();
        });
        admin.use('/users', usersRouter);
        await League.create({ code: 'claunts-league', name: 'Claunts', sport: 'football' });
        const res = await request(admin).patch(`/users/${account._id}/captain`).set('Cookie', cookie('claunts-league'))
            .send({ season: 2026, week: 3, teamId: 7 });
        expect(res.status).toBe(400);
        expect(await Franchise.countDocuments({ 'seasons.captains.0': { $exists: true } })).toBe(0);
    });

    test('a dual-sport manager: the override lands on the football franchise', async () => {
        const admin = express();
        admin.use(express.json());
        admin.use((req, res, next) => {
            req.oidc = { isAuthenticated: () => true, user: { user_metadata: { roles: ['Admin'], metadata: { league: 'gg', userId: String(account._id) } } } };
            next();
        });
        admin.use('/users', usersRouter);
        const res = await request(admin).patch(`/users/${account._id}/captain`).set('Cookie', cookie(FOOTBALL))
            .send({ season: 2026, week: 3, teamId: 7 });
        expect(res.status).toBe(200);
        const football = await Franchise.findOne({ accountId: account._id, league: FOOTBALL }).lean();
        expect(football.seasons.find(s => s.season === 2026).captains.map(c => c.teamId)).toEqual([7]);
    });
});

// The per-team lock (Dec 2026): a Captain can change until the Captain's own
// team tips off, and only to a team that has not tipped off. The case that
// asked for it: team 1 (McNeese) plays Monday, the default (team 2, Florida)
// Tuesday, and team 3 (Vanderbilt) Wednesday. Under the first-tip lock the
// Monday game locked Florida in; now the manager can still take Vanderbilt.
describe('the per-team Captain lock', () => {
    const { captainState, captainWrite } = require('../modules/hoops-captain');
    const MON = '2026-11-03T00:30:00.000Z';
    const TUE = '2026-11-04T01:30:00.000Z';
    const WED = '2026-11-05T00:15:00.000Z';
    const at = (iso) => Date.parse(iso);
    const write = (teamId, nowMs, week = 1) => captainWrite({ userId: account._id, league: HOOPS, season: SEASON, week, teamId, nowMs });
    const captains = async () => (await Franchise.findOne({ accountId: account._id, league: HOOPS }).lean())
        .seasons[0].captains.map(c => [c.week, c.teamId, !!c.auto]);

    beforeEach(async () => {
        await HoopsGame.deleteMany({});
        await HoopsTeam.create({ id: 3, season: SEASON, school: 'Hoops Three' });
        await Franchise.updateOne({ accountId: account._id, league: HOOPS },
            { $push: { 'seasons.0.teamRefs': { id: 3, sport: 'basketball' } },
              $set: { 'seasons.0.captains': [{ week: 1, teamId: 2, auto: true }] } });
        await HoopsGame.create([hg(1, 1, MON), hg(1, 2, TUE), hg(1, 3, WED), hg(2, 1, '2026-11-10T00:30:00.000Z')]);
    });

    test('after the first tip, the default can be swapped for a team yet to play', async () => {
        const now = at('2026-11-03T12:00:00Z');   // Monday's game played; Tue and Wed to come
        const before = await captainState({ userId: account._id, league: HOOPS, season: SEASON, nowMs: now });
        expect(before.body).toMatchObject({ week: 1, locked: false, started: true, teamId: null, autoTeamId: 2, lockAt: TUE, lockTeamIds: [2] });
        expect(before.body.slate.map(s => [s.teamId, s.played])).toEqual([[1, true], [2, false], [3, false]]);

        const res = await write(3, now);
        expect(res.status).toBe(200);
        expect(await captains()).toEqual([[1, 3, false]]);
        // The lock now follows the new Captain.
        const after = await captainState({ userId: account._id, league: HOOPS, season: SEASON, nowMs: now });
        expect(after.body).toMatchObject({ teamId: 3, lockAt: WED, lockTeamIds: [3], locked: false });
        // The default is still reported beside a pick, for the rule notice.
        // (The frozen entry went with the pick, so it is the default as it
        // stands: the first team, with no history.)
        expect(after.body).toMatchObject({ autoTeamId: null, defaultTeamId: 1 });
    });

    test('never to a team that has already played', async () => {
        const res = await write(1, at('2026-11-03T12:00:00Z'));
        expect(res.status).toBe(409);
        expect(res.body.message).toMatch(/Hoops One has already tipped off/);
        expect(res.audit.action).toBe('captain.locked');
        expect(await captains()).toEqual([[1, 2, true]]);
    });

    test('once the Captain itself has tipped off, the week is locked', async () => {
        const now = at('2026-11-04T02:00:00Z');   // Tuesday's game under way; Wednesday's still to come
        expect((await write(3, now)).status).toBe(409);
        const state = await captainState({ userId: account._id, league: HOOPS, season: SEASON, nowMs: now });
        expect(state.body.week).toBe(2);
        expect(state.body.current).toEqual({ week: 1, teamId: null, autoTeamId: 2 });
    });

    test('a Captain can be cleared before the first tip, not after', async () => {
        await Franchise.updateOne({ accountId: account._id, league: HOOPS }, { $set: { 'seasons.0.captains': [{ week: 1, teamId: 3 }] } });
        const late = await write(null, at('2026-11-03T12:00:00Z'));
        expect(late.status).toBe(409);
        expect(late.body.message).toMatch(/changed but not cleared/);
        expect((await write(null, at('2026-11-02T12:00:00Z'))).status).toBe(200);
    });

    test('a team whose game is final cannot be taken, even if its stored date is later', async () => {
        await HoopsGame.updateOne({ homeTeamId: 3 }, { $set: { status: 'final', homePoints: 80, awayPoints: 60 } });
        const now = at('2026-11-03T12:00:00Z');
        expect((await write(3, now)).status).toBe(409);
        const st = await captainState({ userId: account._id, league: HOOPS, season: SEASON, nowMs: now });
        expect(st.body.slate.find(s => s.teamId === 3).played).toBe(true);
    });

    test('a Captain with no game this week locks at the first tip, and names that team', async () => {
        await HoopsTeam.create({ id: 4, season: SEASON, school: 'Hoops Four' });
        await Franchise.updateOne({ accountId: account._id, league: HOOPS },
            { $push: { 'seasons.0.teamRefs': { id: 4, sport: 'basketball' } }, $set: { 'seasons.0.captains': [{ week: 1, teamId: 4 }] } });
        const st = await captainState({ userId: account._id, league: HOOPS, season: SEASON, nowMs: at('2026-11-02T12:00:00Z') });
        expect(st.body).toMatchObject({ lockAt: MON, lockTeamIds: [1] });
        expect((await write(4, at('2026-11-03T12:00:00Z'))).status).toBe(409);
    });

    test('the commissioner override still ignores the lock', async () => {
        const res = await captainWrite({ userId: account._id, league: HOOPS, season: SEASON, week: 1, teamId: 1, via: 'admin', nowMs: at('2026-11-06T00:00:00Z') });
        expect(res.status).toBe(200);
    });
});
