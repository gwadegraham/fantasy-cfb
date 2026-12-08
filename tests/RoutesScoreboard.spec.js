// HTTP tests for GET /games/scoreboard/:league/:season/:week against an
// in-memory Mongo. No CFBD seam here at all — the endpoint is a pure DB read by
// design, which is the property most worth pinning down: it must stay free to
// call every 30 seconds.

process.env.YEAR = '2026';

const express = require('express');
const request = require('supertest');
const { useMongo, mirrorUsers } = require('./helpers/mongo');
const Game = require('../models/game');
const User = require('../models/user');
const Team = require('../models/team');
const Ranking = require('../models/ranking');
const BettingLine = require('../models/bettingLine');
const Record = require('../models/record');
const CfpBracket = require('../models/cfpBracket');
const CfpSchedule = require('../models/cfpSchedule');
const gamesRouter = require('../routes/games');

const SEASON = 2026;
const LEAGUE = 'graham-league';
const OSU = 1, TEX = 2, BAMA = 3, WISC = 4;

const app = express();
app.use(express.json());
app.use('/games', gamesRouter);

useMongo();

function fullTeam(id, school, conference, classification) {
    return {
        id, school, mascot: 'Mascot', abbreviation: school.slice(0, 3).toUpperCase(),
        conference, classification: classification || 'fbs', color: '#000',
        logos: ['http://x/' + id + '-dark.png'],
        location: { venue_id: id, name: 'Stadium', city: 'City', state: 'ST', zip: '00000', latitude: 1, longitude: 1, capacity: 100, grass: true, dome: false }
    };
}

// Dates are anchored on the wall clock, not literals: whether a game reads as
// live is a function of "now", so a fixed date would make these tests pass in
// one week and fail in the next. Week 2 is deliberately the slate in progress.
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const at = (ms) => new Date(Date.now() + ms).toISOString();
const W1 = at(-7 * DAY);
const W2_FINAL = at(-3 * HOUR);
const W2_LIVE = at(-1 * HOUR);
const W3 = at(7 * DAY);

function gameDoc(o) {
    return Object.assign({
        season: SEASON, week: 2, seasonType: 'regular',
        startDate: W2_FINAL, startTimeTbd: false,
        neutralSite: false, conferenceGame: false
    }, o);
}

