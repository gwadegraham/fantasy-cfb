// Everything the basketball team page shows, in one payload (#494).
//
// Not football's team page with the nouns swapped. College basketball reads
// a team through its RESUME — the selection committee's team sheet, wins
// and losses by quadrant — and through where it won: road wins are the
// currency. So the centre of this payload is each game's quadrant, worked
// out the way the scoring engine banks it: the opponent's rank in THAT
// week, crossed with the venue (modules/hoops-quadrants.js).
//
// No CBBD calls. Games, ranks, rosters and the nightly stats import are all
// local.

const HoopsTeam = require('../models/hoopsTeam');
const HoopsGame = require('../models/hoopsGame');
const { dropStale } = require('./hoops-stale-duplicates');
const HoopsTeamStats = require('../models/hoopsTeamStats');
const roster = require('./hoops-roster');
const franchiseRepo = require('./franchise-repo');
const { ranksFor, latestTorvik } = require('./hoops-ranks');
const hoopsAp = require('./hoops-ap');
const { latestNet, clearNetCache } = require('./hoops-net');
const { stylesFor } = require('./hoops-styles');
const { turnoverFor } = require('./hoops-turnover');
const { quadrantFor, venueFor } = require('./hoops-quadrants');
const { entryFor } = require('./roster-teams');
const { captainShare } = require('./league-scoreboard');
const { pickLogo } = require('../public/logo.js');
const ScoringConfig = require('../models/scoringConfig');
const { resolveConfig, overridesFromDoc, engagementForSeason, MODELS, ruleEnabled } = require('./scoring-defaults');
const { isModeGame, seasonModeWeeks, captainGames, captainFocus, lockedWeek } = require('./hoops-modes');
const { autoCaptainTeamId } = require('./captain');
const { pickParts } = require('./hoops-captain');

// A week's ranks are fixed once the week is rated, and a team page reads up
// to ~20 of them, each a full-league read. Cached briefly per process so a
// busy night of page views is not a busy night for the free-tier cluster.
const RANK_TTL_MS = 10 * 60 * 1000;
const rankCache = new Map();
async function cachedRanks(season, week, now = Date.now()) {
    const key = `${season}:${week}`;
    const hit = rankCache.get(key);
    if (hit && now - hit.at < RANK_TTL_MS) return hit.ranks;
    const { ranks } = await ranksFor(season, week);
    rankCache.set(key, { at: now, ranks });
    return ranks;
}
function clearRankCache() { rankCache.clear(); weekCache.clear(); torvikCache.clear(); clearNetCache(); hoopsAp.clearCache(); }

// Today's T-Rank for one team, cached like the ranks: the snapshot changes
// twice a day, and a game preview builds two team pages. A failed read is
// not cached.
const torvikCache = new Map();
async function cachedTorvik(season, id, now = Date.now()) {
    const key = `${season}:${id}`;
    const hit = torvikCache.get(key);
    if (hit && now - hit.at < RANK_TTL_MS) return hit.value;
    const value = await latestTorvik(season, [id]);
    torvikCache.set(key, { at: now, value });
    return value;
}

// THE week a game still to play is quadranted against: the latest week of
// the season in which ANY game has gone final. Season-wide, not per team —
// a per-team "latest played" week differs between two opponents, and ranks
// are blended by week (hoops-ranks blendWeight), so the team page and the
// game page would rate the same future game against different ranks and
// could disagree on its quadrant. Cached with the ranks.
const weekCache = new Map();
async function currentWeek(season, now = Date.now()) {
    const hit = weekCache.get(season);
    if (hit && now - hit.at < RANK_TTL_MS) return hit.week;
    // homePoints/awayPoints required too: the scoring pass's isFinal refuses a
    // "final" row with no score, and so must this, or one bad row moves the week.
    const last = await HoopsGame.findOne({ season, status: 'final', week: { $type: 'number' },
        homePoints: { $type: 'number' }, awayPoints: { $type: 'number' } }, { week: 1, _id: 0 })
        .sort({ week: -1 }).lean();
    const week = last ? Number(last.week) : null;
    weekCache.set(season, { at: now, week });
    return week;
}

// The scoring pass's own test of "is this a result", reused so the page and
// the points can never disagree about which games count. (A local copy read
// Number(null) as 0, so a game with a missing score passed as final.)
const { isFinal, rosterIds } = require('./hoops-scoring-pass');

