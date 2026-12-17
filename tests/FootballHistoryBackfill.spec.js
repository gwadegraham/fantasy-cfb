// Past football seasons into the database: modules/football-history-backfill.js.
//
// What it must get right: past seasons only; no call for a part already
// stored; nothing written when a response is not a finished past season; a
// team's seasons kept in order (the draft pool reads the LAST entry as the
// current conference); no invented team docs; conference-title labels only
// where CFBD has none; FPI rows marked honest only when ESPN wrote them before
// the week kicked off.
//
// global.fetch is always stubbed — jest loads the real .env, so a real call
// would bill the CFBD pool.

const { useMongo } = require('./helpers/mongo');
const history = require('../modules/football-history-backfill');
const Game = require('../models/game');
const Team = require('../models/team');
const Ranking = require('../models/ranking');
const Record = require('../models/record');
const Betting = require('../models/bettingLine');
const FpiSnapshot = require('../models/fpiSnapshot');
const SportSeason = require('../models/sportSeason');
const TeamSeasonStat = require('../models/teamSeasonStat');
const PlayerSeasonLeader = require('../models/playerSeasonLeader');
const Recruiting = require('../models/recruiting');
const seasons = require('../modules/active-season');

useMongo();

const ACTIVE = 2026;
const S = 2016;

// --- CFBD / ESPN shapes ----------------------------------------------------

const cfbdGame = (id, o = {}) => Object.assign({
    id, season: S, week: 1, seasonType: 'regular', startDate: `${S}-09-03T16:00:00.000Z`, startTimeTBD: false,
    completed: true, neutralSite: false, conferenceGame: true,
    homeId: 1, homeTeam: 'Alabama', homeConference: 'SEC', homeClassification: 'fbs', homePoints: 30,
    awayId: 2, awayTeam: 'Florida', awayConference: 'SEC', awayClassification: 'fbs', awayPoints: 10, notes: null
}, o);
const regular = (n = 4) => Array.from({ length: n }, (_, i) => cfbdGame(1000 + i, { week: 1 + i, homeId: 10 + i, awayId: 50 + i }));
const cfbdTeam = (id, o = {}) => Object.assign({ id, school: `School ${id}`, classification: 'fbs', conference: 'SEC' }, o);
const pollWeek = (week, o = {}) => Object.assign({ season: S, seasonType: 'regular', week, polls: [{ poll: 'AP Top 25', ranks: [] }] }, o);
const record = (teamId, o = {}) => Object.assign({ year: S, teamId, team: `School ${teamId}`, conference: 'SEC', total: { games: 12, wins: 9, losses: 3, ties: 0 } }, o);
const line = (id, o = {}) => Object.assign({ id, season: S, seasonType: 'regular', week: 1, homeTeam: 'Alabama', awayTeam: 'Florida', lines: [{ provider: 'consensus', spread: -7 }] }, o);
const fpiItem = (teamId, o = {}) => Object.assign({
    team: { $ref: `http://sports.core.api.espn.com/v2/sports/football/leagues/college-football/seasons/${S}/teams/${teamId}?lang=en` },
    lastUpdated: `${S}-09-02T15:08Z`,
    predictives: [{ name: 'fpi', value: 20.5 }, { name: 'projectedw', value: 9.1 }],
    stats: [{ name: 'probwinconf', value: 30 }, { name: 'sosremainingrank', value: 12 }, { name: 'ignored', value: 1 }]
}, o);

function response(body, { status = 200, remaining = '29000' } = {}) {
    return {
        ok: status >= 200 && status < 300, status,
        json: async () => body,
        text: async () => JSON.stringify(body),
        headers: { get: h => (h === 'x-calllimit-remaining' ? remaining : null) }
    };
}

// routes: an object of CFBD path prefix -> body (or a function of the url, or
// an Error to throw), plus `espn` -> function(week) returning items / null /
// a status number.
function stubFetch(routes = {}) {
    const calls = [];
    global.fetch = jest.fn(async (url) => {
        calls.push(url);
        if (url.includes('sports.core.api.espn.com')) {
            const week = Number(url.match(/weeks\/(\d+)/)[1]);
            const r = routes.espn ? routes.espn(week) : null;
            if (r instanceof Error) throw r;
            if (typeof r === 'number') return response({}, { status: r });
            return r === null ? response({}, { status: 404 }) : response({ items: r });
        }
        const path = url.replace('https://api.collegefootballdata.com', '');
        const key = Object.keys(routes).find(k => path.startsWith(k));
        let body = key ? routes[key] : [];
        if (typeof body === 'function') body = body(path);
        if (body instanceof Error) throw body;
        if (body && body.status) return response(body.body, { status: body.status });
        return response(body);
    });
    return calls;
}