// Week 1 in the past, week 2 the slate under test, week 3 ahead.
async function seed() {
    await Game.insertMany([
        gameDoc({ id: 300, week: 1, startDate: W1, completed: true,
            homeId: OSU, homeTeam: 'Ohio State', homeConference: 'Big Ten', homePoints: 40,
            awayId: WISC, awayTeam: 'Wisconsin', awayConference: 'Big Ten', awayPoints: 3 }),
        gameDoc({ id: 401, startDate: W2_FINAL, completed: true,
            homeId: OSU, homeTeam: 'Ohio State', homeConference: 'Big Ten', homePoints: 31,
            awayId: TEX, awayTeam: 'Texas', awayConference: 'SEC', awayPoints: 17,
            outlet: 'FOX' }),
        gameDoc({ id: 402, startDate: W2_LIVE, completed: false,
            homeId: BAMA, homeTeam: 'Alabama', homeConference: 'SEC', homePoints: 14,
            awayId: WISC, awayTeam: 'Wisconsin', awayConference: 'Big Ten', awayPoints: 10,
            period: 3, clock: '08:42', possession: 'Alabama' }),
        gameDoc({ id: 500, week: 3, startDate: W3,
            homeId: TEX, homeTeam: 'Texas', homeConference: 'SEC',
            awayId: BAMA, awayTeam: 'Alabama', awayConference: 'SEC' })
    ]);

    await Team.insertMany([
        fullTeam(OSU, 'Ohio State', 'Big Ten'), fullTeam(TEX, 'Texas', 'SEC'),
        fullTeam(BAMA, 'Alabama', 'SEC'), fullTeam(WISC, 'Wisconsin', 'Big Ten')
    ]);

    await Ranking.create({
        season: SEASON, seasonType: 'regular', week: 2,
        polls: [{ poll: 'AP Top 25', ranks: [{ rank: 3, school: 'Ohio State' }, { rank: 7, school: 'Texas' }] }]
    });

    await Record.insertMany([
        { year: SEASON, teamId: OSU, team: 'Ohio State', total: { wins: 3, losses: 1 } },
        { year: SEASON, teamId: BAMA, team: 'Alabama', total: { wins: 0, losses: 0 } }
    ]);

    await BettingLine.create({
        id: 402, season: SEASON, seasonType: 'regular', week: 2,
        homeTeam: 'Alabama', awayTeam: 'Wisconsin',
        lines: [
            { provider: 'Bovada', formattedSpread: 'Alabama -10', overUnder: 50 },
            { provider: 'DraftKings', formattedSpread: 'Alabama -9.5', overUnder: 51.5 }
        ]
    });

    await User.create({
        firstName: 'Garrett', lastName: 'Graham', league: LEAGUE, color: '#ed5858',
        seasons: [{
            season: SEASON, franchiseName: 'Gridiron Gang',
            teams: [fullTeam(OSU, 'Ohio State', 'Big Ten'), fullTeam(BAMA, 'Alabama', 'SEC')],
            weeklyScore: [{
                week: 2, score: 32,
                scoreByTeam: [
                    { team: 'Ohio State', teamId: OSU, gameId: 401, score: 18 },
                    { team: 'Alabama', teamId: BAMA, gameId: 402, score: 14 }
                ]
            }]
        }]
    });
    await mirrorUsers();

    // A second league's manager owns Texas. Nothing of theirs may appear.
    await User.create({
        firstName: 'Other', lastName: 'Person', league: 'claunts-league', color: '#fff',
        seasons: [{
            season: SEASON, teams: [fullTeam(TEX, 'Texas', 'SEC')],
            weeklyScore: [{ week: 2, score: 9, scoreByTeam: [{ team: 'Texas', teamId: TEX, gameId: 401, score: 9 }] }]
        }]
    });
    await mirrorUsers();
}

beforeEach(seed);

function get(path) {
    return request(app).get(path);
}

