const express = require('express');
const mongoose = require('mongoose');
const { activeSeason, seasonForLeague, sportForLeague } = require('../modules/active-season');
const { seasonOf, seasonOrEmpty } = require('../public/season-of.js');
// Reads and writes both go through the repo, which owns the account/franchise
// split (#313) — no handler here touches either collection directly.
const franchiseRepo = require('../modules/franchise-repo');
const { rosterSize, rosterTeams, hydrateRosters } = require('../modules/roster-teams');
const router = express.Router();
const Game = require('../models/game');
const Team = require('../models/team');
const HoopsTeam = require('../models/hoopsTeam');
const { FBS_ONLY } = require('../modules/team-scope');
const Draft = require('../models/draft');
const Ranking = require('../models/ranking');
const scoring = require('../modules/scoring');
const rosterCorrection = require('../modules/roster-correction');
const draftPool = require('../modules/draft-pool');
const audit = require('../modules/audit-log');
const { pickLogo } = require('../public/logo.js');
const { sanitizeProfileUpdate, cloudinaryConfig } = require('../modules/profile-update');
const { canManageLeague } = require('../modules/league-access');
const requireAdmin = require('../modules/require-admin');
const { effectiveRoles } = require('../modules/dev-role');
const { hasScoredGames } = require('../modules/season-status');
const inviteToken = require('../modules/invite-token');
const leagueCatalog = require('../modules/league-catalog');
const { selectedLeague, seasonFor } = require('../modules/league-selection');
const { captainLockMs, captainFocusWeek, autoCaptainTeamId } = require('../modules/captain');
const captainEv = require('../modules/captain-ev');
const captainWeeks = require('../modules/captain-weeks');
const { findPoll } = require('../modules/scoring-detectors');
const { sanitizeSubscription, sanitizePrefs, MAX_SUBSCRIPTIONS } = require('../modules/push-subscription');
const { DEFAULT_LEAD_MINUTES: CAPTAIN_DEFAULT_LEAD_MINUTES } = require('../modules/captain-reminder');
const pushNotify = require('../modules/push-notify');
const pushDelivery = require('../modules/push-delivery');
const accountDeletion = require('../modules/account-deletion');
const hoopsCaptain = require('../modules/hoops-captain');
const { seasonModeWeeks } = require('../modules/hoops-modes');

// A week's Captain edits close when the manager's earliest game finishes; the
// tile keeps that week in focus for this long after its last kickoff before
// advancing to the next week.
const CAPTAIN_WEEK_GRACE_MS = 6 * 60 * 60 * 1000;

// The manager's regular-season games for a season, projected to the fields the
// kickoff-lock helpers need. Shared by the GET and PATCH captain handlers.
function captainGamesQuery(season, teamIds) {
    return Game.find(
        { season, seasonType: 'regular', $or: [{ homeId: { $in: teamIds } }, { awayId: { $in: teamIds } }] },
        { id: 1, week: 1, homeId: 1, homeTeam: 1, awayId: 1, awayTeam: 1, startDate: 1, startTimeTbd: 1, seasonType: 1, completed: 1 }
    ).lean();
}

// Distinct, vibrant avatar/display colors for managers — same family as the
// app's accent palette. A new player gets one not already used in the league.
const USER_COLORS = ['#ED5858', '#E0B341', '#71D28D', '#64B5F6', '#8E8CF0', '#F27E3F', '#4FC3C7', '#EC6FA6', '#9CCC65', '#C97BE0'];

async function pickUnusedColor(league) {
    const used = new Set((await franchiseRepo.usedColors(league)).map(c => String(c || '').toUpperCase()));
    const free = USER_COLORS.filter(c => !used.has(c.toUpperCase()));
    const pool = free.length ? free : USER_COLORS;
    return pool[Math.floor(Math.random() * pool.length)];
}

