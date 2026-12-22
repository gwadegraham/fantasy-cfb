// The iPhone widget: its key, its data endpoint, and the Scriptable script.

const fs = require('fs');
const express = require('express');
const request = require('supertest');
const { useMongo } = require('./helpers/mongo');
const Account = require('../models/account');
const Franchise = require('../models/franchise');
const League = require('../models/league');
const SportSeason = require('../models/sportSeason');
const Game = require('../models/game');
const HoopsGame = require('../models/hoopsGame');
const HoopsTeam = require('../models/hoopsTeam');
const ScoringConfig = require('../models/scoringConfig');
const standingsRouter = require('../routes/standings');
const seasons = require('../modules/active-season');
const draftToken = require('../modules/draft-token');
const inviteToken = require('../modules/invite-token');
const widgetToken = require('../modules/widget-token');
const { pickNext } = require('../modules/widget-data');
const phoneWidget = require('../modules/phone-widget');

const SECRET = 'test-secret';
const HOUR = 3600 * 1000;
const inHours = (h) => new Date(Date.now() + h * HOUR);

function appFor(accountId) {
    const app = express();
    app.use((req, res, next) => {
        if (accountId) req.oidc = { user: { user_metadata: { metadata: { userId: String(accountId) } } } };
        next();
    });
    phoneWidget.mount(app, {
        requiresAuth: () => (req, res, next) => (req.oidc ? next() : res.status(401).end()),
        secret: () => SECRET, site: () => 'https://example.test/'
    });
    return app;
}

describe('widget key', () => {
    it('round-trips an account id, and refuses tampering, expiry and other secrets', () => {
        const key = widgetToken.sign('abc', SECRET);
        expect(widgetToken.verify(key, SECRET)).toBe('abc');
        expect(widgetToken.verify(key + 'x', SECRET)).toBeNull();
        expect(widgetToken.verify(key, 'other')).toBeNull();
        expect(widgetToken.verify(widgetToken.sign('abc', SECRET, -1), SECRET)).toBeNull();
        expect(widgetToken.sign(null, SECRET)).toBeNull();
        expect(widgetToken.verify(key, '')).toBeNull();
    });

    it('cannot be used as a draft or invite token, nor they as it', () => {
        const key = widgetToken.sign('abc', SECRET);
        expect(draftToken.verify(key, SECRET)).toBeNull();
        expect(inviteToken.verify(key, SECRET)).toBeNull();
        expect(widgetToken.verify(draftToken.sign({ widget: 'abc' }, SECRET), SECRET)).toBeNull();
    });
});

describe('pickNext', () => {
    const now = Date.parse('2026-12-22T18:00:00Z');
    const g = (o) => ({ state: 'pre', homeId: 1, homeTeam: 'Mine', awayId: 9, awayTeam: 'Them', ...o });

    it('takes a live game over a sooner listing, else the soonest', () => {
        const a = g({ startDate: '2026-12-24T00:00:00Z', awayTeam: 'Later' });
        const b = g({ startDate: '2026-12-23T00:00:00Z', awayTeam: 'Sooner' });
        const live = g({ startDate: '2026-12-22T17:00:00Z', awayTeam: 'Now', state: 'live' });
        expect(pickNext([a, b], [1], now).opponent).toBe('Sooner');
        expect(pickNext([a, b, live], [1], now)).toMatchObject({ opponent: 'Now', live: true });
    });

    it('skips finals, other teams, and a listing whose time has passed', () => {
        expect(pickNext([
            g({ startDate: '2026-12-23T00:00:00Z', state: 'final' }),
            g({ startDate: '2026-12-23T00:00:00Z', homeId: 5 }),
            g({ startDate: '2026-12-22T02:00:00Z' })
        ], [1], now)).toBeNull();
    });

    it("keeps today's TBD game, and says at/vs from my team's side", () => {
        const tbd = g({ startDate: '2026-12-22T05:00:00Z', startTimeTbd: true, homeId: 9, homeTeam: 'Them', awayId: 1, awayTeam: 'Mine' });
        expect(pickNext([tbd], [1], now)).toMatchObject({ team: 'Mine', opponent: 'Them', at: true, startTimeTbd: true });
        expect(pickNext([{ ...tbd, neutralSite: true }], [1], now).at).toBe(false);
    });
});