describe('week resolution', () => {
    test('an explicit week returns that slate, kickoff-ordered', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.status).toBe(200);
        expect(res.body.week).toBe(2);
        expect(res.body.games.map(g => g.id)).toEqual([401, 402]);
    });

    test('the week list spans the season so the picker can page', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.body.weeks.map(w => w.week)).toEqual([1, 2, 3]);
    });

    // The strip labels every button with its own range, so each week carries its
    // dates rather than only the one being viewed.
    test('every week in the list carries its own dates', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const w2 = res.body.weeks.find(w => w.week === 2);
        expect(w2).toEqual({ week: 2, key: 2, seasonType: 'regular', first: W2_FINAL, last: W2_LIVE });
        expect(res.body.weeks.every(w => w.first && w.last)).toBe(true);
    });

    test('omitting the week resolves one instead of erroring', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}`);
        expect(res.status).toBe(200);
        expect([1, 2, 3]).toContain(res.body.week);
        expect(res.body.games.length).toBeGreaterThan(0);
    });

    test('a season with no games answers empty rather than 500', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/1999`);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ week: null, games: [], weeks: [], liveCount: 0 });
    });

    test('a non-numeric season is a 400', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/nope`);
        expect(res.status).toBe(400);
    });
});

describe('league overlay', () => {
    test('drafted teams carry their owner and that game\'s points', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g401 = res.body.games.find(g => g.id === 401);
        expect(g401.home.owner).toMatchObject({
            name: 'Garrett Graham', franchise: 'Gridiron Gang', initials: 'GG', points: 18
        });
        expect(g401.leagueGame).toBe(true);
    });

    test('another league\'s roster never leaks in', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g401 = res.body.games.find(g => g.id === 401);
        expect(g401.away.owner).toBe(null);
    });

    test('the other league sees its own overlay on the same slate', async () => {
        const res = await get(`/games/scoreboard/claunts-league/${SEASON}/2`);
        const g401 = res.body.games.find(g => g.id === 401);
        expect(g401.home.owner).toBe(null);
        expect(g401.away.owner).toMatchObject({ name: 'Other Person', points: 9 });
    });

    test('the full slate is returned, not just the league\'s games', async () => {
        await Game.create(gameDoc({ id: 403, startDate: at(1 * HOUR),
            homeId: 90, homeTeam: 'Rice', homeConference: 'American',
            awayId: 91, awayTeam: 'Tulane', awayConference: 'American' }));
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g403 = res.body.games.find(g => g.id === 403);
        expect(g403).toBeDefined();
        expect(g403.leagueGame).toBe(false);
    });
});

describe('enrichment', () => {
    // Logos go through the shared pickLogo, which https-upgrades them — the
    // scoreboard must not be the one page that serves mixed content.
    test('AP ranks, logos and abbreviations are joined on', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g401 = res.body.games.find(g => g.id === 401);
        expect(g401.home).toMatchObject({ rank: 3, abbr: 'OHI', logo: 'https://x/1-dark.png' });
        expect(g401.away.rank).toBe(7);
        expect(g401.ranked).toBe(true);
    });

    test('DraftKings wins when several books have a line', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g402 = res.body.games.find(g => g.id === 402);
        expect(g402.spread).toBe('Alabama -9.5');
        expect(g402.overUnder).toBe(51.5);
    });

    test('conference options come from the week\'s own slate, with short labels', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.body.conferences).toEqual([
            { name: 'Big Ten', label: 'Big Ten' },
            { name: 'SEC', label: 'SEC' }
        ]);
    });

    test('a long conference name arrives abbreviated', async () => {
        await Team.insertMany([
            fullTeam(92, 'Boise State', 'Mountain West'),
            fullTeam(93, 'Memphis', 'American Athletic')
        ]);
        await Game.create(gameDoc({ id: 404, startDate: at(2 * HOUR),
            homeId: 92, homeTeam: 'Boise State', homeConference: 'Mountain West',
            awayId: 93, awayTeam: 'Memphis', awayConference: 'American Athletic' }));
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const byName = Object.fromEntries(res.body.conferences.map(c => [c.name, c.label]));
        expect(byName['American Athletic']).toBe('AAC');
        expect(byName['Mountain West']).toBe('MWC');
    });

    // Week 1 puts a dozen FCS conferences on the slate because FCS teams are
    // the paid opponents. They are opponents, not part of the league's universe,
    // so they must not become something you can filter the slate down to.
    test('FCS conferences are kept out of the filter', async () => {
        await Team.create(fullTeam(94, 'Mercer', 'Southern', 'fcs'));
        await Game.create(gameDoc({ id: 405, startDate: at(3 * HOUR),
            homeId: OSU, homeTeam: 'Ohio State', homeConference: 'Big Ten',
            awayId: 94, awayTeam: 'Mercer', awayConference: 'Southern' }));
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.body.conferences.map(c => c.name)).not.toContain('Southern');
        expect(res.body.conferences.map(c => c.name)).toContain('Big Ten');
    });

    // The FCS side still renders on its card — it just isn't a filter option.
    test('the FCS opponent still appears on the slate', async () => {
        await Team.create(fullTeam(94, 'Mercer', 'Southern', 'fcs'));
        await Game.create(gameDoc({ id: 405, startDate: at(3 * HOUR),
            homeId: OSU, homeTeam: 'Ohio State', homeConference: 'Big Ten',
            awayId: 94, awayTeam: 'Mercer', awayConference: 'Southern' }));
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g = res.body.games.find(x => x.id === 405);
        expect(g.away).toMatchObject({ team: 'Mercer', conference: 'Southern' });
    });

    test('the week carries its date range for the label', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.body.weekRange.first).toBe(W2_FINAL);
        expect(res.body.weekRange.last).toBe(W2_LIVE);
    });

    test('?live=1 skips the date range with the rest of the week chrome', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2?live=1`);
        expect(res.body.weekRange).toBeUndefined();
    });
});