const LIMITS = Object.assign({}, history.LIMITS);
const RETRY = Object.assign({}, history.ESPN_RETRY);
const realFetch = global.fetch;

beforeEach(async () => {
    Object.assign(history.LIMITS, { games: 3, teams: 2, rankings: 2, records: 2, lines: 2, fpi: 2, teamStats: 2, leaders: 2, recruiting: 2 });
    history.ESPN_RETRY.wait = 0;
    await SportSeason.create({ sport: 'football', season: ACTIVE, status: 'in-season' });
    await seasons.prime();
});

afterEach(() => {
    Object.assign(history.LIMITS, LIMITS);
    Object.assign(history.ESPN_RETRY, RETRY);
    global.fetch = realFetch;
    jest.restoreAllMocks();
});

const teamDoc = (id, seasonList, o = {}) => Team.create(Object.assign({
    id, school: `School ${id}`, mascot: 'M', abbreviation: `S${id}`, conference: 'SEC', classification: 'fbs',
    color: '#000000', location: { name: 'Stadium', city: 'Town', state: 'ST' }, seasons: seasonList
}, o));

// --- which seasons -----------------------------------------------------------

describe('backfill: which seasons', () => {
    it('refuses the active season, later ones, anything before 2014, and non-integers', async () => {
        stubFetch();
        await expect(history.backfill([ACTIVE])).rejects.toThrow(/Past seasons 2014-2025 only/);
        await expect(history.backfill([2027])).rejects.toThrow(/2027/);
        await expect(history.backfill([2013])).rejects.toThrow(/2013/);
        await expect(history.backfill([2016.5])).rejects.toThrow(/2016.5/);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('refuses to run with no active football season', async () => {
        await SportSeason.deleteMany({});
        await seasons.prime();
        expect(() => history.pastSeasons()).toThrow(/No active football season/);
    });

    it('pastSeasons is 2014 through the season before the active one', () => {
        const list = history.pastSeasons();
        expect(list[0]).toBe(2014);
        expect(list[list.length - 1]).toBe(ACTIVE - 1);
        expect(list).toHaveLength(ACTIVE - 2014);
    });

    it('runs every part of each season, oldest season first, once each', async () => {
        const spent = stubFetch({ '/teams': [], '/games': [] });
        // Every part already stored: no call made for any of them.
        await teamDoc(1, [{ season: 2015 }, { season: 2016 }]);
        await teamDoc(2, [{ season: 2015 }, { season: 2016 }]);
        for (const season of [2015, 2016]) {
            await Game.collection.insertMany(Array.from({ length: 3 }, (_, i) => ({ id: season * 10 + i, season, week: 1, seasonType: 'regular', completed: true, startDate: `${season}-09-01` })));
            await Ranking.create([{ season, seasonType: 'regular', week: 1 }, { season, seasonType: 'regular', week: 2 }]);
            await Record.create([{ year: season, teamId: 1 }, { year: season, teamId: 2 }]);
            await Betting.create([{ id: season * 10, season }, { id: season * 10 + 1, season }]);
            await FpiSnapshot.create([{ season, week: 1, teamId: 1 }, { season, week: 1, teamId: 2 }]);
            await TeamSeasonStat.create([{ season, team: 'A' }, { season, team: 'B' }]);
            await PlayerSeasonLeader.create([{ season, team: 'A' }, { season, team: 'B' }]);
            await Recruiting.create([{ year: season, team: 'A', rank: 1 }, { year: season, team: 'B', rank: 2 }]);
        }
        const out = await history.backfill([2016, 2015, 2016]);
        expect(out.map(r => r.season)).toEqual([2015, 2016]);
        expect(out[0].parts.map(p => p.part)).toEqual(['teams', 'games', 'rankings', 'records', 'lines', 'fpi', 'teamStats', 'leaders', 'recruiting']);
        expect(out[0].parts.every(p => p.status === 'stored' && p.calls === 0)).toBe(true);
        expect(spent).toEqual([]);
    });
});

// --- teams -------------------------------------------------------------------

describe('backfillTeams', () => {
    it('adds the season in order, so the newest season stays last', async () => {
        await teamDoc(1, [{ season: 2025, conference: 'SEC' }, { season: 2026, conference: 'SEC', expectedWins: 9 }]);
        await teamDoc(2, [{ season: 2026, conference: 'Big 12' }]);
        stubFetch({ '/teams?year=2016': [cfbdTeam(1, { conference: 'SEC' }), cfbdTeam(2, { conference: 'Pac-12' })] });

        const out = await history.backfillTeams(S);
        expect(out).toMatchObject({ status: 'written', fetched: 2, calls: 1, remainingCalls: 29000, missing: [] });
        const one = await Team.findOne({ id: 1 }).lean();
        expect(one.seasons.map(s => s.season)).toEqual([2016, 2025, 2026]);
        expect(one.seasons[2].expectedWins).toBe(9);
        const two = await Team.findOne({ id: 2 }).lean();
        expect(two.seasons.map(s => [s.season, s.conference])).toEqual([[2016, 'Pac-12'], [2026, 'Big 12']]);
    });

    it('reports a school it holds no doc for, and never creates one', async () => {
        await teamDoc(1, [{ season: 2026 }]);
        stubFetch({ '/teams': [cfbdTeam(1), cfbdTeam(77, { school: 'Idaho' })] });
        const out = await history.backfillTeams(S);
        expect(out.missing).toEqual(['Idaho']);
        expect(await Team.countDocuments({ id: 77 })).toBe(0);
    });

    it('holding none of them writes nothing, and says which', async () => {
        stubFetch({ '/teams': [cfbdTeam(76), cfbdTeam(77)] });
        expect(await history.backfillTeams(S)).toMatchObject({ status: 'written', written: 0, missing: ['School 76', 'School 77'] });
    });

    it('keeps an entry already there, only correcting its conference', async () => {
        await teamDoc(1, [{ season: S, conference: 'Old', cumulativeScoreV2: 40 }, { season: 2026 }]);
        await teamDoc(2, [{ season: 2026 }]);
        stubFetch({ '/teams': [cfbdTeam(1, { conference: 'SEC' }), cfbdTeam(2)] });
        await history.backfillTeams(S);
        const one = await Team.findOne({ id: 1 }).lean();
        expect(one.seasons.filter(s => s.season === S)).toHaveLength(1);
        expect(one.seasons[0]).toMatchObject({ conference: 'SEC', cumulativeScoreV2: 40 });
    });

    it('takes only FBS rows with an id and a conference', async () => {
        await teamDoc(1, [{ season: 2026 }]);
        await teamDoc(2, [{ season: 2026 }]);
        await teamDoc(3, [{ season: 2026 }]);
        stubFetch({ '/teams': [cfbdTeam(1), cfbdTeam(2), cfbdTeam(3, { classification: 'fcs' }), cfbdTeam(4, { conference: null }), cfbdTeam(5, { classification: undefined }), { school: 'No id', classification: 'fbs', conference: 'SEC' }, null] });
        const out = await history.backfillTeams(S);
        expect(out.fetched).toBe(2);
        expect((await Team.findOne({ id: 3 }).lean()).seasons.map(s => s.season)).toEqual([2026]);
    });

    it('writes nothing when CFBD lists too few FBS teams', async () => {
        await teamDoc(1, [{ season: 2026 }]);
        stubFetch({ '/teams': [cfbdTeam(1)] });
        await expect(history.backfillTeams(S)).rejects.toThrow(/1 FBS teams, expected 2\+; nothing written/);
        expect((await Team.findOne({ id: 1 }).lean()).seasons).toHaveLength(1);
    });

    it('a dry run fetches and writes nothing', async () => {
        await teamDoc(1, [{ season: 2026 }]);
        await teamDoc(2, [{ season: 2026 }]);
        stubFetch({ '/teams': [cfbdTeam(1), cfbdTeam(2)] });
        expect(await history.backfillTeams(S, { dryRun: true })).toMatchObject({ status: 'dry-run', written: 0, calls: 1 });
        expect(await Team.countDocuments({ 'seasons.season': S })).toBe(0);
    });

    it('--force refetches a season already stored', async () => {
        await teamDoc(1, [{ season: S }]);
        await teamDoc(2, [{ season: S }]);
        const spent = stubFetch({ '/teams': [cfbdTeam(1), cfbdTeam(2)] });
        expect((await history.backfillTeams(S)).status).toBe('stored');
        expect(spent).toHaveLength(0);
        expect((await history.backfillTeams(S, { force: true })).status).toBe('written');
        expect(spent).toHaveLength(1);
    });

    it('says to re-run with --force when the write fails part-way', async () => {
        await teamDoc(1, [{ season: 2026 }]);
        await teamDoc(2, [{ season: 2026 }]);
        stubFetch({ '/teams': [cfbdTeam(1), cfbdTeam(2)] });
        jest.spyOn(Team, 'bulkWrite').mockRejectedValue(new Error('boom'));
        await expect(history.backfillTeams(S)).rejects.toThrow(/teams write failed partway \(boom\); re-run with --force/);
    });
});

// --- CFBD client ---------------------------------------------------------------

describe('CFBD responses', () => {
    it('a non-OK response is thrown with its status, nothing written', async () => {
        stubFetch({ '/teams': { status: 429, body: { message: 'slow down' } } });
        await expect(history.backfillTeams(S)).rejects.toThrow(/CFBD \/teams\?year=2016 429/);
    });

    it('an unreadable error body still reports the status', async () => {
        global.fetch = jest.fn(async () => ({ ok: false, status: 500, text: async () => { throw new Error('x'); } }));
        await expect(history.backfillTeams(S)).rejects.toThrow(/CFBD \/teams\?year=2016 500: $/);
    });

    it('a body that is not a list is refused', async () => {
        stubFetch({ '/teams': { message: 'changed' } });
        await expect(history.backfillTeams(S)).rejects.toThrow(/did not return a list/);
    });

    it('a response without the quota header leaves remainingCalls unset', async () => {
        await teamDoc(1, [{ season: 2026 }]);
        await teamDoc(2, [{ season: 2026 }]);
        global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => [cfbdTeam(1), cfbdTeam(2)], headers: { get: () => null } }));
        expect((await history.backfillTeams(S)).remainingCalls).toBeUndefined();
    });
});

