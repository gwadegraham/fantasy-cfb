// What a team was RANKED when a game was played (#316).
//
// Everything in the basketball model rests on this: the quadrant bands are
// rank thresholds, and scores are banked at TIME OF PLAY, so a rank that is
// wrong on the night is wrong forever.
//
// The blend RAMP is provisional — the real curve is a November measurement
// (#318). So these tests pin the PROPERTIES the ramp must have, not the
// numbers it currently produces: a test that asserts 0.67 in week 4 would
// have to be rewritten by the person doing the measuring, and would tell
// them nothing about what they are allowed to change.

const { useMongo } = require('./helpers/mongo');
const {
    ranksFor, blendRanks, blendWeight, preseasonRanks, liveRanks, netRanks, torvikRanks, latestTorvik, torvikField, torvikInSeason, torvikFieldsForWeeks, torvikWeeks, _resetThinLog,
    FULLY_PRESEASON, FULLY_LIVE
} = require('../modules/hoops-ranks');
const HoopsRating = require('../models/hoopsRating');
const HoopsNetRank = require('../models/hoopsNetRank');
const HoopsTorvikRank = require('../models/hoopsTorvikRank');
const { latestNetWeek } = require('../modules/hoops-ranks');
const HoopsTeam = require('../models/hoopsTeam');

const SEASON = 2027;

describe('the blend ramp', () => {
    test('starts fully on the preseason number', () => {
        expect(blendWeight(0)).toBe(1);
        expect(blendWeight(1)).toBe(1);
        expect(blendWeight(FULLY_PRESEASON)).toBe(1);
    });

    test('ends fully on the live number, and stays there', () => {
        expect(blendWeight(FULLY_LIVE)).toBe(0);
        expect(blendWeight(FULLY_LIVE + 1)).toBe(0);
        expect(blendWeight(40)).toBe(0);
    });

    test('never leaves 0..1, and never goes back up', () => {
        // The two properties that make it a handover rather than a wobble.
        let last = 1;
        for (let w = 0; w <= 40; w++) {
            const v = blendWeight(w);
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(1);
            expect(v).toBeLessThanOrEqual(last);
            last = v;
        }
    });

    test('actually hands over, rather than cutting over on one week', () => {
        // A hard cutover moves every team's rank on one arbitrary week. The
        // point of the ramp is that no single week does all the moving.
        const partial = [];
        for (let w = 0; w <= 40; w++) {
            const v = blendWeight(w);
            if (v > 0 && v < 1) partial.push(w);
        }
        expect(partial.length).toBeGreaterThanOrEqual(3);
    });

    test('a junk week is treated as preseason', () => {
        // The safest end: the preseason number is the one we are sure of.
        for (const w of [undefined, null, NaN, 'x', -5]) expect(blendWeight(w)).toBe(1);
    });
});

