// The 24-team College Football Playoff (2027-28 onward): seeds 9-16 host
// 17-24 in a new First Round, seeds 1-8 have a bye and host the new Second
// Round, then the quarterfinals, semifinals and title game as before.
//
// Scoring decisions (Graham, 17 Dec 2026):
//   - Claunts: the CFP-appearance points (7) pay a team that goes out before the
//     quarterfinals — a first-round OR second-round exit.
//   - Graham: the Second Round pays its own appearance value (6), and the bye
//     bonus moves to the Second Round for all 8 bye seeds.
//
// CFBD had not published a 24-team payload when this was written, so the
// payload below is built in the 2025 payload's exact shape
// (tests/fixtures/cfp-bracket-2025.json) with the new round added as
// `second_round`.

process.env.URL = 'http://test.local';
jest.mock('../modules/internal-api', () => ({ internalFetch: jest.fn() }));

const { teamCountForSeason, formatForSeason, formatForBracket } = require('../modules/cfp-format');
const { ROUNDS, BracketRejected, deriveBracket, factsForGame } = require('../modules/cfp-bracket');
const scoring = require('../modules/scoring');
const { resolveConfig } = require('../modules/scoring-defaults');

const raw2025 = require('./fixtures/cfp-bracket-2025.json');
const clone = (o) => JSON.parse(JSON.stringify(o));

// --- a 24-team payload, higher seed wins every game -------------------------
const teamId = (seed) => 1000 + seed;
const team = (seed) => ({ id: teamId(seed), school: `Seed ${seed}`, conference: 'X' });
const gameId = (slot) => 500000 + slot.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 99999;

function build24(season = 2027) {
    const participants = [];
    for (let s = 1; s <= 24; s++) {
        participants.push({ team: team(s), seed: s, committeeRank: s, firstRoundBye: s <= 8,
            bidType: 'at-large', conferenceChampion: false });
    }
    const matchup = (round, slot, order, a, b) => ({
        bracketSlot: slot, round, roundOrder: order,
        slots: [a, b],
        game: { id: gameId(slot) }
    });
    const seeded = (s) => ({ seed: s, participant: team(s), source: null });
    const fed = (s, from) => ({ seed: null, participant: team(s), source: { bracketSlot: from, outcome: 'winner' } });

    // First Round: 9v24 ... 16v17. FR(k) = (8+k) vs (25-(8+k)).
    const fr = [];
    for (let k = 1; k <= 8; k++) fr.push(matchup('first_round', `FR${k}`, k, seeded(8 + k), seeded(17 - k)));
    // Second Round: bye seed b vs the winner of the game holding seed 17-b.
    const sr = [];
    for (let b = 1; b <= 8; b++) {
        const frSeed = 17 - b;                 // 16, 15, ... 9
        const k = frSeed - 8;                  // that seed's FR slot
        sr.push(matchup('second_round', `SR${b}`, b, seeded(b), fed(frSeed, `FR${k}`)));
    }
    // Quarterfinals: SR1 v SR8, SR4 v SR5, SR2 v SR7, SR3 v SR6 (byes 1-4 win).
    const qfPairs = [[1, 8], [4, 5], [2, 7], [3, 6]];
    const qf = qfPairs.map(([a, b], i) => matchup('quarterfinal', `QF${i + 1}`, i + 1, fed(a, `SR${a}`), fed(b, `SR${b}`)));
    const sf = [matchup('semifinal', 'SF1', 1, fed(1, 'QF1'), fed(4, 'QF2')),
        matchup('semifinal', 'SF2', 2, fed(2, 'QF3'), fed(3, 'QF4'))];
    const ch = [matchup('championship', 'CH', 1, fed(1, 'SF1'), fed(2, 'SF2'))];

    return {
        season, format: 'twenty_four_team_2027', teamCount: 24, status: 'scheduled',
        participants,
        rounds: [
            { code: 'first_round', order: 1, matchups: fr },
            { code: 'second_round', order: 2, matchups: sr },
            { code: 'quarterfinal', order: 3, matchups: qf },
            { code: 'semifinal', order: 4, matchups: sf },
            { code: 'championship', order: 5, matchups: ch }
        ]
    };
}