// --- games ---------------------------------------------------------------------

describe('backfillGames', () => {
    it('writes the regular season and postseason through the season ingest upsert', async () => {
        const spent = stubFetch({
            '/games?year=2016&seasonType=regular': regular(4),
            '/games?year=2016&seasonType=postseason': [cfbdGame(2000, { seasonType: 'postseason', notes: 'Rose Bowl', homeConference: 'Big Ten' })]
        });
        const out = await history.backfillGames(S);
        expect(out).toMatchObject({ status: 'written', fetched: 5, written: 5, calls: 2 });
        expect(spent).toHaveLength(2);
        const bowl = await Game.findOne({ id: 2000 }).lean();
        expect(bowl).toMatchObject({ season: S, seasonType: 'postseason', notes: 'Rose Bowl', startTimeTbd: false });
    });

    it('labels a title game CFBD left unlabelled, before 2023 only', async () => {
        // Two SEC teams with 12 games each, meeting in week 14.
        const season = [];
        for (let w = 1; w <= 12; w++) {
            season.push(cfbdGame(100 + w, { week: w, homeId: 1, awayId: 300 + w, awayConference: 'X' }));
            season.push(cfbdGame(200 + w, { week: w, homeId: 2, awayId: 400 + w, awayConference: 'X' }));
        }
        season.push(cfbdGame(999, { week: 14, homeId: 1, awayId: 2, neutralSite: true }));
        stubFetch({ '/games?year=2016&seasonType=regular': season, '/games?year=2016&seasonType=postseason': [] });
        const out = await history.backfillGames(S);
        expect(out.labelled).toBe(1);
        expect((await Game.findOne({ id: 999 }).lean()).notes).toBe('SEC Championship');
    });

    it('never labels a season CFBD already labels', async () => {
        const g = cfbdGame(999, { season: 2023, week: 15 });
        stubFetch({ '/games?year=2023&seasonType=regular': [g, cfbdGame(1, { season: 2023 }), cfbdGame(2, { season: 2023 })], '/games?year=2023&seasonType=postseason': [] });
        await SportSeason.updateOne({ sport: 'football' }, { season: ACTIVE });
        const out = await history.backfillGames(2023);
        expect(out.labelled).toBe(0);
        expect((await Game.findOne({ id: 999 }).lean()).notes).toBeFalsy();
    });

    it('refuses a season with a game that is not final', async () => {
        stubFetch({ '/games?year=2016&seasonType=regular': regular(4), '/games?year=2016&seasonType=postseason': [cfbdGame(5, { seasonType: 'postseason', completed: false })] });
        await expect(history.backfillGames(S)).rejects.toThrow(/1 games are not final — not a past season; nothing written/);
        expect(await Game.countDocuments()).toBe(0);
    });

    it('refuses rows from another season', async () => {
        stubFetch({ '/games?year=2016&seasonType=regular': regular(4).concat(cfbdGame(9, { season: 2017 })) });
        await expect(history.backfillGames(S)).rejects.toThrow(/1 games are from another season/);
    });

    it('refuses a season with too few finished games', async () => {
        stubFetch({ '/games?year=2016&seasonType=regular': regular(2) });
        await expect(history.backfillGames(S)).rejects.toThrow(/only 2 final regular-season games, expected 3\+/);
    });

    it('a dry run writes nothing', async () => {
        stubFetch({ '/games?year=2016&seasonType=regular': regular(4) });
        expect(await history.backfillGames(S, { dryRun: true })).toMatchObject({ status: 'dry-run', written: 0, fetched: 4 });
        expect(await Game.countDocuments()).toBe(0);
    });

    it('skips a row the game schema refuses, and writes the rest', async () => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        stubFetch({ '/games?year=2016&seasonType=regular': regular(4).concat(cfbdGame(77, { homeTeam: null })) });
        const out = await history.backfillGames(S);
        expect(out.written).toBe(4);
        expect(await Game.countDocuments({ id: 77 })).toBe(0);
    });
});