describe('GET /widget/data', () => {
    useMongo();
    let me, rival;

    beforeEach(async () => {
        await League.create([
            { code: 'hoops-league', name: 'Hardwood Heroes', sport: 'basketball' },
            { code: 'graham-league', name: 'Graham League', sport: 'football' }
        ]);
        await SportSeason.create([
            { sport: 'football', season: 2026, status: 'in-season' },
            { sport: 'basketball', season: 2027, status: 'in-season' }
        ]);
        await seasons.prime();
        me = await Account.create({ firstName: 'Ann', lastName: 'Two', email: 'ann@example.invalid' });
        rival = await Account.create({ firstName: 'Bo', lastName: 'One', email: 'bo@example.invalid' });
        const fb = (id) => ({ id, school: 'S' + id, mascot: 'M', abbreviation: 'S', conference: 'C', color: '#000000', logos: ['x'] });
        await Franchise.create([
            // The old season scores higher: reading it would flip the rank.
            { accountId: me._id, league: 'graham-league', seasons: [
                { season: 2025, cumulativeScore: 999 }, { season: 2026, cumulativeScore: 50.25, teams: [fb(1)] }] },
            { accountId: rival._id, league: 'graham-league', seasons: [{ season: 2026, cumulativeScore: 80, teams: [fb(2)] }] },
            { accountId: me._id, league: 'hoops-league', seasons: [{ season: 2027, cumulativeScore: 0, teamRefs: [{ id: 1, sport: 'basketball' }] }] },
            { accountId: rival._id, league: 'hoops-league', seasons: [{ season: 2027, cumulativeScore: 0, teamRefs: [{ id: 2, sport: 'basketball' }] }] }
        ]);
    });
    afterEach(() => { seasons._reset(); jest.restoreAllMocks(); });

    const get = (key) => request(appFor()).get('/widget/data').set('Authorization', 'Bearer ' + key);

    it('refuses a missing or bad key', async () => {
        expect((await request(appFor()).get('/widget/data')).status).toBe(401);
        expect((await get('nope.nope')).status).toBe(401);
    });

    it('returns only my rank, points and next game, one row per league', async () => {
        const game = (o) => ({ season: 2026, week: 17, seasonType: 'postseason', startTimeTbd: false, neutralSite: true,
            conferenceGame: false, homeId: 1, homeTeam: 'Texas', awayId: 7, awayTeam: 'Iowa', ...o });
        await Game.create([
            game({ id: 1, startDate: inHours(-72).toISOString(), completed: true }),
            game({ id: 2, startDate: inHours(48).toISOString() })
        ]);
        const hoop = (o) => ({ season: 2027, seasonType: 'regular', homeTeamId: 8, homeTeam: 'Duke', awayTeamId: 1, awayTeam: 'Kansas', status: 'scheduled', ...o });
        await HoopsGame.create([
            hoop({ id: 1, startDate: inHours(5), status: 'postponed', homeTeam: 'Called Off' }),
            hoop({ id: 2, startDate: inHours(30) })
        ]);

        const res = await get(widgetToken.sign(me._id, SECRET));
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body.leagues).toEqual([
            // Nobody has scored: no rank, rather than "T-1st of 2".
            { league: 'Hardwood Heroes', sport: 'basketball', rank: null, tie: false, of: 2, points: 0,
                next: expect.objectContaining({ team: 'Kansas', opponent: 'Duke', at: true, live: false }) },
            { league: 'Graham League', sport: 'football', rank: 2, tie: false, of: 2, points: 50.3,
                next: expect.objectContaining({ team: 'Texas', opponent: 'Iowa', at: false }) }
        ]);
        expect(JSON.stringify(res.body)).not.toMatch(/example\.invalid|Bo|Ann/);
    });

    // The week has settled but no scoring pass has banked the bonus: Standings
    // already pays it. An undrafted joiner is not in the H2H table.
    it.each([
        ['graham-league', 2026, 'Graham League'], ['hoops-league', 2027, 'Hardwood Heroes']
    ])('agrees with the head-to-head Standings before the bonus is banked: %s', async (league, season, name) => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        await ScoringConfig.create({ league, model: league === 'hoops-league' ? 'hoops' : 'graham', engagementBySeason: { [season]: { h2hEnabled: true, h2hWinBonus: 3 } } });
        const late = await Account.create({ firstName: 'Cy', lastName: 'New', email: 'cy@example.invalid' });
        await Franchise.create({ accountId: late._id, league, seasons: [{ season }] });
        const weeks = (a, b) => [{ week: 1, score: a, season: 'regular' }, { week: 2, score: b, season: 'regular' }];
        const set = (who, weeklyScore) => Franchise.updateOne({ accountId: who._id, league, 'seasons.season': season },
            { $set: { 'seasons.$.weeklyScore': weeklyScore, 'seasons.$.cumulativeScore': weeklyScore[0].score + weeklyScore[1].score } });
        await set(me, weeks(10, 0));
        await set(rival, weeks(8, 3));
        if (league === 'hoops-league') {
            // Standings drops a rostered team that has no row of its own.
            await HoopsTeam.create([1, 2].map(id => ({ id, season, school: 'S' + id, mascot: 'M', abbreviation: 'S' + id, conference: 'C', color: '#000000', logos: ['x'] })));
            const hoop = (o) => ({ season, seasonType: 'regular', homeTeamId: 1, homeTeam: 'A', awayTeamId: 2, awayTeam: 'B', ...o });
            await HoopsGame.create([
                hoop({ id: 1, week: 1, startDate: inHours(-200), status: 'final', homePoints: 70, awayPoints: 60 }),
                hoop({ id: 2, week: 2, startDate: inHours(30), status: 'scheduled' })
            ]);
        } else {
            const game = (o) => ({ season, seasonType: 'regular', startTimeTbd: false, neutralSite: false, conferenceGame: false,
                homeId: 1, homeTeam: 'A', awayId: 2, awayTeam: 'B', ...o });
            await Game.create([
                game({ id: 1, week: 1, startDate: inHours(-200).toISOString(), completed: true, homePoints: 7, awayPoints: 3 }),
                game({ id: 2, week: 2, startDate: inHours(30).toISOString(), completed: false })
            ]);
        }

        const table = (await request(express().use('/standings', standingsRouter))
            .get(`/standings/h2h/${league}/${season}?standingsOnly=1`)).body.managers;
        const mine = table.find(m => m.userId === String(me._id));
        expect(mine).toMatchObject({ rank: 1, adjustedTotal: 13 });   // 10 + 3 beats 11
        const row = (await get(widgetToken.sign(me._id, SECRET))).body.leagues.find(l => l.league === name);
        expect(row).toMatchObject({ rank: mine.rank, tie: mine.tie, points: mine.adjustedTotal, of: table.length });
        expect(row.of).toBe(2);
    });

    it('answers 500, not a crash, when the read fails', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        expect((await get(widgetToken.sign('not-an-object-id', SECRET))).status).toBe(500);
    });

    it('/widget needs a login and hands out a script whose key works', async () => {
        expect((await request(appFor()).get('/widget')).status).toBe(401);
        const res = await request(appFor(me._id)).get('/widget');
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.text).toContain('const SITE = &quot;https://example.test&quot;');
        const key = /const KEY = &quot;(.+?)&quot;/.exec(res.text)[1];
        expect((await get(key)).body.leagues).toHaveLength(2);
    });
});