describe('blending two rankings', () => {
    // Averaging two ranks gives a SCORE, not a ranking — ties and fractions,
    // where the quadrant bands are integer thresholds over a dense field.
    const pre = { 1: 1, 2: 2, 3: 3 };
    const live = { 1: 3, 2: 1, 3: 2 };

    test('weight 1 is the preseason ranking exactly', () => {
        expect(blendRanks(pre, live, 1)).toEqual({ 1: 1, 2: 2, 3: 3 });
    });

    test('weight 0 is the live ranking exactly', () => {
        expect(blendRanks(pre, live, 0)).toEqual({ 1: 3, 2: 1, 3: 2 });
    });

    test('in between, it re-ranks on the blended score', () => {
        // team2 blends to 1.5, team1 to 2.0, team3 to 2.5.
        expect(blendRanks(pre, live, 0.5)).toEqual({ 2: 1, 1: 2, 3: 3 });
    });

    test('the output is always a dense 1..N with no ties or gaps', () => {
        // Because the bands are thresholds: a gap shifts every team below it
        // into a worse quadrant.
        for (const w of [0, 0.25, 0.5, 0.75, 1]) {
            const out = blendRanks({ 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 }, { 1: 5, 2: 1, 3: 4, 4: 2, 5: 3 }, w);
            const ranks = Object.values(out).sort((a, b) => a - b);
            expect(ranks).toEqual([1, 2, 3, 4, 5]);
        }
    });

    test('a team only one source knows keeps its own rank as its score', () => {
        // A team CBBD has not rated yet should slide, not vanish into Q4 —
        // and not be PROMOTED either. Asserting only that the keys survive
        // missed the version that scored a one-sided team as w*rank, which
        // halves it and jumps the team up the field.
        const out = blendRanks({ 1: 1, 9: 2 }, { 1: 2, 7: 1 }, 0.5);
        // team1 blends to 1.5; team9 keeps 2; team7 keeps 1.
        expect(out).toEqual({ 7: 1, 1: 2, 9: 3 });
    });

    test('two teams on the same score rank by id, every time', () => {
        // A quadrant boundary can fall between them, so the order has to be
        // a property of the inputs rather than of insertion order.
        //
        // An earlier comment here claimed this could not be falsified. That
        // was wrong: the id set is the preseason keys followed by the
        // live-ONLY keys appended, so a team only the live source knows
        // arrives out of numeric order and a stable sort keeps it there.
        const a = blendRanks({ 5: 1, 3: 1 }, { 5: 1, 3: 1 }, 0.5);
        const b = blendRanks({ 3: 1, 5: 1 }, { 3: 1, 5: 1 }, 0.5);
        expect(a).toEqual(b);
        expect(a).toEqual({ 3: 1, 5: 2 });

        // The case that actually exercises the comparator: team 9 is known
        // only to the preseason source and team 2 only to the live one, so
        // the array arrives as [9, 2] and the tie must still rank 2 first.
        expect(blendRanks({ 9: 1 }, { 2: 1 }, 0.5)).toEqual({ 2: 1, 9: 2 });
    });

    test('a team both sources list as junk is left out entirely', () => {
        // Not ranked last — left out. quadrantFor reads an absent rank as
        // Q4 anyway, and inventing a rank for a team nobody rated would put
        // a real team behind it.
        // Number(null) and Number('') are both 0, which is finite — so the
        // obvious check read a missing rank as rank ZERO, which sorts
        // FIRST. A team nobody had rated came out of the blend as the best
        // team in the country, and every win over it as a Q1.
        const out = blendRanks({ 1: 1, 2: null, 3: 'x', 4: '' }, { 1: 2, 2: undefined, 3: NaN, 4: 0 }, 0.5);
        expect(Object.keys(out)).toEqual(['1']);
    });

    test('empty inputs give an empty ranking rather than throwing', () => {
        expect(blendRanks({}, {}, 0.5)).toEqual({});
        expect(blendRanks(null, null, 0.5)).toEqual({});
    });

    test('one side missing entirely is the other side’s ranking', () => {
        // Not the same as the empty case: here the loop actually runs with a
        // null on one side, which is the shape a season with no Torvik paste
        // (or no refresh yet) produces.
        expect(blendRanks(null, { 1: 2, 2: 1 }, 0.5)).toEqual({ 2: 1, 1: 2 });
        expect(blendRanks({ 1: 2, 2: 1 }, null, 0.5)).toEqual({ 2: 1, 1: 2 });
        expect(blendRanks(undefined, { 7: 1 }, 1)).toEqual({ 7: 1 });
    });

    test('a weight outside 0..1 is clamped', () => {
        // Needs inputs where EXTRAPOLATION actually reorders. Above a weight
        // of 1 the live rank carries a negative coefficient, so a team the
        // live number hates gets pushed to the FRONT. With the first fixture
        // the flip happened to preserve the order and this test could not
        // fail either way.
        const a = { 1: 1, 2: 2 };
        const b = { 1: 1, 2: 100 };
        expect(blendRanks(a, b, 5)).toEqual({ 1: 1, 2: 2 });
        expect(blendRanks(a, b, 5)).toEqual(blendRanks(a, b, 1));
        expect(blendRanks(a, b, -5)).toEqual(blendRanks(a, b, 0));
    });
});