describe('labelConferenceTitles', () => {
    const g = (id, week, homeId, awayId, conf = 'SEC', o = {}) => Object.assign({ id, week, seasonType: 'regular', homeId, awayId, homeConference: conf, awayConference: conf }, o);
    const filler = (teamId, weeks, conf = 'X') => Array.from({ length: weeks }, (_, i) => g(teamId * 100 + i, i + 1, teamId, 9000 + teamId * 100 + i, conf, { awayConference: 'Other' }));

    it('rule A: week 14+, same conference, both teams with 12 games played', () => {
        // Another SEC game the same week, so rule B (one game that week) cannot
        // be what labels it.
        const games = filler(1, 12).concat(filler(2, 12), [g(1, 14, 1, 2), g(2, 14, 3, 4)]);
        expect([...history.labelConferenceTitles(games)]).toEqual([[1, 'SEC Championship']]);
        // One team short of 12: not a title game by rule A, and B still cannot fire.
        const short = filler(1, 12).concat(filler(2, 11), [g(1, 14, 1, 2), g(2, 14, 3, 4)]);
        expect(history.labelConferenceTitles(short).size).toBe(0);
    });

    it('rule B: the conference\'s last week holds exactly one conference game (a cancelled game)', () => {
        // Team 2 played only 11 — rule A misses it.
        const games = filler(1, 12).concat(filler(2, 11), [g(5, 12, 6, 7), g(1, 14, 1, 2)]);
        expect(history.labelConferenceTitles(games).get(1)).toBe('SEC Championship');
    });

    it('labels nothing when the two rules disagree', () => {
        // A: week 14, 12 games each. B: a lone conference game in week 15.
        const games = filler(1, 12).concat(filler(2, 12), [g(1, 14, 1, 2), g(3, 14, 8, 9), g(2, 15, 5, 6)]);
        expect(history.labelConferenceTitles(games).size).toBe(0);
    });

    it('ignores independents, cross-conference games, the postseason and an early lone game', () => {
        const games = [
            g(1, 15, 1, 2, 'FBS Independents'),
            g(2, 15, 3, 4, 'SEC', { awayConference: 'ACC' }),
            g(3, 15, 5, 6, 'ACC', { seasonType: 'postseason' }),
            g(4, 5, 7, 8, 'MAC'),
            g(5, 15, 9, 10, null, { awayConference: null })
        ];
        expect(history.labelConferenceTitles(games).size).toBe(0);
    });
});