// A CFBD game row for scoring. Higher seed is home in the on-campus rounds.
function gameRow(slot, home, away, opts = {}) {
    return Object.assign({
        id: gameId(slot), season: 2027, week: 1, seasonType: 'postseason',
        notes: opts.notes || '', neutralSite: false, conferenceGame: false, completed: true,
        homeId: teamId(home), homeTeam: `Seed ${home}`, homeConference: 'X', homePoints: 30,
        awayId: teamId(away), awayTeam: `Seed ${away}`, awayConference: 'Y', awayPoints: 20
    }, opts.game || {});
}

const claunts = resolveConfig('claunts-league', null);
const graham = resolveConfig('graham-league', null);

describe('cfp-format: the playoff shape by season', () => {
    test('4 teams through 2023, 12 for 2024-2026, 24 from 2027', () => {
        expect(teamCountForSeason(2023)).toBe(4);
        expect(teamCountForSeason(2024)).toBe(12);
        expect(teamCountForSeason(2026)).toBe(12);
        expect(teamCountForSeason(2027)).toBe(24);
        expect(teamCountForSeason(2031)).toBe(24);
    });

    test('an unknown season reads as the 12-team format it always assumed', () => {
        expect(teamCountForSeason(0)).toBe(12);
        expect(teamCountForSeason(undefined)).toBe(12);
    });

    test('byes enter at the quarterfinal through 2026 and the second round from 2027', () => {
        expect(formatForSeason(2026)).toMatchObject({ byeCount: 4, byeEntryRound: 'quarterfinal' });
        expect(formatForSeason(2027)).toMatchObject({ byeCount: 8, byeEntryRound: 'second_round' });
        expect(formatForSeason(2027).rounds).toHaveLength(5);
    });

    test('a bracket\'s own team count beats the calendar', () => {
        expect(formatForBracket({ season: 2027, teamCount: 12 }).teamCount).toBe(12);
        expect(formatForBracket({ season: 2026, participants: new Array(24).fill({}) }).teamCount).toBe(24);
    });
});

describe('deriveBracket on a 24-team payload', () => {
    test('stores all 23 games with the new round', () => {
        const d = deriveBracket(build24());
        expect(d.games).toHaveLength(23);
        const byRound = d.games.reduce((a, g) => { a[g.round] = (a[g.round] || 0) + 1; return a; }, {});
        expect(byRound).toEqual({ first_round: 8, second_round: 8, quarterfinal: 4, semifinal: 2, championship: 1 });
        expect(factsForGame(d, gameId('SR1')).round).toBe(ROUNDS.SECOND_ROUND);
    });

    test('cross-checks the eight byes in the second round', () => {
        const p = build24();
        // Seed 1's second-round slot claims a source: a bye team doesn't win its way in.
        p.rounds[1].matchups[0].slots[0].source = { bracketSlot: 'FR9', outcome: 'winner' };
        expect(() => deriveBracket(p)).toThrow(/reaches the second round/);
    });

    test('a sourceless second-round team without the bye flag is refused', () => {
        const p = build24();
        p.participants.find(x => x.seed === 3).firstRoundBye = false;
        expect(() => deriveBracket(p)).toThrow(BracketRejected);
    });

    test('the 12-team cross-check still runs on the quarterfinal', () => {
        const p = clone(raw2025);
        p.participants.find(x => x.seed === 1).firstRoundBye = false;
        expect(() => deriveBracket(p)).toThrow(/quarterfinal slot with no source/);
    });

    test('an unknown round code is still refused loudly', () => {
        const p = build24();
        p.rounds[1].code = 'round_of_16';
        p.rounds[1].matchups.forEach(m => { m.round = 'round_of_16'; });
        expect(() => deriveBracket(p)).toThrow(/Unrecognized CFP round "round_of_16"/);
    });
});

