// HTTP-level tests for GET /playoffs/bracket/:season/:league — the CFP bracket
// page's data route, which had no coverage at all.
//
// The bracket fixture is the REAL 2025 CFBD payload run through deriveBracket,
// so the stored document has the shape production stores: `bidType: 'automatic'`
// rather than 'auto', a `committeeRank` and no `rank`, seeds that diverge from
// committee rank (Tulane is the 11 seed at rank 20). Hand-rolling a bracket here
// would have let every one of the bugs below through — each of them is a field
// that only a real bracket carries, or only a played game reveals.
//
// The route has two shapes behind one URL: a stored bracket, and, before
// selection day, a bracket projected from the polls. They took different code
// paths through the same enrichment, and only the projected one was ever
// exercised by hand — so the stored-bracket cases carry most of the weight, and
// a projection case guards against fixing them by breaking it.

const express = require('express');
const request = require('supertest');
const { useMongo, mirrorUsers } = require('./helpers/mongo');
const CfpBracket = require('../models/cfpBracket');
const CfpSchedule = require('../models/cfpSchedule');
const Game = require('../models/game');
const Team = require('../models/team');
const Ranking = require('../models/ranking');
const ScoringConfig = require('../models/scoringConfig');
const User = require('../models/user');
const { deriveBracket } = require('../modules/cfp-bracket');
const SportSeason = require('../models/sportSeason');
const activeSeason = require('../modules/active-season');
const playoffsRouter = require('../routes/playoffs');

const raw2025 = require('./fixtures/cfp-bracket-2025.json');

const app = express();
app.use(express.json());
app.use('/playoffs', playoffsRouter);

useMongo();

const SEASON = 2025;
const GRAHAM = 'graham-league';
const CLAUNTS = 'claunts-league';

// Graham's CFP values, matching modules/scoring-defaults.js: every round is an
// APPEARANCE worth 6 (top-4 seeds bank another 6 for the bye), and only the
// national championship pays for winning.
const FIRST_ROUND = 6, QUARTER = 6, BYE_BONUS = 6, SEMI = 6, TITLE = 10;

const derived = deriveBracket(raw2025);
const seedOf = {};
derived.participants.forEach(p => { seedOf[p.school] = p.seed; });
const idOf = {};
derived.participants.forEach(p => { idOf[p.school] = p.teamId; });

// Who actually beat whom in 2025, by bracket slot. Scores are stand-ins; only
// the winner matters, and a one-point margin makes an accidental comparison
// flip loudly rather than quietly.
const RESULTS = {
    FR1: 'Oregon', FR2: 'Ole Miss', FR3: 'Miami', FR4: 'Alabama',
    QF1: 'Indiana', QF2: 'Oregon', QF3: 'Miami', QF4: 'Ole Miss',
    SF1: 'Indiana', SF2: 'Miami',
    CH: 'Indiana'
};

function teamDoc(p) {
    return {
        id: p.teamId, school: p.school, mascot: 'Mascot',
        abbreviation: p.school.slice(0, 3).toUpperCase(), conference: p.conference,
        classification: 'fbs', color: '#123456', alt_color: '#654321',
        logos: [`http://x/${p.teamId}.png`],
        location: { venue_id: p.teamId, name: `${p.school} Stadium`, city: 'City', state: 'ST',
                    zip: '00000', latitude: 1, longitude: 1, capacity: 100, grass: true, dome: false }
    };
}

// `through` caps how far the bracket has been played, so a test can ask for a
// half-finished bracket as easily as a finished one.
function gameDocsThrough(through) {
    const ROUNDS = ['first_round', 'quarterfinal', 'semifinal', 'championship'];
    const limit = ROUNDS.indexOf(through);
    return derived.games
        .filter(g => ROUNDS.indexOf(g.round) <= limit)
        .map(g => {
            const winner = RESULTS[g.bracketSlot];
            const [home, away] = g.teams;
            return {
                id: g.gameId, season: SEASON, seasonType: 'postseason', week: 1,
                startDate: '2025-12-20T17:00:00.000Z', startTimeTbd: false,
                neutralSite: true, conferenceGame: false, completed: true,
                venue: 'Some Stadium',
                homeId: home.teamId, homeTeam: home.school, homeConference: 'Big Ten',
                homePoints: home.school === winner ? 21 : 20,
                awayId: away.teamId, awayTeam: away.school, awayConference: 'SEC',
                awayPoints: away.school === winner ? 21 : 20
            };
        });
}

