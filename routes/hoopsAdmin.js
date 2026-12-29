// The basketball admin page (#518) and the one read it makes.
//
// Football and basketball admin are SEPARATE PAGES (Graham's call, on #518),
// not a section on football's /admin. This page is only buttons for the four
// basketball data tasks, each of which already exists as an admin-gated POST:
//
//   POST /hoops/teams/:season/ingest     teams           1 CBBD call
//   POST /hoops/games/:season/schedule   schedule        1 per 30-day window, +1 roster the first time
//   POST /hoops/games/refresh            results         1 per 30-day window (default: the last day)
//   POST /hoops/teams/:season/roster     jersey numbers  1 CBBD call
//
// Every one of them is billable against the shared 30k CBBD/CFBD pool, which
// is why the page shows the call count before it runs anything.
// Each also writes an audit row (#563) with that same call count, via
// audit.onReply in the route itself — so a run from anywhere is recorded.
//
// ---- who sees it ----
//
// The data tasks and preseason ratings: Admins only — the same answer
// requireAdmin gives the POSTs the buttons call. They are platform-wide, not
// one league's.
//
// The page itself also opens to a COMMISSIONER of a basketball league (#600),
// who gets that league's League setup and nothing else — the split football's
// /admin makes for a League Manager. A football commissioner is not in on
// basketball by virtue of that, and basketball stays invisible to everyone
// who is not (see modules/hoops-visibility.js). So anyone running no
// basketball league gets a plain 404, never a 403 — a 403 says the page
// exists.
//
// The gate is in THIS router, not the path list in server.js. That list gates
// non-GETs only, and most routes here are GETs. The preseason POSTs below sit
// behind that list's requireAdmin too, which answers a non-Admin 403 before
// this router runs (as it does for every /hoops POST, real or not, so it says
// nothing about basketball); the 404 here is the second line.
//
// ---- preseason ratings (#544) ----
//
//   GET  /preseason           what is on file, and whether the write is locked
//   POST /preseason/preview   a paste (text/plain) or {fetch: true}; every
//                             check, the comparison, nothing written
//   POST /preseason/apply     {rows, origin} from a preview; every check AGAIN,
//                             then the write and an audit row
//
// Apply re-checks rather than trusting the preview: the rows come back from
// the browser, and the season may have scored in between.

const express = require('express');
const HoopsTeam = require('../models/hoopsTeam');
const HoopsGame = require('../models/hoopsGame');
const HoopsRoster = require('../models/hoopsRoster');
const JobRun = require('../models/jobRun');
const seasons = require('../modules/active-season');
const cbbd = require('../modules/cbbd-client');
const roster = require('../modules/hoops-roster');
const { effectiveRoles } = require('../modules/dev-role');
const leagueCatalog = require('../modules/league-catalog');
const { leagueCodeFor, canManageLeague, managedLeagues } = require('../modules/league-access');
const { effectiveUser } = require('../modules/dev-role');
const torvik = require('../modules/torvik-import');
const audit = require('../modules/audit-log');
// A namespace, read at call time, so a test can widen the default and see
// the quote follow it.
const hoopsGames = require('./hoopsGames');

function isAdmin(req) {
    return !!(req.oidc && req.oidc.isAuthenticated() && effectiveRoles(req).includes('Admin'));
}

// Lives with fetchGamesInRange so the routes' audit rows quote the same cost.
const { windowsFor } = cbbd;

// The jobs the scheduler runs for basketball. hoops-scores and hoops-schedule
// do this page's tasks (the same refresh as POST /hoops/games/refresh, three
// days back nightly and four weeks ahead each morning); the rest are shown because "did last night's run work?" is the
// question an admin opens this page with.
const HOOPS_JOBS = ['hoops-scores', 'hoops-live', 'hoops-stats', 'hoops-schedule', 'hoops-media', 'hoops-ratings', 'hoops-net', 'hoops-ap', 'hoops-torvik', 'hoops-styles', 'hoops-turnover'];