// --- rankings, records, lines --------------------------------------------------

describe('backfillRankings', () => {
    it('writes every poll week as the refresh route does', async () => {
        stubFetch({ '/rankings': [pollWeek(1), pollWeek(2), pollWeek(1, { seasonType: 'postseason' }), { season: S, week: null }] });
        const out = await history.backfillRankings(S);
        expect(out).toMatchObject({ status: 'written', fetched: 3, written: 3 });
        const doc = await Ranking.findOne({ season: S, week: 2 }).lean();
        expect(doc.polls[0].poll).toBe('AP Top 25');
        expect(doc.fetchedAt).toBeInstanceOf(Date);
    });

    it('a poll with no polls list stores an empty one', async () => {
        stubFetch({ '/rankings': [pollWeek(1, { polls: undefined }), pollWeek(2)] });
        await history.backfillRankings(S);
        expect((await Ranking.findOne({ week: 1 }).lean()).polls).toEqual([]);
    });

    it('refuses another season\'s weeks, or too few', async () => {
        stubFetch({ '/rankings': [pollWeek(1), pollWeek(2, { season: 2017 })] });
        await expect(history.backfillRankings(S)).rejects.toThrow(/1 poll weeks are from another season/);
        stubFetch({ '/rankings': [pollWeek(1)] });
        await expect(history.backfillRankings(S)).rejects.toThrow(/1 poll weeks, expected 2\+/);
    });

    it('stored, dry run', async () => {
        await Ranking.create([{ season: S, seasonType: 'regular', week: 1 }, { season: S, seasonType: 'regular', week: 2 }]);
        stubFetch({ '/rankings': [pollWeek(1), pollWeek(2)] });
        expect((await history.backfillRankings(S)).status).toBe('stored');
        expect((await history.backfillRankings(S, { force: true, dryRun: true })).status).toBe('dry-run');
    });
});