async function seedCommon() {
    await Team.insertMany(derived.participants.map(teamDoc));
    await ScoringConfig.create({ league: GRAHAM, model: 'graham', values: {} });
    await ScoringConfig.create({ league: CLAUNTS, model: 'claunts', values: {} });
}

// One manager owning the named schools. `franchiseName` is what the page keys
// its summary on. A roster subdocument is a FULL team object, not a reference,
// so the roster entries are built from the same fixture as the Team docs.
async function seedManager(league, franchiseName, schools, extra) {
    const bySchool = {};
    derived.participants.forEach(p => { bySchool[p.school] = p; });
    const seeded = await User.create(Object.assign({
        firstName: franchiseName, lastName: 'Manager',
        email: `${franchiseName.replace(/\W/g, '')}@example.com`,
        league: league, color: '#ed5858',
        seasons: [{
            season: SEASON, franchiseName: franchiseName,
            teams: schools.map(s => teamDoc(bySchool[s]))
        }]
    }, extra || {}));
    await mirrorUsers();
    return seeded;
}

const get = (league, season = SEASON) =>
    request(app).get(`/playoffs/bracket/${season}/${league}`);
const bySeed = (body, seed) => body.participants.find(p => p.seed === seed);
const bySlot = (body, slot) => body.games.find(g => g.bracketSlot === slot);

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('a stored bracket survives enrichment', () => {
    beforeEach(async () => {
        await seedCommon();
        await CfpBracket.create(Object.assign({}, derived, { season: SEASON }));
        await Game.insertMany(gameDocsThrough('championship'));
    });

    // The enrichment spreads each participant and game. Spreading a Mongoose
    // subdocument copies its internals ($__parent, _doc, __parentArray) and NOT
    // its schema fields, so every school, seed and round came back undefined —
    // which the client turns into four empty bracket columns, because it groups
    // the games by g.round.
    test('participants keep the fields the page renders', async () => {
        const res = await get(GRAHAM);
        expect(res.status).toBe(200);
        expect(res.body.projected).toBe(false);

        const one = bySeed(res.body, 1);
        expect(one.school).toBe('Indiana');
        expect(one.teamId).toBe(idOf['Indiana']);
        expect(one.firstRoundBye).toBe(true);
        expect(res.body.participants.map(p => p.seed).sort((a, b) => a - b))
            .toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
        expect(res.body.participants.every(p => p.school)).toBe(true);
    });

    test('games keep their round, slot and id', async () => {
        const res = await get(GRAHAM);
        const rounds = res.body.games.map(g => g.round);
        expect(rounds.filter(r => r === 'first_round')).toHaveLength(4);
        expect(rounds.filter(r => r === 'quarterfinal')).toHaveLength(4);
        expect(rounds.filter(r => r === 'semifinal')).toHaveLength(2);
        expect(rounds.filter(r => r === 'championship')).toHaveLength(1);

        const ch = bySlot(res.body, 'CH');
        expect(ch.gameId).toBe(401769076);
        expect(ch.teams.map(t => t.school).sort()).toEqual(['Indiana', 'Miami']);
        expect(ch.teams.every(t => t.seed != null)).toBe(true);
        expect(ch.game.completed).toBe(true);
    });

    // Mongoose's internals are not just missing fields, they are big ones:
    // __parentArray is the whole participants array, re-serialized under every
    // participant and every game.
    test('no Mongoose internals reach the client', async () => {
        const res = await get(GRAHAM);
        for (const p of res.body.participants) {
            expect(Object.keys(p)).not.toContain('__parentArray');
            expect(Object.keys(p)).not.toContain('_doc');
        }
        expect(Buffer.byteLength(JSON.stringify(res.body))).toBeLessThan(120 * 1024);
    });

    // CFBD writes 'automatic'/'at_large'; the projection writes 'auto'/
    // 'at-large'; the page only renders one of them, so every automatic
    // qualifier in a real bracket was labelled At-Large.
    test('bidType is normalized to the spelling the page renders', async () => {
        const res = await get(GRAHAM);
        expect(bySeed(res.body, 1).bidType).toBe('auto');       // stored 'automatic'
        expect(bySeed(res.body, 2).bidType).toBe('at-large');   // stored 'at_large'
        expect(res.body.participants.every(p => ['auto', 'at-large'].includes(p.bidType))).toBe(true);
    });

    // A real bracket has no `rank` — only the committee's. Without the fallback
    // the Field table showed NR for all twelve, hiding exactly the interesting
    // rows: Tulane is the 11 seed at committee rank 20.
    test('rank falls back to the committee rank', async () => {
        const res = await get(GRAHAM);
        expect(bySeed(res.body, 11).school).toBe('Tulane');
        expect(bySeed(res.body, 11).rank).toBe(20);
        expect(bySeed(res.body, 12).rank).toBe(24);
        expect(bySeed(res.body, 1).rank).toBe(1);
    });
});