describe('reading the ranking for a week', () => {
    useMongo();

    const team = (id, rank) => ({
        id, season: SEASON, school: `T${id}`,
        preseason: { rank, source: 'torvik-test' }
    });
    const rating = (teamId, week, rank) => ({
        season: SEASON, week, teamId, rank, source: 'cbbd-adjusted'
    });

    test('with nothing stored, it is Torvik all the way', async () => {
        await HoopsTeam.create([team(1, 1), team(2, 2), team(3, 3)]);
        const out = await ranksFor(SEASON, 1);
        expect(out.source).toBe('torvik');
        expect(out.ranks).toEqual({ 1: 1, 2: 2, 3: 3 });
    });

    test('a team with no preseason rank is simply absent', async () => {
        // Absent, not rank 0 — quadrantFor reads an unusable rank as Q4,
        // which is the right answer for a team nobody has rated.
        await HoopsTeam.create([team(1, 1), { id: 2, season: SEASON, school: 'T2' }]);
        expect(await preseasonRanks(SEASON)).toEqual({ 1: 1 });
    });

    test('once the live rows are in and the ramp is done, it is CBBD', async () => {
        await HoopsTeam.create([team(1, 1), team(2, 2)]);
        await HoopsRating.create([rating(1, FULLY_LIVE, 2), rating(2, FULLY_LIVE, 1)]);
        const out = await ranksFor(SEASON, FULLY_LIVE);
        expect(out.source).toBe('cbbd-adjusted');
        expect(out.ranks).toEqual({ 1: 2, 2: 1 });
    });

    test('and in between it says so', async () => {
        await HoopsTeam.create([team(1, 1), team(2, 2), team(3, 3)]);
        const mid = Math.floor((FULLY_PRESEASON + FULLY_LIVE) / 2);
        await HoopsRating.create([rating(1, mid, 3), rating(2, mid, 1), rating(3, mid, 2)]);
        const out = await ranksFor(SEASON, mid);
        expect(out.source).toBe('blended');
        expect(out.blendWeight).toBeGreaterThan(0);
        expect(out.blendWeight).toBeLessThan(1);
        expect(Object.values(out.ranks).sort()).toEqual([1, 2, 3]);
    });

    test('live rows that arrive before the ramp starts are ignored', async () => {
        // CBBD rates teams from day one, but two games in it is noise. Until
        // the ramp opens, the preseason number is the answer even though a
        // live one exists.
        await HoopsTeam.create([team(1, 1), team(2, 2)]);
        await HoopsRating.create([rating(1, FULLY_PRESEASON, 2), rating(2, FULLY_PRESEASON, 1)]);
        const out = await ranksFor(SEASON, FULLY_PRESEASON);
        expect(out.source).toBe('torvik');
        expect(out.ranks).toEqual({ 1: 1, 2: 2 });
    });

    test('a MISSED refresh falls back to the last week that has one', async () => {
        // The refresh runs weekly. A missed run must not drop every team to
        // Q4 for a whole week of games — last week's ranking is wrong by a
        // little, no ranking is wrong by everything.
        await HoopsTeam.create([team(1, 1), team(2, 2)]);
        await HoopsRating.create([rating(1, FULLY_LIVE, 2), rating(2, FULLY_LIVE, 1)]);
        const out = await ranksFor(SEASON, FULLY_LIVE + 3);
        expect(out.ranks).toEqual({ 1: 2, 2: 1 });
        // And it reports the staleness rather than hiding it.
        expect(out.staleWeek).toBe(FULLY_LIVE);
    });

    test('the fallback takes the LATEST earlier week, not the first', async () => {
        await HoopsTeam.create([team(1, 1), team(2, 2)]);
        await HoopsRating.create([
            rating(1, FULLY_LIVE, 1), rating(2, FULLY_LIVE, 2),
            rating(1, FULLY_LIVE + 1, 2), rating(2, FULLY_LIVE + 1, 1)
        ]);
        const out = await ranksFor(SEASON, FULLY_LIVE + 5);
        expect(out.ranks).toEqual({ 1: 2, 2: 1 });
        expect(out.staleWeek).toBe(FULLY_LIVE + 1);
    });

    test('a fresh week is not reported as stale', async () => {
        await HoopsTeam.create([team(1, 1)]);
        await HoopsRating.create([rating(1, FULLY_LIVE, 1)]);
        expect((await ranksFor(SEASON, FULLY_LIVE)).staleWeek).toBeNull();
    });

    test('ratings from ANOTHER season are never read', async () => {
        await HoopsTeam.create([team(1, 1), team(2, 2)]);
        await HoopsRating.create([
            { season: SEASON - 1, week: FULLY_LIVE, teamId: 1, rank: 99, source: 'cbbd-adjusted' }
        ]);
        const out = await ranksFor(SEASON, FULLY_LIVE);
        expect(out.source).toBe('torvik');
        expect(out.ranks).toEqual({ 1: 1, 2: 2 });
    });

    test('live rows with no preseason at all still rank', async () => {
        // A season whose Torvik paste never happened.
        await HoopsRating.create([rating(1, 3, 1), rating(2, 3, 2)]);
        const out = await ranksFor(SEASON, 3);
        expect(out.source).toBe('cbbd-adjusted');
        expect(out.ranks).toEqual({ 1: 1, 2: 2 });
    });

    test('live-only AND stale still reports which week it used', async () => {
        // No Torvik paste that season, and a missed refresh on top.
        await HoopsRating.create([rating(1, 3, 1), rating(2, 3, 2)]);
        const out = await ranksFor(SEASON, 6);
        expect(out.source).toBe('cbbd-adjusted');
        expect(out.staleWeek).toBe(3);
    });

    test('blended AND stale reports it too', async () => {
        // The combination that actually happens: the ramp is still running
        // when a weekly refresh is missed.
        await HoopsTeam.create([team(1, 1), team(2, 2), team(3, 3)]);
        const mid = Math.floor((FULLY_PRESEASON + FULLY_LIVE) / 2);
        await HoopsRating.create([
            rating(1, mid - 1, 3), rating(2, mid - 1, 1), rating(3, mid - 1, 2)
        ]);
        const out = await ranksFor(SEASON, mid);
        expect(out.source).toBe('blended');
        expect(out.staleWeek).toBe(mid - 1);
    });

    test('a PARTIALLY written week is ignored, not believed', async () => {
        // The documented fallback only catches a refresh that writes
        // nothing. A refresh that writes two rows and dies was accepted
        // wholesale — and that is far worse: past the ramp the Torvik
        // baseline is discarded entirely, so 363 teams go unranked, EVERY
        // win in the league becomes Q4, and the run logs
        // "ranks cbbd-adjusted" as if it were healthy.
        const all = [];
        for (let id = 1; id <= 10; id++) all.push(team(id, id));
        await HoopsTeam.create(all);
        await HoopsRating.create([rating(9, FULLY_LIVE, 1), rating(10, FULLY_LIVE, 2)]);

        const out = await ranksFor(SEASON, FULLY_LIVE);
        expect(out.source).toBe('torvik');
        expect(out.partialWeek).toBe(FULLY_LIVE);
        // Not the two-row map: the full Torvik field.
        expect(Object.keys(out.ranks)).toHaveLength(10);
        expect(out.ranks['1']).toBe(1);
    });

    test('a partial week does not promote its teams in the BLEND either', async () => {
        // A team Torvik has at #10 with a partial live rank of 1 would
        // blend to 5.5 and overtake real teams.
        const all = [];
        for (let id = 1; id <= 10; id++) all.push(team(id, id));
        await HoopsTeam.create(all);
        const mid = Math.floor((FULLY_PRESEASON + FULLY_LIVE) / 2);
        await HoopsRating.create([rating(10, mid, 1)]);

        const out = await ranksFor(SEASON, mid);
        expect(out.source).toBe('torvik');
        expect(out.ranks['10']).toBe(10);        // stays last
    });

    test('a week that covers the field IS believed', async () => {
        // The floor must not reject a healthy refresh.
        const all = [];
        for (let id = 1; id <= 10; id++) all.push(team(id, id));
        await HoopsTeam.create(all);
        await HoopsRating.create(all.map((t, i) => rating(i + 1, FULLY_LIVE, 10 - i)));
        const out = await ranksFor(SEASON, FULLY_LIVE);
        expect(out.source).toBe('cbbd-adjusted');
        expect(out.ranks['1']).toBe(10);
    });

    test('and nothing anywhere is an empty ranking, not a crash', async () => {
        const out = await ranksFor(SEASON, 5);
        expect(out.ranks).toEqual({});
        expect(out.source).toBe('torvik');
    });

    test('liveRanks reports the week it actually used', async () => {
        await HoopsRating.create([rating(1, 4, 1)]);
        expect(await liveRanks(SEASON, 4)).toMatchObject({ week: 4, stale: false });
        expect(await liveRanks(SEASON, 6)).toMatchObject({ week: 4, stale: true });
        expect(await liveRanks(SEASON, 2)).toMatchObject({ week: null });
    });
});

