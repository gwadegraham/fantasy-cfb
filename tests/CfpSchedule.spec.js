// modules/cfp-schedule.js: the hand-entered QF / SF / title-game schedule.
// Pure unit — no Mongo.

const {
    SLOTS, slotLabel, easternToUtc, utcToEastern, normalizeSlots,
    realGameFor, coveredSlots, placeholderGames, winnerId
} = require('../modules/cfp-schedule');

describe('easternToUtc', () => {
    test('a December kickoff is Eastern standard time (UTC-5)', () => {
        expect(easternToUtc('2026-12-30', '19:30').toISOString()).toBe('2026-12-31T00:30:00.000Z');
    });
    test('a September kickoff is Eastern daylight time (UTC-4)', () => {
        expect(easternToUtc('2026-09-05', '12:00').toISOString()).toBe('2026-09-05T16:00:00.000Z');
    });
    test('noon on New Year\'s Day', () => {
        expect(easternToUtc('2027-01-01', '12:00').toISOString()).toBe('2027-01-01T17:00:00.000Z');
    });
    test.each([
        ['', '19:30'], ['2026-12-30', ''], ['12/30/2026', '19:30'],
        ['2026-12-30', '7:30 PM'], ['2026-12-30', '24:00'], ['2026-12-30', '19:60']
    ])('null on %p %p', (d, t) => {
        expect(easternToUtc(d, t)).toBeNull();
    });
    test('round-trips through utcToEastern', () => {
        expect(utcToEastern(easternToUtc('2027-01-25', '19:30'))).toEqual({ date: '2027-01-25', time: '19:30' });
    });
    test('utcToEastern of nothing is blank', () => {
        expect(utcToEastern(null)).toEqual({ date: '', time: '' });
    });
});

describe('slotLabel', () => {
    test('names the seeds, not the teams', () => {
        expect(slotLabel('QF1')).toBe('Quarterfinal · 1 seed vs 8/9 winner');
        expect(slotLabel('SF2')).toBe('Semifinal · QF3 + QF4 winners');
        expect(slotLabel('CH')).toBe('National Championship');
        expect(slotLabel('XX')).toBe('XX');
    });
    test('QF1..QF4 follow the draw: 1, 4, 2, 3', () => {
        expect(SLOTS.filter(s => s.bye).map(s => s.bye)).toEqual([1, 4, 2, 3]);
    });
});

