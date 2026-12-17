const express = require('express');
const { activeSeason } = require('../modules/active-season');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const Team = require('../models/team');
const { FBS_ONLY } = require('../modules/team-scope');
const franchiseRepo = require('../modules/franchise-repo');
const Draft = require('../models/draft');
const League = require('../models/league');
const { parseOdds, americanToProb, buildTeamMatcher } = require('../modules/cfp-odds');
const MarketSnapshot = require('../models/marketSnapshot');
const { buildSnapshotTeams } = require('../modules/market-snapshot');
const { teamsById, applyTeamFields } = require('../modules/team-refresh');
const teamNews = require('../modules/team-news');

// Getting All — FBS only, and that scoping is load-bearing, not tidiness.
//
// FCS schools share the `teams` collection as opponent REFERENCE DATA so a
// matchup row can render "vs EKU" instead of truncating the full name. They are
// not draftable. public/draftRoom.js builds the draft pool straight from this
// route, so while it answered the whole collection the board carried 126 FCS
// teams alongside the 138 FBS ones — Abilene Christian next to Alabama.
// tests/TeamScope.spec.js was written for exactly this hazard and pinned
// /draft, /scores, /users and /search; it never pinned the route the draft room
// actually calls. Latent until the next draft.
//
// Halves the payload as a side effect: ~1.4MB and ~14s against the M0 tier's
// byte cap, because a team document carries its whole per-season history and
// weeklyScore.
//
// The default stays whole ON PURPOSE. The draft room's copy is not just for
// display: makePick emits the team object it got from here straight to the
// socket, draft-socket stores it as picks[].team, and persistTeamsToUsers then
// copies that into user.seasons[].teams[]. So this payload BECOMES the persisted
// roster, and scoring matches on alternateNames while the cards read mascot /
// logos / abbreviation. Projecting it by default would quietly change what gets
// written to the database — a data migration, not a perf tweak.
//
// `?slim=1` is for callers that only need to enumerate teams: admin's
// calcAllTeams loops every team id to score it one at a time and reads nothing
// else. 1.4MB -> ~15KB for that caller, with nothing persisted from it.
router.get('/', async (req, res) => {
    try {
        const slim = req.query.slim === '1' || req.query.slim === 'true';
        const teams = slim
            ? await Team.find(FBS_ONLY, { id: 1, school: 1, _id: 0 }).lean()
            : await Team.find(FBS_ONLY);
        res.json(teams);
    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

//Getting Multiple Logos
router.post('/teamLogos', async (req, res) => {
    try {
        // Guard the $in value: only accept an array of ids so a crafted body
        // (e.g. an operator object) can't be injected into the query.
        if (!Array.isArray(req.body.teams)) {
            return res.status(400).json({message: 'teams must be an array of team ids'});
        }
        const teamLogos = await Team.find({id: {$in: req.body.teams}}, "id school logos color alt_color abbreviation mascot");

        if (JSON.stringify(teamLogos) === '[]') {
            res.status(400).json({message: `No teams found with names ${req.body.teams}`});
        } else {
            res.status(200).json(teamLogos);
        }

    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

//Getting All Logos
router.get('/teamLogos/all', async (req,res) => {
    try {
        const teamLogos = await Team.find({}, "id logos");

        if (JSON.stringify(teamLogos) === '[]') {
            res.status(400).json({message: `Couldn't get all logos for all teams`});
        } else {
            res.status(200).json(teamLogos);
        }

    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

// Getting cumulative fantasy scores for every team in a season, used to rank a
// team against the rest of the FBS. Projected down to just the ids/scores so
// this stays small (unlike a full Team.find()).
router.get('/scores/:season', async (req, res) => {
    try {
        const season = Number(req.params.season);
        if (!Number.isInteger(season)) {
            return res.status(400).json({message: 'Invalid season'});
        }
        const teams = await Team.find(
            {"seasons.season": season},
            {"id": 1, "school": 1, "seasons": {"$elemMatch": {"season": season}}}
        );
        res.status(200).json(teams);
    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

// Getting One
router.get('/:id', async (req, res) => {
    try {
        const teamName = await Team.find({id: req.params.id}, "school");

        if (JSON.stringify(teamName) === '[]') {
            res.status(400).json({message: `No teams found with id ${req.body.id}`});
        } else {
            res.status(200).json(teamName);
        }

    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

// A team's ESPN headlines (modules/team-news.js). A football team's id IS
// its ESPN id. Only ids we have a team for are passed on, so this is not an
// open relay to ESPN's feed. Always 200 with { items, error }: no news is
// an empty tab, never a broken page.
router.get('/:id/news', async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id)) return res.status(400).json({ message: 'team id must be a number' });
        if (!(await Team.exists({ id }))) return res.status(404).json({ message: 'No such team' });
        return res.json(await teamNews.newsFor('football', id));
    } catch (err) {
        return res.status(500).json({ message: err.message });
    }
});

// Getting All Info for One
router.get('/info/:id', async (req, res) => {
    try {
        const teamName = await Team.find({id: req.params.id});

        if (JSON.stringify(teamName) === '[]') {
            res.status(400).json({message: `No teams found with id ${req.body.id}`});
        } else {
            res.status(200).json(teamName);
        }

    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

// Getting All Teams from One Conference, as it stood in ?season= (default the
// active season). The team page's conference table is built from this list, so
// a past season has to get that season's members: 2016's Pac-12, not 2026's.
router.get('/conference/:conference', async (req, res) => {
    const season = Number(req.query.season || activeSeason('football'));
    if (!Number.isInteger(season)) return res.status(400).json({ message: 'Invalid season' });
    try {
        const teamName = await Team.find({seasons: {
            $elemMatch: {
                season,
                conference: req.params.conference
            }
        }});

        if (JSON.stringify(teamName) === '[]') {
            res.status(400).json({message: `No teams found with id ${req.body.id}`});
        } else {
            res.status(200).json(teamName);
        }

    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

//Updating One
router.patch('/:id', getTeam, async (req, res) => {

    var index = res.team.seasons.findIndex(x => x.season == activeSeason('football'));

    if (index == -1) {
        var newSeasonObject = {
            season: activeSeason('football'),
            conference: res.team.conference,
            weeklyScore: req.body.weeklyScore,
            cumulativeScoreV1: req.body.cumulativeScoreV1,
            cumulativeScoreV2: req.body.cumulativeScoreV2
        };

        res.team.seasons.push(newSeasonObject);
    } else {
        if (req.body.weeklyScore != null) {
            res.team.seasons[index].weeklyScore = req.body.weeklyScore;
        } 
    
    
        if (req.body.cumulativeScoreV1 != null) {
            res.team.seasons[index].cumulativeScoreV1 = req.body.cumulativeScoreV1;
        }
        
        if (req.body.cumulativeScoreV2 != null) {
            res.team.seasons[index].cumulativeScoreV2 = req.body.cumulativeScoreV2;
        }
    }

    try {
        const updatedTeam = await res.team.save();
        res.status(200).json(updatedTeam);
    } catch (err) {
        res.status(400).json({message: err.message});
    }
});

//Updating One With Season
router.patch('/:id/:season', getTeam, async (req, res) => {

    var index = res.team.seasons.findIndex(x => x.season == req.params.season);

    if (index == -1) {
        var newSeasonObject = {
            season: req.params.season,
            conference: res.team.conference,
            weeklyScore: req.body.weeklyScore,
            cumulativeScoreV1: req.body.cumulativeScoreV1,
            cumulativeScoreV2: req.body.cumulativeScoreV2
        };

        res.team.seasons.push(newSeasonObject);
    } else {
        if (req.body.weeklyScore != null) {
            res.team.seasons[index].weeklyScore = req.body.weeklyScore;
        } 
    
        if (req.body.cumulativeScoreV1 != null) {
            res.team.seasons[index].cumulativeScoreV1 = req.body.cumulativeScoreV1;
        }
        
        if (req.body.cumulativeScoreV2 != null) {
            res.team.seasons[index].cumulativeScoreV2 = req.body.cumulativeScoreV2;
        }
    }

    try {
        const updatedTeam = await res.team.save();
        res.status(200).json(updatedTeam);
    } catch (err) {
        res.status(400).json({message: err.message});
    }
});

//Updating Expected Wins for One With Season
router.post('/:season/expectedWins', async (req, res) => {

    // Validate season is a 4-digit year before using it in a file path,
    // otherwise a value like "../../server" is a path-traversal vector.
    if (!/^\d{4}$/.test(req.params.season)) {
        return res.status(400).json({message: 'Invalid season'});
    }

    // Read fresh (not require()) so editing the JSON and re-running picks up
    // the new values without needing a server restart.
    var teamJsonData;
    try {
        const file = path.join(__dirname, '..', 'json', `expectedWins${req.params.season}.json`);
        teamJsonData = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        return res.status(404).json({message: `No expected wins data for season ${req.params.season}`});
    }
    var updatedTeams = [];

    for (const teamJson of teamJsonData) {

        var team = await getTeamByName(teamJson.team);
        if (team == null) {
            console.log(`Skipping unknown team: ${teamJson.team}`);
            continue;
        }

        var index = team.seasons.findIndex(x => x.season == req.params.season);

        if (index > -1) {
            if (teamJson.expectedWins != null) {
                team.seasons[index].expectedWins = teamJson.expectedWins;
            }
        }

        try {
            const updatedTeam = await team.save();
            updatedTeams.push(updatedTeam);
        } catch (err) {
            // Log and keep going; sending a response here would collide with
            // the res.status(200) after the loop ("headers already sent").
            console.log(`Error saving expected wins for ${teamJson.team}: ${err.message}`);
        }
    }

    res.status(200).json(updatedTeams);
});

// Enrich each team's season with opponent-agnostic CFBD data: SP+ / FPI power
// ratings, 247 talent, returning production, and head coach. One run makes ~5
// CFBD calls total (each endpoint returns all teams), so it's cheap to schedule
// weekly. Commissioner/token-gated by the /teams middleware in server.js.
router.post('/:season/enrich', async (req, res) => {
    if (!/^\d{4}$/.test(req.params.season)) {
        return res.status(400).json({message: 'Invalid season'});
    }
    const season = Number(req.params.season);
    const cfbd = (path) => fetch(`https://api.collegefootballdata.com${path}`, {
        method: 'GET',
        headers: { 'Accept': 'application/json', 'Authorization': process.env.CFBD_API_KEY }
    }).then(r => r.ok ? r.json() : []);

    const norm = (s) => String(s == null ? '' : s).toLowerCase().trim();

    // Default 'all' pulls every endpoint (5 CFBD calls). The weekly enrichment
    // job also uses 'all' — with a 5k/mo budget it's cheap to keep talent,
    // returning production, and coaches fresh alongside SP+/FPI. The 'weekly'
    // and 'preseason' scopes are still valid for callers that want a subset.
    const scope = (req.body && req.body.scope) || 'all';
    if (!['all', 'weekly', 'preseason'].includes(scope)) {
        return res.status(400).json({ message: `Invalid scope '${scope}' (expected all|weekly|preseason)` });
    }
    const wantWeekly = scope === 'all' || scope === 'weekly';
    const wantPreseason = scope === 'all' || scope === 'preseason';
    const NONE = Promise.resolve([]);

    try {
        const [sp, fpi, talent, returning, coaches] = await Promise.all([
            wantWeekly ? cfbd(`/ratings/sp?year=${season}`) : NONE,
            wantWeekly ? cfbd(`/ratings/fpi?year=${season}`) : NONE,
            wantPreseason ? cfbd(`/talent?year=${season}`) : NONE,
            wantPreseason ? cfbd(`/player/returning?year=${season}`) : NONE,
            wantPreseason ? cfbd(`/coaches?year=${season}`) : NONE
        ]);

        // Build lookup maps keyed by normalized team name.
        const spMap = new Map();
        (Array.isArray(sp) ? sp : []).forEach(r => spMap.set(norm(r.team), r));

        // FPI has no overall rank field, so derive it by sorting the rating.
        const fpiMap = new Map();
        (Array.isArray(fpi) ? fpi : [])
            .filter(r => r.fpi != null)
            .sort((a, b) => b.fpi - a.fpi)
            .forEach((r, i) => fpiMap.set(norm(r.team), { fpi: r.fpi, rank: i + 1 }));

        // CFBD /talent keys the team as `team` (some other endpoints use
        // `school`). Rank is derived by sorting the composite, like FPI.
        const talentMap = new Map();
        (Array.isArray(talent) ? talent : [])
            .filter(r => r.talent != null)
            .sort((a, b) => b.talent - a.talent)
            .forEach((r, i) => talentMap.set(norm(r.team || r.school), { value: r.talent, rank: i + 1 }));

        const retMap = new Map();
        (Array.isArray(returning) ? returning : []).forEach(r => retMap.set(norm(r.team), r.percentPPA));

        // Coaches are coach-centric; flatten to a team->name map for the season.
        const coachMap = new Map();
        (Array.isArray(coaches) ? coaches : []).forEach(c => {
            (c.seasons || []).forEach(s => {
                if (Number(s.year) === season && s.school) {
                    coachMap.set(norm(s.school), `${c.firstName || ''} ${c.lastName || ''}`.trim());
                }
            });
        });

        const teams = await Team.find();
        let updated = 0;
        for (const team of teams) {
            const keys = [norm(team.school), ...((team.alternateNames || []).map(norm))];
            const pick = (map) => { for (const k of keys) if (map.has(k)) return map.get(k); return undefined; };

            const spR = pick(spMap), fpiR = pick(fpiMap), tal = pick(talentMap), ret = pick(retMap), coach = pick(coachMap);
            if (spR === undefined && fpiR === undefined && tal === undefined && ret === undefined && coach === undefined) continue;

            let idx = team.seasons.findIndex(x => x.season == season);
            if (idx === -1) {
                team.seasons.push({ season: season, conference: team.conference });
                idx = team.seasons.length - 1;
            }
            const s = team.seasons[idx];
            if (spR) {
                if (spR.rating != null) s.spRating = spR.rating;
                if (spR.ranking != null) s.spRank = spR.ranking;
                // Snapshot the weekly SP+ value so historical trends survive
                // (the API overwrites in place, losing prior weeks).
                if (spR.rating != null && req.body && req.body.week != null) {
                    if (!Array.isArray(s.spHistory)) s.spHistory = [];
                    const w = Number(req.body.week);
                    const existing = s.spHistory.find(h => h.week === w);
                    if (existing) { existing.rating = spR.rating; existing.rank = spR.ranking; }
                    else s.spHistory.push({ week: w, rating: spR.rating, rank: spR.ranking });
                }
            }
            if (fpiR) { s.fpiRating = fpiR.fpi; s.fpiRank = fpiR.rank; }
            if (tal) { s.talent = Number(tal.value); s.talentRank = tal.rank; }
            if (ret != null) {
                // percentPPA arrives as a 0-1 fraction; store as a 0-100 percent.
                var pct = Number(ret);
                s.returningProduction = Math.round((pct <= 1 ? pct * 100 : pct) * 10) / 10;
            }
            if (coach) s.coach = coach;

            await team.save();
            updated++;
        }

        res.status(200).json({
            season, scope, updated,
            counts: {
                sp: (sp || []).length, fpi: (fpi || []).length, talent: (talent || []).length,
                returning: (returning || []).length, coaches: (coaches || []).length
            }
        });
    } catch (err) {
        console.log('Error enriching teams:', err.message);
        res.status(400).json({message: err.message});
    }
});

// How fresh the stored CFP futures are, so the admin screen can say whether the
// board on file is a live price or August's. Read-only.
router.get('/:season/cfp-odds/status', async (req, res) => {
    if (!/^\d{4}$/.test(req.params.season)) {
        return res.status(400).json({ message: 'Invalid season' });
    }
    const season = Number(req.params.season);
    try {
        const teams = await Team.find(
            { seasons: { $elemMatch: { season } } },
            { seasons: { $elemMatch: { season } } }
        ).lean();
        let makeCount = 0, champCount = 0, updatedAt = null;
        teams.forEach(t => {
            const s = (t.seasons || [])[0];
            if (!s) return;
            if (s.cfpMakeOdds != null) makeCount++;
            if (s.cfpChampOdds != null) champCount++;
            if (s.cfpOddsUpdatedAt && (!updatedAt || s.cfpOddsUpdatedAt > updatedAt)) updatedAt = s.cfpOddsUpdatedAt;
        });
        res.json({ season, makeCount, champCount, updatedAt });
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

// Every stored snapshot for a season, newest first. Team rows are omitted — the
// listing is for picking one, not for reading its contents.
router.get('/:season/market-snapshots', async (req, res) => {
    if (!/^\d{4}$/.test(req.params.season)) {
        return res.status(400).json({ message: 'Invalid season' });
    }
    try {
        const rows = await MarketSnapshot.find({ season: Number(req.params.season) },
            { teams: 0, unmatched: 0 }).sort({ takenAt: -1 }).lean();
        res.json(rows.map(r => ({
            id: String(r._id), season: r.season, takenAt: r.takenAt, reason: r.reason,
            market: r.market || null, note: r.note || null, spWeek: r.spWeek != null ? r.spWeek : null,
            matchedCount: r.matchedCount != null ? r.matchedCount : null
        })));
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

// Ingest market CFP futures pasted from a sportsbook (make-CFP or championship
// odds). Dry-run by default (returns matched/unmatched preview so the paste can
// be verified); writes to team.seasons only when commit === true.
// body: { market: 'make' | 'champ', text: '<pasted odds>', commit: bool }
router.post('/:season/cfp-odds', async (req, res) => {
    if (!/^\d{4}$/.test(req.params.season)) {
        return res.status(400).json({ message: 'Invalid season' });
    }
    const season = Number(req.params.season);
    const market = req.body.market === 'champ' ? 'champ' : 'make';
    const field = market === 'champ' ? 'cfpChampOdds' : 'cfpMakeOdds';
    const commit = req.body.commit === true;
    try {
        const entries = parseOdds(req.body.text || '');
        if (!entries.length) {
            return res.status(400).json({ message: 'No odds could be parsed from the input' });
        }

        const teams = await Team.find(FBS_ONLY, 'id school alt_name1 alt_name2 alt_name3 alternateNames conference seasons');
        const match = buildTeamMatcher(teams);

        const matched = [], unmatched = [], seen = new Set();
        for (const e of entries) {
            const t = match(e.name);
            if (!t) { unmatched.push(e.name); continue; }
            if (seen.has(t.id)) continue;           // ignore duplicate lines
            seen.add(t.id);
            matched.push({ team: t, name: e.name, odds: e.odds, prob: Math.round(americanToProb(e.odds) * 1000) / 10 });
        }

        // Stamp the commit time alongside the odds. Nothing refreshes these on a
        // schedule, and they feed both the draft grade and the standings
        // projection's postseason term, so "when was this board pasted" is the
        // only way to tell a live price from an August one.
        const committedAt = new Date();
        if (commit) {
            for (const m of matched) {
                const team = m.team;
                let idx = team.seasons.findIndex(x => x.season == season);
                if (idx === -1) { team.seasons.push({ season, conference: team.conference }); idx = team.seasons.length - 1; }
                team.seasons[idx][field] = m.odds;
                team.seasons[idx].cfpOddsUpdatedAt = committedAt;
                await team.save();
            }
        }

        // Record what the board looked like after this paste. The odds are
        // overwritten in place on the Team docs, so without this there is no way
        // to answer "what did the market say in September" once October's board
        // lands on top of it.
        let snapshotId = null;
        if (commit) {
            const all = await Team.find({ seasons: { $elemMatch: { season } } },
                { id: 1, school: 1, alternateNames: 1, conference: 1, seasons: { $elemMatch: { season } } }).lean();
            const doc = await MarketSnapshot.create({
                season, takenAt: committedAt, reason: 'cfp-odds-paste', market,
                note: `${market === 'champ' ? 'Championship' : 'Make-CFP'} board committed`,
                matchedCount: matched.length, unmatchedCount: unmatched.length, unmatched,
                teams: buildSnapshotTeams(all, season)
            });
            snapshotId = String(doc._id);
        }

        res.status(200).json({
            season, market, field, dryRun: !commit,
            updatedAt: commit ? committedAt : null,
            snapshotId,
            matchedCount: matched.length, unmatchedCount: unmatched.length,
            matched: matched.map(m => ({ school: m.team.school, id: m.team.id, name: m.name, odds: m.odds, prob: m.prob })),
            unmatched
        });
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

//Refreshing All
router.post('/refresh', async (req, res) => {
    try {
        // /teams (not /teams/fbs) so FCS opponents come along — they are what
        // most week-1 cupcakes are, and without them a matchup row falls back to
        // the full school name and truncates ("vs Eastern Kent…"). CFBD carries a
        // real abbreviation for 127 of the 128, which is the whole point.
        //
        // Still ONE call: the endpoint returns every division, so D-II and D-III
        // (400+ rows the app has no use for) are dropped here rather than paid
        // for in a second request.
        const response = await fetch(`https://api.collegefootballdata.com/teams?year=${req.body.year}`, {
            method: 'GET',
            headers: {
            'Accept': 'application/json',
            'Authorization': process.env.CFBD_API_KEY
            }
        });

        const everyDivision = await response.json();
        if (!Array.isArray(everyDivision)) {
            return res.status(502).json({ message: 'CFBD returned no teams' });
        }
        // A row is usable only if it can satisfy the model's required fields.
        // Asked of the schema rather than hand-listed, so this cannot drift from
        // models/team.js — and it has to be ALL of them, not just abbreviation:
        // CFBD ships at least one FCS school with an abbreviation but no logos
        // (West Florida) and another missing logos, location and abbreviation
        // (Chicago State). insertMany is ordered, so a single invalid doc aborts
        // the whole insert, 400s the refresh, and skips the roster/draft
        // propagation that follows it.
        const invalidFields = (t) => {
            const err = new Team(Object.assign({}, t, {
                seasons: [{ season: req.body.year, conference: t.conference }]
            })).validateSync();
            return err ? Object.keys(err.errors) : null;
        };
        const skipped = [];
        var allTeams = everyDivision.filter(t => {
            // Unknown classification is skipped, never assumed FBS: /teams
            // returns every division, and guessing wrong would put a D-III
            // school in the draft pool. A payload that lost the field entirely
            // yields a visible "Refreshing 0 teams" rather than that.
            const c = String(t.classification || '').toLowerCase();
            if (c !== 'fbs' && c !== 'fcs') return false;
            t.classification = c;
            const bad = invalidFields(t);
            if (bad) { skipped.push(t.school + ' (' + bad.join(', ') + ')'); return false; }
            return true;
        });
        if (skipped.length) console.log('Skipping ' + skipped.length + ' team(s) missing required fields: ' + skipped.join('; '));

        var refreshedTeams = [];
        var newTeams = [];
        for (const team of allTeams) {
            var existingTeam = await Team.findOne({id: team.id});

            if (existingTeam != null) {
               
                existingTeam.school = team.school;
                existingTeam.mascot = team.mascot;
                existingTeam.abbreviation = team.abbreviation;
                existingTeam.classification = team.classification;
                existingTeam.alternateNames = team.alternateNames;
                existingTeam.color = team.color;
                existingTeam.alt_color = team.alt_color;
                existingTeam.logos = team.logos;
                existingTeam.twitter = team.twitter;
                existingTeam.location = team.location;

                var seasonIndex = existingTeam.seasons.findIndex(x => x.season == req.body.year);
                if (seasonIndex >= 0) {
                    existingTeam.seasons[seasonIndex].conference = team.conference;
                } else {
                    var newSeasonObject = {
                        season: req.body.year,
                        conference: team.conference
                    };

                    existingTeam.seasons.push(newSeasonObject);
                }

                var filter = {id: existingTeam.id};
                try {
                    var updatedTeam = await Team.findOneAndUpdate(filter, existingTeam, {new: true});
                    refreshedTeams.push(updatedTeam);
                } catch (err) {
                    console.log("Error updating team with id:", existingTeam.id);
                    console.log("Update error:", err.message);
                } 

            } else {
                var newSeasonObject = {
                    season: req.body.year,
                    conference: team.conference
                };
                team.seasons = [];
                team.seasons.push(newSeasonObject);
                newTeams.push(team)
            }
        }

        try {
            const fcsCount = allTeams.filter(t => t.classification === 'fcs').length;
            console.log("Refreshing " + refreshedTeams.length + " teams and adding " + newTeams.length + " new teams (" + fcsCount + " FCS, stored as opponent reference data)");
            const newCreatedTeams = await Team.insertMany(newTeams);

            // Propagate the fresh team fields (logos, school, mascot, colors, …)
            // into the denormalized copies the app actually renders from — user
            // rosters (seasons[].teams[]) and draft picks (picks[].team) —
            // otherwise Standings / My Team / Draft Room keep showing stale team
            // info even though the teams collection updated. Display fields are
            // global (same across seasons); see modules/team-refresh.js for which
            // are synced and why conference is deliberately excluded.
            const map = teamsById(allTeams);

            // FOOTBALL LEAGUES ONLY. The map is keyed by CFBD id, and CBBD numbers
            // basketball teams independently — CBB 87 is Florida, CFBD 87 is
            // Notre Dame — so an unscoped pass renamed a third of a hoops draft
            // to football schools (#545). The sport comes from the stored League
            // docs, not the active-season cache, which answers 'football' for
            // every league until it is primed. Excluding basketball rather than
            // selecting football keeps a league with no League doc in scope: the
            // schema's default sport is football, and the original leagues
            // pre-date the collection.
            const basketballLeagues = await League.distinct('code', { sport: 'basketball' });
            const footballLeague = { $nin: basketballLeagues };

            let rostersSynced = 0;
            // Franchise-side: rosters live on the season entry. Saved directly
            // rather than through saveBoth — nothing here touches the account.
            const rosters = await franchiseRepo.rosteredForWrite({ league: footballLeague });
            for (const u of rosters) {
                let changed = 0;
                (u.seasons || []).forEach(s => { changed += applyTeamFields(s.teams, map); });
                if (changed) { await u.save(); rostersSynced++; }
            }

            let draftsSynced = 0;
            const drafts = await Draft.find({ league: footballLeague, 'picks.0': { $exists: true } });
            for (const d of drafts) {
                // picks[].team is Mixed, so mutate the team objects then flag the
                // path for mongoose to persist.
                const changed = applyTeamFields((d.picks || []).map(p => p.team), map);
                if (changed) { d.markModified('picks'); await d.save(); draftsSynced++; }
            }
            console.log(`Team propagation: ${rostersSynced} rosters, ${draftsSynced} drafts updated`);

            var returnedTeams = {
                newTeams: newCreatedTeams,
                refreshedTeams: refreshedTeams,
                rostersSynced: rostersSynced,
                draftsSynced: draftsSynced
            };

            return res.status(201).json(returnedTeams);
        } catch (err) {
            console.log("Error refreshing teams: " + err.message);
            res.status(400).json({message: err.message});
        }
    } catch (err) {
        res.status(400).json({message: err.message});
    }
});

async function getTeam(req, res, next) {
    let team;
    try {
        team = await Team.findOne({id: req.params.id});
        if (team == null) {
            return res.status(404).json({message: 'Cannot find team'});
        }
    } catch (err) {
        return res.status(500).json({message: err.message});
    }
    res.team = team;
    next();
}

async function getTeamByName(teamName) {
    // Returns the matching team, or null if not found / on error. This is a
    // plain helper (no res in scope), so the caller decides how to respond.
    try {
        return await Team.findOne( { $or: [{"school": teamName}, {"alternateNames": teamName}]});
    } catch (err) {
        console.log(`Error looking up team ${teamName}: ${err.message}`);
        return null;
    }
}

module.exports = router;