describe('the official NET takes over once it publishes (#533)', () => {
    useMongo();

    const team = (id, rank) => ({ id, season: SEASON, school: `T${id}`, preseason: { rank } });
    const rating = (teamId, week, rank) => ({ season: SEASON, week, teamId, rank, source: 'cbbd-adjusted' });
    const netRank = (teamId, week, rank) => ({ season: SEASON, week, teamId, rank });
    const field = () => HoopsTeam.create([team(1, 1), team(2, 2), team(3, 3), team(4, 4), team(5, 5)]);
    const netWeek = (week, ranks) => HoopsNetRank.create(ranks.map((r, i) => netRank(i + 1, week, r)));

    test('a week with NET rows is graded on the NET outright — over CBBD, and in the middle of the ramp', async () => {
        await field();
        const mid = Math.floor((FULLY_PRESEASON + FULLY_LIVE) / 2);
        await HoopsRating.create([1, 2, 3, 4, 5].map(id => rating(id, mid, id)));
        await netWeek(mid, [5, 4, 3, 2, 1]);
        expect(await ranksFor(SEASON, mid)).toEqual({
            ranks: { 1: 5, 2: 4, 3: 3, 4: 2, 5: 1 }, source: 'ncaa-net', blendWeight: 0, staleWeek: null, torvikWeek: null, notOnNet: 0
        });
    });

    test('a team the NET leaves out keeps its CBBD rank, else its Torvik rank — never unranked', async () => {
        // Ten teams; the NET ranks eight (the 80% floor), not 6 or 7.
        await HoopsTeam.create([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(id => team(id, id)));
        await HoopsRating.create([rating(6, 9, 40)]);                      // CBBD knows team 6
        await HoopsNetRank.create([1, 2, 3, 4, 5, 8, 9, 10].map((id, i) => netRank(id, 9, i + 1)));
        const out = await ranksFor(SEASON, 9);
        expect(out.source).toBe('ncaa-net');
        expect(out.ranks).toMatchObject({ 1: 1, 5: 5, 10: 8, 6: 40, 7: 7 });
        expect(out.notOnNet).toBe(2);
    });

    test('the NET rank wins over CBBD and Torvik for a team it ranks', async () => {
        await field();
        await HoopsRating.create([rating(1, 9, 300)]);
        await HoopsNetRank.create([1, 2, 3, 4, 5].map(id => netRank(id, 9, 6 - id)));
        expect((await ranksFor(SEASON, 9)).ranks['1']).toBe(5);
    });

    test('a week before the first NET week is untouched by it', async () => {
        await field();
        await netWeek(6, [5, 4, 3, 2, 1]);
        expect((await ranksFor(SEASON, 5)).source).toBe('torvik');
    });

    test('a later week the NET job missed stays on the latest NET week — no drop back to CBBD', async () => {
        await field();
        await netWeek(6, [5, 4, 3, 2, 1]);
        await HoopsRating.create([1, 2, 3, 4, 5].map(id => rating(id, 9, id)));
        const out = await ranksFor(SEASON, 9);
        expect(out.source).toBe('ncaa-net');
        expect(out.staleWeek).toBe(6);
        expect(out.ranks['5']).toBe(1);
    });

    test('a thin NET week is passed over for the whole week before it', async () => {
        await field();
        await netWeek(6, [5, 4, 3, 2, 1]);
        await HoopsNetRank.create([netRank(1, 7, 1)]);          // 1 of 5: a broken write
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const out = await ranksFor(SEASON, 7);
        expect(out).toMatchObject({ source: 'ncaa-net', staleWeek: 6 });
        expect(out.ranks['1']).toBe(5);
        expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/ignoring NET week 7 — only 1 of 5/));
        console.error.mockRestore();
    });

    test('a thin NET week is logged once per process, not on every read', async () => {
        _resetThinLog();
        await field();
        await netWeek(6, [5, 4, 3, 2, 1]);
        await HoopsNetRank.create([netRank(1, 7, 1)]);
        const err = jest.spyOn(console, 'error').mockImplementation(() => {});
        for (let i = 0; i < 3; i++) await ranksFor(SEASON, 7);
        expect(err.mock.calls.filter(c => /ignoring NET week 7/.test(c[0]))).toHaveLength(1);
        err.mockRestore();
    });

    test('one round of reads: the NET weeks and the CBBD week are asked for before the preseason field answers', async () => {
        await field();
        await netWeek(6, [5, 4, 3, 2, 1]);
        let release;
        const gate = new Promise(r => { release = r; });
        const realFind = HoopsTeam.find.bind(HoopsTeam);
        jest.spyOn(HoopsTeam, 'find').mockImplementation((...a) => {
            const q = realFind(...a);
            return { lean: () => gate.then(() => q.lean()) };
        });
        const agg = jest.spyOn(HoopsNetRank, 'aggregate');
        const cbbd = jest.spyOn(HoopsRating, 'find');
        const pending = ranksFor(SEASON, 6);
        await new Promise(r => setTimeout(r, 20));
        expect(agg).toHaveBeenCalledTimes(1);
        expect(cbbd).toHaveBeenCalled();
        release();
        expect((await pending).source).toBe('ncaa-net');
        // netRanks used the weeks already fetched, not a second aggregate.
        expect(agg).toHaveBeenCalledTimes(1);
        jest.restoreAllMocks();
    });

    test('with only thin NET weeks, the week falls through to CBBD and Torvik as before', async () => {
        await field();
        await HoopsNetRank.create([netRank(1, FULLY_LIVE, 1)]);
        await HoopsRating.create([1, 2, 3, 4, 5].map(id => rating(id, FULLY_LIVE, 6 - id)));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        expect((await ranksFor(SEASON, FULLY_LIVE)).source).toBe('cbbd-adjusted');
        console.error.mockRestore();
    });

    test('with no preseason field to measure by, any NET rows count', async () => {
        await HoopsNetRank.create([netRank(7, 3, 1)]);
        expect(await ranksFor(SEASON, 3)).toMatchObject({ ranks: { 7: 1 }, source: 'ncaa-net' });
    });

    test('another season\'s NET is never read', async () => {
        await field();
        await HoopsNetRank.create([1, 2, 3, 4, 5].map(id => Object.assign(netRank(id, 3, id), { season: SEASON - 1 })));
        expect((await ranksFor(SEASON, 3)).source).not.toBe('ncaa-net');
    });

    test('latestNetWeek: the newest WHOLE week, the one scoring would use, null before any', async () => {
        await field();
        expect(await latestNetWeek(SEASON)).toBeNull();
        expect(await latestNetWeek('x')).toBeNull();
        await netWeek(6, [5, 4, 3, 2, 1]);
        await HoopsNetRank.create([netRank(1, 7, 1)]);                 // thin
        jest.spyOn(console, 'error').mockImplementation(() => {});
        expect(await latestNetWeek(SEASON)).toBe(6);
        console.error.mockRestore();
    });

    test('netRanks: null for an unreadable season or week; fetches its own weeks when not handed them', async () => {
        expect(await netRanks('x', 3, 0)).toBeNull();
        expect(await netRanks(SEASON, undefined, 0)).toBeNull();
        await HoopsNetRank.create([netRank(7, 3, 1)]);
        expect(await netRanks(SEASON, 4, 0)).toEqual({ ranks: { 7: 1 }, week: 3, stale: true });
    });

});