describe('normalizeSlots', () => {
    test('keeps a full row, trimmed, with the kickoff converted from Eastern', () => {
        const { slots, errors } = normalizeSlots([{ slot: 'QF3', bowlName: ' Fiesta Bowl ', date: '2026-12-30',
            time: '19:30', venue: 'State Farm Stadium', outlet: 'TNT/truTV' }]);
        expect(errors).toEqual([]);
        expect(slots).toEqual([{ slot: 'QF3', bowlName: 'Fiesta Bowl',
            startDate: new Date('2026-12-31T00:30:00Z'), venue: 'State Farm Stadium', outlet: 'TNT/truTV' }]);
    });
    test('drops blank rows, unknown slots and repeats; sorts into draw order', () => {
        const { slots } = normalizeSlots([
            { slot: 'CH', bowlName: 'National Championship' },
            { slot: 'QF2', bowlName: '', date: '', time: '', venue: ' ', outlet: '' },
            { slot: 'ZZ', bowlName: 'Nope' },
            { slot: 'QF1', bowlName: 'Peach Bowl' },
            { slot: 'QF1', bowlName: 'Second Peach' },
            null
        ]);
        expect(slots.map(s => [s.slot, s.bowlName])).toEqual([['QF1', 'Peach Bowl'], ['CH', 'National Championship']]);
    });
    test('a date without a time is an error, not a midnight kickoff', () => {
        const { slots, errors } = normalizeSlots([{ slot: 'SF1', bowlName: 'Orange Bowl', date: '2027-01-14' }]);
        expect(slots).toEqual([]);
        expect(errors).toEqual(['SF1: needs a date and a kickoff time']);
    });
    test('no date at all is fine: the bowl alone is stored', () => {
        expect(normalizeSlots([{ slot: 'SF2', bowlName: 'Sugar Bowl' }]).slots[0].startDate).toBeNull();
    });
    test('a row with anything in it needs a bowl name', () => {
        const { slots, errors } = normalizeSlots([{ slot: 'QF2', date: '2027-01-01', time: '20:00', venue: 'Rose Bowl' }]);
        expect(slots).toEqual([]);
        expect(errors).toEqual(['QF2: needs a bowl name']);
    });
    test('a kickoff outside the season\'s postseason is refused', () => {
        const typo = normalizeSlots([{ slot: 'CH', bowlName: 'National Championship', date: '2026-01-19', time: '19:30' }], 2026);
        expect(typo.slots).toEqual([]);
        expect(typo.errors[0]).toMatch(/^CH: 2026-01-19 isn't in the 2026 postseason/);
        const ok = normalizeSlots([
            { slot: 'QF3', bowlName: 'Fiesta Bowl', date: '2026-12-01', time: '12:00' },
            { slot: 'CH', bowlName: 'National Championship', date: '2027-02-14', time: '19:30' }], 2026);
        expect(ok.errors).toEqual([]);
        expect(normalizeSlots([{ slot: 'CH', bowlName: 'X', date: '2027-02-15', time: '19:30' }], 2026).errors).toHaveLength(1);
    });
    test('not an array -> nothing', () => {
        expect(normalizeSlots(undefined)).toEqual({ slots: [], errors: [] });
    });
});

const post = (o) => Object.assign({ seasonType: 'postseason', completed: false }, o);

describe('realGameFor', () => {
    const games = [
        post({ id: 1, notes: 'College Football Playoff Quarterfinal at the Vrbo Fiesta Bowl' }),
        post({ id: 2, notes: 'Goodyear Cotton Bowl Classic' }), // not a playoff game
        post({ id: 3, notes: 'College Football Playoff National Championship Presented by AT&T' })
    ];
    test('matches the sponsor-wrapped notes, case-insensitive', () => {
        expect(realGameFor({ bowlName: 'fiesta bowl' }, games).id).toBe(1);
        expect(realGameFor({ bowlName: 'National Championship' }, games).id).toBe(3);
    });
    test('a non-playoff game with the same bowl name does not count', () => {
        expect(realGameFor({ bowlName: 'Cotton Bowl' }, games)).toBeNull();
    });
    test('...unless the bracket lists its id', () => {
        expect(realGameFor({ bowlName: 'Cotton Bowl' }, games, new Set([2])).id).toBe(2);
    });
    test('a regular-season game never counts', () => {
        expect(realGameFor({ bowlName: 'Fiesta Bowl' }, [{ id: 9, seasonType: 'regular',
            notes: 'College Football Playoff at the Fiesta Bowl' }])).toBeNull();
    });
    test('no bowl name -> no match', () => {
        expect(realGameFor({ bowlName: '' }, games)).toBeNull();
        expect(realGameFor(null, games)).toBeNull();
    });
    test('a bowl name CFBD words differently still finds the game by its kickoff', () => {
        const qf = post({ id: 7, startDate: '2027-01-01T22:10:00.000Z',
            notes: 'College Football Playoff Quarterfinal at the Rose Bowl Presented by Prudential' });
        const entry = { bowlName: 'Rose Bowl Game', startDate: new Date('2027-01-01T22:00:00Z') };
        expect(realGameFor(entry, [qf]).id).toBe(7);
        // Two hours off is a different game.
        expect(realGameFor({ bowlName: 'Rose Bowl Game', startDate: new Date('2027-01-02T00:30:00Z') }, [qf])).toBeNull();
        // ...and a bowl game at the same time is not a playoff game.
        expect(realGameFor(entry, [post({ id: 8, startDate: '2027-01-01T22:00:00.000Z', notes: 'Citrus Bowl' })])).toBeNull();
    });
    test('coveredSlots names the slots CFBD has listed', () => {
        const schedule = { slots: [{ slot: 'QF3', bowlName: 'Fiesta Bowl' }, { slot: 'QF4', bowlName: 'Cotton Bowl' }] };
        expect([...coveredSlots(schedule, games)]).toEqual(['QF3']);
        expect([...coveredSlots(null, games)]).toEqual([]);
    });
});

describe('winnerId', () => {
    test('the higher score, once final', () => {
        expect(winnerId({ completed: true, homeId: 1, awayId: 2, homePoints: 20, awayPoints: 27 })).toBe(2);
        expect(winnerId({ completed: true, homeId: 1, awayId: 2, homePoints: 30, awayPoints: 27 })).toBe(1);
    });
    test('no winner before final, on a tie, or without scores', () => {
        expect(winnerId({ completed: false, homeId: 1, awayId: 2, homePoints: 30, awayPoints: 27 })).toBeNull();
        expect(winnerId({ completed: true, homeId: 1, awayId: 2, homePoints: 7, awayPoints: 7 })).toBeNull();
        expect(winnerId({ completed: true, homeId: 1, awayId: 2, homePoints: null, awayPoints: 7 })).toBeNull();
        expect(winnerId(null)).toBeNull();
    });
});

describe('placeholderGames', () => {
    // The 2026 field from the published bracket.
    const names = { 1: 'Georgia', 2: 'Utah', 3: 'Notre Dame', 4: 'Wake Forest', 5: 'Texas', 6: 'Tennessee',
        7: 'Miami', 8: 'BYU', 9: 'Indiana', 10: 'Texas Tech', 11: 'Iowa', 12: 'Boise State' };
    const participants = Object.keys(names).map(seed => ({ teamId: 100 + Number(seed), school: names[seed], seed: Number(seed) }));
    const schedule = { slots: [
        { slot: 'QF1', bowlName: 'Peach Bowl', startDate: new Date('2027-01-01T21:00:00Z'), venue: 'Mercedes-Benz Stadium', outlet: 'ABC/ESPN' },
        { slot: 'QF3', bowlName: 'Fiesta Bowl', startDate: new Date('2026-12-31T00:30:00Z') },
        { slot: 'SF1', bowlName: 'Orange Bowl' },
        { slot: 'CH', bowlName: 'National Championship' }
    ] };
    // BYU (8) hosts Indiana (9) in the first round.
    const fr89 = (o) => post(Object.assign({ id: 50, notes: 'College Football Playoff First Round Game',
        homeId: 108, awayId: 109, homePoints: null, awayPoints: null }, o));

    test('only the slots on the schedule, in draw order, with what was entered', () => {
        const out = placeholderGames({ schedule, participants, games: [] });
        expect(out.map(p => p.slot)).toEqual(['QF1', 'QF3', 'SF1', 'CH']);
        expect(out[0]).toMatchObject({ round: 'quarterfinal', roundLabel: 'CFP Quarterfinal', bowlName: 'Peach Bowl',
            venue: 'Mercedes-Benz Stadium', outlet: 'ABC/ESPN' });
        expect(out[0].startDate.toISOString()).toBe('2027-01-01T21:00:00.000Z');
    });

    test('a quarterfinal: bye seed on the bottom, "X / Y winner" on top', () => {
        const qf1 = placeholderGames({ schedule, participants, games: [fr89()] })[0];
        expect(qf1.sides).toEqual([
            { teamId: null, school: null, seed: null, label: 'BYU / Indiana winner' },
            { teamId: 101, school: 'Georgia', seed: 1, label: null }
        ]);
    });

    test('the first-round winner moves up once that game is final', () => {
        const qf1 = placeholderGames({ schedule, participants,
            games: [fr89({ completed: true, homePoints: 17, awayPoints: 24 })] })[0];
        expect(qf1.sides[0]).toEqual({ teamId: 109, school: 'Indiana', seed: 9, label: null });
    });

    test('semifinal and title game name their feeder bowls', () => {
        const out = placeholderGames({ schedule, participants, games: [] });
        expect(out[2].sides.map(s => s.label)).toEqual(['Peach Bowl winner', 'QF2 winner']);
        expect(out[3].sides.map(s => s.label)).toEqual(['Orange Bowl winner', 'SF2 winner']);
    });

    test('a semifinal side fills in once its quarterfinal is final', () => {
        const qf = post({ id: 60, notes: 'College Football Playoff Quarterfinal at the Chick-fil-A Peach Bowl',
            homeId: 101, awayId: 109, completed: true, homePoints: 31, awayPoints: 28 });
        const out = placeholderGames({ schedule, participants, games: [qf] });
        // QF1 is listed for real now, so it is no longer a placeholder...
        expect(out.map(p => p.slot)).toEqual(['QF3', 'SF1', 'CH']);
        // ...and its winner is on the Orange Bowl card.
        expect(out[1].sides[0]).toEqual({ teamId: 101, school: 'Georgia', seed: 1, label: null });
    });

    test('without a bracket: seeds stand in for the names', () => {
        const qf1 = placeholderGames({ schedule, participants: [], games: [] })[0];
        expect(qf1.sides.map(s => s.label)).toEqual(['8/9 seed winner', '1 seed']);
    });

    describe('contenders: every team that can still reach the slot', () => {
        test('a quarterfinal: the bye team and both first-round teams', () => {
            const qf1 = placeholderGames({ schedule, participants, games: [fr89()] })[0];
            expect(qf1.contenders.sort()).toEqual([101, 108, 109]);
        });
        test('a first-round loser drops out', () => {
            const qf1 = placeholderGames({ schedule, participants,
                games: [fr89({ completed: true, homePoints: 17, awayPoints: 24 })] })[0];
            expect(qf1.contenders.sort()).toEqual([101, 109]);
        });
        test('a semifinal: everyone in both feeding quarterfinals, scheduled or not', () => {
            const sf1 = placeholderGames({ schedule, participants, games: [] }).find(p => p.slot === 'SF1');
            // QF1 = 1, 8, 9; QF2 (not on the schedule) = 4, 5, 12.
            expect(sf1.contenders.sort()).toEqual([101, 104, 105, 108, 109, 112]);
        });
        test('the title game: the whole field until games are decided', () => {
            const ch = placeholderGames({ schedule, participants, games: [] }).find(p => p.slot === 'CH');
            expect(ch.contenders).toHaveLength(12);
        });
        test('a decided quarterfinal sends only its winner on', () => {
            const qf = post({ id: 60, notes: 'College Football Playoff Quarterfinal at the Chick-fil-A Peach Bowl',
                homeId: 101, awayId: 109, completed: true, homePoints: 31, awayPoints: 28 });
            const sf1 = placeholderGames({ schedule, participants, games: [qf] }).find(p => p.slot === 'SF1');
            expect(sf1.contenders.sort()).toEqual([101, 104, 105, 112]);
        });
        test('a played quarterfinal with no schedule row still drops its loser', () => {
            // Only SF1 + CH entered; CFBD lists QF1 (1 v 9) and QF2 (4 v 5), both final.
            const sched = { slots: [{ slot: 'SF1', bowlName: 'Orange Bowl' }, { slot: 'CH', bowlName: 'National Championship' }] };
            const qf1 = post({ id: 61, notes: 'College Football Playoff Quarterfinal', homeId: 101, awayId: 109, completed: true, homePoints: 10, awayPoints: 20 });
            const qf2 = post({ id: 62, notes: 'College Football Playoff Quarterfinal', homeId: 104, awayId: 105, completed: true, homePoints: 30, awayPoints: 20 });
            const out = placeholderGames({ schedule: sched, participants, games: [qf1, qf2] });
            expect(out.find(p => p.slot === 'SF1').contenders.sort()).toEqual([104, 109]);
            expect(out.find(p => p.slot === 'CH').contenders).not.toContain(101);
        });
        test('a listed, unplayed quarterfinal sends its two teams on', () => {
            const qf = post({ id: 60, notes: 'College Football Playoff Quarterfinal at the Chick-fil-A Peach Bowl',
                homeId: 101, awayId: 109 });
            const sf1 = placeholderGames({ schedule, participants, games: [qf] }).find(p => p.slot === 'SF1');
            expect(sf1.contenders.sort()).toEqual([101, 104, 105, 109, 112]);
        });
    });

    test('nothing scheduled -> nothing', () => {
        expect(placeholderGames({ schedule: null, participants, games: [] })).toEqual([]);
        expect(placeholderGames()).toEqual([]);
    });
});