describe('points reflect what has already been played', () => {
    beforeEach(async () => {
        await seedCommon();
        await CfpBracket.create(Object.assign({}, derived, { season: SEASON }));
    });

    test('a finished bracket pays each team what it actually earned', async () => {
        await Game.insertMany(gameDocsThrough('championship'));
        const res = await get(GRAHAM);

        // Indiana ran the table from a bye.
        expect(bySeed(res.body, seedOf['Indiana']).maxPoints)
            .toBe(QUARTER + BYE_BONUS + SEMI + TITLE);
        // Ohio State had a bye and lost its quarterfinal: it still banked the
        // quarterfinal appearance and the bye bonus. Crediting round points to
        // the winner instead scored this 0.
        expect(bySeed(res.body, seedOf['Ohio State']).maxPoints).toBe(QUARTER + BYE_BONUS);
        // Alabama won its opener and went out in the quarterfinal — two
        // appearances, no bye bonus.
        expect(bySeed(res.body, seedOf['Alabama']).maxPoints).toBe(FIRST_ROUND + QUARTER);
        // Miami lost the title game: three appearances, and nothing for the
        // championship, which is Graham's one win-only rule.
        expect(bySeed(res.body, seedOf['Miami']).maxPoints).toBe(FIRST_ROUND + QUARTER + SEMI);
        // Out in the first round.
        expect(bySeed(res.body, seedOf['Tulane']).maxPoints).toBe(FIRST_ROUND);
    });

    test('an eliminated team is marked, a surviving one is not', async () => {
        await Game.insertMany(gameDocsThrough('championship'));
        const res = await get(GRAHAM);
        expect(bySeed(res.body, seedOf['Indiana']).eliminatedIn).toBeNull();
        expect(bySeed(res.body, seedOf['Ohio State']).eliminatedIn).toBe('quarterfinal');
        expect(bySeed(res.body, seedOf['Tulane']).eliminatedIn).toBe('first_round');
        expect(bySeed(res.body, seedOf['Miami']).eliminatedIn).toBe('championship');
    });

    // The half-played case is the one the page is actually for. A team still
    // alive keeps its whole remaining ceiling; one already out does not.
    test('mid-bracket, survivors keep their ceiling and losers do not', async () => {
        await Game.insertMany(gameDocsThrough('first_round'));
        const res = await get(GRAHAM);

        // Oregon won its opener and can still win three more.
        expect(bySeed(res.body, seedOf['Oregon']).maxPoints)
            .toBe(FIRST_ROUND + QUARTER + SEMI + TITLE);
        // Texas A&M lost its opener and is done.
        expect(bySeed(res.body, seedOf['Texas A&M']).maxPoints).toBe(FIRST_ROUND);
        expect(bySeed(res.body, seedOf['Texas A&M']).eliminatedIn).toBe('first_round');
        // A bye team hasn't played yet, so nothing is settled for it.
        expect(bySeed(res.body, seedOf['Georgia']).maxPoints)
            .toBe(QUARTER + BYE_BONUS + SEMI + TITLE);
        expect(bySeed(res.body, seedOf['Georgia']).eliminatedIn).toBeNull();
    });

    // Claunts pays cfpAppearance for a first-round EXIT and nothing for winning
    // the opener, so losing round one is worth more at that node than winning
    // it. The search has to weigh that against what winning unlocks.
    test('the Claunts first-round exit bonus is paid to the team that went out', async () => {
        await seedManager(CLAUNTS, 'Goofball', ['Tulane']);
        await Game.insertMany(gameDocsThrough('first_round'));
        const res = await get(CLAUNTS);

        const cfpAppearance = 7, cfpQuarterfinal = 8, cfpSemifinal = 9, natty = 10;
        expect(res.body.pointsByRound.first_round_loss).toBe(cfpAppearance);
        expect(bySeed(res.body, seedOf['Tulane']).maxPoints).toBe(cfpAppearance);
        // Ole Miss won the same game, so it forfeits the exit bonus but keeps
        // everything still ahead of it.
        expect(bySeed(res.body, seedOf['Ole Miss']).maxPoints)
            .toBe(cfpQuarterfinal + cfpSemifinal + natty);
    });
});