describe('ranking fallback', () => {
    // Polls are only published for weeks that have been played, so an exact-week
    // lookup returns nothing for every upcoming week — which stripped the AP
    // rank off future games and made the Top 25 filter match zero of them.
    test('a week with no poll of its own uses the most recent one', async () => {
        await Game.create(gameDoc({ id: 600, week: 3, startDate: at(14 * DAY),
            homeId: OSU, homeTeam: 'Ohio State', homeConference: 'Big Ten',
            awayId: BAMA, awayTeam: 'Alabama', awayConference: 'SEC' }));
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/3`);
        const g = res.body.games.find(x => x.id === 600);
        expect(g.home.rank).toBe(3);
        expect(g.ranked).toBe(true);
    });

    // The fallback must not outrank a poll the week actually has: seed an older
    // week-1 poll that disagrees, and week 2 should still use its own.
    test('a week with its own poll ignores earlier ones', async () => {
        await Ranking.create({
            season: SEASON, seasonType: 'regular', week: 1,
            polls: [{ poll: 'AP Top 25', ranks: [{ rank: 11, school: 'Ohio State' }] }]
        });
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g401 = res.body.games.find(g => g.id === 401);
        expect(g401.home.rank).toBe(3);
    });

    // Nov 2026: this route plucked 'AP Top 25' by hand, so once the committee
    // published, the scoreboard kept AP ranks (South Carolina blank while the
    // committee had them #21) and disagreed with what scoring banked.
    test('the committee ranking beats AP once the week has one', async () => {
        await Ranking.updateOne({ season: SEASON, week: 2 }, { $push: { polls: {
            poll: 'Playoff Committee Rankings',
            ranks: [{ rank: 5, school: 'Ohio State' }, { rank: 21, school: 'Alabama' }]
        } } });
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g401 = res.body.games.find(g => g.id === 401);
        expect(g401.home.rank).toBe(5);    // AP had 3
        const g402 = res.body.games.find(g => g.id === 402);
        expect(g402.home.rank).toBe(21);   // unranked in AP
        // Texas is AP #7 but not in the committee's 25: unranked, not AP's 7.
        expect(g401.away.rank).toBeFalsy();
    });

    // Bowl and CFP weeks carry no polls of their own.
    test('postseason falls back to the final regular-season poll', async () => {
        await Game.create(gameDoc({ id: 900, week: 1, seasonType: 'postseason',
            startDate: at(100 * DAY),
            homeId: OSU, homeTeam: 'Ohio State', homeConference: 'Big Ten',
            awayId: TEX, awayTeam: 'Texas', awayConference: 'SEC' }));
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/1?seasonType=postseason`);
        const g = res.body.games.find(x => x.id === 900);
        expect(g.home.rank).toBe(3);
        expect(g.away.rank).toBe(7);
    });

    test('a season with no polls at all leaves games unranked rather than erroring', async () => {
        await Ranking.deleteMany({});
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.status).toBe(200);
        expect(res.body.games.every(g => g.ranked === false)).toBe(true);
    });
});

describe('records and spread', () => {
    test('a team record rides on the side it belongs to', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g401 = res.body.games.find(g => g.id === 401);
        expect(g401.home.record).toBe('3-1');
        expect(g401.away.record).toBe(null);
    });

    test('a team with no games played yet reports 0-0', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g402 = res.body.games.find(g => g.id === 402);
        expect(g402.home.record).toBe('0-0');
    });

    // The line belongs to one row, not to the card's meta line.
    test('the spread is attributed to the favoured side only', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g402 = res.body.games.find(g => g.id === 402);
        expect(g402.home.line).toBe('-9.5');
        expect(g402.away.line).toBe(null);
    });

    test('a game with no line leaves both sides clear', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        const g401 = res.body.games.find(g => g.id === 401);
        expect(g401.home.line).toBe(null);
        expect(g401.away.line).toBe(null);
    });
});