// Self-service profile edit: a signed-in user updates THEIR OWN franchise name
// / avatar / onboarding flag. The identity comes from the Auth0 session (never
// from the client), so a user can only edit their own record. This route is
// exempted from the commissioner gate in server.js precisely because it's
// self-scoped. franchiseName is stored on the current season; the rest are
// account-level.
router.patch('/me/profile', async (req, res) => {
    const oidcUser = req.oidc && req.oidc.user;
    const meta = oidcUser && oidcUser.user_metadata && oidcUser.user_metadata.metadata;
    const userId = meta && meta.userId;
    if (!userId) {
        return res.status(401).json({ message: 'No profile in session.' });
    }

    let clean;
    try {
        clean = sanitizeProfileUpdate(req.body, cloudinaryConfig().cloudName);
    } catch (err) {
        return res.status(400).json({ message: err.message });
    }

    try {
        // The only handler in the app that writes to BOTH documents, and the
        // reason loadForWrite hands back two names for what may be one object:
        // the avatar and the prompt flag belong to the PERSON, the franchise
        // name belongs to their entry in one league. With the flag unset both
        // names point at the same User doc and this is the single write it
        // always was.
        //
        // The franchise is the one in the league being VIEWED (#565). One
        // login can hold a football and a basketball franchise, and an
        // unscoped load names whichever Mongo finds first.
        let viewing;
        try { viewing = await selectedLeague(req); } catch (e) { viewing = ''; }
        const ctx = await franchiseRepo.loadForWrite(userId, { league: viewing || undefined });
        if (!ctx) return res.status(404).json({ message: 'User not found.' });
        const { account, franchise } = ctx;
        // That league's own season — basketball's 2026–27 is 2027, not
        // football's 2026. seasonFor is also what the page's APP_YEAR is
        // rendered from, so the server and the field's lock agree.
        const year = seasonFor(viewing);

        if (clean.avatarUrl !== undefined) {
            // Per league: the picture belongs to THIS franchise, and must not
            // move in the person's other leagues. Those still inherit the
            // account's, so freeze each at what it shows today BEFORE the
            // account's changes underneath it — otherwise changing the
            // basketball logo would change the football one too.
            //
            // Pinned even with NO franchise here: an Admin can view a league
            // they do not play in, and without the pin their change would land
            // in every league they do.
            await franchiseRepo.pinInheritedAvatars(account._id, franchise ? franchise._id : null, account.avatarUrl || null);
            if (franchise) franchise[franchiseRepo.AVATAR_OVERRIDE] = clean.avatarUrl;
            // The account keeps the LATEST choice: what a league joined later
            // starts with, and what shows where no league is in view.
            account.avatarUrl = clean.avatarUrl;
        }
        if (clean.prompted !== undefined) account.profilePrompted = clean.prompted;

        if (clean.franchiseName !== undefined && franchise) {
            // Only name the active season — never fall back to a prior season.
            // Before the league drafts the active year there's no entry to name,
            // so the update is ignored (the client locks the field to match).
            const season = (franchise.seasons || []).find(s => Number(s.season) === year);
            if (season) season.franchiseName = clean.franchiseName;
        }

        await franchiseRepo.saveBoth(ctx);
        const seasons = (franchise && franchise.seasons) || [];
        const current = seasons.find(s => Number(s.season) === year)
            || seasons[seasons.length - 1];
        const shown = franchise && franchise[franchiseRepo.AVATAR_OVERRIDE] !== undefined
            ? franchise[franchiseRepo.AVATAR_OVERRIDE] : account.avatarUrl;
        res.json({
            avatarUrl: shown || null,
            profilePrompted: account.profilePrompted,
            franchiseName: (current && current.franchiseName) || null
        });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// ---- Game-day push alerts (Web Push) ---------------------------------------
//
// All four routes are self-scoped: the identity comes from the Auth0 session,
// never from the client, so a manager can only ever read or change their own
// subscriptions. They're exempted from the commissioner gate in server.js for
// that reason (same rationale as /me/profile).
//
// Note what `allowed` does and does NOT do. It says whether this manager is
// eligible to receive sends at all — normally true, and false only while
// PUSH_RECIPIENT_IDS narrows delivery to other ids (modules/push-notify.js
// enforces that at send time). It lets the UI say so honestly instead of letting
// someone subscribe and then wonder why their phone is silent — but it is a
// LABEL, not the gate. The gate is server-side.
function sessionUserId(req) {
    const oidcUser = req.oidc && req.oidc.user;
    const meta = oidcUser && oidcUser.user_metadata && oidcUser.user_metadata.metadata;
    return (meta && meta.userId) || null;
}

// What the client needs to decide which state to render: the VAPID public key
// (public by definition — it ships to every browser), whether an alert would
// reach this manager at all, and what they're already subscribed to.
// Delete your own account (modules/account-deletion.js). The id comes from the
// real session, never the request, and the typed word guards against a stray call.
router.delete('/me/account', async (req, res) => {
    const login = req.oidc && req.oidc.user;
    const meta = (login && login.user_metadata && login.user_metadata.metadata) || {};
    if (!meta.userId) return res.status(401).json({ message: 'Sign in to delete your account.' });
    if (!req.body || req.body.confirm !== 'DELETE') {
        return res.status(400).json({ message: 'Type DELETE to confirm.' });
    }
    try {
        await accountDeletion.deleteAccount(meta.userId, { sub: login.sub });
        res.json({ deleted: true });
    } catch (err) {
        if (err.status === 404) return res.status(404).json({ message: 'This account was already deleted.' });
        console.error('account deletion failed:', err.message);
        res.status(500).json({ message: 'We couldn’t delete your account. Try again later, or contact your commissioner.' });
    }
});

router.get('/me/push', async (req, res) => {
    const userId = sessionUserId(req);
    if (!userId) return res.status(401).json({ message: 'No profile in session.' });

    try {
        // Account-side fields only, so no franchise is read here.
        const user = await franchiseRepo.byAccountId(userId, { fields: ['pushSubscriptions', 'pushPrefs'] });
        if (!user) return res.status(404).json({ message: 'User not found.' });
        const subs = user.pushSubscriptions || [];
        // `allowed` answers "would an alert actually reach me". Eligibility is
        // one half; the other is having a roster this season, because every
        // alert is triggered by a game one of your teams is playing. A manager
        // carried over from a prior season would otherwise be told alerts are on
        // and then never hear a thing.
        //
        // Pushes are per PERSON, so any league counts — each in its OWN season
        // (#568): basketball's 2026–27 is 2027, not football's 2026. Only
        // seasons.season is read; rosters are ~100KB a franchise.
        const franchises = await franchiseRepo.seasonsByLeague(userId);
        const playsThisSeason = franchises.some(f => (f.seasons || [])
            .some(s => Number(s.season) === Number(seasonFor(f.league))));
        const recipientOk = pushNotify.isAllowedRecipient(userId);
        // Which sections of the panel apply: each sport they play, and
        // Captain lock only where a league of theirs plays Captain (#557).
        const sections = await pushNotify.alertSections(franchises);
        res.json({
            configured: pushNotify.isConfigured(),
            allowed: recipientOk && playsThisSeason,
            // Why `allowed` is false, so the client does not blame the
            // allowlist for a manager who simply has no roster this season.
            reason: !recipientOk ? 'restricted' : (!playsThisSeason ? 'no-roster' : null),
            deviceCount: subs.length,
            sections,
            endpoints: subs.map(s => s.endpoint),
            prefs: user.pushPrefs || { score: true, leadChange: true, closeGame: true, final: true },
            vapidPublicKey: pushNotify.vapidConfig().publicKey
        });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Register this device. Idempotent by endpoint: re-subscribing the same browser
// replaces its record rather than adding a duplicate, which matters because the
// push service reissues an endpoint whenever it feels like it.
router.post('/me/push', async (req, res) => {
    const userId = sessionUserId(req);
    if (!userId) return res.status(401).json({ message: 'No profile in session.' });

    let clean;
    try {
        clean = sanitizeSubscription(req.body, req.get('User-Agent'));
    } catch (err) {
        return res.status(400).json({ message: err.message });
    }

    try {
        // Account-side: a device belongs to the person, not to one league's
        // entry. `franchise` goes unused here, which is the normal case.
        const ctx = await franchiseRepo.loadForWrite(userId);
        if (!ctx) return res.status(404).json({ message: 'User not found.' });
        const { account } = ctx;

        const subs = (account.pushSubscriptions || []).filter(s => s.endpoint !== clean.endpoint);
        if (subs.length >= MAX_SUBSCRIPTIONS) {
            // Drop the oldest rather than refusing: a manager hitting the cap is
            // someone whose browser keeps reissuing endpoints, and failing their
            // newest device is the wrong end to cut.
            subs.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
            const evicted = subs.splice(0, subs.length - MAX_SUBSCRIPTIONS + 1);
            for (const gone of evicted) {
                await pushDelivery.recordSetting(userId, 'device.evicted',
                    { endpoint: gone.endpoint, userAgent: gone.userAgent,
                      detail: `Oldest device dropped: the ${MAX_SUBSCRIPTIONS}-device limit was reached` });
            }
        }
        // A client new enough to send this registers a device whose worker
        // posts delivery receipts (public/sw.js), so missing receipts count
        // from now on. modules/push-health.js explains why that matters.
        if (req.body && req.body.receipts === true) clean.receiptsSince = new Date();
        subs.push(clean);
        account.pushSubscriptions = subs;
        await franchiseRepo.saveBoth(ctx);
        // public/push-alerts.js repairOnOpen: a device that lost its
        // subscription re-registered on page load, with no tap. Logged so the
        // Heroku logs show whether WebKit actually allows that.
        if (req.body && req.body.via === 'open') {
            console.log(`Push: device re-registered on open for ${userId} (${subs.length} device(s))`);
        }
        await pushDelivery.recordSetting(userId,
            req.body && req.body.via === 'open' ? 'device.repaired' : 'device.registered',
            { endpoint: clean.endpoint, userAgent: clean.userAgent,
              detail: `${subs.length} device(s) registered after this` });

        res.json({
            deviceCount: subs.length,
            allowed: pushNotify.isAllowedRecipient(userId)
        });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Unregister. With an endpoint in the body it removes that one device; without
// one it removes every device, which is what "turn alerts off" means.
router.delete('/me/push', async (req, res) => {
    const userId = sessionUserId(req);
    if (!userId) return res.status(401).json({ message: 'No profile in session.' });

    const endpoint = req.body && req.body.endpoint;
    try {
        const update = endpoint
            ? { $pull: { pushSubscriptions: { endpoint } } }
            : { $set: { pushSubscriptions: [] } };
        // pushSubscriptions is an ACCOUNT field — devices follow the person, not
        // their entry in one league.
        const before = await franchiseRepo.byAccountId(userId, { fields: ['pushSubscriptions'] });
        const held = ((before && before.pushSubscriptions) || []).length;
        await franchiseRepo.updateAccount(userId, update);
        const matched = endpoint
            ? ((before && before.pushSubscriptions) || []).some(s => s.endpoint === endpoint) : held > 0;
        if (matched) await pushDelivery.recordSetting(userId, endpoint ? 'device.removed' : 'alerts.off',
            { endpoint: endpoint || null, userAgent: req.get('User-Agent'),
              detail: endpoint ? 'One device removed' : 'Turned alerts off — every device removed' });
        const user = await franchiseRepo.byAccountId(userId, { fields: ['pushSubscriptions'] });
        res.json({ deviceCount: ((user && user.pushSubscriptions) || []).length });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Mute or unmute individual alert types. Partial: only the keys sent are changed.
router.patch('/me/push/prefs', async (req, res) => {
    const userId = sessionUserId(req);
    if (!userId) return res.status(401).json({ message: 'No profile in session.' });

    let clean;
    try {
        clean = sanitizePrefs(req.body);
    } catch (err) {
        return res.status(400).json({ message: err.message });
    }

    try {
        // Account-side: alert preferences follow the person across leagues.
        const ctx = await franchiseRepo.loadForWrite(userId);
        if (!ctx) return res.status(404).json({ message: 'User not found.' });
        const { account } = ctx;
        const defaults = { score: true, leadChange: true, closeGame: true, final: true, captainLock: true, captainLockLeadMinutes: CAPTAIN_DEFAULT_LEAD_MINUTES, recapReady: true,
            hoopsTipoff: true, hoopsCloseGame: true, hoopsFinal: true };
        const stored = account.pushPrefs ? account.pushPrefs.toObject ? account.pushPrefs.toObject() : account.pushPrefs : {};
        // What was in effect before this change, defaults filled in, so the
        // evidence trail records only a real change.
        const before = Object.assign({}, defaults, stored);
        const prefs = Object.assign({}, before, clean);
        account.pushPrefs = prefs;
        await franchiseRepo.saveBoth(ctx);
        const changed = pushDelivery.describePrefChange(before, clean);
        if (changed) await pushDelivery.recordSetting(userId, 'prefs', { detail: changed, userAgent: req.get('User-Agent') });
        res.json({ prefs });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Prove the chain works without waiting for a Saturday. Subject to the same
// eligibility rule as a real alert, so a test that stays silent is telling the
// truth about what a real game day would do.
router.post('/me/push/test', async (req, res) => {
    const userId = sessionUserId(req);
    if (!userId) return res.status(401).json({ message: 'No profile in session.' });
    try {
        const out = await pushNotify.sendTest(userId);
        await pushDelivery.recordSetting(userId, 'test', { detail: `Sent a test to ${out.sent || 0} device(s)`, userAgent: req.get('User-Agent') });
        res.json(out);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Is THIS device actually receiving alerts? public/push-alerts.js asks on
// page load (throttled) with the browser's own endpoint, and shows a
// "reconnect" banner on `silent`. POST so the endpoint — a capability URL —
// never lands in a URL or an access log. Only the caller's own devices are
// considered: an endpoint they do not hold answers `unknown`.
router.post('/me/push/health', async (req, res) => {
    const userId = sessionUserId(req);
    if (!userId) return res.status(401).json({ message: 'No profile in session.' });
    const endpoint = req.body && req.body.endpoint;
    try {
        const user = await franchiseRepo.byAccountId(userId, { fields: ['pushSubscriptions'] });
        const sub = ((user && user.pushSubscriptions) || []).find(s => s.endpoint === endpoint);
        if (!sub) return res.json({ status: 'unknown' });
        const { devices: [device] } = await pushDelivery.summarize(userId, [sub], { limit: 0 });
        const h = device.health;
        res.json({ status: h.status, silentStreak: h.silentStreak, lastReceivedAt: h.lastReceivedAt });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// The Captain state the tile renders from: which regular-season week the manager
// can currently act on, when it locks (their first kickoff, ISO), their current
// pick, and whether that week has already locked. `week` is null once the season
// is out of reach. Single source of truth for the lock rule.
router.get('/me/captain', async (req, res) => {
    const oidcUser = req.oidc && req.oidc.user;
    const meta = oidcUser && oidcUser.user_metadata && oidcUser.user_metadata.metadata;
    const userId = meta && meta.userId;
    if (!userId) return res.status(401).json({ message: 'No profile in session.' });

    // The league being VIEWED, as GET /users/:id reads it. One login can hold
    // a football and a basketball franchise, and an unscoped read hands back
    // whichever Mongo finds first — the picker would show one league's week
    // over the other's roster.
    let viewing;
    try { viewing = await selectedLeague(req); } catch (e) { viewing = ''; }
    if (viewing && sportForLeague(viewing) === 'basketball') {
        try {
            const season = Number(req.query.season) || seasonFor(viewing);
            // ?week= picks between open weeks (two can be open at once).
            const week = req.query.week != null ? Number(req.query.week) : null;
            const out = await hoopsCaptain.captainState({ userId, league: viewing, season, week });
            return res.status(out.status).json(out.body);
        } catch (err) {
            return res.status(500).json({ message: err.message });
        }
    }

    const seasonYear = Number(req.query.season) || activeSeason('football');
    const none = { season: seasonYear, week: null, lockAt: null, teamId: null, locked: true };
    try {
        // A pure read — this handler never saves. It was filed with the
        // write-bound ones during the phase 2 survey and is not; moving it here
        // rather than in its own change now that the surrounding file is being
        // rewritten anyway.
        //
        // Unprojected on purpose, as findById was: it reads the whole season
        // entry (teams, captains) and the projection would have to list them all.
        const user = await franchiseRepo.byAccountId(userId, { league: viewing || undefined });
        if (!user) return res.status(404).json({ message: 'User not found.' });
        const season = (user.seasons || []).find(s => Number(s.season) === seasonYear);
        if (!season || !(season.teams || []).length) return res.json(none);

        const teamIds = (season.teams || []).map(t => Number(t.id));
        const games = await captainGamesQuery(seasonYear, teamIds);
        // No-Captain weeks (title week if the league turned it off, Army–Navy)
        // are skipped, so the tile goes straight to the next week that counts.
        const offWeeks = await captainWeeks.captainOffWeeksForLeague(user.league, seasonYear);
        const focus = captainFocusWeek(games, teamIds, Date.now(), CAPTAIN_WEEK_GRACE_MS, offWeeks);
        if (!focus) return res.json(none);

        // The manager's own pick and the frozen default kept apart, so a
        // default never reads as a choice they made (modules/captain-ev.js).
        const parts = captainEv.pickParts(season.captains, focus.week);
        const pick = parts.picked;

        // What Captaining each team is worth this week, and the best bet.
        // Best-effort: the picker works without the numbers.
        let ev = { options: [], best: null };
        // A locked week's numbers would change nothing: skip the reads.
        if (Date.now() < focus.first) try {
            ev = await captainEv.captainOptions({ league: user.league, season: seasonYear, teamIds, week: focus.week });
        } catch (e) {
            console.error('captain options:', e && e.message);
        }
        const optionBy = new Map(ev.options.map(o => [o.teamId, o]));
        // The team doubled without a pick: frozen, else the season's rule as
        // it stands now — the best bet from 2027, the best average before.
        // Sent even while they have a pick, so clearing it can name the
        // default again without a reload.
        const prior = (season.weeklyScore || []).filter(w => Number(w.week) < focus.week);
        const autoTeamId = parts.frozenAuto != null ? parts.frozenAuto
            : captainEv.evDefault(seasonYear) ? ev.best
            : autoCaptainTeamId(season.teams, prior);

        // Each rostered team's slate for the focus week, so the picker can show
        // who they play and when — and mark the teams playing TWICE. CFBD has no
        // week 0 (the opening weekend is folded into week 1), so a handful of
        // teams have two games in one week; captaining one of those doubles both
        // of them, which is invisible from a grid of logos alone.
        const weekGames = games
            .filter(g => g.seasonType === 'regular' && Number(g.week) === focus.week)
            .sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));
        const mine = new Set(teamIds);
        const oppIds = [...new Set(weekGames.flatMap(g => [g.homeId, g.awayId]).filter(id => id != null && !mine.has(Number(id))))];
        const abbrById = {};
        if (oppIds.length) {
            (await Team.find({ id: { $in: oppIds } }, { id: 1, abbreviation: 1, _id: 0 }).lean())
                .forEach(t => { abbrById[t.id] = t.abbreviation || null; });
        }
        // Opponent rankings from the poll the SCORER reads (Playoff Committee,
        // else AP), so a rank here means that win pays the ranked bonus — much
        // of the model's value sits in beating ranked teams, and the pick is
        // made blind without it. A season with only a Coaches Poll stored shows
        // no ranks rather than ones that won't match the scoring.
        const rankDoc = await Ranking.findOne({ season: seasonYear, seasonType: 'regular' }).sort({ week: -1 }).lean();
        const poll = findPoll(rankDoc);
        const rankByName = {};
        ((poll && poll.ranks) || []).forEach(r => { if (r && r.school) rankByName[r.school] = r.rank; });
        const slate = teamIds.map(tid => ({
            teamId: tid,
            expected: optionBy.has(tid) ? captainEv.r1(optionBy.get(tid).expected) : null,
            games: weekGames
                .filter(g => Number(g.homeId) === tid || Number(g.awayId) === tid)
                .map(g => {
                    const isHome = Number(g.homeId) === tid;
                    const oppId = isHome ? g.awayId : g.homeId;
                    const oppName = isHome ? g.awayTeam : g.homeTeam;
                    const o = optionBy.has(tid) ? optionBy.get(tid).games.find(x => x.gameId === g.id) : null;
                    return {
                        gameId: g.id,
                        // As Captain: the extra points a win pays, and the chance of it.
                        winValue: o ? captainEv.r1(o.winValue) : null,
                        winProb: o ? Math.round(o.winProb * 100) / 100 : null,
                        opp: abbrById[oppId] || oppName || '',
                        oppRank: rankByName[oppName] || null,
                        ha: isHome ? 'vs' : '@',
                        kickoff: g.startTimeTbd ? null : (g.startDate || null)
                    };
                })
        }));

        res.json({
            season: seasonYear,
            week: focus.week,
            lockAt: new Date(focus.first).toISOString(),
            teamId: pick != null ? Number(pick) : null,
            autoTeamId: autoTeamId != null ? Number(autoTeamId) : null,
            bestTeamId: ev.best,
            locked: Date.now() >= focus.first,
            slate
        });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// ---- Captain audit trail ----------------------------------------------------
// A captain pick leaves NO history of its own: the PATCH below drops the week's
// entry and pushes a fresh one, so the stored subdoc is only ever the latest
// state. When a manager says "I picked X and it changed back", the data can say
// what the pick IS and when it was last written, and nothing more.
//
// So both outcomes are recorded: the write, and the REJECTED write. The
// rejection is the one that actually answers the question — an attempt to switch
// after kickoff repaints the picker into its locked state, which looks exactly
// like the pick reverting on its own.
//
// Best-effort, same as every other audit call: never fails the request.
const capName = (season, teamId) => {
    if (teamId == null) return 'no one';
    const t = ((season && season.teams) || []).find(x => Number(x.id) === Number(teamId));
    return (t && t.school) || `team ${teamId}`;
};
const capManager = (user) => `${user.firstName || ''} ${user.lastName || ''}`.trim() || String(user._id);

async function recordCaptain(req, { user, season, seasonYear, week, action, teamId, prevTeamId, via, note }) {
    const who = capManager(user);
    const summary = action === 'captain.locked'
        ? `${who} tried to set Week ${week} captain to ${capName(season, teamId)} after lock — stays ${capName(season, prevTeamId)}`
        : teamId == null
            ? `${who} cleared Week ${week} captain (was ${capName(season, prevTeamId)})`
            : `${who} set Week ${week} captain: ${capName(season, teamId)}`
                + (prevTeamId != null && Number(prevTeamId) !== Number(teamId) ? ` (was ${capName(season, prevTeamId)})` : '');
    return audit.record(req, {
        action,
        league: user.league || null,
        season: String(seasonYear),
        summary: via === 'admin' ? `${summary} · admin override` : summary,
        meta: {
            userId: String(user._id), week,
            teamId: teamId == null ? null : Number(teamId),
            prevTeamId: prevTeamId == null ? null : Number(prevTeamId),
            via, ...(note ? { note } : {})
        }
    });
}

// Self-service Captain pick (#230): the logged-in manager sets/clears their
// captained team for a regular-season week. Locks at the kickoff of their own
// earliest team that week (not the league-wide first game).
router.patch('/me/captain', async (req, res) => {
    const oidcUser = req.oidc && req.oidc.user;
    const meta = oidcUser && oidcUser.user_metadata && oidcUser.user_metadata.metadata;
    const userId = meta && meta.userId;
    if (!userId) return res.status(401).json({ message: 'No profile in session.' });

    const week = parseInt(req.body.week, 10);
    const teamId = req.body.teamId == null ? null : Number(req.body.teamId);

    // Scoped to the league being viewed, like the GET — see the note there.
    let viewing;
    try { viewing = await selectedLeague(req); } catch (e) { viewing = ''; }
    if (viewing && sportForLeague(viewing) === 'basketball') {
        try {
            const season = Number(req.body.season) || seasonFor(viewing);
            const out = await hoopsCaptain.captainWrite({ userId, league: viewing, season, week, teamId });
            // After the save (or the refusal): an audit row for a write
            // that never landed is worse than a missing one.
            if (out.audit) await recordCaptain(req, out.audit);
            return res.status(out.status).json(out.body);
        } catch (err) {
            return res.status(500).json({ message: err.message });
        }
    }

    const seasonYear = Number(req.body.season) || activeSeason('football');
    if (!Number.isInteger(week) || week < 1 || week > 16) {
        return res.status(400).json({ message: 'Captain applies to regular-season weeks 1–16 only.' });
    }
    try {
        // Franchise-side: captains live on the season entry, which belongs to
        // the manager's entry in ONE league.
        const ctx = await franchiseRepo.loadForWrite(userId, { league: viewing || undefined });
        if (!ctx || !ctx.franchise) return res.status(404).json({ message: 'User not found.' });
        const franchise = ctx.franchise;
        // The audit row is about the PERSON; their league comes off the entry.
        // Merged here so recordCaptain keeps one argument shape.
        const user = { _id: ctx.account._id, firstName: ctx.account.firstName,
                       lastName: ctx.account.lastName, league: franchise.league };
        const season = (franchise.seasons || []).find(s => Number(s.season) === seasonYear);
        if (!season) return res.status(404).json({ message: 'No roster for that season.' });
        const teamIds = (season.teams || []).map(t => Number(t.id));
        if (teamId != null && !teamIds.includes(teamId)) {
            return res.status(400).json({ message: 'That team is not on your roster.' });
        }

        // Neither the manager nor an admin can set one for a no-Captain week.
        // Clearing one (teamId null) stays allowed: a pick made before the
        // league turned title week off must still be removable.
        if (teamId != null && (await captainWeeks.captainOffWeeksForLeague(franchise.league, seasonYear)).has(week)) {
            return res.status(400).json({ message: 'No Captain this week.' });
        }
        // The manager's own pick: a frozen default is not one, and an audit
        // row saying "(was X)" about it would misreport what they chose.
        const prevTeamId = captainEv.pickParts(season.captains, week).picked;

        // Lock: the manager's earliest team of the week has kicked off.
        const weekGames = (await captainGamesQuery(seasonYear, teamIds)).filter(g => Number(g.week) === week);
        const lockMs = captainLockMs(weekGames, teamIds);
        if (lockMs != null && Date.now() >= lockMs) {
            await recordCaptain(req, {
                user, season, seasonYear, week, action: 'captain.locked', teamId, prevTeamId, via: 'self',
                note: `locked at ${new Date(lockMs).toISOString()}`
            });
            return res.status(409).json({ message: "That week's captain is locked — your first team has kicked off." });
        }
        // Safety backstop: if a kickoff can't be determined (schedule missing) but
        // the week already has a completed game, never allow retro-editing it.
        if (lockMs == null && weekGames.some(g => g.completed === true)) {
            await recordCaptain(req, {
                user, season, seasonYear, week, action: 'captain.locked', teamId, prevTeamId, via: 'self',
                note: 'no kickoff time; week already has a completed game'
            });
            return res.status(409).json({ message: 'That week is locked.' });
        }

        if (!Array.isArray(season.captains)) season.captains = [];
        // A pick replaces whatever the week holds, a frozen default included.
        // Clearing removes only the manager's own pick: the default stays,
        // so the week still has the Captain the picker names.
        season.captains = season.captains.filter(c => Number(c.week) !== week || (teamId == null && c.auto));
        if (teamId != null) season.captains.push({ week, teamId });
        await franchiseRepo.saveBoth(ctx);
        // After the save: an audit row for a write that never landed is worse
        // than a missing one.
        await recordCaptain(req, {
            user, season, seasonYear, week, action: 'captain.set', teamId, prevTeamId, via: 'self'
        });
        res.json({ season: seasonYear, week, teamId, captains: season.captains });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Which of a manager's franchises a commissioner write is about.
//
// A person can hold a football and a basketball franchise, and an unscoped
// load changes whichever Mongo finds first. So: `league` in the body if sent;
// else the league the caller is viewing, when the manager has a franchise
// there; else the manager's only franchise. An Admin views their own league,
// not necessarily the manager's, so the viewed league alone 404'd every
// cross-league write. Two franchises and neither named: refuse.
//
// This only picks the DOCUMENT. Whether the caller may manage that league is
// still canManageLeague's answer (or the Admin role) — viewing a league is not
// authority over it.
//
// Returns { league } or { status, message }.
async function managerLeague(req, accountId) {
    const leagues = await franchiseRepo.leaguesFor(accountId);
    let viewing;
    try { viewing = await selectedLeague(req); } catch (e) { viewing = ''; }
    const sent = req.body && req.body.league;
    // A league named but not theirs is an error, not a hint to fall back on:
    // falling through would write to a league nobody asked for.
    if (sent && !leagues.includes(sent)) {
        return { status: 404, message: 'That manager has no team in that league.' };
    }
    const league = sent ? sent
        : (viewing && leagues.includes(viewing)) ? viewing
        : leagues.length === 1 ? leagues[0] : null;
    if (league) return { league };
    return leagues.length
        ? { status: 400, message: 'This manager plays in more than one league — say which.' }
        : { status: 404, message: 'User not found.' };
}

// The weeks the Captain Override offers, for the league's own season:
// football's regular season, or basketball's mode weeks (modules/hoops-modes.js)
// — which run to the end of February and are not football's 1–16.
router.get('/league/:league/captain-weeks', async (req, res) => {
    const league = req.params.league;
    if (!canManageLeague(req, league)) {
        return res.status(403).json({ message: 'Forbidden: not your league' });
    }
    try {
        const sport = sportForLeague(league);
        const season = Number(req.query.season) || seasonFor(league);
        const weeks = sport === 'basketball'
            ? await seasonModeWeeks(season)
            : Array.from({ length: 16 }, (_, i) => i + 1);
        res.json({ league, sport, season, weeks });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Admin override: set any user's captain for any week (no kickoff lock).
// body: { league?, season?, week, teamId } — teamId null clears the pick.
router.patch('/:id/captain', async (req, res) => {
    if (!effectiveRoles(req).includes('Admin')) {
        return res.status(403).json({ message: 'Admin only.' });
    }
    const week = parseInt(req.body.week, 10);
    const teamId = req.body.teamId == null ? null : Number(req.body.teamId);
    try {
        // Franchise-side, same as the self-serve route above — and scoped to ONE
        // league (see managerLeague).
        const scope = await managerLeague(req, req.params.id);
        if (!scope.league) return res.status(scope.status).json({ message: scope.message });
        const league = scope.league;

        // A basketball league takes hoopsCaptain's path, as PATCH /me/captain
        // does: its own season, its mode weeks, its atomic write (which keeps a
        // default frozen for another week, and lets a pick replace this
        // week's). The tip-off lock is skipped, as football's kickoff lock is.
        if (sportForLeague(league) === 'basketball') {
            const season = Number(req.body.season) || seasonFor(league);
            const out = await hoopsCaptain.captainWrite({ userId: req.params.id, league, season, week, teamId, via: 'admin' });
            if (out.audit) await recordCaptain(req, out.audit);
            if (out.status !== 200) return res.status(out.status).json(out.body);
            return res.json(Object.assign({ userId: req.params.id }, out.body));
        }

        const seasonYear = Number(req.body.season) || seasonFor(league);
        if (!Number.isInteger(week) || week < 1 || week > 16) {
            return res.status(400).json({ message: 'Captain applies to regular-season weeks 1–16 only.' });
        }
        const ctx = await franchiseRepo.loadForWrite(req.params.id, { league });
        if (!ctx || !ctx.franchise) return res.status(404).json({ message: 'User not found.' });
        const franchise = ctx.franchise;
        const user = { _id: ctx.account._id, firstName: ctx.account.firstName,
                       lastName: ctx.account.lastName, league: franchise.league };
        const season = (franchise.seasons || []).find(s => Number(s.season) === seasonYear);
        if (!season) return res.status(404).json({ message: 'No roster for that season.' });
        if (teamId != null) {
            const teamIds = (season.teams || []).map(t => Number(t.id));
            if (!teamIds.includes(teamId)) {
                return res.status(400).json({ message: 'That team is not on their roster.' });
            }
        }
        // Neither the manager nor an admin can set one for a no-Captain week.
        // Clearing one (teamId null) stays allowed: a pick made before the
        // league turned title week off must still be removable.
        if (teamId != null && (await captainWeeks.captainOffWeeksForLeague(franchise.league, seasonYear)).has(week)) {
            return res.status(400).json({ message: 'No Captain this week.' });
        }
        // The manager's own pick: a frozen default is not one, and an audit
        // row saying "(was X)" about it would misreport what they chose.
        const prevTeamId = captainEv.pickParts(season.captains, week).picked;
        if (!Array.isArray(season.captains)) season.captains = [];
        season.captains = season.captains.filter(c => Number(c.week) !== week);
        if (teamId != null) season.captains.push({ week, teamId });
        await franchiseRepo.saveBoth(ctx);
        await recordCaptain(req, {
            user, season, seasonYear, week, action: 'captain.set', teamId, prevTeamId, via: 'admin'
        });
        res.json({ userId: req.params.id, season: seasonYear, week, teamId, captains: season.captains });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

//Getting All
router.get('/', async (req, res) => {
    try {
        const users = await franchiseRepo.all();
        res.json(users);
    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

//Getting All By Season
router.get('/season/:seasonYear', async (req, res) => {
    try {
        const users = await franchiseRepo.bySeason(req.params.seasonYear,
            { fields: ['firstName', 'lastName', 'league', 'lastUpdated', 'color', 'seasons'] });
        res.json(users);
    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

//Getting All By League
router.get('/league/:leagueCodeReq/all', async (req, res) => {
    var leagueCode = req.params.leagueCodeReq;
    try {
        console.log("finding all users in league", leagueCode);
        const users = await franchiseRepo.byLeague(leagueCode);
        res.json(users);
    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

// Full league roster with active-season membership, for the admin "Season
// Roster" toggle. `inSeason` = has an entry for the active season; `scored` =
// that season already has banked points (so removing them would drop this
// year's scores — the UI confirms before doing that).
router.get('/league/:leagueCodeReq/roster', async (req, res) => {
    const leagueCode = req.params.leagueCodeReq;
    if (!canManageLeague(req, leagueCode)) {
        return res.status(403).json({ message: 'Forbidden: not your league' });
    }
    try {
        const year = leagueSeason(leagueCode);
        // The original projection, kept. It already included authSub — this
        // route reduces it to `linked` below and never sends it raw — so there
        // was never a reason to widen the read.
        const users = await franchiseRepo.byLeague(leagueCode, { fields: [
            'firstName', 'lastName', 'color', 'email', 'authSub',
            'seasons.season', 'seasons.teams.id', 'seasons.weeklyScore.scoreByTeam'
        ] });
        const players = users.map(u => {
            const s = (u.seasons || []).find(x => Number(x.season) === year);
            const scored = !!(s && (s.weeklyScore || []).some(w => (w.scoreByTeam || []).length > 0));
            // Has this person ever actually played? Manager Logins needs to tell a
            // long-standing member from one who was never set up, and `authSub`
            // alone can't: it's only learned when someone loads a page, so every
            // member who hasn't signed in since the feature shipped looks brand
            // new. Anyone who has ever been drafted a team plainly has a working
            // login — you can't draft without one — so that's the honest signal
            // while `authSub` catches up.
            // rosterSize, not `x.teams.length`: a basketball roster is stored
            // as teamRefs (#478), so counting only the embedded copies reports
            // every hoops manager as never having been drafted — which this
            // panel then renders as "no login", the opposite of the truth.
            const hasPlayed = (u.seasons || []).some(x => rosterSize({ seasons: [x] }, x.season) > 0);
            return {
                _id: u._id, firstName: u.firstName, lastName: u.lastName, color: u.color,
                inSeason: !!s, scored, linked: !!u.authSub, hasPlayed, email: u.email || null
            };
        }).sort((a, b) => (a.firstName + ' ' + a.lastName).localeCompare(b.firstName + ' ' + b.lastName));
        // Once the season is underway, only an admin can change the roster —
        // removing a scored player would drop that year's data (needs a rescore).
        const isAdmin = effectiveRoles(req).includes('Admin');
        const seasonUnderway = await hasScoredGames(leagueCode, year);
        // `seasonUnderway` is reported separately from `locked` because an Admin
        // is never locked but still needs to know: adding a player now means a
        // franchise on an empty roster.
        res.json({
            season: String(year), isAdmin, seasonUnderway,
            editable: isAdmin || !seasonUnderway,
            locked: !isAdmin && seasonUnderway,
            players
        });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

//Getting All By League & Current Year
router.get('/league/:leagueCodeReq', async (req, res) => {
    var leagueCode = req.params.leagueCodeReq;
    // The league's OWN season, not football's. This route is now reachable
    // for a basketball league — #319 part 2 is what made a member able to
    // ask for one — and it was answering with the football season's roster.
    // seasonForLeague falls back to the league's sport, so the two football
    // leagues are unaffected.
    const year = req.query.season || seasonForLeague(leagueCode) || activeSeason('football');
    try {
        console.log("finding all users in league", leagueCode, "season", year);
        const users = await franchiseRepo.byLeagueAndSeason(leagueCode, year, { fields: [
            'firstName', 'lastName', 'email', 'league', 'lastUpdated', 'color',
            'avatarUrl', 'profilePrompted', 'seasons'
        ] });
        await hydrateRosters(users, year);
        res.json(users);
    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

//Getting All By League & Previous Year
router.get('/league/:leagueCodeReq/previous', async (req, res) => {
    var leagueCode = req.params.leagueCodeReq;
    try {
        console.log("finding user in league", leagueCode);
        const users = await franchiseRepo.byLeagueAndSeason(leagueCode, activeSeason('football') - 1,
            { fields: ['firstName', 'lastName', 'league', 'lastUpdated', 'color', 'seasons'] });
        res.json(users);
    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

//Getting One By Id
router.get('/:id', async (req, res) => {
    var userId = req.params.id;
    // A malformed id (/users/null from a /userHome link with no ?user=, #641)
    // made Mongoose throw a CastError that surfaced as a 500. It is a bad
    // request. A well-formed id with no franchise here stays an empty array —
    // the tests pin that, and the page renders it as "not in this league".
    if (!mongoose.isValidObjectId(userId)) return res.status(400).json({ message: 'Invalid manager id.' });

    try {
        // SCOPED TO THE LEAGUE BEING VIEWED. byAccountId without a league
        // returns whichever franchise Mongo hands back first, and an account
        // can hold more than one — so My Team rendered the football team
        // under the basketball league's header, with football season pills
        // and a football roster. Same shape as the wrong-league draft write
        // in #481.
        const viewing = await selectedLeague(req);
        const one = await franchiseRepo.byAccountId(userId, { league: viewing });
        const user = one ? [one] : [];
        // Refs resolved into `teams`, because every client reads that and
        // only that — see the note on hydrateRosters.
        await hydrateRosters(user, seasonFor(viewing));
        res.json(user);
    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

//Getting One By Season
router.get('/:id/season', async (req, res) => {
    var userId = req.params.id;
    // The league being viewed, and ITS season — not football's. See the note
    // on GET /:id above.
    const viewing = await selectedLeague(req);
    const own = seasonForLeague(viewing);
    var year = Number.isFinite(own) ? own : activeSeason('football');

    try {
        // Returns an ARRAY, as User.find() did — the client indexes [0].
        //
        // The field list is NOT optional. Without it this spreads the whole
        // document into the response, and /users has no per-id ownership check —
        // so any signed-in manager could read any other manager's Auth0 subject
        // and their devices' push encryption keys by id.
        // Season-scoped at the QUERY, not filtered in JS afterwards: the
        // original projected one season, and fetching every season to throw
        // most away is ~4x the bytes on a cluster capped near 85KB/s.
        const scoped = await franchiseRepo.byLeagueAndSeasonForAccount(userId, year,
            { league: viewing, fields: ['firstName', 'lastName', 'league', 'lastUpdated', 'color', 'seasons'] });
        await hydrateRosters(scoped, year);
        res.json(scoped);
    } catch (err) {
        res.status(500).json({message: err.message});
    }
});

//Creating One
router.post('/', async (req, res) => {

    // A real league, checked before the permission gate — canManageLeague()
    // answers `true` for an Admin no matter what it's handed, including
    // undefined, so a client that forgot to send one produced a member belonging
    // to neither league. They then vanish from every league-scoped list while
    // still existing, which is a confusing way to find out.
    // Against the CATALOG, not the hardcoded scoring-defaults array. This is
    // the ONLY path that creates a franchise, so while it read that array a
    // league existing solely in the database could be created, named and
    // selected — and then never have a single member. Which makes the member
    // league switcher unreachable for exactly the leagues it was built for.
    const known = await leagueCatalog.codes(req);
    if (!known.includes(req.body.league)) {
        return res.status(400).json({ message: 'A valid league is required.' });
    }

    // A League Manager may only add players to their own league (Admins: any).
    if (!canManageLeague(req, req.body.league)) {
        return res.status(403).json({ message: 'Forbidden: not your league' });
    }

    // Creating a franchise once the season is underway is a destructive act, not
    // an additive one: the new manager joins with an empty roster and sits in the
    // standings on zero, quietly distorting every ranking. Same lock as the
    // season roster and scoring config — League Managers can't, Admins can, since
    // they're the ones who can rescore afterwards.
    if (!effectiveRoles(req).includes('Admin')
        && await hasScoredGames(req.body.league, leagueSeason(req.body.league))) {
        return res.status(423).json({
            message: 'Adding a player is locked once the season is underway (they would start with an empty roster). Ask an admin.'
        });
    }

    // Required, not optional. The email is the only thing that makes an invite
    // link safe to send: without it invite-bind has nothing to check a claimer
    // against, so the first person to open the link takes the franchise. (That
    // trust-on-first-use path still exists, but only for records created before
    // this feature — no NEW franchise should be born weaker than it has to be.)
    // The admin form is the sole caller, so nothing else breaks.
    //
    // Checked after the two gates above deliberately: "you can't do this at all"
    // and "you can't do this right now" are more useful answers than a field
    // complaint the caller can't act on anyway.
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!email) {
        return res.status(400).json({ message: 'An email is required so the invite link can be tied to them.' });
    }

    var date = new Date();
    var centralTime = date.toLocaleString("en-US", {timeZone: "America/Chicago"});

    // A new player joins the ACTIVE season (the sport's season) with an empty
    // roster — the draft fills it. Server-owned so it can't drift to the wall-
    // clock calendar year. `color` is auto-assigned from the palette when the
    // caller doesn't supply one (the admin form no longer does).
    const seasons = (Array.isArray(req.body.seasons) && req.body.seasons.length)
        ? req.body.seasons
        : [{ season: leagueSeason(req.body.league) }];
    const color = req.body.color || await pickUnusedColor(req.body.league);

    // The one route that CREATES the pair, and the one place an orphan Account
    // could come from. createManager routes each field to its document and, if
    // the franchise write fails, deletes the account it just made — because an
    // account with no franchise is not an inert half-record: decideInvite reads
    // a missing league as "no league constraint", so an orphan is an account
    // that can claim an invite minted for ANY league.
    try {
        const newUser = await franchiseRepo.createManager({
            firstName: req.body.firstName,
            lastName: req.body.lastName,
            email: email,
            seasons: seasons,
            color: color,
            league: req.body.league,
            lastUpdated: centralTime
        });
        await audit.record(req, {
            action: 'user.create',
            league: newUser.league, season: String(leagueSeason(newUser.league)),
            summary: `Added ${newUser.firstName} ${newUser.lastName}`,
            meta: { userId: String(newUser._id) }
        });
        res.status(201).json(newUser);
    } catch (err) {
        res.status(400).json({message: err.message});
    }
});

// Mint an invite link for a player (modules/invite-token.js). The commissioner
// copies it and sends it however they normally talk to the league.
//
// POST, not GET, for two reasons: the response is a bearer credential and has no
// business in browser history or a referrer header, and server.js leaves GET
// reads open to every authenticated member — as a GET this would let anyone mint
// a link for anyone else's franchise. As a POST it lands in the commissioner
// tier automatically.
//
// Deliberately NOT season-gated. Creating a franchise mid-season is destructive;
// handing an existing manager a way back into their own account is not, and
// mid-season is exactly when someone loses access to their login.
router.post('/:id/invite-link', async (req, res) => {
    try {
        const user = await franchiseRepo.byAccountId(req.params.id,
            { fields: ['league', 'firstName', 'lastName', 'authSub', 'deletedAt'] });
        if (!user || user.deletedAt) return res.status(404).json({ message: 'Cannot find user' });
        if (!canManageLeague(req, user.league)) {
            return res.status(403).json({ message: 'Forbidden: not your league' });
        }
        if (!process.env.AUTH_SECRET) {
            return res.status(500).json({ message: 'AUTH_SECRET is not configured' });
        }

        const token = inviteToken.sign(
            { userId: user._id, league: user.league },
            process.env.AUTH_SECRET
        );
        const link = inviteToken.linkFor(process.env.URL, token);

        await audit.record(req, {
            action: 'user.invite',
            league: user.league, season: String(leagueSeason(user.league)),
            summary: `Created an invite link for ${user.firstName} ${user.lastName}`,
            meta: { userId: String(user._id), reissued: !!user.authSub }
        });

        res.json({
            link,
            expiresInDays: Math.round(inviteToken.TTL_MS / 86400000),
            // Already-claimed franchises can still be re-invited, but the old
            // binding has to be cleared first or invite-bind refuses the link.
            alreadyClaimed: !!user.authSub
        });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Unbind a franchise from the Auth0 identity that claimed it, so a fresh invite
// can be issued — the manager changed email, or claimed it from the wrong
// account. Only clears our side; the Auth0 account keeps its stale pointer until
// it claims a new invite, and identity-guard blocks it in the meantime.
router.delete('/:id/invite-link', async (req, res) => {
    try {
        const user = await franchiseRepo.byAccountId(req.params.id,
            { fields: ['league', 'firstName', 'lastName'] });
        if (!user) return res.status(404).json({ message: 'Cannot find user' });
        if (!canManageLeague(req, user.league)) {
            return res.status(403).json({ message: 'Forbidden: not your league' });
        }
        // authSub is the Auth0 subject, which belongs to the person.
        await franchiseRepo.updateAccount(user._id, { $unset: { authSub: '' } });
        await audit.record(req, {
            action: 'user.invite',
            league: user.league, season: String(leagueSeason(user.league)),
            summary: `Reset the login link for ${user.firstName} ${user.lastName}`,
            meta: { userId: String(user._id), reset: true }
        });
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

//Updating One
//
// Token or Admin only, on the ROUTE (#600). Its callers are the scoring jobs,
// and it checks no league, so the path gate's commissioner check — which a
// role-less commissioner of any league passes — must not be its only guard.
// Here rather than a path test in server.js: Express matches routes without
// regard to case, so `/USERS/:id` reached this handler past a case-sensitive
// path check.
router.patch('/:id', requireAdmin, getUser, async (req, res) => {

    var date = new Date();
    var centralTime = date.toLocaleString("en-US", {timeZone: "America/Chicago"});
    res.user.lastUpdated = centralTime;

    // Exactly one score field is written per call, and only when present.
    //
    // The `!= null` guard on weeklyScore is the fix: this was a bare else, so ANY
    // body without cumulativeScore assigned weeklyScore — a body of just
    // { isUpdated: true } set it to undefined and wiped the season's scores. Both
    // scoring callers happen to always send one, so it never fired, but nothing
    // enforced that.
    //
    // They stay mutually exclusive on purpose. getUser projects `seasons` with
    // $elemMatch, and Mongoose REFUSES to save a document that both edits a
    // scalar and replaces an array wholesale under such a projection ("for your
    // own good…") — so a body carrying both would throw and write NOTHING. Either
    // one alone saves cleanly. Don't merge these into two independent ifs; the
    // RosterCorrection spec pins the behavior (all four combinations of the two
    // fields, against real Mongo). It does NOT live in ScoringWrites.spec.js,
    // which this comment used to name.
    // getUser $elemMatch'd this season in, so there is exactly one entry — but
    // say which season rather than trusting the index, since the projection and
    // this write live 230 lines apart.
    //
    // Unreachable as written — getUser filters on the same season it projects,
    // so a document that came back has a matching entry. Kept because the
    // assignments below sit OUTSIDE the try/catch: if that invariant ever slips,
    // a TypeError here leaves the request hanging with nothing written and
    // nothing logged, and this is the endpoint the scoring pass writes every
    // score through. A 500 is the difference between a visible failure and a
    // silent scoring outage.
    const patchSeason = seasonOf(res.user, res.userSeason);
    if (!patchSeason) {
        return res.status(500).json({
            message: `User ${req.params.id} has no ${res.userSeason} season entry to write to`
        });
    }
    if (req.body.cumulativeScore != null) {
        patchSeason.cumulativeScore = req.body.cumulativeScore;
    } else if (req.body.weeklyScore != null) {
        patchSeason.weeklyScore = req.body.weeklyScore;
    }
    if (req.body.isUpdated != null) {
        res.user.isUpdated = req.body.isUpdated;
    }
    try {
        await franchiseRepo.saveBoth(res.ctx);
        // Re-assembled rather than echoing one document: the response has always
        // carried the person's name and colour alongside the season, and with
        // the flag on those live on the account.
        const franchiseDoc = res.ctx.franchise
            && (res.ctx.franchise.toObject ? res.ctx.franchise.toObject() : res.ctx.franchise);
        const body = franchiseRepo.toUserShape(
            res.ctx.account.toObject ? res.ctx.account.toObject() : res.ctx.account,
            franchiseDoc
        );
        // __v carried through so the flag-off response is byte-identical to the
        // document this route used to echo. Nothing reads it — both callers
        // check only the status — but "merging changes nothing" is a claim worth
        // being able to make literally.
        if (franchiseDoc && franchiseDoc.__v !== undefined) body.__v = franchiseDoc.__v;
        res.status(200).json(body);
    } catch (err) {
        res.status(400).json({message: err.message});
    }
});

//Updating new Season & Teams for One
//
// Token or Admin only, for the same reason as PATCH /:id above: the draft
// room's persist step is the caller, and nothing here checks the league.
router.patch('/draft/:id', requireAdmin, getUserNewSeason, async (req, res) => {

    var date = new Date();
    var centralTime = date.toLocaleString("en-US", {timeZone: "America/Chicago"});

    try {
    res.user.lastUpdated = centralTime;

    // `teams` is football's roster — a full copy of each team. `teamRefs` is
    // basketball's — { id, sport } resolved against that season's team row
    // (#478). One field or the other, never both: a roster stored two ways is
    // a roster with two answers.
    // Hoisted above the season check: sending both with no season used to
    // answer 200 and write nothing, which reads as success.
    if (req.body.teams != null && req.body.teamRefs != null) {
        return res.status(400).json({ message: 'Send teams or teamRefs, not both' });
    }
    const rosterField = req.body.teamRefs != null ? 'teamRefs'
        : (req.body.teams != null ? 'teams' : null);
    if (req.body.season != null && rosterField) {
        const otherField = rosterField === 'teams' ? 'teamRefs' : 'teams';
        var seasonExist = res.user.seasons.findIndex(x => x.season == req.body.season);

        if (seasonExist > -1) {
            // Merge: replace only the drafted teams and keep the rest of the
            // season (franchiseName, captains, cumulativeScore, weeklyScore,
            // draftPosition). Overwriting the whole subdoc wiped those.
            res.user.seasons[seasonExist][rosterField] = req.body[rosterField];
            // AND CLEAR THE OTHER SHAPE. A roster stored two ways has two
            // answers, and rosterTeams prefers `teams` — so a hoops league
            // that drafted before #478 (possible since #477 made a basketball
            // team storable) would keep resolving to the stale copies forever,
            // silently, however many times the draft was re-run.
            res.user.seasons[seasonExist][otherField] = undefined;
            res.user.markModified('seasons');
        } else {
            res.user.seasons.push({ season: req.body.season, [rosterField]: req.body[rosterField] });
        }
    }

        await franchiseRepo.saveBoth(res.ctx);
        // Re-assembled rather than echoing one document: the response has always
        // carried the person's name and colour alongside the season, and with
        // the flag on those live on the account.
        const franchiseDoc = res.ctx.franchise
            && (res.ctx.franchise.toObject ? res.ctx.franchise.toObject() : res.ctx.franchise);
        const body = franchiseRepo.toUserShape(
            res.ctx.account.toObject ? res.ctx.account.toObject() : res.ctx.account,
            franchiseDoc
        );
        // __v carried through so the flag-off response is byte-identical to the
        // document this route used to echo. Nothing reads it — both callers
        // check only the status — but "merging changes nothing" is a claim worth
        // being able to make literally.
        if (franchiseDoc && franchiseDoc.__v !== undefined) body.__v = franchiseDoc.__v;
        res.status(200).json(body);
    } catch (err) {
        // Wraps the mutations too, not just the save. A TypeError above used to
        // escape an async handler and send NO response at all — the request hung
        // rather than failing. A 400 is the difference between a draft pick that
        // visibly failed and one that silently never happened.
        res.status(400).json({message: err.message});
    }
});

// Include or exclude a player for the ACTIVE season, without touching any other
// season. This is the non-destructive replacement for hard-deleting a manager:
// unchecking only drops their current-season entry, so all prior seasons,
// scores, and draft history are preserved.
router.post('/:id/season-membership', async (req, res) => {
    try {
        const included = !!(req.body && req.body.included);
        // Franchise-side: membership IS the seasons array, and `league` below is
        // read off the same document.
        // `identity` and `user` are named apart on purpose. An earlier version
        // aliased `user = ctx.franchise`, which put the FRANCHISE's own _id
        // everywhere the ACCOUNT's was meant — the same value with the flag off,
        // a different one with it on. See the roster-team handler below for what
        // that cost.
        const ctx = await franchiseRepo.loadForWrite(req.params.id);
        if (!ctx || !ctx.franchise) return res.status(404).json({ message: 'Cannot find user' });
        const { account: identity, franchise: user } = ctx;
        if (!canManageLeague(req, user.league)) {
            return res.status(403).json({ message: 'Forbidden: not your league' });
        }
        if (included && identity.deletedAt) {
            return res.status(409).json({ message: 'This person deleted their account.' });
        }
        const year = leagueSeason(user.league);
        // Locked once the season is underway (would drop scored data); admins
        // only, since applying it needs a rescore.
        if (!effectiveRoles(req).includes('Admin') && await hasScoredGames(user.league, year)) {
            return res.status(423).json({ message: 'The roster is locked once the season is underway. Ask an admin to change it.' });
        }
        const has = (user.seasons || []).some(s => Number(s.season) === year);
        if (included && !has) {
            user.seasons.push({ season: year });
        } else if (!included && has) {
            user.seasons = user.seasons.filter(s => Number(s.season) !== year);
        }
        user.lastUpdated = new Date().toLocaleString("en-US", { timeZone: "America/Chicago" });
        await franchiseRepo.saveBoth(ctx);
        const inSeason = (user.seasons || []).some(s => Number(s.season) === year);
        // Removing someone drops that year's scores, so this one is worth a trail
        // even though it's reversible in principle.
        if (has !== inSeason) {
            await audit.record(req, {
                action: 'season.membership',
                league: user.league, season: String(year),
                summary: `${inSeason ? 'Added' : 'Removed'} ${identity.firstName} ${identity.lastName}`,
                meta: { userId: String(identity._id), included: inSeason }
            });
        }
        res.json({ inSeason });
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

// Everything the Correct a Roster tool needs in one read: each manager's teams
// for the season, plus the teams nobody in the league has. Also reports
// whether the season is underway, so the UI can show the lock before a
// commissioner picks a team and gets refused.
//
// The league's own sport and season decide both lists. A basketball roster is
// refs, resolved against `hoopsteams`; its replacements are the league's DRAFT
// POOL (the top N by preseason rank, modules/draft-pool.js) — what a
// commissioner could have picked on draft night — never football's `teams`,
// whose ids collide with basketball's for 130 programs.
//
// Commissioners only: it is every manager's roster, for a tool that writes.
router.get('/league/:league/roster-teams', async (req, res) => {
    const league = req.params.league;
    if (!canManageLeague(req, league)) {
        return res.status(403).json({ message: 'Forbidden: not your league' });
    }
    try {
        const sport = sportForLeague(league);
        const season = Number(req.query.season || seasonFor(league));

        const users = await franchiseRepo.byLeagueAndSeason(league, season,
            { fields: ['firstName', 'lastName', 'color', 'seasons'] });
        await hydrateRosters(users, season);

        const taken = new Set();
        const managers = users.map(u => {
            const s = seasonOrEmpty(u, season);
            const teams = (s.teams || []).map(t => {
                taken.add(Number(t.id));
                return { id: t.id, school: t.school, logo: pickLogo(t.logos) || null };
            });
            return {
                userId: String(u._id),
                name: `${u.firstName || ''} ${u.lastName || ''}`.trim(),
                franchise: s.franchiseName || null,
                teams
            };
        }).sort((a, b) => a.name.localeCompare(b.name));

        const allTeams = sport === 'basketball'
            ? (await draftPool.poolFor(league, { season, poolSize: await leaguePoolSize(league, season) })).teams
            : await Team.find(FBS_ONLY, { id: 1, school: 1, conference: 1, logos: 1 }).lean();
        const available = allTeams
            .filter(t => !taken.has(Number(t.id)))
            .map(t => ({ id: t.id, school: t.school, conference: t.conference || '', logo: pickLogo(t.logos) || null }))
            .sort((a, b) => a.school.localeCompare(b.school));

        const isAdmin = effectiveRoles(req).includes('Admin');
        const seasonUnderway = await hasScoredGames(league, season);
        res.json({
            league, sport, season: String(season), managers, available,
            isAdmin, seasonUnderway,
            locked: seasonUnderway && !isAdmin
        });
    } catch (err) {
        // poolFor's refusals (a half-finished ranking import, say) carry
        // their own status and a message naming the fix.
        res.status(err.status || 500).json({ message: err.message });
    }
});

// The draft's pool cap for a league's season, or null (uncapped / no draft).
async function leaguePoolSize(league, season) {
    const d = await Draft.findOne({ league, season }, { poolSize: 1 }).lean();
    return (d && d.poolSize) || null;
}

// Correct one team on a manager's season roster.
//
// A completed draft used to be final — the only write path bulk-overwrote all
// ten teams and had no UI — so a draft-night misclick was permanent. This
// rewrites BOTH the roster and the matching draft pick, because draft grades,
// the draft board and the Draft Steal highlight all read the pick; correcting
// one without the other would leave them quietly disagreeing.
router.patch('/:id/roster-team', async (req, res) => {
    try {
        // Franchise-side for the DATA, account-side for the IDENTITY, and the
        // distinction is load-bearing here: draft.picks[].userId holds the
        // ACCOUNT id, so matching on the franchise's own _id finds no pick — the
        // correction then reports success while leaving the draft untouched.
        // `identity` and `user` are named apart on purpose. An earlier version
        // aliased `user = ctx.franchise`, which put the FRANCHISE's own _id
        // everywhere the ACCOUNT's was meant — the same value with the flag off,
        // a different one with it on. Here that meant no draft pick matched.
        //
        // Scoped to ONE league (managerLeague): unscoped, a manager in both
        // sports had whichever franchise Mongo found first loaded, so a
        // football correction could load their basketball franchise and 404.
        const scope = await managerLeague(req, req.params.id);
        if (!scope.league) return res.status(scope.status).json({ message: scope.message });
        const ctx = await franchiseRepo.loadForWrite(req.params.id, { league: scope.league });
        if (!ctx || !ctx.franchise) return res.status(404).json({ message: 'Cannot find user' });
        const { account: identity, franchise: user } = ctx;
        if (!canManageLeague(req, user.league)) {
            return res.status(403).json({ message: 'Forbidden: not your league' });
        }

        // The league's sport picks the team collection, its season the year.
        const basketball = sportForLeague(user.league) === 'basketball';
        const season = Number((req.body && req.body.season) || seasonFor(user.league));
        const fromTeamId = req.body && req.body.fromTeamId;
        const toTeamId = req.body && req.body.toTeamId;

        const seasonDoc = (user.seasons || []).find(s => Number(s.season) === season);
        if (!seasonDoc) return res.status(404).json({ message: `No ${season} roster for that manager.` });

        // Basketball: only a team in the league's draft pool — the same test
        // the draft room applies to a pick (draftableTeam), so a correction
        // cannot roster a team nobody could have drafted.
        let targetTeam = null;
        if (toTeamId != null && basketball) {
            targetTeam = await draftPool.draftableTeam(user.league,
                { teamId: Number(toTeamId), season, poolSize: await leaguePoolSize(user.league, season) });
            if (!targetTeam) {
                const known = await HoopsTeam.findOne({ season, id: Number(toTeamId) }, { school: 1 }).lean();
                if (known) return res.status(422).json({ message: `${known.school} isn't in this league's draft pool.` });
            }
        } else if (toTeamId != null) {
            targetTeam = await Team.findOne({ id: Number(toTeamId) }).lean();
        }

        // Is the replacement already spoken for anywhere in this league?
        let takenBy = null;
        if (targetTeam) {
            // Split across the two filters rather than merged: `_id` is the
            // ACCOUNT's, the league and the roster are the FRANCHISE's, and
            // findManagers is what knows that. Returns a list where the original
            // returned one document. That is the same answer whenever a team is
            // held once, which is the only state the app permits — but if two
            // managers somehow hold it, [0] picks by natural collection order,
            // and `users` and `franchises` need not agree on that. So the two
            // flag positions could name a DIFFERENT manager in `takenBy`. The
            // count is unaffected; the name is not.
            const held = basketball
                ? { teamRefs: { $elemMatch: { id: Number(toTeamId), sport: 'basketball' } } }
                : { 'teams.id': Number(toTeamId) };
            const holders = await franchiseRepo.findManagers({
                accountFilter: { _id: { $ne: identity._id } },
                franchiseFilter: { league: user.league, seasons: { $elemMatch: { season, ...held } } },
                fields: ['firstName', 'lastName']
            });
            const holder = holders[0];
            if (holder) takenBy = { name: `${holder.firstName || ''} ${holder.lastName || ''}`.trim() };
        }

        const isAdmin = effectiveRoles(req).includes('Admin');
        const seasonUnderway = await hasScoredGames(user.league, season);
        // Basketball validates against the refs resolved to names — read, not
        // hydrated onto the document, which would save copies over the refs.
        const roster = basketball ? await rosterTeams(user, season) : seasonDoc.teams;
        const check = rosterCorrection.validateCorrection({
            roster, fromTeamId, toTeamId, targetTeam, takenBy, seasonUnderway, isAdmin,
            sport: basketball ? 'basketball' : 'football'
        });
        if (!check.ok) return res.status(check.status).json({ message: check.message });

        // What the draft pick holds: a roster-shaped copy for football, the
        // HoopsTeam row for basketball (as the draft room stored it).
        const nextTeam = basketball ? rosterCorrection.hoopsPickTeam(targetTeam) : rosterCorrection.rosterTeamFrom(targetTeam);
        if (basketball) {
            const applied = rosterCorrection.replaceRosterRef(seasonDoc.teamRefs, fromTeamId, toTeamId);
            if (!applied.changed) return res.status(404).json({ message: 'That team is not on this manager\'s roster.' });
            seasonDoc.teamRefs = applied.teamRefs;
        } else {
            const applied = rosterCorrection.replaceRosterTeam(seasonDoc.teams, fromTeamId, nextTeam);
            if (!applied.changed) return res.status(404).json({ message: 'That team is not on this manager\'s roster.' });
            seasonDoc.teams = applied.teams;
        }
        user.markModified('seasons');
        user.lastUpdated = new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' });
        try {
            await franchiseRepo.saveBoth(ctx);
        } catch (err) {
            // Most likely the roster schema rejecting a thin location record.
            return res.status(422).json({ message: `Could not roster ${targetTeam.school}: ${err.message}` });
        }

        // Keep the draft record in step. Absent for a season assembled without a
        // live draft, which is fine — there's no pick to correct.
        let draftUpdated = false;
        const draft = await Draft.findOne({ league: user.league, season });
        if (draft) {
            // The ACCOUNT id — that is what a pick records.
            const nextPicks = rosterCorrection.replaceDraftPick(draft.picks, identity._id, fromTeamId, nextTeam);
            if (nextPicks.changed) {
                draft.picks = nextPicks.picks;
                draft.markModified('picks');
                draft.updatedAt = new Date();
                await draft.save();
                draftUpdated = true;
            }
        }

        console.log(`Roster correction · ${user.league} ${season}: ${identity.firstName} ${check.current.school} -> ${targetTeam.school}`
            + (draftUpdated ? ' (draft pick updated)' : ' (no draft pick found)'));

        await audit.record(req, {
            action: 'roster.correct',
            league: user.league, season: String(season),
            summary: `${identity.firstName} ${identity.lastName}: ${check.current.school} → ${targetTeam.school}`
                + (draftUpdated ? ' (draft record too)' : ''),
            meta: { userId: String(identity._id), from: check.current.id, to: nextTeam.id, draftUpdated }
        });

        res.json({
            userId: String(identity._id), season: String(season),
            from: { id: check.current.id, school: check.current.school },
            to: { id: nextTeam.id, school: nextTeam.school, logo: pickLogo(nextTeam.logos) || null },
            draftUpdated,
            sport: basketball ? 'basketball' : 'football',
            // Every scored week was computed against the old roster, so the
            // numbers are stale until they are re-scored. Football: a manual
            // full-season re-score. Basketball has no manual one: the nightly
            // hoops-scores pass re-reads the roster and re-scores every week
            // with a final in its 3-day lookback (modules/hoops-scores-job.js
            // weeksToScore) — older weeks keep the old roster's points.
            rescoreNeeded: seasonUnderway
        });
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

// The season this request is about.
//
// A scoring write carries the season its pass resolved (modules/scoring.js
// updateUser). Honour it rather than re-deriving: the write arrives over HTTP on
// whichever dyno the router picks, each dyno re-primes on its own 60s phase, and
// a rollover mid-pass would otherwise file 2026-derived scores under 2027 — or
// 404 every write. Falls back to this dyno's own view for callers that send
// nothing (the admin UI, and every pre-existing client).
function requestedSeason(req) {
    const sent = req.body && req.body.season;
    if (sent != null && sent !== '') {
        const n = Number(sent);
        if (Number.isFinite(n)) return n;
    }
    return activeSeason('football');
}

// The season a LEAGUE is in — its own, which for a basketball league is
// basketball's (2026-27 is 2027), not football's. The roster, add-a-player,
// invite and season-membership routes used football's for every league, so
// from the basketball admin page (#518) they read and wrote the wrong season:
// ticking a manager into "this season" added a football-year entry. A football
// league's own season IS football's, so those are unaffected.
function leagueSeason(code) {
    const own = Number(seasonForLeague(code));
    return Number.isFinite(own) ? own : activeSeason('football');
}

// The handlers below write ONLY franchise-side fields (lastUpdated, isUpdated,
// seasons) but their RESPONSE carries the person's name and colour, which is why
// the projection spans both documents. res.user is what they mutate; res.ctx is
// what gets saved and re-assembled for the response.
async function getUser(req, res, next) {
    const season = requestedSeason(req);
    try {
        const ctx = await franchiseRepo.loadForWrite(req.params.id,
            { season, fields: ['firstName', 'lastName', 'league', 'lastUpdated', 'color', 'seasons'] });
        if (ctx == null) {
            return res.status(404).json({message: `Cannot find user ${req.params.id} for season ${season}`});
        }
        res.ctx = ctx;
        res.user = ctx.franchise;
    } catch (err) {
        return res.status(500).json({message: err.message});
    }
    // Stash it so the handler writes into the SAME entry getUser projected,
    // rather than resolving the season a second time and possibly differing.
    res.userSeason = season;
    next();
}

// No season scoping here, deliberately: the draft handler looks for an existing
// entry and pushes a new one if there is none, so it needs every season.
//
// ⚠️ THE LEAGUE IS REQUIRED, AND IT IS REQUIRED RATHER THAN DEFAULTED.
//
// loadForWrite without a league takes whichever franchise findOne returns
// first. That was harmless while one account held one franchise, and the
// moment one held two — a football team and a basketball team, the entire
// point of #313 — a basketball draft wrote its roster onto the FOOTBALL
// franchise. Observed: graham-league grew a 2027 season holding three
// basketball teamRefs while the basketball franchise stayed empty, and the
// draft reported complete.
//
// Refused rather than guessed, because guessing is what made it silent. A
// caller that cannot say which league is asking the wrong question.
async function getUserNewSeason(req, res, next) {
    try {
        const league = req.body && req.body.league;
        if (!league) {
            return res.status(400).json({
                message: 'league is required — a roster write has to say which franchise it is for'
            });
        }
        const ctx = await franchiseRepo.loadForWrite(req.params.id, {
            league,
            fields: ['firstName', 'lastName', 'league', 'lastUpdated', 'color', 'seasons']
        });
        // BOTH halves. getUser above asks for a season, so loadForWrite returns
        // null when no entry matches and `ctx == null` is the whole check. This
        // one asks for no season — the draft handler pushes an entry that does
        // not exist yet — so an account with NO franchise comes back as
        // { account, franchise: null }, which is not null.
        //
        // Letting that through set res.user = null, and the handler's first
        // statement writes to it OUTSIDE its try/catch: the request then hangs
        // with nothing written and nothing logged. That is the failure the
        // comment on PATCH /:id warns about, and this endpoint is where every
        // draft pick is persisted (modules/draft-socket.js).
        if (ctx == null || ctx.franchise == null) {
            return res.status(404).json({ message: `Cannot find a ${league} franchise for that account` });
        }
        res.ctx = ctx;
        res.user = ctx.franchise;
    } catch (err) {
        return res.status(500).json({message: err.message});
    }
    next();
}

module.exports = router;