describe('Torvik stays current: the weekly snapshot is the Torvik side', () => {
    useMongo();

    // Preseason 1..5 best-first; snapshots reorder it so a test can tell
    // which ranking was read.
    const team = (id, rank) => ({ id, season: SEASON, school: `T${id}`, preseason: { rank } });
    const field = () => HoopsTeam.create([1, 2, 3, 4, 5].map(id => team(id, id)));
    const torvikWeek = (week, ranks, season = SEASON) =>
        HoopsTorvikRank.create(ranks.map((r, i) => ({ season, week, teamId: i + 1, rank: r })));
    const REVERSED = [5, 4, 3, 2, 1];

    test('week 1 is graded on the snapshot filed for it, not the preseason import', async () => {
        await field();
        await torvikWeek(1, REVERSED);
        const out = await ranksFor(SEASON, 1);
        expect(out).toMatchObject({ source: 'torvik', blendWeight: 1, torvikWeek: 1 });
        expect(out.ranks).toEqual({ 1: 5, 2: 4, 3: 3, 4: 2, 5: 1 });
    });

    test('with no snapshot at all, it is the preseason import, and says so', async () => {
        await field();
        const out = await ranksFor(SEASON, 1);
        expect(out.torvikWeek).toBeNull();
        expect(out.ranks).toEqual({ 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 });
    });

    test('a week the job missed uses the latest EARLIER snapshot', async () => {
        await field();
        await torvikWeek(1, [1, 2, 3, 4, 5]);
        await torvikWeek(2, REVERSED);
        const out = await ranksFor(SEASON, 3);
        expect(out.torvikWeek).toBe(2);
        expect(out.ranks['5']).toBe(1);
    });

    test('a LATER snapshot is never read for an earlier week — that would be hindsight', async () => {
        await field();
        await torvikWeek(2, REVERSED);
        const out = await ranksFor(SEASON, 1);
        expect(out.torvikWeek).toBeNull();
        expect(out.ranks['1']).toBe(1);
    });

    test('a thin snapshot is passed over for the whole one before it', async () => {
        await field();
        await torvikWeek(1, REVERSED);
        await HoopsTorvikRank.create({ season: SEASON, week: 2, teamId: 1, rank: 1 });
        const out = await ranksFor(SEASON, 2);
        expect(out.torvikWeek).toBe(1);
        expect(out.ranks['1']).toBe(5);
    });

    test('another season\'s snapshot is never read', async () => {
        await field();
        await torvikWeek(1, REVERSED, SEASON - 1);
        expect((await ranksFor(SEASON, 1)).torvikWeek).toBeNull();
    });

    test('in the ramp, the snapshot is what blends with CBBD', async () => {
        await field();
        const mid = Math.floor((FULLY_PRESEASON + FULLY_LIVE) / 2);
        await torvikWeek(mid, REVERSED);
        await HoopsRating.create([1, 2, 3, 4, 5].map(id => ({ season: SEASON, week: mid, teamId: id, rank: 6 - id, source: 'cbbd-adjusted' })));
        // Both sources agree on the reversed order, so the blend must too;
        // blended against the preseason import it would come out mixed.
        const out = await ranksFor(SEASON, mid);
        expect(out).toMatchObject({ source: 'blended', torvikWeek: mid });
        expect(out.ranks).toEqual({ 1: 5, 2: 4, 3: 3, 4: 2, 5: 1 });
    });

    test('a team the NET leaves out falls back to the snapshot, not the preseason import', async () => {
        await field();
        await torvikWeek(9, REVERSED);
        await HoopsNetRank.create([1, 2, 3, 4].map(id => ({ season: SEASON, week: 9, teamId: id, rank: id })));
        const out = await ranksFor(SEASON, 9);
        expect(out.source).toBe('ncaa-net');
        expect(out.ranks['5']).toBe(1);
    });

    test('the draft\'s preseason ranks are still the import', async () => {
        await field();
        await torvikWeek(1, REVERSED);
        expect(await preseasonRanks(SEASON)).toEqual({ 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 });
    });

    test('torvikRanks: null for an unreadable season or week; fetches its own weeks when not handed them', async () => {
        await torvikWeek(1, REVERSED);
        expect(await torvikRanks('x', 1, 5)).toBeNull();
        expect(await torvikRanks(SEASON, 'x', 5)).toBeNull();
        expect(await torvikRanks(SEASON, 1, 0)).toEqual({ ranks: { 1: 5, 2: 4, 3: 3, 4: 2, 5: 1 }, week: 1 });
    });
});

