// Everything the basketball game page shows, in one payload (#503).
//
// The score and the setting come from the local schedule; the fantasy read —
// each side's quadrant and who banked what — is worked out exactly as the
// team page does it (same rank cache, same owner lookup), so the two pages
// cannot tell a manager different stories about one game. The box score is
// read from what the nightly batch stored — the page never calls CBBD.
// While a game is on, and after the final until that batch lands, the box
// and shot chart come from ESPN instead (modules/hoops-espn-live.js).

const HoopsGame = require('../models/hoopsGame');
const HoopsTeam = require('../models/hoopsTeam');
const teamPage = require('./hoops-team-page');
const hoopsAp = require('./hoops-ap');
const boxScore = require('./hoops-box-score');
const roster = require('./hoops-roster');
const { isFinal } = require('./hoops-scoring-pass');
const { displayNotes } = require('./hoops-detectors');
const { quadrantFor, venueFor } = require('./hoops-quadrants');
const { pickLogo } = require('../public/logo.js');
const { homeWinProb } = require('./hoops-win-prob');
const stale = require('./hoops-stale-duplicates');
const { outlets } = require('./hoops-media');
const { latestNet } = require('./hoops-net');
// The module, not a destructured function: tests stub latestTorvik on it.
const hoopsRanks = require('./hoops-ranks');
const shotCharts = require('./hoops-shots');
// A namespace, so a test can stand in for the ESPN call.
const gamecast = require('./hoops-gamecast');
const playLog = require('./hoops-play-log');
const seasons = require('./active-season');

// The record to show, or null when the season's regular season is not
// stored: a past season backfilled for the bracket page holds only its
// tournament, and a "1–0" counted from that reads as the team's season.
async function recordFor(teamId, game) {
    const regular = String(game.seasonType || '').toLowerCase() === 'regular'
        || await HoopsGame.exists({ season: game.season, seasonType: 'regular' });
    return regular ? recordThrough(teamId, game) : null;
}

// A team's record through this game — what it was walking off the floor,
// not what it is today.
async function recordThrough(teamId, game) {
    const games = await HoopsGame.find({
        season: game.season, status: 'final', startDate: { $lte: game.startDate },
        $or: [{ homeTeamId: teamId }, { awayTeamId: teamId }]
    }, { homeTeamId: 1, awayTeamId: 1, homePoints: 1, awayPoints: 1, status: 1, _id: 0 }).lean();
    let w = 0, l = 0;
    for (const g of games) {
        if (!isFinal(g)) continue;
        const home = Number(g.homeTeamId) === teamId;
        const won = home ? Number(g.homePoints) > Number(g.awayPoints) : Number(g.awayPoints) > Number(g.homePoints);
        if (won) w++; else l++;
    }
    return { w, l };
}

// One side of a game PREVIEW, from that team's own team-page payload — the
// same records, quadrants and stats its team page shows, so a manager never
// reads two versions of one team. Only results BEFORE this game count.
function previewSide(team, before) {
    if (!team) return null;
    const played = team.games.filter(g => g.final && new Date(g.startDate) < before);
    const rec = (list) => {
        const w = list.filter(g => g.us > g.them).length;
        return { w, l: list.length - w };
    };
    const s = team.stats;
    const per = (v) => (s && s.games && Number.isFinite(v) ? Math.round((v / s.games) * 10) / 10 : null);
    const top = s && Array.isArray(s.players)
        ? s.players.filter(p => p.games > 0)
            .map(p => ({ name: p.name, jersey: p.jersey || null, position: p.position || null,
                ppg: Math.round((p.points / p.games) * 10) / 10,
                rpg: Math.round(((p.rebounds || 0) / p.games) * 10) / 10,
                apg: Math.round(((p.assists || 0) / p.games) * 10) / 10 }))
            .sort((a, b) => b.ppg - a.ppg).slice(0, 3)
        : [];
    let streak = null;
    for (let i = played.length - 1; i >= 0; i--) {
        const won = played[i].us > played[i].them;
        if (!streak) streak = { won, n: 0 };
        if (won !== streak.won) break;
        streak.n++;
    }
    return {
        record: rec(played),
        confRecord: rec(played.filter(g => g.conferenceGame)),
        q1Record: rec(played.filter(g => g.quadrant === 1)),
        roadRecord: rec(played.filter(g => g.venue === 'away')),
        streak,
        last5: played.slice(-5).map(g => ({ won: g.us > g.them, us: g.us, them: g.them, venue: g.venue,
            opponent: g.opponent.abbreviation || g.opponent.school })),
        preseason: team.preseason,
        // Today's T-Rank and efficiencies, else the preseason import's.
        torvik: team.torvik || null,
        stats: s && s.games ? {
            games: s.games, pace: s.pace ?? null,
            ppg: per(s.team && s.team.points), oppPpg: per(s.opponent && s.opponent.points),
            efgPct: s.team && s.team.efgPct, tovPct: s.team && s.team.tovRatio != null ? s.team.tovRatio * 100 : null,
            orbPct: s.team && s.team.orbPct, ftRate: s.team && s.team.ftRate
        } : null,
        topScorers: top
    };
}