// What is on file for the season, per task, plus the latest scheduled run of
// each basketball job. Free: Mongo reads only, never a CBBD call — this runs
// on every page load.
async function status() {
    const season = seasons.activeSeason('basketball');
    if (!Number.isFinite(season)) return { season: null };

    const { start, end } = cbbd.seasonRange(season);
    const [teams, withLogos, games, finals, lastFinal, numbered, rosterTeams, lastFetch, fullRoster, runs] = await Promise.all([
        HoopsTeam.countDocuments({ season }),
        HoopsTeam.countDocuments({ season, 'logos.0': { $exists: true } }),
        HoopsGame.countDocuments({ season }),
        HoopsGame.countDocuments({ season, status: 'final' }),
        HoopsGame.findOne({ season, status: 'final' }, { startDate: 1, _id: 0 }).sort({ startDate: -1 }).lean(),
        // Numbered rows only: unnumbered players are stored too (for their
        // ESPN ids), and the admin pages label these "numbered players".
        HoopsRoster.countDocuments(Object.assign({ season }, roster.NUMBERED)),
        HoopsRoster.distinct('teamId', Object.assign({ season }, roster.NUMBERED)),
        HoopsRoster.findOne({ season }, { fetchedAt: 1, _id: 0 }).sort({ fetchedAt: -1 }).lean(),
        roster.hasSeason(season),
        JobRun.aggregate([
            { $match: { jobName: { $in: HOOPS_JOBS } } },
            { $sort: { jobName: 1, startedAt: -1 } },
            { $group: { _id: '$jobName', doc: { $first: '$$ROOT' } } },
            { $replaceRoot: { newRoot: '$doc' } },
            { $project: { _id: 0, jobName: 1, status: 1, startedAt: 1, finishedAt: 1, message: 1 } }
        ])
    ]);

    const scheduleWindows = windowsFor(start, end);
    return {
        season,
        seasonStatus: seasons.sportStatus('basketball'),
        onFile: {
            teams: { teams, withLogos },
            games: { games, finals, lastFinal: lastFinal ? lastFinal.startDate : null },
            roster: { players: numbered, teams: rosterTeams.filter(t => t != null).length,
                fetchedAt: lastFetch ? lastFetch.fetchedAt : null }
        },
        // The confirm step's numbers. The schedule ingest also imports the
        // roster when none is on file in full — one more call.
        calls: {
            ingest: 1,
            schedule: scheduleWindows + (fullRoster ? 0 : 1),
            // The refresh's own default window, so a wider default changes
            // the quote rather than leaving it at 1.
            refresh: windowsFor(new Date(Date.now() - hoopsGames.DEFAULT_REFRESH_MS), new Date()),
            roster: 1
        },
        jobs: HOOPS_JOBS.map(name => runs.find(r => r.jobName === name) || { jobName: name, status: null })
    };
}

// The basketball league this page manages: the one being viewed if it is a
// basketball league, else the first basketball league on offer (an Admin
// arriving from football's page). null when there is none — the page then
// shows the data tasks only. The sport comes from the season cache, never
// the code's name.
async function managedLeague(req, viewed) {
    if (viewed && seasons.sportForLeague(viewed) === 'basketball') return viewed;
    const codes = await leagueCatalog.codes(req);
    return codes.find(c => seasons.sportForLeague(c) === 'basketball') || null;
}

// Where /hoops/admin sends an Admin instead of rendering: football's page when
// the league being viewed is a football one. Nothing viewed yet: stay.
function basketballAdminRedirect(viewed) {
    return viewed && seasons.sportForLeague(viewed) !== 'basketball' ? '/admin' : null;
}

// The league a NON-Admin manages on one sport's admin page (#600): the one
// being viewed if they run it, else the first they run in that sport. null
// when they run none. "Run" is canManageLeague's answer — the Auth0 flag's
// league or a commissioner list — so the viewed league only ever CHOOSES
// among leagues they already hold authority over; viewing grants nothing.
function managedFor(req, viewed, sport) {
    const mine = managedLeagues(req).filter(c => seasons.sportForLeague(c) === sport);
    if (viewed && mine.includes(viewed)) return viewed;
    return mine[0] || null;
}

// Where football's /admin sends a viewer instead of rendering, or null to
// render. An Admin viewing a basketball league goes to that league's page —
// otherwise /admin shows basketball managers and the basketball season inside
// football's tools. A commissioner goes there too when the basketball league
// being viewed is one they run, or when basketball is all they run.
// Here rather than inline in server.js so a test exercises the real rule.
function footballAdminRedirect(req, viewed) {
    const viewedSport = viewed ? seasons.sportForLeague(viewed) : 'football';
    if (isAdmin(req)) return viewedSport === 'basketball' ? '/hoops/admin' : null;
    if (viewedSport === 'basketball' && canManageLeague(req, viewed)) return '/hoops/admin';
    if (!managedFor(req, viewed, 'football') && managedFor(req, viewed, 'basketball')) return '/hoops/admin';
    return null;
}

// The league football's /admin MANAGES, which is what its tools read and
// write, and its season. An Admin manages the league they view (always
// football here — basketball is redirected above); anyone else the football
// league managedFor picks, falling back to the Auth0 flag's. It used to be the
// VIEWED league's season, so a League Manager viewing basketball got
// basketball's 2027 while managing their football league.
function footballManagedLeague(req, viewed) {
    if (isAdmin(req) && viewed) return viewed;
    return managedFor(req, viewed, 'football') || leagueCodeFor(effectiveUser(req));
}