// The rank an efficiency number holds among every rated team, best first.
function rankAmong(values, value, higherIsBetter) {
    if (!Number.isFinite(value)) return null;
    const better = values.filter(v => (higherIsBetter ? v > value : v < value)).length;
    return better + 1;
}

// A conference TOURNAMENT game. Lives in hoops-detectors now, next to
// isConfTournamentFinal, because the weekly game modes (Captain, H2H) need
// the same test and must not import a page module to get it.
const { isConfTournament, displayNotes } = require('./hoops-detectors');
const isLeagueGame = (g) => !!g.conferenceGame && !isConfTournament(g);

// Conference standings from the season's games: conference record first,
// overall second, the way every conference office prints them.
function standingsFrom(teams, games) {
    const row = new Map(teams.map(t => [Number(t.id), {
        teamId: Number(t.id), school: t.school, logo: pickLogo(t.logos) || null,
        confW: 0, confL: 0, w: 0, l: 0
    }]));
    for (const g of games) {
        if (!isFinal(g)) continue;
        const homeWon = Number(g.homePoints) > Number(g.awayPoints);
        for (const [id, won] of [[g.homeTeamId, homeWon], [g.awayTeamId, !homeWon]]) {
            const r = row.get(Number(id));
            if (!r) continue;
            if (won) r.w++; else r.l++;
            if (isLeagueGame(g)) { if (won) r.confW++; else r.confL++; }
        }
    }
    // Games over .500 in conference first, not win percentage: a 0-1 team
    // and a 0-0 team both read 0% and a 0-1 sorted ABOVE teams yet to play.
    const pct = (w, l) => (w + l ? w / (w + l) : 0);
    return [...row.values()].sort((a, b) =>
        ((b.confW - b.confL) - (a.confW - a.confL))
        || (b.confW - a.confW)
        || (pct(b.w, b.l) - pct(a.w, a.l))
        || a.school.localeCompare(b.school));
}

// What a win in each quadrant pays in THIS league — a commissioner can
// change them, so the page reads the config rather than the defaults.
//
// `q4Loss`: what a Q4 loss costs (negative), or 0 when the league has the
// opt-in bad-loss penalty off. Shown beside Q4's "+0" so a Q4 game does not
// read as nothing at stake. Never multiplied by the Captain (#643).
//
// `doc` is the league's ScoringConfig when the caller already has it read.
async function quadrantValues(league, doc) {
    if (!league) return null;
    if (doc === undefined) doc = await ScoringConfig.findOne({ league }).lean();
    const cfg = resolveConfig(league, overridesFromDoc(doc));
    const v = cfg.values || {};
    const rule = ((MODELS[cfg.model] || {}).structure || {}).regularWin || [];
    const bad = rule.find(r => r.condition === 'badLoss');
    const q4Loss = bad && ruleEnabled(bad, cfg.disabled, cfg.enabled) && Number(v.badLoss) < 0 ? Number(v.badLoss) : 0;
    return { 1: v.q1Win ?? null, 2: v.q2Win ?? null, 3: v.q3Win ?? null, 4: v.q4Win ?? null, q4Loss };
}

// Each side's quadrant for a batch of games, by the team page's own rule: a
// final game against its own week's ranks, one still to play against the
// latest week played. For the Captain picker and My Team's Games drawer,
// which show the Q chip for games across many teams at once.
//
// `games` are stored rows (homeTeamId / awayTeamId / neutralSite / week /
// seasonType), plus `final` where the caller already knows it. Returns
// { [gameId]: { [teamId]: { quadrant, rank } } }. A postseason game has no
// quadrant (null), as on the team page.
async function quadrantsForGames(season, games) {
    const yr = Number(season);
    const nowWeek = await currentWeek(yr);
    const final = (g) => (g.final != null ? !!g.final : isFinal(g));
    const weekOf = (g) => (final(g) || nowWeek === null ? Number(g.week) : nowWeek);
    const ranksByWeek = new Map();
    await Promise.all([...new Set((games || []).map(weekOf).filter(Number.isFinite))]
        .map(async wk => { ranksByWeek.set(wk, await cachedRanks(yr, wk)); }));
    const out = {};
    for (const g of games || []) {
        const ranks = ranksByWeek.get(weekOf(g)) || {};
        const postseason = String(g.seasonType || '').toLowerCase() === 'postseason';
        const sides = {};
        for (const [us, them] of [[g.homeTeamId, g.awayTeamId], [g.awayTeamId, g.homeTeamId]]) {
            if (us == null) continue;
            const rank = Number(ranks[String(them)]);
            const venue = venueFor(Number(us), { homeId: g.homeTeamId, awayId: g.awayTeamId, neutralSite: g.neutralSite });
            sides[us] = {
                quadrant: postseason ? null : quadrantFor(rank, venue),
                rank: Number.isFinite(rank) ? rank : null
            };
        }
        out[g.id] = sides;
    }
    return out;
}