describe('backfillRecords', () => {
    it('upserts by team and year, keeping only known fields', async () => {
        stubFetch({ '/records': [record(1), record(2, { surprise: 'x', division: undefined }), { year: S }] });
        const out = await history.backfillRecords(S);
        expect(out).toMatchObject({ status: 'written', fetched: 2, written: 2 });
        const one = await Record.findOne({ teamId: 1, year: S }).lean();
        expect(one.total).toMatchObject({ wins: 9, losses: 3 });
        expect((await Record.findOne({ teamId: 2 }).lean()).surprise).toBeUndefined();
    });

    it('refuses another season, or too few', async () => {
        stubFetch({ '/records': [record(1), record(2, { year: 2015 })] });
        await expect(history.backfillRecords(S)).rejects.toThrow(/1 records are from another season/);
        stubFetch({ '/records': [record(1)] });
        await expect(history.backfillRecords(S)).rejects.toThrow(/1 records, expected 2\+/);
    });

    it('stored, dry run', async () => {
        await Record.create([{ year: S, teamId: 1 }, { year: S, teamId: 2 }]);
        stubFetch({ '/records': [record(1), record(2)] });
        expect((await history.backfillRecords(S)).status).toBe('stored');
        expect((await history.backfillRecords(S, { force: true, dryRun: true })).status).toBe('dry-run');
    });
});

describe('backfillLines', () => {
    it('writes through the lines route\'s own upsert', async () => {
        stubFetch({ '/lines': [line(1), line(2), { season: S }] });
        const out = await history.backfillLines(S);
        expect(out).toMatchObject({ status: 'written', fetched: 3, written: 2 });
        expect((await Betting.findOne({ id: 1 }).lean()).lines[0].spread).toBe(-7);
    });

    it('refuses another season, or too few', async () => {
        stubFetch({ '/lines': [line(1), line(2, { season: 2017 })] });
        await expect(history.backfillLines(S)).rejects.toThrow(/1 lines are from another season/);
        stubFetch({ '/lines': [line(1)] });
        await expect(history.backfillLines(S)).rejects.toThrow(/1 lines, expected 2\+/);
    });

    it('stored, dry run', async () => {
        await Betting.create([{ id: 1, season: S }, { id: 2, season: S }]);
        stubFetch({ '/lines': [line(1), line(2)] });
        expect((await history.backfillLines(S)).status).toBe('stored');
        expect((await history.backfillLines(S, { force: true, dryRun: true })).status).toBe('dry-run');
    });
});

// --- FPI -------------------------------------------------------------------------