function footballAdminSeason(req, viewed) {
    return seasons.seasonForLeague(footballManagedLeague(req, viewed));
}

// The navbar's admin link: the admin page for the sport of the league being
// viewed when the viewer may manage that league, else the page for a league
// they do run. null for someone who runs nothing.
function adminHref(req, viewed) {
    const viewedSport = viewed ? seasons.sportForLeague(viewed) : 'football';
    const pageFor = sport => (sport === 'basketball' ? '/hoops/admin' : '/admin');
    if (isAdmin(req)) return pageFor(viewedSport);
    if (viewed && canManageLeague(req, viewed)) return pageFor(viewedSport);
    const mine = managedLeagues(req);
    return mine.length ? pageFor(seasons.sportForLeague(mine[0])) : null;
}

// pageLocals builds what the navbar partial needs (user, userState). It lives
// in server.js with the rest of the session plumbing and is injected, so a
// test can mount the real router without the whole app.
function build({ pageLocals = () => ({}) } = {}) {
    const router = express.Router();

    router.get('/', async (req, res, next) => {
        try {
            if (!(req.oidc && req.oidc.isAuthenticated())) return res.redirect('/login');
            const admin = isAdmin(req);
            const locals = Object.assign({ user: null, userState: null, draftDefaults: '{}' }, pageLocals(req, res));
            const viewed = locals.viewerLeagueCode;
            // A commissioner of a basketball league gets League setup for it
            // (#600) — never the data tasks below, which are platform-wide.
            // Anyone running no basketball league: the same 404 as before.
            if (!admin && !managedFor(req, viewed, 'basketball')) return next();
            // Each sport's admin page follows the league being viewed, both
            // ways: switch to a football league here and the reload lands on
            // football's /admin, as switching to basketball there lands here.
            // For a commissioner, only a football league they run counts.
            const elsewhere = admin ? basketballAdminRedirect(viewed)
                : (viewed && seasons.sportForLeague(viewed) !== 'basketball' && canManageLeague(req, viewed) ? '/admin' : null);
            if (elsewhere) return res.redirect(elsewhere);
            const league = admin ? await managedLeague(req, viewed) : managedFor(req, viewed, 'basketball');
            // The league's own season, which is what League setup's tools read
            // and write — not football's.
            const year = league ? seasons.seasonForLeague(league) : seasons.activeSeason('basketball');
            const named = league ? (await leagueCatalog.named(req)).find(l => l.code === league) : null;
            res.render('hoopsAdmin', Object.assign(locals, {
                isAdmin: admin,
                // Create league is open to League Managers (#600), so the
                // link is too; an appointed commissioner without the role
                // cannot create one and does not get it.
                canCreateLeague: admin || effectiveRoles(req).includes('League Manager'),
                manageLeague: league, manageLeagueName: (named && named.name) || league, year
            }));
        } catch (err) {
            console.error(`hoops admin page: ${err && err.message}`);
            return res.status(500).send('Could not load the basketball admin page');
        }
    });

    router.get('/status', async (req, res) => {
        if (!isAdmin(req)) return res.status(404).json({ message: 'Not found' });
        try {
            return res.json(await status());
        } catch (err) {
            console.error(`hoops admin status: ${err && err.message}`);
            return res.status(500).json({ message: 'Could not read the basketball status' });
        }
    });

    // ---- preseason ratings ------------------------------------------------

    // The paste is the JSON file (~300 KB) or the page source, both past the
    // app-wide JSON parser's 100 KB. Sent as text/plain, which that parser
    // ignores, and read here with a limit sized for it.
    const pasteBody = express.text({ type: 'text/plain', limit: '3mb' });

    router.get('/preseason', async (req, res) => {
        if (!isAdmin(req)) return res.status(404).json({ message: 'Not found' });
        try {
            const season = seasons.activeSeason('basketball');
            if (!Number.isFinite(season)) return res.json({ season: null });
            const [now, locked] = await Promise.all([torvik.current(season), torvik.seasonUnderway(season)]);
            const { ranks, ...rest } = now;
            return res.json({ season, locked, url: torvik.jsonUrlFor(season), current: Object.assign(rest, { top: ranks.slice(0, 25) }) });
        } catch (err) {
            console.error(`hoops admin preseason: ${err && err.message}`);
            return res.status(500).json({ message: 'Could not read the preseason ratings' });
        }
    });

    router.post('/preseason/preview', pasteBody, async (req, res) => {
        if (!isAdmin(req)) return res.status(404).json({ message: 'Not found' });
        try {
            const season = seasons.activeSeason('basketball');
            if (!Number.isFinite(season)) return res.status(409).json({ message: 'No active basketball season' });

            let rows;
            let origin;
            try {
                if (req.body && typeof req.body === 'object' && req.body.fetch) {
                    rows = (await torvik.fetchFromTorvik(season)).rows;
                    origin = 'fetch';
                } else {
                    const parsed = torvik.parsePaste(typeof req.body === 'string' ? req.body : '');
                    if (parsed.season != null && Number(parsed.season) !== season) {
                        throw new Error(`that data file is for season ${parsed.season}, not ${season}`);
                    }
                    rows = parsed.rows;
                    origin = parsed.format;
                }
            } catch (err) {
                // The admin's input, not a server fault: say what was wrong.
                return res.status(422).json({ ok: false, problems: [err.message] });
            }
            return res.json(await previewOf(season, rows, origin));
        } catch (err) {
            console.error(`hoops admin preseason preview: ${err && err.message}`);
            return res.status(500).json({ message: 'Could not preview the preseason ratings' });
        }
    });

    router.post('/preseason/apply', async (req, res) => {
        if (!isAdmin(req)) return res.status(404).json({ message: 'Not found' });
        try {
            const season = seasons.activeSeason('basketball');
            if (!Number.isFinite(season)) return res.status(409).json({ message: 'No active basketball season' });
            const { rows, origin } = req.body || {};
            if (!Array.isArray(rows) || !SOURCES[origin]) {
                return res.status(400).json({ message: 'Send the rows and origin a preview returned' });
            }
            if (await torvik.seasonUnderway(season)) {
                return res.status(423).json({ message: `Locked: basketball ${season} already has scored games. A new preseason rank now would re-rank games not yet played.` });
            }
            const result = await torvik.check(season, rows);
            if (!result.ok) return res.status(422).json({ ok: false, problems: result.problems });

            const source = sourceLabel(season, origin);
            let written;
            try {
                written = await torvik.apply(season, result.matched, source);
            } catch (err) {
                // A partial write or a short stamp count. Audited too: the
                // data DID change, and this is what someone will look for.
                await audit.record(req, {
                    action: 'hoops.preseason', season: String(season),
                    summary: `Preseason ratings import FAILED for ${season}: ${err.message}`,
                    meta: { source, partial: err.partial, result: err.result || null }
                });
                return res.status(500).json({ ok: false, problems: [err.message] });
            }
            await audit.record(req, {
                action: 'hoops.preseason', season: String(season),
                summary: `Imported Torvik preseason ratings for ${season}: ${written.stamped} / ${written.teams} teams ranked (${source})`,
                meta: { source, written: written.written, matched: written.matched, stamped: written.stamped, teams: written.teams }
            });
            return res.json(Object.assign({ ok: true }, written));
        } catch (err) {
            console.error(`hoops admin preseason apply: ${err && err.message}`);
            return res.status(500).json({ message: 'Could not apply the preseason ratings' });
        }
    });

    return router;
}