describe('live mode', () => {
    test('the full payload counts live games and keeps the finals', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.body.liveCount).toBe(1);
        expect(res.body.games).toHaveLength(2);
        const live = res.body.games.find(g => g.state === 'live');
        expect(live).toMatchObject({ id: 402, period: 3, clock: '08:42' });
        expect(live.home.possession).toBe(true);
    });

    test('?live=1 returns only the in-progress games', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2?live=1`);
        expect(res.body.games.map(g => g.id)).toEqual([402]);
        expect(res.body.liveCount).toBe(1);
    });

    test('?live=1 still carries the owner overlay so a patch can repaint points', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2?live=1`);
        expect(res.body.games[0].home.owner).toMatchObject({ initials: 'GG', points: 14 });
    });

    test('?live=1 skips the week list — the refresh loop never needs it', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2?live=1`);
        expect(res.body.weeks).toBeUndefined();
        expect(res.body.conferences).toBeUndefined();
    });
});

describe('postseason', () => {
    test('seasonType selects the postseason slate', async () => {
        await Game.create(gameDoc({ id: 900, week: 1, seasonType: 'postseason',
            startDate: '2026-12-20T18:00:00.000Z',
            homeId: OSU, homeTeam: 'Ohio State', homeConference: 'Big Ten',
            awayId: TEX, awayTeam: 'Texas', awayConference: 'SEC' }));
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/1?seasonType=postseason`);
        expect(res.body.games.map(g => g.id)).toEqual([900]);
        expect(res.body.seasonType).toBe('postseason');
    });
});