// What the T-Rank chip and the game preview show: Torvik TODAY. The pages
// used to read the October preseason import, a month stale by December.
describe('latestTorvik: the T-Rank to display', () => {
    useMongo();
    const field = () => HoopsTeam.create([1, 2, 3, 4, 5].map(id => ({ id, season: SEASON, school: `T${id}`, preseason: { rank: id } })));
    const torvikWeek = (week, ranks, season = SEASON) =>
        HoopsTorvikRank.create(ranks.map((r, i) => ({ season, week, teamId: i + 1, rank: r, adjOE: 100 + r, adjDE: 90 + r })));

    test('the NEWEST whole snapshot, with its efficiencies and week', async () => {
        await field();
        await torvikWeek(1, [1, 2, 3, 4, 5]);
        await torvikWeek(6, [5, 4, 3, 2, 1]);
        // Team 1 is rank 5: adjOE 105 is the BEST offense (higher is
        // better), adjDE 95 the WORST defense (lower is better), places in
        // the whole field of five, not among the two asked for.
        expect(await latestTorvik(SEASON, [1, 5])).toEqual({
            1: { rank: 5, adjOE: 105, adjDE: 95, barthag: null, oeRank: 1, deRank: 5, ratedTeams: 5, week: 6 },
            5: { rank: 1, adjOE: 101, adjDE: 91, barthag: null, oeRank: 5, deRank: 1, ratedTeams: 5, week: 6 }
        });
    });

    test('a thin newest week is passed over for the whole one before it', async () => {
        await field();
        await torvikWeek(5, [5, 4, 3, 2, 1]);
        await HoopsTorvikRank.create({ season: SEASON, week: 6, teamId: 1, rank: 2 });
        expect((await latestTorvik(SEASON, [1]))['1']).toMatchObject({ rank: 5, week: 5 });
    });

    test('{} with no snapshot, for another season, or unreadable input', async () => {
        await field();
        await torvikWeek(3, [5, 4, 3, 2, 1], SEASON - 1);
        expect(await latestTorvik(SEASON, [1])).toEqual({});
        expect(await latestTorvik('x', [1])).toEqual({});
        expect(await latestTorvik(SEASON, [])).toEqual({});
        expect(await latestTorvik(SEASON)).toEqual({});
    });

    test('a snapshot row with no efficiencies reads them as null', async () => {
        await HoopsTorvikRank.create({ season: SEASON, week: 2, teamId: 1, rank: 7 });
        expect(await latestTorvik(SEASON, [1])).toEqual({
            1: { rank: 7, adjOE: null, adjDE: null, barthag: null, oeRank: null, deRank: null, ratedTeams: 0, week: 2 }
        });
    });

    test('carries barthag for the win probability', async () => {
        await HoopsTorvikRank.create({ season: SEASON, week: 2, teamId: 1, rank: 7, barthag: 0.91 });
        expect((await latestTorvik(SEASON, [1]))['1'].barthag).toBe(0.91);
    });
});