// Where an import came from, as stamped on every team's preseason.source and
// shown on the card. Keyed so the browser sends a word, never the label.
const SOURCES = {
    fetch: 'fetched from barttorvik.com',
    json: 'pasted team_results.json',
    html: 'pasted T-Rank page source',
    file: 'pasted data file'
};

function sourceLabel(season, origin) {
    const file = origin === 'fetch' || origin === 'json' ? ` (${season}_team_results.json)` : '';
    return `barttorvik.com T-Rank preseason, ${SOURCES[origin]}${file}, ${new Date().toISOString().slice(0, 10)}`;
}

// Every check plus the comparison. `rows` goes back only when the checks pass,
// so Apply cannot be offered for a set that failed them.
async function previewOf(season, rows, origin) {
    const [result, now, locked] = await Promise.all([
        torvik.check(season, rows), torvik.current(season), torvik.seasonUnderway(season)
    ]);
    const out = { ok: result.ok, problems: result.problems, origin, locked,
        counts: { ratings: result.ratings, teams: result.teams, matched: result.matched.length } };
    if (!result.ok) return out;
    return Object.assign(out, {
        source: sourceLabel(season, origin),
        compare: torvik.compare(now.ranks, result.matched),
        rows
    });
}

module.exports = { build, sourceLabel, status, windowsFor, managedLeague, managedFor, footballAdminRedirect, basketballAdminRedirect, footballManagedLeague, footballAdminSeason, adminHref, HOOPS_JOBS };