describe('the franchise summary', () => {
    beforeEach(async () => {
        await seedCommon();
        await CfpBracket.create(Object.assign({}, derived, { season: SEASON }));
    });

    // Both of these were described as losing a round earlier than the bracket
    // allows: the sentence printed the last round the team WON, so "reaches the
    // Semis before being knocked out by Ohio State" for two teams that can only
    // ever meet in the championship.
    test('a narrative names the round a team went out in', async () => {
        // Alabama is the 9 seed and Ole Miss the 6: opposite halves, so the
        // only game they can ever play each other is the final. The sentence
        // used to print the last round the loser WON — "reaches the Semis" —
        // which reads as a semifinal meeting the bracket forbids.
        await seedManager(GRAHAM, 'Two Sides', ['Alabama', 'Ole Miss']);
        const res = await get(GRAHAM);
        const f = res.body.franchiseSummary.find(x => x.franchise === 'Two Sides');

        expect(f.narrative).toMatch(/reaches the National Championship before/);
        expect(f.narrative).not.toMatch(/reaches the Semis before/);
    });

    test('a finished bracket stops promising a run that already failed', async () => {
        await seedManager(GRAHAM, 'Beaten', ['Oregon']);
        await Game.insertMany(gameDocsThrough('championship'));
        const res = await get(GRAHAM);
        const f = res.body.franchiseSummary.find(x => x.franchise === 'Beaten');

        // Oregon lost the semifinal. It must not be crowned anything.
        expect(f.maxPoints).toBe(FIRST_ROUND + QUARTER + SEMI);
        expect(f.narrative).not.toMatch(/champion|trophy|National Championship/i);
        expect(f.narrative).toContain('Oregon');
    });

    // Once every team a franchise owns is out there is no run left to narrate,
    // and the card would otherwise carry no sentence at all — which reads as a
    // page that failed to load rather than a season that ended.
    test('a franchise with nothing left still gets a sentence', async () => {
        await seedManager(GRAHAM, 'All Out', ['Ohio State', 'Tulane']);
        await Game.insertMany(gameDocsThrough('championship'));
        const res = await get(GRAHAM);
        const f = res.body.franchiseSummary.find(x => x.franchise === 'All Out');

        expect(f.narrative).toMatch(/Ohio State went out in the Quarterfinals to Miami/);
        expect(f.narrative).toMatch(/Tulane went out in the First Round to Ole Miss/);
        expect(f.maxPoints).toBe((QUARTER + BYE_BONUS) + FIRST_ROUND);
    });

    // Two teams of the same franchise meeting costs the franchise the rounds
    // after that game, not the round they meet in — both were there.
    test('two franchise teams in one game both bank the appearance', async () => {
        await seedManager(GRAHAM, 'Both Sides', ['Indiana', 'Alabama']);
        await Game.insertMany(gameDocsThrough('championship'));
        const res = await get(GRAHAM);
        const f = res.body.franchiseSummary.find(x => x.franchise === 'Both Sides');

        // Indiana: QF + bye + SF + title. Alabama: first round + the
        // quarterfinal it lost to Indiana.
        expect(f.maxPoints).toBe((QUARTER + BYE_BONUS + SEMI + TITLE) + (FIRST_ROUND + QUARTER));
    });
});