// Which franchise in `league` rosters this team, and what it has banked.
async function ownership(league, season, teamId) {
    if (!league) return null;
    const managers = await franchiseRepo.byLeagueAndSeason(league, season, {
        fields: ['firstName', 'lastName', 'league', 'seasons']
    });
    for (const m of managers) {
        const entry = entryFor(m, season);
        if (!entry) continue;
        // The scoring pass's own roster reader, fallback and all, so the page
        // names an owner exactly when scoring pays one.
        if (!rosterIds(entry).includes(teamId)) continue;
        const points = {};
        // What each game was banked AT (#502): the quadrant and opponent
        // rank the scoring pass stored with the points. Only rows written
        // since then carry it; an older row is left out and the page
        // recomputes, as it always did.
        const banked = {};
        for (const wk of entry.weeklyScore || []) {
            for (const s of wk.scoreByTeam || []) {
                if (Number(s.teamId) !== teamId) continue;
                // With this game's share of a Captain bonus, the way the
                // scoreboard and football's team page show it.
                points[String(s.gameId)] = Math.round(((Number(s.score) || 0) + captainShare(wk, s)) * 10) / 10;
                if (s.quadrant !== undefined) {
                    banked[String(s.gameId)] = {
                        quadrant: s.quadrant == null ? null : Number(s.quadrant),
                        oppRank: s.oppRank == null ? null : Number(s.oppRank)
                    };
                }
            }
        }
        return {
            franchiseName: entry.franchiseName || null,
            firstName: m.firstName || null,
            // "Michael B.", the way Standings names a manager: a first name
            // alone is ambiguous once a league has two Michaels.
            name: `${m.firstName || ''} ${m.lastName ? m.lastName[0] + '.' : ''}`.trim() || null,
            // The ACCOUNT id (franchise-repo puts it on _id) — what Auth0's
            // metadata.userId names — so a page can tell the viewer's own
            // team. Never sent to the client; only a `mine` flag is.
            accountId: m._id != null ? String(m._id) : null,
            points,
            banked,
            // Kept server-side for the viewer's Captain (viewerCaptain).
            entry
        };
    }
    return null;
}

// The weeks this team is the VIEWER's Captain (#635), and the multiple —
// or null. Only the owner's own page: anyone else's Captain is theirs.
// Resolved the way the scoring pass does (modules/hoops-scoring-pass.js):
// the manager's pick, else the default FROZEN at the lock, else the
// auto-captain from the weeks before — and only in a mode week.
//
// The auto-captain stops at the week the picker offers (captainFocus): it is
// a default only until someone picks, and with nothing scored yet it is the
// roster's first team — every week of the season would read 2× on one page.
// Past that week only an actual entry counts, as in My Team's Games drawer.
//
// `playingWeek` is the week under way (else the one on offer), so the page
// can say "this week" only of that one. `cfg` is the league's ScoringConfig.
async function viewerCaptain(owner, viewerId, cfg, season, teamId, now) {
    if (!owner || !owner.accountId || viewerId == null || owner.accountId !== String(viewerId)) return null;
    const eng = engagementForSeason(cfg && cfg.engagementBySeason, season);
    if (!eng.captainEnabled) return null;
    const entry = owner.entry;
    const ids = rosterIds(entry);
    const modeWeeks = await seasonModeWeeks(season);
    const games = await captainGames(season, ids, modeWeeks);
    const focus = captainFocus(games, ids, now);
    const playing = lockedWeek(games, ids, now) || focus;
    const weeks = new Set();
    for (const wk of modeWeeks) {
        const parts = pickParts(entry.captains, wk);
        const prior = (entry.weeklyScore || []).filter(e => Number(e.week) < wk);
        const cap = parts.picked != null ? parts.picked
            : parts.frozenAuto != null ? parts.frozenAuto
            : focus && wk > focus.week ? null
            : autoCaptainTeamId(ids.map(x => ({ id: x })), prior);
        if (cap === teamId) weeks.add(wk);
    }
    return weeks.size ? { weeks, multiplier: eng.captainMultiplier, playingWeek: playing ? playing.week : null } : null;
}