// Runs the real script against stand-ins for Scriptable's globals.
describe('the Scriptable script', () => {
    async function run({ status = 200, body = '{}', fail = false, files = {} }) {
        const lines = [];
        const sent = {};
        class Request {
            constructor(url) { sent.url = url; }
            async loadString() {
                if (fail) throw new Error('offline');
                sent.headers = this.headers;
                this.response = { statusCode: status };
                return body;
            }
        }
        class ListWidget {
            addText(t) { lines.push(t); return {}; }
            addSpacer() {}
            setPadding() {}
        }
        const env = {
            Request, ListWidget, Color: class {},
            Font: { boldSystemFont() {}, semiboldSystemFont() {}, systemFont() {} },
            FileManager: { local: () => ({ joinPath: (a, b) => b, documentsDirectory: () => '',
                fileExists: p => p in files, readString: p => files[p], writeString: (p, t) => { files[p] = t; } }) },
            config: { runsInWidget: true },
            Script: { setWidget: w => { sent.widget = w; }, complete() {} }
        };
        const AsyncFunction = (async () => {}).constructor;
        await new AsyncFunction(...Object.keys(env), phoneWidget.scriptFor('https://example.test/', 'k.k'))(...Object.values(env));
        return { lines, sent, files };
    }
    const row = (o) => ({ league: 'L', sport: 'football', rank: 2, tie: false, of: 6, points: 50.3, next: null, ...o });

    it('sends the key in a header and draws each league', async () => {
        const next = { team: 'Kansas', opponent: 'Duke', at: true, live: true, startDate: inHours(-1).toISOString() };
        const { lines, sent } = await run({ body: JSON.stringify({ leagues: [row({ next }), row({ sport: 'basketball', rank: null })] }) });
        expect(sent.url).toBe('https://example.test/widget/data');
        expect(sent.headers).toEqual({ Authorization: 'Bearer k.k' });
        expect(sent.widget.url).toBe('https://example.test/standings');
        expect(lines).toEqual(['🏈 L', '2nd of 6 · 50.3 pts', 'Kansas at Duke · Live now',
            '🏀 L', 'Not started · 50.3 pts', 'No games scheduled']);
    });

    it('reads a TBD game on its Eastern day', async () => {
        const next = { team: 'A', opponent: 'B', startTimeTbd: true, startDate: '2099-01-02T05:00:00Z' };
        const { lines } = await run({ body: JSON.stringify({ leagues: [row({ next, rank: 11, tie: true })] }) });
        expect(lines).toContain('A vs B · Jan 2 TBD');
        expect(lines).toContain('T-11th of 6 · 50.3 pts');
    });

    it('falls back to the last answer offline, and says when the key has expired', async () => {
        const { files } = await run({ body: JSON.stringify({ leagues: [row()] }) });
        expect((await run({ fail: true, files })).lines).toEqual(expect.arrayContaining(['2nd of 6 · 50.3 pts', 'Offline, showing last update']));
        expect((await run({ fail: true })).lines).toContain("Can't reach the site");
        expect((await run({ status: 401, files })).lines[1]).toMatch(/Key expired/);
    });
});