describe('scoring the 24-team bracket (bracket on file)', () => {
    const bracket = deriveBracket(build24());
    const facts = (slot) => factsForGame(bracket, gameId(slot));
    const ev = (model, seed, game, slot) =>
        scoring.evaluate(model, teamId(seed), game, null, model === 'graham' ? graham : claunts, facts(slot));

    // SR1: seed 1 (bye) hosts seed 16 (won FR8 over 17).
    const sr1 = gameRow('SR1', 1, 16);

    test('Graham: a bye seed banks the round plus the bye bonus in the second round', () => {
        expect(ev('graham', 1, sr1, 'SR1')).toBe(12);
    });

    test('Graham: a first-round winner banks the second-round appearance only', () => {
        expect(ev('graham', 16, sr1, 'SR1')).toBe(6);
    });

    test('Graham: no bye bonus at the quarterfinal any more', () => {
        const qf1 = gameRow('QF1', 1, 8, { game: { neutralSite: true } });
        expect(ev('graham', 1, qf1, 'QF1')).toBe(6);
    });

    test('Claunts: a second-round exit pays the CFP-appearance 7', () => {
        expect(ev('claunts', 16, sr1, 'SR1')).toBe(7);
    });

    test('Claunts: a second-round WIN pays nothing there (the QF pays next)', () => {
        expect(ev('claunts', 1, sr1, 'SR1')).toBe(0);
    });

    test('Claunts: the exit pays only once the game is final', () => {
        const live = gameRow('SR1', 1, 16, { game: { completed: false } });
        expect(ev('claunts', 16, live, 'SR1')).toBe(0);
    });

    test('Claunts: a first-round exit still pays 7', () => {
        const fr8 = gameRow('FR8', 16, 17);
        expect(ev('claunts', 17, fr8, 'FR8')).toBe(7);
    });

    // A whole run, game by game, for both entry points.
    function runTotal(model, path) {
        return path.reduce((sum, [slot, home, away, me]) =>
            sum + ev(model, me, gameRow(slot, home, away), slot), 0);
    }
    const byePath = [['SR1', 1, 16, 1], ['QF1', 1, 8, 1], ['SF1', 1, 4, 1], ['CH', 1, 2, 1]];
    // Seed 16 as a champion: same games, but seed 16 is the winner everywhere.
    const frPath = [['FR8', 16, 17, 16], ['SR1', 16, 1, 16], ['QF1', 16, 8, 16], ['SF1', 16, 4, 16], ['CH', 16, 2, 16]];

    test('Graham: a champion banks 34 whether or not it had a bye', () => {
        expect(runTotal('graham', byePath)).toBe(34);
        // The fixture only lists seed 1 in SR1/QF1/…; seed 16 is scored as the
        // side present in each game row, and it has no bye, so no bonus.
        expect(runTotal('graham', frPath)).toBe(34);
    });

    test('Claunts: a champion banks 27, the same as the 12-team field', () => {
        expect(runTotal('claunts', byePath)).toBe(27);
        expect(runTotal('claunts', frPath)).toBe(27);
    });
});

describe('scoring the 24-team bracket from game notes (no bracket on file)', () => {
    const notes = 'College Football Playoff Second Round Game';
    const sr = gameRow('SR1', 1, 16, { notes });

    test('Graham: the home team (the bye seed) gets the round plus the bye bonus', () => {
        expect(scoring.evaluate('graham', teamId(1), sr, null, graham)).toBe(12);
        expect(scoring.evaluate('graham', teamId(16), sr, null, graham)).toBe(6);
    });

    test('Claunts: the losing visitor gets the CFP-appearance 7', () => {
        expect(scoring.evaluate('claunts', teamId(16), sr, null, claunts)).toBe(7);
    });

    test('a 2027 quarterfinal host no longer collects the bye bonus', () => {
        const qf = gameRow('QF1', 1, 8, { notes: 'College Football Playoff Quarterfinal at the Rose Bowl Game' });
        expect(scoring.evaluate('graham', teamId(1), qf, null, graham)).toBe(6);
    });

    test('a quarterfinal host on a game with no season still does (the old assumption)', () => {
        const qf = gameRow('QF1', 1, 8, { notes: 'College Football Playoff Quarterfinal at the Rose Bowl Game' });
        delete qf.season;
        expect(scoring.evaluate('graham', teamId(1), qf, null, graham)).toBe(12);
    });

    test('a 2026 quarterfinal host still does (12-team field unchanged)', () => {
        const qf = gameRow('QF1', 1, 8, { notes: 'College Football Playoff Quarterfinal at the Rose Bowl Game', game: { season: 2026 } });
        expect(scoring.evaluate('graham', teamId(1), qf, null, graham)).toBe(12);
    });
});

describe('the admin form lists the new round', () => {
    const { fieldsForModel } = require('../modules/scoring-defaults');

    test('Graham shows a Second Round value defaulting to 6, between First Round and the bye bonus', () => {
        const post = fieldsForModel('graham', [], []).filter(f => f.group === 'postseason');
        const keys = post.map(f => f.key);
        expect(graham.values.cfpSecondRound).toBe(6);
        expect(keys.indexOf('cfpSecondRound')).toBe(keys.indexOf('cfpFirstRound') + 1);
        expect(keys.indexOf('cfpQuarterfinalTop4Bonus')).toBe(keys.indexOf('cfpSecondRound') + 1);
    });
});
