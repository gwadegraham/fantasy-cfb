// The hand-entered CFP schedule (models/cfpSchedule.js): what it says, which
// of its slots CFBD has since listed for real, and who plays in each slot that
// is still only a placeholder.
//
// Pure: callers pass in the schedule, the bracket's participants and the
// postseason Game rows they already read. Used by the CFP Bracket page
// (routes/playoffs.js) and the Scores Postseason tab (routes/games.js).

const { teamCountForSeason } = require('./cfp-format');

const ZONE = 'America/New_York';

// The draw below the first round, in the slot names fillBracketSlots uses
// (routes/playoffs.js QF_DRAW): each quarterfinal is a bye seed against the
// winner of one first-round game; QF1+QF2 feed SF1, QF3+QF4 feed SF2.
const SLOTS = [
    { slot: 'QF1', round: 'quarterfinal', bye: 1, fr: [8, 9] },
    { slot: 'QF2', round: 'quarterfinal', bye: 4, fr: [5, 12] },
    { slot: 'QF3', round: 'quarterfinal', bye: 2, fr: [7, 10] },
    { slot: 'QF4', round: 'quarterfinal', bye: 3, fr: [6, 11] },
    { slot: 'SF1', round: 'semifinal', feeds: ['QF1', 'QF2'] },
    { slot: 'SF2', round: 'semifinal', feeds: ['QF3', 'QF4'] },
    { slot: 'CH', round: 'championship', feeds: ['SF1', 'SF2'] }
];
const SLOT_BY_NAME = new Map(SLOTS.map(s => [s.slot, s]));

// The 24-team CFP (2027+) adds an on-campus Second Round: bye seed `b` hosts the
// winner of the first-round game between seeds 17-b and 16+b. The quarterfinals
// are still at the bowls, but each is now two Second Round winners. The pairing
// follows modules/cfp-draw.js, which is PROVISIONAL until the CFP publishes its
// draw (the slot names line up with the bracket page's, QF1..QF4 top to bottom).
// Second Round games are on campus, not at a bowl, so they have no row here:
// CFBD lists them as soon as the first round is decided.
const SLOTS_24 = [
    { slot: 'QF1', round: 'quarterfinal', sr: [1, 8] },
    { slot: 'QF2', round: 'quarterfinal', sr: [4, 5] },
    { slot: 'QF3', round: 'quarterfinal', sr: [2, 7] },
    { slot: 'QF4', round: 'quarterfinal', sr: [3, 6] },
    { slot: 'SF1', round: 'semifinal', feeds: ['QF1', 'QF2'] },
    { slot: 'SF2', round: 'semifinal', feeds: ['QF3', 'QF4'] },
    { slot: 'CH', round: 'championship', feeds: ['SF1', 'SF2'] }
];
const SLOT_BY_NAME_24 = new Map(SLOTS_24.map(s => [s.slot, s]));
// The first-round game feeding bye seed b's Second Round game.
const frSeedsFor = (bye) => [17 - bye, 16 + bye];

// The schedule's slots for a season: the 12-team list through 2026.
function slotsFor(season) {
    return teamCountForSeason(season) === 24 ? SLOTS_24 : SLOTS;
}

const ROUND_LABEL = { quarterfinal: 'CFP Quarterfinal', semifinal: 'CFP Semifinal', championship: 'CFP National Championship' };

// What the admin form calls each slot. Seeds, not team names: the slot is the
// same every year, and the form shows the season's teams beside it.
function slotLabel(slot, season) {
    const s = (slotsFor(season) === SLOTS_24 ? SLOT_BY_NAME_24 : SLOT_BY_NAME).get(slot);
    if (!s) return slot;
    if (s.round === 'quarterfinal' && s.sr) return `Quarterfinal · ${s.sr[0]} seed's side vs ${s.sr[1]} seed's side`;
    if (s.round === 'quarterfinal') return `Quarterfinal · ${s.bye} seed vs ${s.fr.join('/')} winner`;
    if (s.round === 'semifinal') return `Semifinal · ${s.feeds.join(' + ')} winners`;
    return 'National Championship';
}