describe('backfillFpi', () => {
    it('reads each week until ESPN has none, and marks rows written before kickoff', async () => {
        await Game.collection.insertMany([
            { id: 1, season: S, week: 1, seasonType: 'regular', startDate: `${S}-09-03T16:00:00.000Z` },
            { id: 2, season: S, week: 2, seasonType: 'regular', startDate: `${S}-09-10T16:00:00.000Z` }
        ]);
        stubFetch({ espn: w => (w === 1 ? [fpiItem(52), fpiItem(333)]
            : w === 2 ? [fpiItem(52, { lastUpdated: `${S}-12-10T10:00Z` })]
                : w === 3 ? [fpiItem(52)] : null) });
        const out = await history.backfillFpi(S);
        expect(out).toMatchObject({ status: 'written', weeks: 3, fetched: 4, honest: 2, calls: 0 });
        const wk1 = await FpiSnapshot.findOne({ season: S, week: 1, teamId: 52 }).lean();
        expect(wk1).toMatchObject({ fpi: 20.5, projectedWins: 9.1, probWinConference: 30, sosRemainingRank: 12, beforeKickoff: true });
        expect(wk1.ignored).toBeUndefined();
        // Rewritten after the season: not honest.
        expect((await FpiSnapshot.findOne({ week: 2 }).lean()).beforeKickoff).toBe(false);
        // No games stored for week 3: unknown, not honest.
        expect((await FpiSnapshot.findOne({ week: 3 }).lean()).beforeKickoff).toBeNull();
    });

    it('an empty week also ends the season', async () => {
        stubFetch({ espn: w => (w === 1 ? [fpiItem(1), fpiItem(2), { team: {} }] : []) });
        expect((await history.backfillFpi(S)).weeks).toBe(1);
    });

    it('stops at week 20 whatever ESPN says', async () => {
        const spent = stubFetch({ espn: () => [fpiItem(1)] });
        expect((await history.backfillFpi(S)).weeks).toBe(20);
        expect(spent).toHaveLength(20);
    });

    it('retries a failing week, then throws rather than store half a season', async () => {
        let n = 0;
        const spent = stubFetch({ espn: w => (w === 1 ? [fpiItem(1), fpiItem(2)] : (n++ < 1 ? 503 : null)) });
        expect((await history.backfillFpi(S)).weeks).toBe(1);
        expect(spent).toHaveLength(3);
        stubFetch({ espn: w => (w === 1 ? [fpiItem(1)] : new Error('socket hang up')) });
        await expect(history.backfillFpi(S, { force: true })).rejects.toThrow(/socket hang up/);
        stubFetch({ espn: () => 500 });
        await expect(history.backfillFpi(S, { force: true })).rejects.toThrow(/ESPN 2016 week 1: 500/);
        expect(await FpiSnapshot.countDocuments({ week: 2 })).toBe(0);
    });

    it('waits between retries when told to', async () => {
        history.ESPN_RETRY.wait = 1;
        stubFetch({ espn: () => 500 });
        await expect(history.espnWeek(S, 1)).rejects.toThrow(/500/);
        expect(global.fetch).toHaveBeenCalledTimes(3);
    });

    it('refuses a season with too few rows', async () => {
        stubFetch({ espn: w => (w === 1 ? [fpiItem(1)] : null) });
        await expect(history.backfillFpi(S)).rejects.toThrow(/1 FPI rows over 1 weeks, expected 2\+/);
    });

    it('stored, dry run', async () => {
        await FpiSnapshot.create([{ season: S, week: 1, teamId: 1 }, { season: S, week: 1, teamId: 2 }]);
        stubFetch({ espn: w => (w === 1 ? [fpiItem(1), fpiItem(2)] : null) });
        expect((await history.backfillFpi(S)).status).toBe('stored');
        expect((await history.backfillFpi(S, { force: true, dryRun: true })).status).toBe('dry-run');
    });
});

describe('fpiRow', () => {
    it('needs a team id', () => {
        expect(history.fpiRow({}, S, 1)).toBeNull();
        expect(history.fpiRow(null, S, 1)).toBeNull();
        expect(history.fpiRow({ team: {} }, S, 1)).toBeNull();
    });

    it('drops a value that is not a number, and a bad or missing date', () => {
        const r = history.fpiRow(fpiItem(5, { predictives: [{ name: 'fpi', value: 'n/a' }, null], stats: undefined, lastUpdated: 'nope' }), S, 1);
        expect(r).toEqual({ season: S, week: 1, teamId: 5, lastUpdated: null });
        expect(history.fpiRow(fpiItem(5, { lastUpdated: undefined, predictives: undefined }), S, 1).lastUpdated).toBeNull();
    });
});

// --- team stats, season leaders, recruiting -----------------------------------
const statRows = (season, teams) => teams.flatMap(team => [
    { season, team, conference: 'SEC', statName: 'games', statValue: 12 },
    { season, team, conference: 'SEC', statName: 'totalYards', statValue: 5000 }
]);
const playerRows = (season, teams) => teams.map((team, i) => ({
    season, team, playerId: String(i), player: `QB ${team}`, position: 'QB', category: 'passing', statType: 'YDS', stat: String(3000 + i)
}));