// `past`: a finished season before the active one, backfilled for its
// schedule and results only (modules/hoops-ncaa-backfill.js). No league
// played it, and none of the week-by-week ranks a quadrant is graded on were
// kept, so its games carry no quadrant, owner or Captain, and the tags and
// portal moves (which describe the season going on now) are left off.
async function build(teamId, { season, league = null, viewerId = null, now = Date.now(), past = false } = {}) {
    const id = Number(teamId);
    const yr = Number(season);
    if (!Number.isFinite(id) || !Number.isFinite(yr)) return null;

    const team = await HoopsTeam.findOne({ id, season: yr }).lean();
    if (!team) return null;

    // The viewer's Captain (#635) is chained off the reads it needs, so it
    // runs beside the rest rather than after: the owner, the league's config
    // (one read, shared with the point values) and the schedule — with
    // nothing left to play there is nothing to double, and no reason to ask.
    // .exec(): a Mongoose query runs once per await, and these are awaited twice.
    const listedP = HoopsGame.find({ season: yr, $or: [{ homeTeamId: id }, { awayTeamId: id }] }).sort({ startDate: 1 }).lean().exec();
    if (past) league = null;
    const ownerP = ownership(league, yr, id);
    const cfgP = league ? ScoringConfig.findOne({ league }).lean().exec() : Promise.resolve(null);
    const captainP = Promise.all([listedP, ownerP, cfgP])
        .then(([listed, owner, cfg]) => (listed.some(g => !isFinal(g)) ? viewerCaptain(owner, viewerId, cfg, yr, id, now) : null))
        // A failed read costs the 2×, not the page, as the other optional reads.
        .catch(err => {
            console.error(`hoops team page ${id}: Captain not read: ${err.message}`);
            return null;
        });

    const [listed, rated, confTeams, stats, owner, values, net, torvikNow, styles, turnover, captain] = await Promise.all([
        listedP,
        HoopsTeam.find({ season: yr, 'preseason.adjOE': { $type: 'number' } },
            { 'preseason.adjOE': 1, 'preseason.adjDE': 1, _id: 0 }).lean(),
        team.conference
            ? HoopsTeam.find({ season: yr, conference: team.conference }, { id: 1, school: 1, logos: 1, _id: 0 }).lean()
            : [],
        HoopsTeamStats.findOne({ season: yr, teamId: id }, { _id: 0, __v: 0 }).lean(),
        ownerP,
        cfgP.then(doc => quadrantValues(league, doc)),
        latestNet(yr, [id]),
        // A failed read costs today's T-Rank, not the page: the chip falls
        // back to the preseason import.
        // Not on a past season: its last snapshot is not "today".
        past ? {} : cachedTorvik(yr, id).catch(err => {
            console.error(`hoops team page ${id}: current T-Rank not read: ${err.message}`);
            return {};
        }),
        // A failed tag read costs the tags, not the page, as in the pool.
        past ? { source: null, byTeam: {} } : stylesFor(yr, [id]).catch(err => {
            console.error(`hoops team page ${id}: style tags not read: ${err.message}`);
            return { source: null, byTeam: {} };
        }),
        past ? { source: null, byTeam: {} } : turnoverFor(yr, [id], { full: true }).catch(err => {
            console.error(`hoops team page ${id}: roster turnover not read: ${err.message}`);
            return { source: null, byTeam: {} };
        }),
        captainP
    ]);

    // Jersey numbers, joined on athleteId from the once-a-season roster
    // import. A player with none on file keeps just a name.
    if (stats && Array.isArray(stats.players)) stats.players = await roster.withJerseys(yr, stats.players);

    // A rescheduled game's old listing never gets played (#498).
    const games = dropStale(listed, now);

    // Opponent names and logos in one read.
    const oppIds = [...new Set(games.map(g => Number(g.homeTeamId) === id ? g.awayTeamId : g.homeTeamId))];
    const opps = await HoopsTeam.find({ season: yr, id: { $in: oppIds } }, { id: 1, school: 1, abbreviation: 1, logos: 1, _id: 0 }).lean();
    const oppById = new Map(opps.map(o => [Number(o.id), o]));

    // A game still to play is quadranted against the latest week that HAS
    // been played — "what it would be worth tonight" — rather than against
    // a future week nobody has rated.
    const nowWeek = await currentWeek(yr);
    const ranksByWeek = new Map();
    for (const g of past ? [] : games) {
        const wk = isFinal(g) || nowWeek === null ? Number(g.week) : nowWeek;
        if (Number.isFinite(wk) && !ranksByWeek.has(wk)) ranksByWeek.set(wk, null);
    }
    const [apPolls] = await Promise.all([
        // Display only: a failed read costs the numbers, not the page.
        hoopsAp.cachedPolls(yr).catch(() => []),
        ...[...ranksByWeek.keys()].map(async wk => {
            ranksByWeek.set(wk, await cachedRanks(yr, wk));
        })
    ]);

    const points = (owner && owner.points) || {};
    const bankedAt = (owner && owner.banked) || {};
    const out = games.map(g => {
        const home = Number(g.homeTeamId) === id;
        const oppId = Number(home ? g.awayTeamId : g.homeTeamId);
        const final = isFinal(g);
        const postseason = String(g.seasonType || '').toLowerCase() === 'postseason';
        const wk = final || nowWeek === null ? Number(g.week) : nowWeek;
        const ranks = ranksByWeek.get(wk) || {};
        // A game this team's owner has been paid for shows the quadrant it
        // was PAID at; anything else is worked out from today's ranks.
        const paid = final ? bankedAt[String(g.id)] : undefined;
        const oppRank = paid ? paid.oppRank : ranks[String(oppId)];
        const venue = venueFor(id, { homeId: g.homeTeamId, awayId: g.awayTeamId, neutralSite: g.neutralSite });
        const opp = oppById.get(oppId);
        return {
            id: g.id,
            // ESPN's game id: what a news preview names its game by (modules/team-news.js).
            espnId: g.sourceId ? String(g.sourceId) : null,
            startDate: g.startDate,
            startTimeTbd: !!g.startTimeTbd,
            week: g.week,
            venue,
            conferenceGame: isLeagueGame(g),
            conferenceTournament: isConfTournament(g),
            notes: displayNotes(g.gameNotes, g.season != null ? g.season : yr),
            opponent: {
                id: oppId,
                school: (opp && opp.school) || (home ? g.awayTeam : g.homeTeam),
                abbreviation: (opp && opp.abbreviation) || null,
                logo: opp ? pickLogo(opp.logos) || null : null,
                // Beside the name: the AP poll in force at tip-off, as
                // football shows (display only, modules/hoops-ap.js).
                rank: hoopsAp.rankAt(apPolls, oppId, g.startDate || now),
                // The rank the quadrant is graded on (the Torvik/CBBD blend,
                // then NET — modules/hoops-ranks.js),
                // carried for the Q chip's tooltip — a Q1 against an
                // opponent outside the AP poll needs its reason.
                quadrantRank: Number.isFinite(oppRank) ? oppRank : null,
                // A non-D-I opponent has no basketball team page to link to.
                hasPage: !!opp
            },
            // Postseason games (NCAA, NIT, the Crown) are not quadrant games:
            // scoring pays them on the tournament ladder and only fires a
            // quadrant win when the game is regular season (isRegular in
            // modules/hoops-detectors.js). Conference tournaments are
            // 'regular' to CBBD and do get a quadrant, exactly as scored.
            quadrant: paid ? paid.quadrant : postseason || past ? null : quadrantFor(oppRank, venue),
            postseason,
            tournament: postseason ? (String(g.tournament || '').trim() || 'Postseason') : null,
            final,
            // A game still to play in the viewer's Captain week: a win pays
            // `captainMultiplier` times over. Never a conference tournament
            // or postseason game (noModes), which Captain does not double.
            captain: !!captain && !final && captain.weeks.has(Number(g.week)) && isModeGame(g),
            us: final ? Number(home ? g.homePoints : g.awayPoints) : null,
            them: final ? Number(home ? g.awayPoints : g.homePoints) : null,
            points: final && Object.prototype.hasOwnProperty.call(points, String(g.id)) ? points[String(g.id)] : null
        };
    });

    // Conference standings need every game the conference's teams played,
    // not just this team's: ~15 teams x ~31 games, slim-projected, ~40 KB at
    // season's end. Overall records come from the same read, so the table
    // never waits on the stats import.
    const confIds = confTeams.map(t => Number(t.id));
    const confGames = confIds.length
        ? await HoopsGame.find({ season: yr, status: 'final',
            $or: [{ homeTeamId: { $in: confIds } }, { awayTeamId: { $in: confIds } }] },
            { homeTeamId: 1, awayTeamId: 1, homePoints: 1, awayPoints: 1, status: 1, conferenceGame: 1, gameNotes: 1, tournament: 1, _id: 0 }).lean()
        : [];
    const standings = standingsFrom(confTeams, confGames);

    const pre = team.preseason || {};
    // Finite values only: rankAmong compares with < and >, and null < 90
    // is true (null is 0), so one team with no adjDE pushed every other
    // team's defense down a place.
    const oes = rated.map(t => t.preseason.adjOE).filter(Number.isFinite);
    const des = rated.map(t => t.preseason.adjDE).filter(Number.isFinite);

    return {
        season: yr,
        past: !!past,
        team: {
            id, school: team.school, mascot: team.mascot || null,
            conference: team.conference || null, color: team.color || null,
            logo: pickLogo(team.logos) || null, venue: team.currentVenue || null
        },
        preseason: pre.rank != null ? {
            rank: pre.rank, adjOE: pre.adjOE ?? null, adjDE: pre.adjDE ?? null,
            barthag: pre.barthag ?? null, projectedRecord: pre.projectedRecord || null,
            oeRank: rankAmong(oes, pre.adjOE, true),
            deRank: rankAmong(des, pre.adjDE, false),
            ratedTeams: rated.length
        } : null,
        // Torvik's T-Rank TODAY (the newest weekly snapshot), else the
        // preseason import, or null. What the T-Rank chip and the game
        // preview's tape show. NOT the quadrant rank: scoring grades on a
        // Torvik/CBBD blend, then the NET (modules/hoops-ranks.js), which
        // each game carries as `quadrantRank`.
        // Also the Efficiency card and the game preview's win probability.
        torvik: torvikNow[String(id)]
            ? { ...torvikNow[String(id)], current: true }
            : (pre.rank != null ? {
                rank: pre.rank, adjOE: pre.adjOE ?? null, adjDE: pre.adjDE ?? null, barthag: pre.barthag ?? null,
                oeRank: rankAmong(oes, pre.adjOE, true), deRank: rankAmong(des, pre.adjDE, false),
                ratedTeams: rated.length, week: null, current: false
            } : null),
        // The official NCAA NET and its Quad records as ncaa.com shows them
        // today (#533), or null before it publishes. NOT the quadrants in
        // `games`: NCAA re-sorts its quadrants daily on the current NET,
        // while ours are banked when each game is played.
        net: net[String(id)] || null,
        // The AP poll's rank today, shown beside T-Rank (#639) so the ESPN
        // preview's "No. 15" is not the only place the poll appears. Display
        // only, as on every game row.
        apRank: hoopsAp.rankAt(apPolls, id, now),
        // Plain style tags (#542) and the leaderboard they came from — last
        // season's until this one has enough games — or null if none.
        style: styles.source && (styles.byTeam[String(id)] || []).length
            ? { tags: styles.byTeam[String(id)], ...styles.source }
            : null,
        // Who arrived and who left through the portal, and the recruiting
        // class (#541) — the offseason going into this season — or null.
        turnover: turnover.source && turnover.byTeam[String(id)]
            ? { ...turnover.byTeam[String(id)], ...turnover.source }
            : null,
        owner: owner ? { franchiseName: owner.franchiseName, firstName: owner.firstName, name: owner.name } : null,
        quadrantValues: values,
        // What a Captain win is multiplied by, when any game is `captain`.
        captainMultiplier: out.some(g => g.captain) ? captain.multiplier : null,
        // The Captain week under way, so only its games say "this week".
        captainPlayingWeek: out.some(g => g.captain) ? captain.playingWeek : null,
        games: out,
        standings,
        stats: stats || null
    };
}

module.exports = { build, standingsFrom, rankAmong, isConfTournament, clearRankCache, RANK_TTL_MS,
    // Shared with the game page (#503), so the two read ranks and owners the same way.
    cachedRanks, ownership, quadrantValues, currentWeek, quadrantsForGames };