// What the year switcher on the page is allowed to offer.
describe('GET /playoffs/bracket/:league/seasons', () => {
    const ACTIVE = 2026;

    beforeEach(async () => {
        activeSeason._reset();
        await SportSeason.create({ sport: 'football', season: ACTIVE, status: 'in-season' });
        await activeSeason.prime();
    });
    afterEach(() => activeSeason._reset());

    const seasonsFor = (league = GRAHAM) =>
        request(app).get(`/playoffs/bracket/${league}/seasons`);

    test('lists a stored bracket and the active season, newest first', async () => {
        await CfpBracket.create(Object.assign({}, derived, { season: SEASON }));
        const res = await seasonsFor();

        expect(res.status).toBe(200);
        expect(res.body.active).toBe(ACTIVE);
        expect(res.body.seasons.map(s => s.season)).toEqual([ACTIVE, SEASON]);
    });

    // The active season has no bracket document until selection day — it is
    // served as a projection — so it has to be on the list on its own account.
    test('the active season is offered with no bracket on file', async () => {
        const res = await seasonsFor();
        expect(res.body.seasons).toHaveLength(1);
        expect(res.body.seasons[0]).toMatchObject({ season: ACTIVE, projected: true });
    });

    test('the active season is not listed twice once its bracket lands', async () => {
        await CfpBracket.create(Object.assign({}, derived, { season: ACTIVE, teamCount: 12 }));
        const res = await seasonsFor();
        expect(res.body.seasons.map(s => s.season)).toEqual([ACTIVE]);
        expect(res.body.seasons[0].projected).toBe(false);
    });

    // The page draws four columns and scores off a twelve-team tree. 2023 is
    // really on file as `four_team`, and run through that tree every one of its
    // four teams is credited a first round, a quarterfinal and a bye bonus the
    // format never had — 28 points against a real ceiling of 16. Offering the
    // year is worse than not offering it.
    test('a bracket the page cannot draw is left out', async () => {
        await CfpBracket.create({
            season: 2023, format: 'four_team', teamCount: 4, status: 'completed',
            participants: [1, 2, 3, 4].map(n => ({ teamId: n, school: `T${n}`, seed: n })),
            games: [{ gameId: 901, round: 'championship' }]
        });
        const res = await seasonsFor();
        expect(res.body.seasons.map(s => s.season)).not.toContain(2023);
    });

    // teamCount is what the check reads, but an older document written before
    // the field existed has to fall back to counting the field.
    test('a twelve-team bracket with no teamCount is still offered', async () => {
        const noCount = Object.assign({}, derived, { season: SEASON });
        delete noCount.teamCount;
        await CfpBracket.create(noCount);
        const res = await seasonsFor();
        expect(res.body.seasons.map(s => s.season)).toContain(SEASON);
    });

    // /bracket/:league/seasons and /bracket/:season/:league are the same shape;
    // only the literal last segment tells them apart, and the order they are
    // registered in decides which wins.
    test('the bracket route still answers for a real season and league', async () => {
        await CfpBracket.create(Object.assign({}, derived, { season: SEASON }));
        await seedCommon();
        const res = await get(GRAHAM);
        expect(res.status).toBe(200);
        expect(res.body.participants).toHaveLength(12);
    });
});

describe('the projected bracket', () => {
    // No stored bracket: the route builds a 12-team field from the polls. This
    // is the path that was live all along, so it is here to catch a fix to the
    // stored path that breaks it.
    beforeEach(async () => {
        await seedCommon();
        await Ranking.create({
            season: SEASON, seasonType: 'regular', week: 12,
            polls: [{
                poll: 'AP Top 25',
                ranks: derived.participants
                    .slice()
                    .sort((a, b) => a.seed - b.seed)
                    .map((p, i) => ({ rank: i + 1, school: p.school }))
            }]
        });
    });

    test('projects from the poll and leaves every team its full ceiling', async () => {
        const res = await get(GRAHAM);
        expect(res.status).toBe(200);
        expect(res.body.projected).toBe(true);
        expect(res.body.pollSource).toBe('AP Top 25');
        expect(res.body.pollWeek).toBe(12);

        // Nothing has been played, so nobody is out and a bye team and a
        // non-bye team have the same ceiling under Graham's values.
        expect(res.body.participants.every(p => p.eliminatedIn === null)).toBe(true);
        expect(bySeed(res.body, 1).maxPoints).toBe(QUARTER + BYE_BONUS + SEMI + TITLE);
        expect(bySeed(res.body, 9).maxPoints).toBe(FIRST_ROUND + QUARTER + SEMI + TITLE);
    });

    test('the projection spells bidType the same way a stored bracket does', async () => {
        const res = await get(GRAHAM);
        expect(res.body.participants.every(p => ['auto', 'at-large'].includes(p.bidType))).toBe(true);
    });

    test('404s when there is neither a bracket nor a poll to project from', async () => {
        const res = await get(GRAHAM, 2019);
        expect(res.status).toBe(404);
        expect(res.body.message).toMatch(/No rankings available/);
    });

    test('a malformed season is a 400', async () => {
        const res = await get(GRAHAM, 'latest');
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Invalid season');
    });
});