describe('backfillTeamStats', () => {
    it('writes one row per team in the season ingest shape', async () => {
        const spent = stubFetch({ '/stats/season?year=2016': statRows(S, ['Alabama', 'Utah']) });
        const out = await history.backfillTeamStats(S);
        expect(spent).toEqual(['https://api.collegefootballdata.com/stats/season?year=2016&classification=fbs']);
        expect(out).toMatchObject({ part: 'teamStats', status: 'written', fetched: 2, written: 2, calls: 1 });
        const bama = await TeamSeasonStat.findOne({ season: S, team: 'Alabama' }).lean();
        expect(bama).toMatchObject({ games: 12, conference: 'SEC', stats: { totalYards: 5000 } });
    });

    it('skips when stored, writes nothing on a dry run, refuses a short or wrong-season answer', async () => {
        stubFetch({ '/stats/season': statRows(S, ['Alabama', 'Utah']) });
        expect(await history.backfillTeamStats(S, { dryRun: true })).toMatchObject({ status: 'dry-run', written: 0 });
        expect(await TeamSeasonStat.countDocuments()).toBe(0);
        await history.backfillTeamStats(S);
        const again = stubFetch();
        expect((await history.backfillTeamStats(S)).status).toBe('stored');
        expect(again).toEqual([]);

        stubFetch({ '/stats/season': statRows(S, ['Alabama']) });
        await expect(history.backfillTeamStats(S, { force: true })).rejects.toThrow(/stats for 1 teams, expected 2\+/);
        stubFetch({ '/stats/season': statRows(2017, ['Alabama', 'Utah']) });
        await expect(history.backfillTeamStats(S, { force: true })).rejects.toThrow(/from another season/);
    });
});

describe('backfillLeaders', () => {
    it('writes each team\'s leaders, as the season ingest does', async () => {
        const spent = stubFetch({ '/stats/player/season?year=2016': playerRows(S, ['Alabama', 'Utah']) });
        const out = await history.backfillLeaders(S);
        expect(spent).toEqual(['https://api.collegefootballdata.com/stats/player/season?year=2016']);
        expect(out).toMatchObject({ part: 'leaders', status: 'written', fetched: 2, written: 2 });
        const utah = await PlayerSeasonLeader.findOne({ season: S, team: 'Utah' }).lean();
        expect(utah.leaders.passing[0]).toMatchObject({ name: 'QB Utah' });
    });

    it('skips when stored, writes nothing on a dry run, refuses a short or wrong-season answer', async () => {
        stubFetch({ '/stats/player/season': playerRows(S, ['Alabama', 'Utah']) });
        expect(await history.backfillLeaders(S, { dryRun: true })).toMatchObject({ status: 'dry-run', written: 0 });
        expect(await PlayerSeasonLeader.countDocuments()).toBe(0);
        await history.backfillLeaders(S);
        const again = stubFetch();
        expect((await history.backfillLeaders(S)).status).toBe('stored');
        expect(again).toEqual([]);

        stubFetch({ '/stats/player/season': playerRows(S, ['Alabama']) });
        await expect(history.backfillLeaders(S, { force: true })).rejects.toThrow(/player stats for 1 teams, expected 2\+/);
        stubFetch({ '/stats/player/season': playerRows(2015, ['Alabama', 'Utah']) });
        await expect(history.backfillLeaders(S, { force: true })).rejects.toThrow(/from another season/);
    });
});

describe('backfillRecruiting', () => {
    const classes = (year) => [
        { year, rank: 1, team: 'Alabama', points: 320.5 },
        { year, rank: 37, team: 'Utah', points: null },
        { year, rank: null, team: 'Nowhere' }
    ];

    it('writes ranked classes keyed on year and team, points as text', async () => {
        const spent = stubFetch({ '/recruiting/teams?year=2016': classes(S) });
        const out = await history.backfillRecruiting(S);
        expect(spent).toEqual(['https://api.collegefootballdata.com/recruiting/teams?year=2016']);
        expect(out).toMatchObject({ part: 'recruiting', status: 'written', fetched: 2, written: 2 });
        const rows = await Recruiting.find({ year: S }).sort({ rank: 1 }).lean();
        expect(rows.map(r => [r.team, r.rank, r.points])).toEqual([['Alabama', 1, '320.5'], ['Utah', 37, null]]);
    });

    it('skips when stored, writes nothing on a dry run, refuses a short or wrong-year answer', async () => {
        stubFetch({ '/recruiting/teams': classes(S) });
        expect(await history.backfillRecruiting(S, { dryRun: true })).toMatchObject({ status: 'dry-run', written: 0 });
        expect(await Recruiting.countDocuments()).toBe(0);
        await history.backfillRecruiting(S);
        const again = stubFetch();
        expect((await history.backfillRecruiting(S)).status).toBe('stored');
        expect(again).toEqual([]);

        stubFetch({ '/recruiting/teams': classes(S).slice(0, 1) });
        await expect(history.backfillRecruiting(S, { force: true })).rejects.toThrow(/1 recruiting classes, expected 2\+/);
        stubFetch({ '/recruiting/teams': classes(2017) });
        await expect(history.backfillRecruiting(S, { force: true })).rejects.toThrow(/from another year/);
    });
});
