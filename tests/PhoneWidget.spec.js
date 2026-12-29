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

    it('still gives the first script my rank, points and next game, one row per league', async () => {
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

    describe('now', () => {
        const nowFor = async () => (await get(widgetToken.sign(me._id, SECRET))).body.now;
        const football = (o) => ({ season: 2026, week: 5, seasonType: 'regular', startTimeTbd: false, neutralSite: false, conferenceGame: false,
            homeId: 7, homeTeam: 'Iowa', awayId: 1, awayTeam: 'Texas', completed: false, ...o });
        const hoop = (o) => ({ season: 2027, week: 5, seasonType: 'regular', homeTeamId: 1, homeTeam: 'Kansas', awayTeamId: 8, awayTeam: 'Duke', status: 'scheduled', ...o });
        const captainOn = (league, season) => ScoringConfig.create({ league, model: league === 'hoops-league' ? 'hoops' : 'graham',
            engagementBySeason: { [season]: { captainEnabled: true } } });
        const pick = (league, captains) => Franchise.updateOne({ accountId: me._id, league }, { $set: { 'seasons.$[s].captains': captains } },
            { arrayFilters: [{ 's.season': { $in: [2026, 2027] } }] });

        it('lists games live first, from my side, with scores and logos', async () => {
            await HoopsTeam.create([1, 8].map(id => ({ id, season: 2027, school: 'S' + id, mascot: 'M', abbreviation: 'H' + id, conference: 'C',
                color: '#000000', logos: ['http://l.test/500/' + id + '.png', 'http://l.test/500-dark/' + id + '.png'] })));
            await Game.create(football({ id: 1, startDate: inHours(-1).toISOString(), homePoints: 3, awayPoints: 10, period: 2 }));
            // Same id as the football game: ids repeat across the two sports.
            await HoopsGame.create([hoop({ id: 1, startDate: inHours(2) }), hoop({ id: 2, startDate: inHours(-30), status: 'final', homePoints: 1, awayPoints: 2 })]);
            const { games } = await nowFor();
            expect(games).toHaveLength(2);
            expect(games[0]).toMatchObject({ sport: 'football', path: '/game/1', live: true, period: 2, at: true,
                mine: { name: 'Texas', short: 'Texas', logo: null, points: 10 }, opponent: { name: 'Iowa', points: 3 } });
            expect(games[1]).toMatchObject({ sport: 'basketball', path: '/hoops/game/1', live: false, period: null, at: false,
                mine: { name: 'Kansas', short: 'H1', logo: 'https://l.test/500-dark/1.png' }, opponent: { short: 'H8' } });
        });

        it("puts a day's timed games ahead of one with no time yet", async () => {
            jest.useFakeTimers({ now: Date.parse('2026-12-22T17:00:00Z'), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
            try {
                await HoopsGame.create([
                    hoop({ id: 1, startDate: '2026-12-22T05:00:00Z', startTimeTbd: true }),
                    hoop({ id: 2, startDate: '2026-12-23T01:00:00Z' }),
                    hoop({ id: 3, startDate: '2026-12-23T18:00:00Z' })
                ]);
                expect((await nowFor()).games.map(g => g.path)).toEqual(['/hoops/game/2', '/hoops/game/1', '/hoops/game/3']);
            } finally { jest.useRealTimers(); }
        });

        it.each([['graham-league', 2026, 'football'], ['hoops-league', 2027, 'basketball']])(
            'asks for a Captain only when it can still be picked: %s', async (league, season, sport) => {
                const tip = inHours(20);
                if (sport === 'football') await Game.create(football({ id: 1, startDate: tip.toISOString() }));
                else await HoopsGame.create(hoop({ id: 1, startDate: tip }));
                expect((await nowFor()).captain).toBeNull();          // Captain is off in this league
                await captainOn(league, season);
                const asked = { sport, lockAt: tip.toISOString(), path: `/userHome?user=${me._id}&league=${league}#captain` };
                expect((await nowFor()).captain).toEqual(asked);
                await pick(league, [{ week: 5, teamId: 1, auto: true }]);
                expect((await nowFor()).captain).toEqual(asked);      // the app's default is not a pick
                await pick(league, [{ week: 5, teamId: 1 }]);
                expect((await nowFor()).captain).toBeNull();
                await pick(league, []);
                await (sport === 'football' ? Game : HoopsGame).updateMany({}, { startDate: sport === 'football' ? inHours(-1).toISOString() : inHours(-1) });
                expect((await nowFor()).captain).toBeNull();          // locked
                await (sport === 'football' ? Game : HoopsGame).updateMany({}, { startDate: sport === 'football' ? inHours(200).toISOString() : inHours(200) });
                expect((await nowFor()).captain).toBeNull();          // over a week off
            });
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

// Runs the real script against stand-ins for Scriptable's globals. The script
// draws its text as outlines, so the harness also notes what write() was given.
describe('the Scriptable script', () => {
    const point = class { constructor(x, y) { this.x = x; this.y = y; } };
    async function run({ status = 200, body, fail = false, files = {}, family = 'small', brokenLogos = false }) {
        const lines = [], colors = {}, points = [], images = [], sent = {};
        const track = (...ps) => points.push(...ps);
        class Request {
            constructor(url) { this.url = url; }
            async loadString() {
                if (fail) throw new Error('offline');
                sent.url = this.url;
                sent.headers = this.headers;
                this.response = { statusCode: status };
                return JSON.stringify(body);
            }
            async loadImage() {
                if (brokenLogos) throw new Error('no logo');
                images.push(this.url);
                return { size: { width: 500, height: 400 } };
            }
        }
        class Path {
            move(p) { track(p); } addLine(p) { track(p); } addQuadCurve(p, c) { track(p, c); }
            addCurve(p, a, b) { track(p, a, b); } closeSubpath() {} addEllipse() {}
        }
        class DrawContext {
            addPath() {} fillPath() {} strokePath() { sent.dashes = (sent.dashes || 0) + 1; }
            setFillColor() {} setStrokeColor() {} setLineWidth() {} drawImageInRect() {} getImage() { return {}; }
        }
        class ListWidget {
            addImage() { return {}; } addSpacer() {} setPadding() {} layoutHorizontally() {} layoutVertically() {} centerAlignContent() {}
            addDate(d) { sent.countTo = d.toISOString(); return { applyTimerStyle() { sent.ticking = true; }, leftAlignText() {} }; }
            addStack() { return this; }
        }
        const env = {
            Request, Path, DrawContext, ListWidget, Point: point, Color: class {}, Font: { systemFont() {} }, Size: class {}, Rect: class {},
            Device: { screenSize: () => ({ width: 393, height: 852 }) },
            FileManager: { local: () => ({ joinPath: (a, b) => b, documentsDirectory: () => '', cacheDirectory: () => '',
                fileExists: p => p in files, readString: p => files[p], readImage: p => files[p],
                writeString: (p, t) => { files[p] = t; }, writeImage: (p, i) => { files[p] = i; } }) },
            config: { runsInWidget: true, widgetFamily: family },
            Script: { setWidget: w => { sent.widget = w; }, complete() {} },
            ball: (sport) => { (sent.balls = sent.balls || []).push(sport); },
            noted: (text, o) => { lines.push(String(text)); colors[text] = o.color; }
        };
        const script = phoneWidget.scriptFor('https://example.test/', 'k.k')
            .replace('function write(ctx, text, x, y, o) {', '$& noted(text, o);')
            .replace('function drawBall(ctx, sport, x, y, size) {', '$& ball(sport);');
        const AsyncFunction = (async () => {}).constructor;
        await new AsyncFunction(...Object.keys(env), script)(...Object.values(env));
        return { lines, colors, points, images, sent, files };
    }

    // 3:45 PM on Tue 22 Dec 2026, wherever the tests run.
    const NOW = new Date(2026, 11, 22, 15, 45).getTime();
    beforeEach(() => { jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] }); });
    afterEach(() => { jest.useRealTimers(); });

    const later = (h) => new Date(NOW + h * HOUR).toISOString();
    const team = (name, points = null) => ({ name, short: name.slice(0, 4).toUpperCase(), logo: 'https://logos.test/' + name + '.png', points });
    const game = (mine, opponent, o) => ({ sport: 'basketball', path: '/hoops/game/9', live: false, period: null, startDate: later(1), startTimeTbd: false,
        at: false, mine: team(mine), opponent: team(opponent), ...o });
    const live = (o) => game('Kansas', 'Duke', { live: true, period: 2, startDate: later(-1), mine: team('Kansas', 41), opponent: team('Duke', 38), ...o });
    const captain = (h) => ({ sport: 'basketball', lockAt: later(h), path: '/userHome?user=1&league=h#captain' });
    const data = (now, sports = ['football', 'basketball']) => ({ now: { captain: null, games: [], ...now }, leagues: sports.map(sport => ({ sport })) });

    it('sends the key in a header, never the address', async () => {
        const { sent } = await run({ body: data({}) });
        expect(sent.url).toBe('https://example.test/widget/data');
        expect(sent.headers).toEqual({ Authorization: 'Bearer k.k' });
    });

    it('puts a Captain locking today ahead of a live game, and opens the picker', async () => {
        const { lines, sent } = await run({ body: data({ captain: captain(3.25), games: [live()] }) });
        expect(lines).toEqual(['No Captain yet', 'Locks in']);
        expect(sent).toMatchObject({ countTo: later(3.25), ticking: true });
        expect(sent.dashes).toBe(16 + 1);   // the circle, and the ball
        expect(sent.widget.url).toBe('https://example.test/userHome?user=1&league=h#captain');
        expect(sent.balls).toEqual(['basketball']);
    });

    it('puts a live game ahead of a Captain locking days away, but not the next game', async () => {
        const far = captain(50.25);
        expect((await run({ body: data({ captain: far, games: [live()] }) })).lines).toEqual(['41', '38', '2nd half, 3:45 PM']);
        const { lines, sent } = await run({ body: data({ captain: far, games: [game('Kansas', 'Duke')] }) });
        expect(lines).toEqual(['No Captain yet', 'Locks Thu 6:00 PM']);
        expect(sent.countTo).toBeUndefined();
    });

    it('grays the side that is behind, and copes with no score yet', async () => {
        const { colors, sent } = await run({ body: data({ games: [live()] }) });
        expect(colors['38']).not.toBe(colors['41']);
        expect(sent.widget.url).toBe('https://example.test/hoops/game/9');
        const none = live({ mine: team('Kansas'), opponent: team('Duke'), period: null });
        expect((await run({ body: data({ games: [none] }) })).lines).toEqual(['KANS', 'DUKE', 'Live, 3:45 PM']);
    });

    it.each([['basketball', 1, '1st half'], ['basketball', 3, 'OT'], ['basketball', 4, '2OT'], ['football', 3, '3rd quarter'], ['football', 5, 'OT']])(
        'names a %s period %i as %s', async (sport, period, words) => {
            expect((await run({ body: data({ games: [live({ sport, period })] }) })).lines).toContain(words + ', 3:45 PM');
        });

    it('shows the next game, by short names when the full ones do not fit', async () => {
        const soon = await run({ body: data({ games: [game('Kansas', 'Duke', { at: true })] }) });
        expect(soon.lines).toEqual(['Kansas at Duke', 'Starts in']);
        expect(soon.sent).toMatchObject({ countTo: later(1), ticking: true });
        const long = game('Mississippi State', 'South Carolina', { startDate: later(24 * 10) });
        expect((await run({ body: data({ games: [long] }) })).lines).toEqual(['MISS vs SOUT', 'Jan 1 3:45 PM']);
    });

    it('reads a game with no time on its Eastern day', async () => {
        const tbd = game('Kansas', 'Duke', { startDate: '2099-01-02T05:00:00Z', startTimeTbd: true });
        expect((await run({ body: data({ games: [tbd] }) })).lines).toEqual(['Kansas vs Duke', 'Jan 2, time TBD']);
    });

    it('lists the evening on small, and the games after the first on medium', async () => {
        const games = [game('Kansas', 'Duke', { startDate: later(2.25) }), game('Auburn', 'LSU', { startDate: later(3.75) }), game('Texas', 'Iowa', { startDate: later(48) })];
        expect((await run({ body: data({ games }) })).lines).toEqual(['6:00 PM', '7:30 PM']);
        expect((await run({ body: data({ games }), family: 'medium' })).lines).toEqual(['Kansas vs Duke', 'Starts in', '7:30 PM', 'Thu']);
        expect((await run({ body: data({ games: [live(), live()] }), family: 'medium' })).lines).toContain('41–38');
    });

    it('lists the day on small when none of its games has a time', async () => {
        const tbd = (a, b) => game(a, b, { startDate: '2026-12-22T05:00:00Z', startTimeTbd: true });
        const { lines, sent } = await run({ body: data({ games: [tbd('Kansas', 'Duke'), tbd('Auburn', 'LSU')] }) });
        expect(lines).toEqual(['TBD', 'TBD']);
        expect(sent.widget.url).toBe('https://example.test/hoops/game/9');
    });

    it('marks each game with its sport, only for someone who plays both', async () => {
        const games = [game('Kansas', 'Duke'), game('Texas', 'Iowa', { sport: 'football' })];
        expect((await run({ body: data({ games }), family: 'medium' })).sent.balls).toEqual(['basketball', 'football']);
        const { sent, points } = await run({ body: data({ games: [live({ sport: 'football' })] }) });
        expect(sent.balls).toEqual(['football']);
        expect(points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
        expect((await run({ body: data({ captain: captain(1), games: games.slice(0, 1) }, ['basketball']), family: 'medium' })).sent.balls).toBeUndefined();
        expect((await run({ body: data({ games: [live()] }, ['basketball']) })).sent.balls).toBeUndefined();
    });

    it('asks for a refresh when the countdown ends, before it can count up', async () => {
        const at = async (h) => (await run({ body: data({ captain: captain(h) }) })).sent.widget.refreshAfterDate.getTime() - NOW;
        expect(await at(0.1)).toBe(0.1 * HOUR);
        expect(await at(3)).toBe(0.25 * HOUR);
    });

    it('keeps each logo on the phone, and draws the name when one will not load', async () => {
        const body = data({ games: [game('Kansas', 'Duke')] });
        const { files, images } = await run({ body });
        expect(images).toEqual(['https://logos.test/Kansas.png']);
        expect((await run({ body, files })).images).toEqual([]);
        expect((await run({ body, brokenLogos: true })).lines[0]).toBe('KANS');
    });

    it('draws accented names with no broken points', async () => {
        const { points } = await run({ body: data({ games: [game('José', 'Hawaiʻi ñ')] }) });
        expect(points.length).toBeGreaterThan(100);
        expect(points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    });

    it('offline, drops what has since passed', async () => {
        const { files } = await run({ body: data({ captain: captain(1), games: [live(), game('Auburn', 'LSU', { startDate: later(2) }), game('Texas', 'Iowa', { startDate: later(30) })] }) });
        jest.setSystemTime(NOW + 0.5 * HOUR);
        expect((await run({ fail: true, files })).lines[0]).toBe('No Captain yet');
        jest.setSystemTime(NOW + 1.5 * HOUR);
        expect((await run({ fail: true, files })).lines).toEqual(['41', '38', '2nd half, 3:45 PM']);
        jest.setSystemTime(NOW + 4 * HOUR);
        expect((await run({ fail: true, files })).lines[0]).toBe('Texas vs Iowa');
    });

    it('says when there is nothing on, no connection, or an old key', async () => {
        expect((await run({ body: data({}) })).lines[0]).toBe('No games coming up');
        expect((await run({ fail: true })).lines[0]).toBe("Can't connect");
        // What the first version of the script saved has no `now` in it.
        expect((await run({ fail: true, files: { 'campus-clash-widget.json': '{"leagues":[]}' } })).lines[0]).toBe("Can't connect");
        const expired = await run({ status: 401 });
        expect(expired.lines[0]).toBe('Key expired');
        expect(expired.sent.widget.url).toBe('https://example.test/widget');
    });
});