// The postseason is one slate behind one "Postseason" tab: CFBD numbers every
// bowl and CFP round week 1, which collides with regular week 1.
describe('postseason slate', () => {
    const POST_A = at(10 * DAY), POST_B = at(24 * DAY);

    async function seedPost() {
        await Game.insertMany([
            // In the stored bracket: a playoff game by id, whatever its notes say.
            gameDoc({ id: 900, seasonType: 'postseason', week: 1, startDate: POST_A,
                notes: 'Some Renamed Game', neutralSite: false,
                homeId: OSU, homeTeam: 'Ohio State', homeConference: 'Big Ten',
                awayId: TEX, awayTeam: 'Texas', awayConference: 'SEC' }),
            // Not in the bracket yet: playoff by its notes.
            gameDoc({ id: 901, seasonType: 'postseason', week: 1, startDate: POST_B,
                notes: 'College Football Playoff Quarterfinal at the Rose Bowl',
                homeId: BAMA, homeTeam: 'Alabama', homeConference: 'SEC',
                awayId: WISC, awayTeam: 'Wisconsin', awayConference: 'Big Ten' }),
            // A different CFBD week number must not split the slate.
            gameDoc({ id: 902, seasonType: 'postseason', week: 2, startDate: POST_A,
                notes: 'Valero Alamo Bowl',
                homeId: WISC, homeTeam: 'Wisconsin', homeConference: 'Big Ten',
                awayId: TEX, awayTeam: 'Texas', awayConference: 'SEC' })
        ]);
        await CfpBracket.create({
            season: SEASON, format: 'twelve_team_2026', teamCount: 12, status: 'selected',
            participants: [], retrievedAt: new Date(),
            games: [{ gameId: 900, round: 'first_round', teams: [] }]
        });
    }

    test('?seasonType=postseason returns every postseason game, each tagged bowl or playoff', async () => {
        await seedPost();
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}?seasonType=postseason`);
        expect(res.status).toBe(200);
        expect(res.body.seasonType).toBe('postseason');
        expect(res.body.key).toBe('post');
        expect(res.body.week).toBeNull();
        const kinds = Object.fromEntries(res.body.games.map(g => [g.id, g.postseasonKind]));
        expect(kinds).toEqual({ 900: 'playoff', 901: 'playoff', 902: 'bowl' });
    });

    test('the week list ends with one postseason entry spanning the whole postseason', async () => {
        await seedPost();
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.body.weeks.map(w => w.key)).toEqual([1, 2, 3, 'post']);
        const post = res.body.weeks[3];
        expect(post).toEqual({ week: 'post', key: 'post', seasonType: 'postseason', first: POST_A, last: POST_B });
    });

    test('no postseason entry until a postseason game is on file', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.body.weeks.map(w => w.key)).toEqual([1, 2, 3]);
    });

    test('regular games carry no postseason kind', async () => {
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.body.games.every(g => g.postseasonKind === null)).toBe(true);
    });

    // Postseason points are filed under CFBD week 1 too; the bowl card must
    // still find them.
    test('a postseason card shows its fantasy points', async () => {
        await seedPost();
        await User.updateOne({ league: LEAGUE }, { $push: { 'seasons.0.weeklyScore': {
            week: 1, score: 25, scoreByTeam: [{ team: 'Ohio State', teamId: OSU, gameId: 900, score: 25 }]
        } } });
        await mirrorUsers();
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}?seasonType=postseason`);
        const g = res.body.games.find(x => x.id === 900);
        expect(g.home.owner.points).toBe(25);
    });

    test('live mode on the postseason needs no week', async () => {
        await seedPost();
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}?seasonType=postseason&live=1`);
        expect(res.status).toBe(200);
        expect(res.body.key).toBe('post');
        expect(res.body.games).toEqual([]);
    });

    // No slate named: once the regular season is over, the page opens on the
    // postseason — not on whichever regular week came last.
    test('with no slate named, a live postseason is the default', async () => {
        await Game.deleteMany({});
        await Game.insertMany([
            gameDoc({ id: 300, week: 1, startDate: at(-30 * DAY), completed: true,
                homeId: OSU, homeTeam: 'Ohio State', homeConference: 'Big Ten',
                awayId: WISC, awayTeam: 'Wisconsin', awayConference: 'Big Ten' }),
            gameDoc({ id: 903, seasonType: 'postseason', week: 1, startDate: at(-1 * HOUR),
                notes: 'Valero Alamo Bowl',
                homeId: BAMA, homeTeam: 'Alabama', homeConference: 'SEC',
                awayId: TEX, awayTeam: 'Texas', awayConference: 'SEC' }),
            gameDoc({ id: 904, seasonType: 'postseason', week: 1, startDate: at(5 * DAY),
                notes: 'College Football Playoff Semifinal',
                homeId: OSU, homeTeam: 'Ohio State', homeConference: 'Big Ten',
                awayId: WISC, awayTeam: 'Wisconsin', awayConference: 'Big Ten' })
        ]);
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}`);
        expect(res.body.key).toBe('post');
        expect(res.body.games.map(g => g.id)).toEqual([903, 904]);
    });
});