// Each side's points by period, or null unless both sides have some. A
// missing half stays in its place as null (shown "–"), never 0 — and never
// dropped, which would slide every later half one column left.
function periodLines(game) {
    const clean = (a) => (Array.isArray(a) ? a.map(v => (v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))) : []);
    const home = clean(game.homePeriodPoints), away = clean(game.awayPeriodPoints);
    const some = (a) => a.some(v => v !== null);
    return some(home) && some(away) ? { home, away } : null;
}

async function build(gameId, { league = null, viewerId = null, now = Date.now() } = {}) {
    const id = Number(gameId);
    if (!Number.isFinite(id)) return null;
    const game = await HoopsGame.findOne({ id }).lean();
    if (!game) return null;
    const yr = Number(game.season);
    const homeId = Number(game.homeTeamId), awayId = Number(game.awayTeamId);
    const final = isFinal(game);
    // In progress: the live poller (#505) writes running points, half and
    // clock. Shown as a live score; nothing is banked until final.
    const live = !final && String(game.status || '').toLowerCase() === 'in_progress';
    const postseason = String(game.seasonType || '').toLowerCase() === 'postseason';
    // An old listing of a game that moved (#498): point at the played one
    // instead of previewing a game that will never tip.
    const replaced = stale.overdue(game, now) ? stale.supersededBy(game, await HoopsGame.find({
        season: game.season, status: 'final', homeTeamId: game.homeTeamId, awayTeamId: game.awayTeamId, id: { $ne: id }
    }, { id: 1, startDate: 1, startTimeTbd: 1, status: 1, homeTeamId: 1, awayTeamId: 1, homePoints: 1, awayPoints: 1, neutralSite: 1, _id: 0 }).lean(), now) : null;

    // The week to rank against: the game's own once it is played; before
    // that, the season's current week — the SAME rule the team page uses,
    // so the two pages give an unplayed game the same quadrant.
    const nowWeek = final ? null : await teamPage.currentWeek(yr);
    const rankWeek = final || nowWeek === null ? Number(game.week) : nowWeek;
    const espnFor = () => gamecast.espnFor(game);
    const [teams, ranks, homeRec, awayRec, homeOwner, awayOwner, values, boxed, net, apPolls, shots, liveEspn, logged] = await Promise.all([
        HoopsTeam.find({ season: yr, id: { $in: [homeId, awayId] } },
            { id: 1, school: 1, abbreviation: 1, mascot: 1, color: 1, alt_color: 1, logos: 1, _id: 0 }).lean(),
        Number.isFinite(rankWeek) ? teamPage.cachedRanks(yr, rankWeek) : {},
        recordFor(homeId, game),
        recordFor(awayId, game),
        teamPage.ownership(league, yr, homeId),
        teamPage.ownership(league, yr, awayId),
        teamPage.quadrantValues(league),
        final ? boxScore.getBox(id) : null,
        latestNet(yr, [homeId, awayId]),
        hoopsAp.cachedPolls(yr).catch(() => []),
        // A chart is optional: a bad one costs the tab, never the page.
        final ? shotCharts.forGame(game).catch(() => null) : null,
        // Live: ESPN's lines, fetched alongside the rest, not after it.
        live && game.sourceId ? espnFor() : null,
        // A final's Gamecast tab: CBBD's play log, stored with the chart.
        final ? shotCharts.logFor(id).then(l => !!l).catch(() => false) : false
    ]);
    const byId = new Map(teams.map(t => [Number(t.id), t]));
    // ESPN fills what CBBD has not stored yet: everything while the game is
    // on, and after the final whichever of the box and chart has not landed —
    // but only inside the batches' lookback. Past it CBBD will never send one,
    // and an ESPN stand-in would stand in for ever. (A chart for an undrafted
    // team never comes either; that one goes when the window closes.) Stored
    // CBBD data always wins. A failure just leaves the gap.
    const recent = now - new Date(game.startDate).getTime() <= boxScore.LOOKBACK_MS;
    // (The play log too: a chart stored before the log was kept has none,
    // and the Gamecast route stands ESPN in for it the same way.)
    const espn = liveEspn
        || (final && recent && game.sourceId && (!boxed || !shots || !logged) ? await espnFor() : null);
    // ESPN's live box knows only ESPN's ids: add ours from the roster, so its
    // lines link to the same player as a stored box would. A new box object
    // with new sides — espn.box is espn-summary's cached copy.
    let liveBox = espn && espn.box ? espn.box : null;
    if (!boxed && liveBox) {
        const sides = await Promise.all(['home', 'away'].map(async k => (liveBox[k] && Array.isArray(liveBox[k].players)
            ? Object.assign({}, liveBox[k], { players: await roster.withAthleteIds(yr, liveBox[k].players) })
            : liveBox[k])));
        liveBox = Object.assign({}, liveBox, { home: sides[0], away: sides[1] });
    }
    // Jersey numbers on the box, from the once-a-season roster import (the
    // key players get theirs through the team page's stats below).
    if (boxed) {
        await Promise.all(['home', 'away'].filter(k => boxed[k] && Array.isArray(boxed[k].players)).map(async k => {
            boxed[k].players = await roster.withJerseys(yr, boxed[k].players);
        }));
    }

    // A game still to play gets a PREVIEW: both teams' résumés from their
    // own team pages, earlier meetings, and a pregame win probability.
    let preview = null;
    if (!final && !replaced) {
        const [homeTeam, awayTeam] = await Promise.all([
            byId.has(homeId) ? teamPage.build(homeId, { season: yr }) : null,
            byId.has(awayId) ? teamPage.build(awayId, { season: yr }) : null
        ]);
        const before = new Date(game.startDate);
        // Today's barthags when BOTH sides have one, else both preseason —
        // never one of each, which would weigh December against October.
        //
        // Once the game has tipped, not today's: the job pulls twice a day
        // and a late tip can straddle a pull, so the "pregame" number would
        // move mid-game — or, on a game finished but not yet marked final,
        // rest on ratings that include its own result. A started game reads
        // its week's snapshot, frozen before the week's first tip.
        const started = live || (game.startDate && now >= new Date(game.startDate).getTime());
        const weekly = started && Number.isFinite(Number(game.week))
            ? await hoopsRanks.latestTorvik(yr, [homeId, awayId], { upToWeek: Number(game.week) }).catch(() => ({}))
            : null;
        const has = (r) => !!(r && r.barthag != null);
        let ratingsAsOf = 'preseason';
        let hB = homeTeam && homeTeam.preseason && homeTeam.preseason.barthag;
        let aB = awayTeam && awayTeam.preseason && awayTeam.preseason.barthag;
        if (weekly) {
            if (has(weekly[String(homeId)]) && has(weekly[String(awayId)])) {
                ratingsAsOf = 'week';
                hB = weekly[String(homeId)].barthag;
                aB = weekly[String(awayId)].barthag;
            }
        } else {
            const cur = (t) => !!(t && t.torvik && t.torvik.current && has(t.torvik));
            if (cur(homeTeam) && cur(awayTeam)) {
                ratingsAsOf = 'today';
                hB = homeTeam.torvik.barthag;
                aB = awayTeam.torvik.barthag;
            }
        }
        const pHome = homeWinProb(hB, aB, game.neutralSite);
        preview = {
            home: previewSide(homeTeam, before),
            away: previewSide(awayTeam, before),
            homeWinProb: pHome,
            // Which ratings the win probability rests on, for its footnote.
            ratingsAsOf,
            meetings: homeTeam ? homeTeam.games
                .filter(g => g.final && g.opponent.id === awayId && g.id !== id)
                .map(g => ({ id: g.id, startDate: g.startDate, startTimeTbd: g.startTimeTbd,
                    homeScore: g.us, awayScore: g.them, venue: g.venue, notes: g.notes })) : []
        };
    }

    const side = (teamId, oppId, rec, owner, points) => {
        const t = byId.get(teamId);
        const rawSeed = teamId === homeId ? game.homeSeed : game.awaySeed;
        const seedOf = rawSeed == null ? null : Number(rawSeed);
        const venue = venueFor(teamId, { homeId: game.homeTeamId, awayId: game.awayTeamId, neutralSite: game.neutralSite });
        const oppRank = ranks[String(oppId)];
        // Paid already: the quadrant it was PAID at (#502), as the team page
        // shows it, not one recomputed from ranks that have moved since. A
        // side's quadrantRank is the rank the OTHER side was paid against,
        // when that side's owner has been paid, so a Q3 tooltip never says #5
        // when it was banked against #120.
        const bankedFor = (o) => (final && o && o.banked ? o.banked[String(id)] : undefined);
        const paid = bankedFor(owner);
        const otherPaid = bankedFor(teamId === homeId ? awayOwner : homeOwner);
        const rank = otherPaid ? otherPaid.oppRank : ranks[String(teamId)];
        return {
            id: teamId,
            school: (t && t.school) || (teamId === homeId ? game.homeTeam : game.awayTeam),
            abbreviation: (t && t.abbreviation) || null,
            color: (t && t.color) || null,
            // The second colour, for when both primaries are navy (#506).
            altColor: (t && t.alt_color) || null,
            logo: t ? pickLogo(t.logos) || null : null,
            hasPage: !!t,
            // Beside the name: the AP poll in force at tip-off, as football
            // shows (display only, modules/hoops-ap.js).
            rank: hoopsAp.rankAt(apPolls, teamId, game.startDate),
            // The rank the OTHER side's quadrant is graded on (the
            // Torvik/CBBD blend, then NET) — the reason a Q1 can sit beside an unranked name.
            quadrantRank: Number.isFinite(rank) ? rank : null,
            // The official NCAA NET as ncaa.com shows it today (#533), or
            // null before it publishes. Today's, not the game's:
            // `quadrantRank` is what the game was graded against.
            net: net[String(teamId)] || null,
            // Through this game when played; going INTO it when not.
            record: rec,
            // The seed, on a postseason game that has one (NCAA, NIT, some
            // conference tournaments).
            seed: postseason && Number.isInteger(seedOf) && seedOf > 0 ? seedOf : null,
            points: (final || live) && Number.isFinite(Number(points)) && points != null ? Number(points) : null,
            // Postseason games are paid on the tournament ladder, not as a
            // quadrant (isRegular in hoops-detectors) — same rule as the team page.
            quadrant: paid ? paid.quadrant : postseason ? null : quadrantFor(oppRank, venue),
            owner: owner ? { franchiseName: owner.franchiseName, firstName: owner.firstName, name: owner.name,
                mine: !!viewerId && owner.accountId === String(viewerId) } : null,
            banked: owner && final && Object.prototype.hasOwnProperty.call(owner.points, String(id)) ? owner.points[String(id)] : null
        };
    };

    return {
        game: {
            id, season: yr, week: game.week, startDate: game.startDate, startTimeTbd: !!game.startTimeTbd,
            // A game from a season before the active one: its team links
            // open that season's team pages (?season=).
            past: Number.isFinite(Number(seasons.activeSeason('basketball'))) && yr < Number(seasons.activeSeason('basketball')),
            status: game.status || null, final, live, postseason,
            period: live && Number.isFinite(Number(game.period)) ? Number(game.period) : null,
            clock: live ? game.clock || null : null,
            // Points by half (and OT), from the live poller's scoreboard
            // lineScores — so a live game shows WHEN the points came, before
            // any box score exists. Null when either side has none.
            lines: (live || final) ? periodLines(game) : null,
            tournament: postseason ? (String(game.tournament || '').trim() || 'Postseason') : null,
            notes: displayNotes(game.gameNotes, yr), neutralSite: !!game.neutralSite,
            conferenceGame: !!game.conferenceGame && !teamPage.isConfTournament(game),
            venue: game.venue || null, city: game.city || null, state: game.state || null,
            tv: outlets(game.broadcasts)
        },
        home: side(homeId, awayId, homeRec, homeOwner, game.homePoints),
        away: side(awayId, homeId, awayRec, awayOwner, game.awayPoints),
        quadrantValues: values,
        rescheduled: replaced ? { id: replaced.id, startDate: replaced.startDate, startTimeTbd: !!replaced.startTimeTbd } : null,
        box: boxed || liveBox || null,
        // Whether the Gamecast tab has a log to read (GET /:id/plays), and,
        // live, each side's team fouls and bonus for the scoreboard.
        gamecast: !!(espn && espn.plays) || !!logged,
        fouls: live && espn && espn.plays ? playLog.teamFouls(espn.plays) : null,
        shots: shots || (espn && espn.shots) || null,
        preview
    };
}

module.exports = { build, recordThrough, periodLines };
