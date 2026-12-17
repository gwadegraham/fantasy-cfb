// The hand-entered CFP schedule for the 24-team field (2027+). Quarterfinals,
// semifinals and the title game are still at the bowls and still entered by
// hand; what changes is who feeds a quarterfinal: two Second Round winners,
// not a bye seed and a first-round winner.

const {
    SLOTS, SLOTS_24, slotsFor, slotLabel, normalizeSlots, placeholderGames
} = require('../modules/cfp-schedule');

const team = (seed) => ({ teamId: 1000 + seed, school: 'S' + seed, seed, firstRoundBye: seed <= 8 });
const participants = Array.from({ length: 24 }, (_, i) => team(i + 1));
const final = (id, home, away, homeWins) => ({
    id, seasonType: 'postseason', notes: 'College Football Playoff', completed: true,
    homeId: 1000 + home, awayId: 1000 + away,
    homePoints: homeWins ? 30 : 10, awayPoints: homeWins ? 10 : 30, startDate: '2027-12-12T00:00:00Z'
});
const schedule = { season: 2027, slots: [
    { slot: 'QF1', bowlName: 'Rose Bowl', startDate: new Date('2028-01-01T21:00:00Z') },
    { slot: 'SF1', bowlName: 'Orange Bowl', startDate: new Date('2028-01-09T00:30:00Z') }
] };

describe('the slots by season', () => {
    test('2027 uses the 24-team slots; 2026 the 12-team ones', () => {
        expect(slotsFor(2027)).toBe(SLOTS_24);
        expect(slotsFor(2026)).toBe(SLOTS);
        expect(slotsFor(undefined)).toBe(SLOTS);
    });

    test('a 2027 quarterfinal is labelled by its two sides', () => {
        expect(slotLabel('QF1', 2027)).toBe("Quarterfinal · 1 seed's side vs 8 seed's side");
        expect(slotLabel('QF1', 2026)).toBe('Quarterfinal · 1 seed vs 8/9 winner');
    });

    test('saving a 2027 schedule keeps the 24-team slots, in order', () => {
        const { slots, errors } = normalizeSlots([
            { slot: 'SF1', bowlName: 'Orange Bowl' },
            { slot: 'QF2', bowlName: 'Sugar Bowl' }
        ], 2027);
        expect(errors).toEqual([]);
        expect(slots.map(s => s.slot)).toEqual(['QF2', 'SF1']);
    });
});

describe('a 2027 quarterfinal placeholder', () => {
    test('before any game: both sides are Second Round labels, better seed on the bottom', () => {
        const [qf1] = placeholderGames({ schedule, participants, games: [], season: 2027 });
        expect(qf1.slot).toBe('QF1');
        expect(qf1.sides.map(s => s.label)).toEqual(['S8 / S9–S24 winner', 'S1 / S16–S17 winner']);
        // Everyone who can still reach it: seeds 1, 16, 17 and 8, 9, 24.
        expect(qf1.contenders.map(id => id - 1000).sort((a, b) => a - b)).toEqual([1, 8, 9, 16, 17, 24]);
    });

    test('a decided Second Round game puts its winner on that side', () => {
        const games = [final(1, 16, 17, true), final(2, 1, 16, true)];
        const [qf1] = placeholderGames({ schedule, participants, games, season: 2027 });
        expect(qf1.sides[1]).toMatchObject({ teamId: 1001, school: 'S1' });
        expect(qf1.sides[0].label).toBe('S8 / S9–S24 winner');
    });

    test('a decided first-round game narrows the label and the contenders', () => {
        const games = [final(1, 16, 17, false)];   // 17 wins at 16
        const [qf1] = placeholderGames({ schedule, participants, games, season: 2027 });
        expect(qf1.sides[1].label).toBe('S1 / S17 winner');
        expect(qf1.contenders).not.toContain(1016);
    });

    // The Scores tab reads the schedule with a projection that drops `season`.
    test('a schedule read without its season still gets the 24-team slots from the argument', () => {
        const bare = { slots: schedule.slots };
        const [qf1] = placeholderGames({ schedule: bare, participants, games: [], season: 2027 });
        expect(qf1.sides[1].label).toBe('S1 / S16–S17 winner');
    });
});