// Between Selection Sunday and the postseason games being pulled, there is no
// Game doc, so the page names the first-round stadium itself. The higher seed
// hosts on campus. CFBD lists the higher seed FIRST (5v12 in this real
// payload, and again in 2026), and picking the second slot put all four games
// at the visiting team's stadium.
describe('first-round stadium before the games are pulled', () => {
    beforeEach(async () => {
        await seedCommon();
        await CfpBracket.create(Object.assign({}, derived, { season: SEASON }));
    });

    test('each first-round game is at the higher seed\'s stadium', async () => {
        const res = await get(GRAHAM);
        const fr = res.body.games.filter(g => g.round === 'first_round');
        expect(fr).toHaveLength(4);
        fr.forEach(g => {
            const host = g.teams.reduce((a, b) => (a.seed <= b.seed ? a : b));
            expect(g.game).toBeNull();
            expect(g.projectedVenue).toBe(`${host.school} Stadium`);
        });
        // The 5 seed hosts the 12, whichever slot it sits in.
        const five = res.body.games.find(g => g.round === 'first_round' && g.teams.some(t => t.seed === 5));
        expect(five.projectedVenue).toBe(`${bySeed(res.body, 5).school} Stadium`);
    });
});

describe('firstRoundHost', () => {
    const { firstRoundHost } = require('../routes/playoffs');
    test('the lower-numbered seed, in either order', () => {
        expect(firstRoundHost([{ seed: 5, school: 'A' }, { seed: 12, school: 'B' }]).school).toBe('A');
        expect(firstRoundHost([{ seed: 12, school: 'B' }, { seed: 5, school: 'A' }]).school).toBe('A');
    });
    test('without seeds, the second slot (the old rule)', () => {
        expect(firstRoundHost([{ school: 'A' }, { school: 'B' }]).school).toBe('B');
    });
});

// The card draws teams[0] on top and teams[1] below. The home team, the better
// seed, belongs on the bottom (Graham, 7 Dec 2026); CFBD lists it first.
describe('home team on the bottom', () => {
    beforeEach(async () => {
        await seedCommon();
        await CfpBracket.create(Object.assign({}, derived, { season: SEASON }));
    });

    test('every fully seeded game lists the better seed second', async () => {
        const res = await get(GRAHAM);
        const both = res.body.games.filter(g => g.teams.length === 2 && g.teams.every(t => t && t.seed != null));
        expect(both.length).toBeGreaterThan(0);
        both.forEach(g => expect(g.teams[1].seed).toBeLessThan(g.teams[0].seed));
    });
});

describe('homeOnBottom', () => {
    const { homeOnBottom } = require('../routes/playoffs');
    test('flips CFBD order, keeps an already-correct one', () => {
        expect(homeOnBottom([{ seed: 5 }, { seed: 12 }]).map(t => t.seed)).toEqual([12, 5]);
        expect(homeOnBottom([{ seed: 12 }, { seed: 5 }]).map(t => t.seed)).toEqual([12, 5]);
    });
    test('a bye team waiting on a TBD opponent sits on the bottom', () => {
        const bye = { seed: 1, firstRoundBye: true };
        expect(homeOnBottom([bye, null])).toEqual([null, bye]);
        expect(homeOnBottom([bye])).toEqual([null, bye]);
    });
    test('unseeded or one non-bye team: stored order', () => {
        expect(homeOnBottom([{ school: 'A' }, { school: 'B' }]).map(t => t.school)).toEqual(['A', 'B']);
        expect(homeOnBottom([{ seed: 6 }, null])).toEqual([{ seed: 6 }, null]);
        expect(homeOnBottom(undefined)).toEqual([]);
    });
});