// The hand-entered QF / SF / title-game schedule (models/cfpSchedule.js): each
// slot CFBD hasn't listed yet is a card on the Postseason tab.
describe('scheduled CFP games', () => {
    const QF_AT = at(20 * DAY), SF_AT = at(34 * DAY), CH_AT = at(45 * DAY);

    async function seedSchedule() {
        await Game.insertMany([
            // The Rose Bowl quarterfinal is listed for real, so its row is not drawn.
            gameDoc({ id: 901, seasonType: 'postseason', week: 1, startDate: at(10 * DAY),
                notes: 'College Football Playoff Quarterfinal at the Rose Bowl Presented by Prudential',
                homeId: BAMA, homeTeam: 'Alabama', homeConference: 'SEC',
                awayId: WISC, awayTeam: 'Wisconsin', awayConference: 'Big Ten' })
        ]);
        // Ohio State is the 1 seed; Texas and Wisconsin play 8 v 9.
        await CfpBracket.create({
            season: SEASON, format: 'twelve_team_2026', teamCount: 12, status: 'selected', retrievedAt: new Date(),
            participants: [
                { teamId: OSU, school: 'Ohio State', seed: 1, firstRoundBye: true },
                { teamId: TEX, school: 'Texas', seed: 8 },
                { teamId: WISC, school: 'Wisconsin', seed: 9 }
            ],
            games: []
        });
        await CfpSchedule.create({ season: SEASON, slots: [
            { slot: 'QF1', bowlName: 'Peach Bowl', startDate: QF_AT, venue: 'Mercedes-Benz Stadium', outlet: 'ESPN' },
            { slot: 'QF2', bowlName: 'Rose Bowl', startDate: QF_AT },
            { slot: 'SF1', bowlName: 'Orange Bowl', startDate: SF_AT },
            { slot: 'CH', bowlName: 'National Championship', startDate: CH_AT }
        ] });
    }

    test('each unlisted slot is a playoff card; a listed one is not repeated', async () => {
        await seedSchedule();
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}?seasonType=postseason`);
        expect(res.body.games.map(g => g.id)).toEqual([901, 'cfp-QF1', 'cfp-SF1', 'cfp-CH']);
        const qf = res.body.games.find(g => g.id === 'cfp-QF1');
        expect(qf).toMatchObject({
            placeholder: true, slot: 'QF1', state: 'pre', postseasonKind: 'playoff', seasonType: 'postseason',
            outlet: 'ESPN', venue: 'Mercedes-Benz Stadium', notes: 'CFP Quarterfinal · Peach Bowl',
            startDate: QF_AT, leagueGame: true, ranked: true
        });
        // The title game's bowl is in its round label already.
        expect(res.body.games.find(g => g.id === 'cfp-CH').notes).toBe('CFP National Championship');
    });

    test('the bye team is a real side — logo, rank, record, owner; the other is a label', async () => {
        await seedSchedule();
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}?seasonType=postseason`);
        const qf = res.body.games.find(g => g.id === 'cfp-QF1');
        expect(qf.home).toMatchObject({ id: OSU, team: 'Ohio State', conference: 'Big Ten', rank: 3,
            record: '3-1', logo: expect.stringContaining('/1-'), points: null });
        expect(qf.home.owner).toMatchObject({ franchise: 'Gridiron Gang', points: null });
        expect(qf.away).toMatchObject({ id: null, team: 'Texas / Wisconsin winner', tbd: true, owner: null });
    });

    test('a slot saved without a kickoff is left off the slate', async () => {
        await seedSchedule();
        await CfpSchedule.updateOne({ season: SEASON }, { $push: { slots: { slot: 'SF2', bowlName: 'Sugar Bowl' } } });
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}?seasonType=postseason`);
        expect(res.body.games.some(g => g.id === 'cfp-SF2')).toBe(false);
        expect(res.body.games.some(g => g.id === 'cfp-SF1')).toBe(true);
    });

    test('the postseason tab runs to the last scheduled kickoff', async () => {
        await seedSchedule();
        const res = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(res.body.weeks[res.body.weeks.length - 1]).toMatchObject({ key: 'post', last: CH_AT });
    });

    test('never in the live poll, never on a regular week', async () => {
        await seedSchedule();
        const live = await get(`/games/scoreboard/${LEAGUE}/${SEASON}?seasonType=postseason&live=1`);
        expect(live.body.games.some(g => g.placeholder)).toBe(false);
        const wk = await get(`/games/scoreboard/${LEAGUE}/${SEASON}/2`);
        expect(wk.body.games.some(g => g.placeholder)).toBe(false);
    });
});