// The whole field the projections rate games on.
describe('torvikField and torvikFieldsForWeeks: the projections\' ratings', () => {
    useMongo();
    const field = () => HoopsTeam.create([1, 2, 3, 4, 5].map(id => ({ id, season: SEASON, school: `T${id}`, preseason: { rank: id } })));
    // barthag tags the WEEK, so a test can tell which snapshot was read.
    const snap = (week, n = 5) => HoopsTorvikRank.create([1, 2, 3, 4, 5].slice(0, n)
        .map(id => ({ season: SEASON, week, teamId: id, rank: id, barthag: week / 100, adjOE: 110, adjDE: 95 })));

    test('torvikField: the newest whole snapshot, every team', async () => {
        await field();
        await snap(2);
        await snap(6);
        const f = await torvikField(SEASON);
        expect(f.week).toBe(6);
        expect(Object.keys(f.byTeam)).toHaveLength(5);
        expect(f.byTeam['3']).toEqual({ rank: 3, adjOE: 110, adjDE: 95, barthag: 0.06 });
    });

    test('torvikField: upToWeek caps it, a thin week is passed over, null with nothing whole', async () => {
        await field();
        await snap(2);
        await snap(4, 1);
        await snap(6);
        expect((await torvikField(SEASON, { upToWeek: 5 })).week).toBe(2);
        expect(await torvikField(SEASON, { upToWeek: 1 })).toBeNull();
        expect(await torvikField('x')).toBeNull();
    });

    test('torvikFieldsForWeeks: each week its own snapshot, else the newest whole one before it', async () => {
        await field();
        await snap(2);
        await snap(4);
        const out = await torvikFieldsForWeeks(SEASON, [1, 2, 3, 4, 5, 5]);
        expect(Object.keys(out).sort()).toEqual(['2', '3', '4', '5']);   // week 1: no snapshot reaches it
        expect(await torvikFieldsForWeeks(SEASON, [1])).toEqual({});
        expect(out['2']['1'].barthag).toBe(0.02);
        expect(out['3']['1'].barthag).toBe(0.02);
        expect(out['4']['1'].barthag).toBe(0.04);
        expect(out['5']['1'].barthag).toBe(0.04);
    });

    test('torvikInSeason: null while the newest snapshot is week 1 (pre-tip), the field from week 2', async () => {
        await field();
        await snap(1);
        expect(await torvikInSeason(SEASON)).toBeNull();
        expect((await torvikField(SEASON)).week).toBe(1);
        await snap(2);
        expect((await torvikInSeason(SEASON)).week).toBe(2);
    });

    test('torvikFieldsForWeeks: teamIds limits the rows; a shared weeks answer is used as given', async () => {
        await field();
        await snap(2);
        await snap(4);
        const weeks = await torvikWeeks(SEASON, 99);
        const out = await torvikFieldsForWeeks(SEASON, [3, 4], { teamIds: [1, '2', 'x'], weeks });
        expect(Object.keys(out['3']).sort()).toEqual(['1', '2']);
        expect(out['4']['2'].barthag).toBe(0.04);
        // Handed weeks that stop at 2, week 4 reads week 2's snapshot.
        const capped = await torvikFieldsForWeeks(SEASON, [4], { weeks: weeks.filter(w => w._id <= 2) });
        expect(capped['4']['1'].barthag).toBe(0.02);
    });

    test('torvikFieldsForWeeks: a thin week falls back to the whole one before it; {} for no weeks or a bad season', async () => {
        await field();
        await snap(2);
        await snap(3, 1);
        expect((await torvikFieldsForWeeks(SEASON, [3]))['3']['1'].barthag).toBe(0.02);
        expect(await torvikFieldsForWeeks(SEASON, [])).toEqual({});
        expect(await torvikFieldsForWeeks(SEASON)).toEqual({});
        expect(await torvikFieldsForWeeks('x', [3])).toEqual({});
    });
});

describe('the ranking feeds quadrants end to end', () => {
    useMongo();
    const { quadrantFor } = require('../modules/hoops-quadrants');

    test('a preseason #20 is a home Q1, a preseason #200 is a home Q4', async () => {
        await HoopsTeam.create([
            { id: 1, season: SEASON, school: 'Good', preseason: { rank: 20 } },
            { id: 2, season: SEASON, school: 'Bad', preseason: { rank: 200 } }
        ]);
        const { ranks } = await ranksFor(SEASON, 1);
        expect(quadrantFor(ranks['1'], 'home')).toBe(1);
        expect(quadrantFor(ranks['2'], 'home')).toBe(4);
    });
});