// Selection day: CFBD has game ids for the four first-round games only, so the
// stored bracket has nothing else (Dec 2026). The page drew three empty
// columns and never showed the four bye teams.
describe('selection-day bracket (first round only)', () => {
    beforeEach(async () => {
        await seedCommon();
        const frOnly = derived.games.filter(g => g.round === 'first_round');
        await CfpBracket.create(Object.assign({}, derived, { season: SEASON, games: frOnly, champion: null }));
    });

    test('every round is drawn, with the bye teams in the quarterfinals', async () => {
        const res = await get(GRAHAM);
        const count = r => res.body.games.filter(g => g.round === r).length;
        expect([count('first_round'), count('quarterfinal'), count('semifinal'), count('championship')]).toEqual([4, 4, 2, 1]);
        const qfs = res.body.games.filter(g => g.round === 'quarterfinal').sort((a, b) => a.roundOrder - b.roundOrder);
        expect(qfs.map(g => g.teams[1].seed)).toEqual([1, 4, 2, 3]);
        qfs.forEach(g => {
            expect(g.teams[0]).toBeNull();
            expect(g.teams[1].school).toBe(bySeed(res.body, g.teams[1].seed).school);
        });
    });

    test('each first-round game lines up with the quarterfinal it feeds', async () => {
        const res = await get(GRAHAM);
        const fr = res.body.games.filter(g => g.round === 'first_round').sort((a, b) => a.roundOrder - b.roundOrder);
        expect(fr.map(g => g.teams.map(t => t.seed))).toEqual([[9, 8], [12, 5], [10, 7], [11, 6]]);
    });
});

describe('fillBracketSlots', () => {
    const { fillBracketSlots } = require('../routes/playoffs');
    test('a complete bracket keeps every stored game and adds none', () => {
        const out = fillBracketSlots(derived.games, derived.participants);
        expect(out).toHaveLength(derived.games.length);
        expect(out.every(g => g.gameId != null)).toBe(true);
    });
    // Review finding on #681: CFBD can give a semifinal its game id before the
    // quarterfinals are played. With no seeds to match, it was drawn as a third
    // semifinal beside two placeholders.
    test('a scheduled semifinal with both teams TBD takes its own slot', () => {
        const early = derived.games.filter(g => g.round === 'first_round' || g.round === 'quarterfinal');
        const games = early.concat([
            { gameId: 998, round: 'semifinal', bracketSlot: 'SF2', roundOrder: 3, teams: [] },
            { gameId: 999, round: 'semifinal', bracketSlot: 'SF1', roundOrder: 3, teams: [] }
        ]);
        const sfs = fillBracketSlots(games, derived.participants).filter(g => g.round === 'semifinal');
        expect(sfs.map(g => [g.gameId, g.roundOrder])).toEqual([[999, 1], [998, 2]]);
    });
});

