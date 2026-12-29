// The shape of the College Football Playoff, by season. One place answers
// "how many teams, which rounds, how many byes, and where do the byes enter",
// so scoring, the bracket ingest and the draft projection can't disagree.
//
//   2014-2023  4 teams   semifinal, championship                     no byes
//   2024-2026  12 teams  first round, QF, SF, championship           seeds 1-4 bye to the QF
//   2027+      24 teams  first round, second round, QF, SF, title    seeds 1-8 bye to the second round
//
// The 24-team format is from the CFP's fact sheet (9 Nov 2026): seeds 9-16
// host 17-24 in the First Round, seeds 1-8 host the Second Round, both on
// campus; quarterfinals and semifinals stay at the six bowls. It runs through
// the 2031-32 season.
//
// Pure: no I/O.

const FIRST_TWENTY_FOUR_TEAM_SEASON = 2027;
const FIRST_TWELVE_TEAM_SEASON = 2024;

const FORMATS = {
    4: {
        teamCount: 4,
        rounds: ['semifinal', 'championship'],
        byeCount: 0,
        byeEntryRound: null
    },
    12: {
        teamCount: 12,
        rounds: ['first_round', 'quarterfinal', 'semifinal', 'championship'],
        byeCount: 4,
        byeEntryRound: 'quarterfinal'
    },
    24: {
        teamCount: 24,
        rounds: ['first_round', 'second_round', 'quarterfinal', 'semifinal', 'championship'],
        byeCount: 8,
        byeEntryRound: 'second_round'
    }
};

// Field size for a season. A missing or unusable season reads as the 12-team
// format: that is what every caller assumed before this module existed (the
// draft projection's synthesized games carry season 0), so an unknown season
// keeps scoring exactly as it did.
function teamCountForSeason(season) {
    const s = Number(season);
    if (!Number.isFinite(s) || s <= 0) return 12;
    if (s >= FIRST_TWENTY_FOUR_TEAM_SEASON) return 24;
    if (s >= FIRST_TWELVE_TEAM_SEASON) return 12;
    return 4;
}

function formatForSeason(season) {
    return FORMATS[teamCountForSeason(season)];
}

// A stored or fetched bracket states its own size; trust that over the
// calendar. Falls back to the participant count, then to the season.
function formatForBracket(bracket) {
    if (!bracket) return null;
    const n = Number(bracket.teamCount != null ? bracket.teamCount
        : (Array.isArray(bracket.participants) && bracket.participants.length) || NaN);
    if (FORMATS[n]) return FORMATS[n];
    return formatForSeason(bracket.season);
}

module.exports = {
    FORMATS,
    FIRST_TWENTY_FOUR_TEAM_SEASON,
    teamCountForSeason,
    formatForSeason,
    formatForBracket
};