// "2026-12-30" + "19:30" Eastern -> the UTC instant. Kickoffs are announced in
// Eastern time; storing what the admin typed as UTC would put every game four
// or five hours early. Tries both offsets and keeps the one that round-trips,
// so it needs no DST table. Null on anything that isn't a real date and time.
function easternToUtc(date, time) {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
    const t = /^(\d{1,2}):(\d{2})$/.exec(String(time || ''));
    if (!d || !t) return null;
    const [y, mo, da, h, mi] = [d[1], d[2], d[3], t[1], t[2]].map(Number);
    if (h > 23 || mi > 59) return null;
    const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
    for (const offset of [4, 5]) {
        const guess = new Date(Date.UTC(y, mo - 1, da, h + offset, mi));
        const p = Object.fromEntries(fmt.formatToParts(guess).map(x => [x.type, x.value]));
        if (`${p.year}-${p.month}-${p.day}` === `${d[1]}-${d[2]}-${d[3]}`
            && Number(p.hour) === h && Number(p.minute) === mi) return guess;
    }
    return null;
}

// The reverse, for filling the admin form back in.
function utcToEastern(when) {
    const ms = when ? new Date(when).getTime() : NaN;
    if (!Number.isFinite(ms)) return { date: '', time: '' };
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

// On the Eastern date as typed, not the UTC instant: a 7:30 PM kickoff on
// Feb 14 is already Feb 15 in UTC.
function inPostseasonRange(date, season) {
    return date >= `${season}-12-01` && date < `${season + 1}-02-15`;
}

// The admin form's rows -> what gets stored. Unknown slots are dropped, and so
// is a row with nothing in it. A date without a time (or a time that doesn't
// parse) is an error rather than a silent midnight kickoff.
function normalizeSlots(rows, season) {
    const slots = slotsFor(season);
    const known = new Set(slots.map(s => s.slot));
    const out = [];
    const errors = [];
    const seen = new Set();
    (Array.isArray(rows) ? rows : []).forEach(r => {
        if (!r || !known.has(r.slot) || seen.has(r.slot)) return;
        const str = v => (typeof v === 'string' ? v.trim() : '');
        const bowlName = str(r.bowlName);
        const venue = str(r.venue);
        const outlet = str(r.outlet);
        const date = str(r.date);
        const time = str(r.time);
        if (!bowlName && !venue && !outlet && !date && !time) return;
        // The bowl name is how the real game is recognised once CFBD lists
        // it (realGameFor). A row without one would sit beside the real game
        // forever.
        if (!bowlName) { errors.push(`${r.slot}: needs a bowl name`); return; }
        let startDate = null;
        if (date || time) {
            startDate = easternToUtc(date, time);
            if (!startDate) { errors.push(`${r.slot}: needs a date and a kickoff time`); return; }
            // A year typo (2026-01-19 for the 2026 season's title game) would
            // stretch the postseason tab across the whole season and make it
            // the page's default slate. CFP games run December to January.
            if (Number.isFinite(Number(season)) && !inPostseasonRange(date, Number(season))) {
                errors.push(`${r.slot}: ${date} isn't in the ${season} postseason (Dec ${season} – Feb ${Number(season) + 1})`);
                return;
            }
        }
        seen.add(r.slot);
        out.push({ slot: r.slot, bowlName: bowlName || null, startDate, venue: venue || null, outlet: outlet || null });
    });
    out.sort((a, b) => slots.findIndex(s => s.slot === a.slot) - slots.findIndex(s => s.slot === b.slot));
    return { slots: out, errors };
}

function isPlayoffGame(game, playoffIds) {
    if (!game || game.seasonType !== 'postseason') return false;
    return (playoffIds && playoffIds.has(game.id)) || /playoff/i.test(game.notes || '');
}

// The real CFP game for a slot, once CFBD lists it: a playoff game whose notes
// name the slot's bowl. CFBD's notes carry the sponsor ("College Football
// Playoff Quarterfinal at the Vrbo Fiesta Bowl"), so it is a contains match,
// case-insensitive. Checked against every 2024 and 2025 CFP game.
//
// Or, failing that, the playoff game kicking off within 90 minutes of the
// entered time: a bowl name typed differently from CFBD's ("Rose Bowl Game")
// must not leave the placeholder drawn beside the real game. CFP games below
// the first round are hours apart, and the first round is weeks earlier.
const SAME_KICKOFF_MS = 90 * 60 * 1000;
function realGameFor(entry, games, playoffIds) {
    if (!entry) return null;
    const playoff = (games || []).filter(g => isPlayoffGame(g, playoffIds));
    const name = entry.bowlName ? entry.bowlName.trim().toLowerCase() : '';
    const byName = name && playoff.find(g => String(g.notes || '').toLowerCase().includes(name));
    if (byName) return byName;
    const at = entry.startDate ? new Date(entry.startDate).getTime() : NaN;
    if (!Number.isFinite(at)) return null;
    return playoff.find(g => {
        const t = new Date(g.startDate).getTime();
        return Number.isFinite(t) && Math.abs(t - at) <= SAME_KICKOFF_MS;
    }) || null;
}

function coveredSlots(schedule, games, playoffIds) {
    const covered = new Set();
    ((schedule && schedule.slots) || []).forEach(e => {
        if (realGameFor(e, games, playoffIds)) covered.add(e.slot);
    });
    return covered;
}

function winnerId(game) {
    if (!game || !game.completed || game.homePoints == null || game.awayPoints == null) return null;
    const h = Number(game.homePoints);
    const a = Number(game.awayPoints);
    if (!Number.isFinite(h) || !Number.isFinite(a) || h === a) return null;
    return h > a ? game.homeId : game.awayId;
}

// One side of a placeholder: a known team, or a label for the game that will
// decide it ("BYU / Indiana winner", "Peach Bowl winner").
function teamSide(p) {
    return { teamId: p.teamId, school: p.school || null, seed: p.seed != null ? p.seed : null, label: null };
}
function labelSide(label) {
    return { teamId: null, school: null, seed: null, label };
}

// Every scheduled slot CFBD has NOT yet listed, with who plays in it as far as
// is known. Sides are [top, bottom] — bottom is the home side, the better
// seed, same as the bracket page draws it.
//
//   - Quarterfinal (12 teams): the bye seed on the bottom; on top, the
//     first-round winner once that game is final, else "X / Y winner".
//   - Quarterfinal (24 teams, 2027+): each side is a Second Round winner once
//     that game is final, else "Bye school / X–Y winner".
//   - Semifinal / title game: each feeder's winner once its real game is
//     final, else "<feeder bowl> winner".
// `season` picks the slots (12- or 24-team). Pass it: a schedule read with a
// field projection may not carry its own `season`, and a missing season reads
// as the 12-team list.
function placeholderGames({ schedule, participants, games, playoffIds, season } = {}) {
    const SEASON_SLOTS = slotsFor(season != null ? season : (schedule && schedule.season));
    const entries = new Map(((schedule && schedule.slots) || []).map(e => [e.slot, e]));
    const bySeed = new Map((participants || []).filter(p => p && p.seed != null).map(p => [Number(p.seed), p]));
    const byTeam = new Map((participants || []).map(p => [Number(p.teamId), p]));
    const playoff = (games || []).filter(g => isPlayoffGame(g, playoffIds));

    const frWinner = seeds => {
        const ids = seeds.map(s => bySeed.get(s)).filter(Boolean).map(p => Number(p.teamId));
        if (ids.length !== 2) return null;
        const g = playoff.find(x => ids.includes(Number(x.homeId)) && ids.includes(Number(x.awayId)));
        const w = winnerId(g);
        return w != null ? byTeam.get(Number(w)) || { teamId: w } : null;
    };
    const frLabel = seeds => {
        const names = seeds.map(s => bySeed.get(s)).map(p => p && p.school);
        return names.every(Boolean) ? `${names.join(' / ')} winner` : `${seeds.join('/')} seed winner`;
    };
    const feederSide = slot => {
        const e = entries.get(slot);
        const w = winnerId(realGameFor(e, games, playoffIds));
        if (w != null) return teamSide(byTeam.get(Number(w)) || { teamId: w });
        return labelSide(`${(e && e.bowlName) || slot} winner`);
    };

    // Every team that can still reach a slot: a decided game's winner, a
    // listed game's two teams, else everyone the slot's feeders can still
    // send. This is what "My league" / "My teams" filter on, so a semifinal
    // between two "... winner" labels still shows for a manager whose team
    // is alive on either side.
    const slotDef = new Map(SEASON_SLOTS.map(s => [s.slot, s]));
    // A slot's real game when it has no schedule row to match on (the admin
    // only entered later rounds): the playoff game between one team from each
    // side of the slot — the bye seed and a first-round team for a
    // quarterfinal, one contender from each feeder for a later round.
    const bySides = (a, b) => {
        const A = new Set(a), B = new Set(b);
        return playoff.find(g => (A.has(Number(g.homeId)) && B.has(Number(g.awayId)))
            || (A.has(Number(g.awayId)) && B.has(Number(g.homeId)))) || null;
    };
    // 24 teams: everyone who can still come out of bye seed b's Second Round
    // game, and that game itself once CFBD lists it (it has no schedule row).
    const srGame = bye => {
        const b = bySeed.get(bye);
        const fr = frSeedsFor(bye).map(seed => bySeed.get(seed)).filter(Boolean).map(p => Number(p.teamId));
        return b ? bySides([Number(b.teamId)], fr) : null;
    };
    const srContenders = bye => {
        const real = srGame(bye);
        const w = winnerId(real);
        if (w != null) return [Number(w)];
        if (real && real.homeId != null && real.awayId != null) return [Number(real.homeId), Number(real.awayId)];
        const b = bySeed.get(bye);
        const fr = frWinner(frSeedsFor(bye));
        const frIds = fr ? [Number(fr.teamId)]
            : frSeedsFor(bye).map(seed => bySeed.get(seed)).filter(Boolean).map(p => Number(p.teamId));
        return (b ? [Number(b.teamId)] : []).concat(frIds);
    };
    const srSide = bye => {
        const w = winnerId(srGame(bye));
        if (w != null) return teamSide(byTeam.get(Number(w)) || { teamId: w });
        const b = bySeed.get(bye);
        const fr = frWinner(frSeedsFor(bye));
        const frName = fr ? (fr.school || `${frSeedsFor(bye).join('/')} seed`)
            : frSeedsFor(bye).map(seed => (bySeed.get(seed) || {}).school || `${seed} seed`).join('–');
        return labelSide(`${(b && b.school) || `${bye} seed`} / ${frName} winner`);
    };
    const unlistedGame = s => {
        if (s.round === 'quarterfinal' && s.sr) return bySides(srContenders(s.sr[0]), srContenders(s.sr[1]));
        if (s.round === 'quarterfinal') {
            const bye = bySeed.get(s.bye);
            const fr = s.fr.map(seed => bySeed.get(seed)).filter(Boolean).map(p => Number(p.teamId));
            return bye ? bySides([Number(bye.teamId)], fr) : null;
        }
        return bySides(contendersOf(s.feeds[0]), contendersOf(s.feeds[1]));
    };
    const contendersOf = slot => {
        const s = slotDef.get(slot);
        const real = realGameFor(entries.get(slot), games, playoffIds) || unlistedGame(s);
        const w = winnerId(real);
        if (w != null) return [Number(w)];
        if (real && real.homeId != null && real.awayId != null) return [Number(real.homeId), Number(real.awayId)];
        if (s.round === 'quarterfinal' && s.sr) return srContenders(s.sr[0]).concat(srContenders(s.sr[1]));
        if (s.round === 'quarterfinal') {
            const fr = frWinner(s.fr);
            const frIds = fr ? [Number(fr.teamId)]
                : s.fr.map(seed => bySeed.get(seed)).filter(Boolean).map(p => Number(p.teamId));
            const bye = bySeed.get(s.bye);
            return (bye ? [Number(bye.teamId)] : []).concat(frIds);
        }
        return s.feeds.reduce((all, f) => all.concat(contendersOf(f)), []);
    };

    const out = [];
    SEASON_SLOTS.forEach(s => {
        const e = entries.get(s.slot);
        if (!e || realGameFor(e, games, playoffIds)) return;
        let sides;
        if (s.round === 'quarterfinal' && s.sr) {
            // The better seed's side on the bottom, as the bracket page draws it.
            sides = [srSide(s.sr[1]), srSide(s.sr[0])];
        } else if (s.round === 'quarterfinal') {
            const bye = bySeed.get(s.bye);
            const fr = frWinner(s.fr);
            sides = [
                fr ? teamSide(fr) : labelSide(frLabel(s.fr)),
                bye ? teamSide(bye) : labelSide(`${s.bye} seed`)
            ];
        } else {
            sides = s.feeds.map(feederSide);
        }
        out.push({
            slot: s.slot,
            round: s.round,
            roundLabel: ROUND_LABEL[s.round],
            bowlName: e.bowlName || null,
            startDate: e.startDate || null,
            venue: e.venue || null,
            outlet: e.outlet || null,
            sides,
            contenders: [...new Set(contendersOf(s.slot))]
        });
    });
    return out;
}

module.exports = {
    SLOTS, SLOTS_24, slotsFor, ROUND_LABEL, slotLabel, easternToUtc, utcToEastern, normalizeSlots,
    realGameFor, coveredSlots, placeholderGames, winnerId
};