// The hand-entered QF / SF / title-game schedule (models/cfpSchedule.js) on
// the placeholder slots, and the admin routes that read and write it.
describe('the hand-entered CFP schedule', () => {
    const QF1_AT = new Date('2026-01-01T21:00:00Z');
    beforeEach(async () => {
        await seedCommon();
        const frOnly = derived.games.filter(g => g.round === 'first_round');
        await CfpBracket.create(Object.assign({}, derived, { season: SEASON, games: frOnly, champion: null }));
    });
    const schedule = () => CfpSchedule.create({ season: SEASON, slots: [
        { slot: 'QF1', bowlName: 'Peach Bowl', startDate: QF1_AT, venue: 'Mercedes-Benz Stadium', outlet: 'ABC/ESPN' },
        { slot: 'CH', bowlName: 'National Championship', startDate: new Date('2026-01-20T00:30:00Z'), venue: 'Hard Rock Stadium' }
    ] });

    test('a placeholder slot carries its bowl, kickoff, venue and TV — and stays unlinked', async () => {
        await schedule();
        const res = await get(GRAHAM);
        const qf1 = res.body.games.find(g => g.round === 'quarterfinal' && g.roundOrder === 1);
        expect(qf1.gameId).toBeNull();
        expect(qf1.game).toBeNull();
        expect(qf1.bowlName).toBe('Peach Bowl');
        expect(qf1.scheduled).toEqual({ startDate: QF1_AT.toISOString(), venue: 'Mercedes-Benz Stadium', outlet: 'ABC/ESPN' });
        const ch = res.body.games.find(g => g.round === 'championship');
        expect(ch.scheduled.venue).toBe('Hard Rock Stadium');
        // A slot with nothing entered draws as before.
        const qf2 = res.body.games.find(g => g.round === 'quarterfinal' && g.roundOrder === 2);
        expect(qf2.scheduled).toBeNull();
        expect(qf2.bowlName).toBeNull();
    });

    test('a first-round winner moves up into its quarterfinal once final', async () => {
        await schedule();
        await Game.insertMany(gameDocsThrough('first_round'));
        const res = await get(GRAHAM);
        const fr = derived.games.find(g => g.round === 'first_round' && g.teams.some(t => t.seed === 8));
        const winner = RESULTS[fr.bracketSlot];
        const qf1 = res.body.games.find(g => g.round === 'quarterfinal' && g.roundOrder === 1);
        expect(qf1.teams.map(t => t && t.school)).toEqual([winner, bySeed(res.body, 1).school]);
        // Enriched like any team on the page.
        expect(qf1.teams[0].logos).toEqual([`http://x/${idOf[winner]}.png`]);
    });

    test('no schedule on file: no scheduled block anywhere', async () => {
        const res = await get(GRAHAM);
        expect(res.body.games.every(g => g.scheduled === null)).toBe(true);
    });

    test('PUT stores it; GET hands back every slot in Eastern time', async () => {
        const put = await request(app).put(`/playoffs/cfp-schedule/${SEASON}`).send({ slots: [
            { slot: 'QF3', bowlName: 'Fiesta Bowl', date: '2025-12-30', time: '19:30', venue: 'State Farm Stadium', outlet: 'TNT' },
            { slot: 'SF1', bowlName: '', date: '', time: '', venue: '', outlet: '' }
        ] });
        expect(put.status).toBe(200);
        expect(put.body.saved).toBe(1);
        const doc = await CfpSchedule.findOne({ season: SEASON }).lean();
        expect(doc.slots[0].startDate.toISOString()).toBe('2025-12-31T00:30:00.000Z');

        const res = await request(app).get(`/playoffs/cfp-schedule/${SEASON}`);
        expect(res.body.slots.map(r => r.slot)).toEqual(['QF1', 'QF2', 'QF3', 'QF4', 'SF1', 'SF2', 'CH']);
        expect(res.body.slots[2]).toEqual({ slot: 'QF3', label: 'Quarterfinal · 2 seed vs 7/10 winner',
            bowlName: 'Fiesta Bowl', date: '2025-12-30', time: '19:30', venue: 'State Farm Stadium', outlet: 'TNT' });
        expect(res.body.slots[0]).toMatchObject({ bowlName: '', date: '', time: '' });
    });

    test('PUT replaces the whole schedule: a cleared row is removed', async () => {
        await schedule();
        await request(app).put(`/playoffs/cfp-schedule/${SEASON}`).send({ slots: [{ slot: 'CH', bowlName: 'National Championship' }] });
        const doc = await CfpSchedule.findOne({ season: SEASON }).lean();
        expect(doc.slots.map(e => e.slot)).toEqual(['CH']);
    });

    test('a bad kickoff is a 400 and saves nothing', async () => {
        await schedule();
        const put = await request(app).put(`/playoffs/cfp-schedule/${SEASON}`).send({ slots: [
            { slot: 'QF1', bowlName: 'Peach Bowl', date: '2026-01-01', time: '' }] });
        expect(put.status).toBe(400);
        expect(put.body.message).toMatch(/QF1/);
        const doc = await CfpSchedule.findOne({ season: SEASON }).lean();
        expect(doc.slots).toHaveLength(2);
    });

    test('a PUT without a slots array is a 400 and clears nothing', async () => {
        await schedule();
        for (const body of [{}, { slots: 'x' }]) {
            const put = await request(app).put(`/playoffs/cfp-schedule/${SEASON}`).send(body);
            expect(put.status).toBe(400);
        }
        expect((await CfpSchedule.findOne({ season: SEASON }).lean()).slots).toHaveLength(2);
    });

    test('a kickoff in the wrong year is a 400', async () => {
        const put = await request(app).put(`/playoffs/cfp-schedule/${SEASON}`).send({ slots: [
            { slot: 'CH', bowlName: 'National Championship', date: '2025-01-19', time: '19:30' }] });
        expect(put.status).toBe(400);
        expect(put.body.message).toMatch(/isn't in the 2025 postseason/);
    });

    test('a malformed season is a 400 either way', async () => {
        expect((await request(app).get('/playoffs/cfp-schedule/20x5')).status).toBe(400);
        expect((await request(app).put('/playoffs/cfp-schedule/20x5').send({ slots: [] })).status).toBe(400);
    });
});
