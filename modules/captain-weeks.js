// Football weeks where Captain does not apply, even though CFBD files them as
// regular season:
//
//   - Conference championship week, when the league turns it off
//     (engagement.captainChampWeek === false; absent means ON, as before).
//   - Army–Navy week, always. A one-game week after the title games: anyone
//     holding Army or Navy would get a free double. Off until the league
//     decides otherwise (Dec 2026).
//
// "Off" means no pick, no auto-captain and no bonus — every consumer asks
// captainOffWeeks / captainOffWeeksFor, so scoring, the picker, pushes and
// projections agree. Basketball has its own rule (noModes) and never calls this.

const Game = require('../models/game');
const ScoringConfig = require('../models/scoringConfig');
const { engagementForSeason } = require('./scoring-defaults');

const ARMY_ID = 349;
const NAVY_ID = 2426;

// CFBD marks the FBS title games only in `notes` ("SEC Championship",
// "Big Ten Championship"). The same week also holds FCS/D-II/D-III playoff
// rounds whose notes say "Championship - Second Round"; those are excluded.
const CHAMP_NOTE = /\bchampionship\b/i;
const NOT_CONF_TITLE = /\b(FCS|Division|Round|Quarterfinals?|Semifinals?)\b/i;

function isRegular(g) {
    return String((g && g.seasonType) || '').toLowerCase() === 'regular';
}

function isConferenceChampionship(g) {
    const n = String((g && g.notes) || '');
    return isRegular(g) && CHAMP_NOTE.test(n) && !NOT_CONF_TITLE.test(n);
}

function isArmyNavy(g) {
    const ids = [Number(g && g.homeId), Number(g && g.awayId)];
    return isRegular(g) && ids.includes(ARMY_ID) && ids.includes(NAVY_ID);
}

// FBS has ten title games in one week. A week needs at least this many to
// count, so a lone FCS/HBCU title game stored before the FBS ones (SIAC sits
// in week 12) can't be mistaken for title week.
const MIN_TITLE_GAMES = 3;

// The week holding the most conference title games, or null before they are
// scheduled. A majority, not the first match, so one stray note can't move it.
function championshipWeek(games) {
    const count = {};
    (games || []).filter(isConferenceChampionship).forEach(g => {
        const w = Number(g.week);
        count[w] = (count[w] || 0) + 1;
    });
    let best = null;
    Object.keys(count).forEach(w => {
        if (count[w] >= MIN_TITLE_GAMES && (best == null || count[w] > count[best])) best = w;
    });
    return best == null ? null : Number(best);
}

function armyNavyWeek(games) {
    const g = (games || []).find(isArmyNavy);
    return g ? Number(g.week) : null;
}

// Set of week numbers with no Captain, for one league-season's engagement.
function captainOffWeeks(games, engagement) {
    const off = new Set();
    const champ = championshipWeek(games);
    const an = armyNavyWeek(games);
    // Never block the title games' week on Army–Navy's account (the two have
    // not shared a week since 2008, but a schedule shuffle shouldn't do it).
    if (an != null && an !== champ) off.add(an);
    if (champ != null && engagement && engagement.captainChampWeek === false) off.add(champ);
    return off;
}

// Only the rows the rule reads: title games and Army–Navy, for one season.
// Cached briefly — the scoring pass, picker and pushes all ask per request.
const TTL_MS = 60 * 1000;
const cache = new Map();

async function offWeekGames(season) {
    const key = String(season);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.games;
    const games = await Game.find(
        { season: Number(season), seasonType: 'regular', $or: [
            { notes: CHAMP_NOTE },
            { homeId: { $in: [ARMY_ID, NAVY_ID] }, awayId: { $in: [ARMY_ID, NAVY_ID] } }
        ] },
        { week: 1, notes: 1, homeId: 1, awayId: 1, seasonType: 1, _id: 0 }
    ).lean();
    cache.set(key, { at: Date.now(), games });
    return games;
}

async function captainOffWeeksFor(season, engagement) {
    return captainOffWeeks(await offWeekGames(season), engagement);
}

// For callers without the config at hand (the picker routes): the league's
// saved engagement for that season, read straight from Mongo.
async function captainOffWeeksForLeague(league, season) {
    const doc = league ? await ScoringConfig.findOne({ league }, { engagementBySeason: 1, _id: 0 }).lean() : null;
    return captainOffWeeksFor(season, engagementForSeason(doc && doc.engagementBySeason, season));
}

function clearCache() { cache.clear(); }

module.exports = {
    isConferenceChampionship, isArmyNavy, championshipWeek, armyNavyWeek,
    captainOffWeeks, captainOffWeeksFor, captainOffWeeksForLeague, clearCache, ARMY_ID, NAVY_ID
};
