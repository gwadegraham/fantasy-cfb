// Pure, DB-free "Season Recap" for one football manager: the WHOLE season
// (regular season, conference championships, bowls and the CFP) told as one
// story, opened once the national championship has a winner. The sibling of
// the Regular Season Recap (modules/season-recap.js), which stops at
// Selection Sunday; this one is the last word on the year.
//
// It shares modules/weekly-recap.js's rules for what a played week is
// (effWeek: 17 = the whole postseason, folded) and how rank is counted, so
// it can never disagree with the standings page about where someone finished.
//
// READY means the stored CfpBracket names a `champion` — CFBD sets it once
// the title game is final, and the bracket refresh in modules/score-update.js
// keeps asking for BRACKET_TAIL_DAYS after the postseason window so it is
// picked up. Before that the recap returns no slides and every surface stays
// hidden.

const { pickLogo } = require('../public/logo.js');
const { baseWeekScore } = require('./h2h');
const { entryHasScoring } = require('../public/season-scoring.js');
const { effWeek, weekLabel, cumThrough, rankAt } = require('./weekly-recap');

const POSTSEASON_WEEK = 17;   // effWeek's postseason fold
const H2H_RESULT = { W: 'win', L: 'loss', T: 'tie' };

// What the roster itself scored: the stored score less the H2H and Captain
// bonuses folded into it. MVPs and best week are about teams, so they are
// measured on this; totals and rank keep the bonuses (the standings number).
const rosterPoints = (e) => baseWeekScore(e) - ((e && e.captainBonus) || 0);

function ordinal(n) {
    const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
const round = (v) => Math.round((v || 0) * 10) / 10;
const place = (info) => info ? (info.tie ? 'T-' : '') + ordinal(info.rank) : null;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
function seasonOf(user, season) {
    return (user && user.seasons || []).find(s => String(s.season) === String(season)) || null;
}

// Season points per rostered team over a set of weekly entries.
function teamTotals(entries, logoOf, metaOf, cfpGameIds) {
    const agg = {};
    entries.forEach(e => (e.scoreByTeam || []).forEach(st => {
        const key = st.teamId != null ? 'id:' + st.teamId : 'nm:' + st.team;
        const m = metaOf(st.teamId, st.team);
        const t = agg[key] || (agg[key] = { school: st.team || (m && m.school), teamId: st.teamId, score: 0, cfp: 0, logo: logoOf(st.teamId, st.team) });
        t.score = round(t.score + (st.score || 0));
        if (cfpGameIds && st.gameId != null && cfpGameIds.has(Number(st.gameId))) t.cfp = round(t.cfp + (st.score || 0));
    }));
    return Object.values(agg).sort((a, b) => b.score - a.score);
}

//   user          — the manager's franchise doc (seasons[] with teams + weeklyScore)
//   leagueUsers   — every franchise in the league, for rank and league bests
//   season        — the season to recap
//   bracket       — the stored CfpBracket for that season (lean), or null
//   championLogo  — optional logo URL for the national champion
// Returns { season, ready, slides, ...summary }. `ready` false ⇒ slides [].
function buildFullSeasonRecap({ user, leagueUsers, season, bracket, championLogo }) {
    const result = { userId: String(user && user._id), season: Number(season), ready: false, slides: [] };
    const champion = bracket && bracket.champion && bracket.champion.teamId != null ? bracket.champion : null;
    const mySeason = seasonOf(user, season);
    if (!champion || !mySeason) return result;

    const leagueSeasons = (leagueUsers || [])
        .map(u => { const s = seasonOf(u, season); return s ? { userId: String(u._id), weekly: s.weeklyScore || [] } : null; })
        .filter(Boolean);

    // Weeks the LEAGUE played (someone banked points).
    const played = new Set();
    leagueSeasons.forEach(ls => ls.weekly.forEach(e => { if (entryHasScoring(e)) played.add(effWeek(e)); }));
    const weeks = [...played].sort((a, b) => a - b);
    const regularWeeks = weeks.filter(W => W < POSTSEASON_WEEK);
    if (!weeks.length) return result;
    const lastWeek = weeks[weeks.length - 1];
    const lastRegular = regularWeeks.length ? regularWeeks[regularWeeks.length - 1] : null;
    const hasPostseason = played.has(POSTSEASON_WEEK);

    const metaById = {}, metaBySchool = {};
    (mySeason.teams || []).forEach(t => { metaById[t.id] = t; metaBySchool[t.school] = t; });
    const metaOf = (teamId, school) => (teamId != null && metaById[teamId]) || metaBySchool[school] || null;
    const logoOf = (teamId, school) => { const m = metaOf(teamId, school); return (m && pickLogo(m.logos)) || null; };

    const mine = (mySeason.weeklyScore || []).filter(e => played.has(effWeek(e)));
    const minePost = mine.filter(e => effWeek(e) === POSTSEASON_WEEK);
    const cfpGameIds = new Set(((bracket && bracket.games) || []).map(g => Number(g.gameId)).filter(Number.isFinite));

    // ---- Final standing: stored scores, bonuses included.
    const total = round(cumThrough(mySeason.weeklyScore, lastWeek));
    const finalInfo = rankAt(leagueSeasons, lastWeek, user._id);
    const totals = leagueSeasons.map(ls => round(cumThrough(ls.weekly, lastWeek))).sort((a, b) => b - a);
    const leaderGap = round(totals[0] - total);
    const nextBest = totals.find(t => t < total);
    const leadGap = finalInfo && finalInfo.rank === 1 && !finalInfo.tie && nextBest != null ? round(total - nextBest) : null;

    // ---- The postseason swing: place heading in → place at the end.
    let swing = null;
    if (hasPostseason && lastRegular != null) {
        const pre = rankAt(leagueSeasons, lastRegular, user._id);
        const points = round(minePost.reduce((s, e) => s + (e.score || 0), 0));
        const postTotals = leagueSeasons.map(ls => ls.weekly.filter(e => effWeek(e) === POSTSEASON_WEEK).reduce((s, e) => s + (e.score || 0), 0));
        const leagueHigh = points > 0 && points >= Math.max(...postTotals) - 0.05;
        swing = { from: pre, to: finalInfo, points, leagueHigh };
    }

    // ---- Postseason MVP: most bowl + CFP points.
    const postTeams = teamTotals(minePost, logoOf, metaOf, cfpGameIds);
    const postMvp = postTeams.length && postTeams[0].score > 0 ? postTeams[0] : null;

    // ---- Season MVP over everything.
    const teams = teamTotals(mine, logoOf, metaOf, null);
    const baseTotal = round(mine.reduce((s, e) => s + rosterPoints(e), 0));
    const mvp = teams.length && teams[0].score > 0 ? teams[0] : null;

    // ---- Best regular week (roster points). The postseason is one folded
    // "week" of a month of games, so it would win every time; it has its own slide.
    const byWeek = {};
    mine.forEach(e => {
        const W = effWeek(e);
        if (W >= POSTSEASON_WEEK) return;
        byWeek[W] = byWeek[W] || { W, entry: e, score: 0 };
        byWeek[W].score += rosterPoints(e);
    });
    let bestWeek = null;
    Object.values(byWeek).forEach(w => { if (!bestWeek || w.score > bestWeek.score) bestWeek = w; });
    let leagueBestWeek = 0;
    leagueSeasons.forEach(ls => {
        const sums = {};
        ls.weekly.forEach(e => { const W = effWeek(e); if (W < POSTSEASON_WEEK && played.has(W)) sums[W] = (sums[W] || 0) + rosterPoints(e); });
        Object.values(sums).forEach(v => { if (v > leagueBestWeek) leagueBestWeek = v; });
    });

    // ---- Game modes, only on a league that plays them.
    const h2h = { win: 0, loss: 0, tie: 0, bonus: 0 };
    let captainBonus = 0, captainBest = null;
    mine.forEach(e => {
        const res = H2H_RESULT[e.h2hResult];   // modules/h2h.js stores 'W' / 'L' / 'T'
        if (res) h2h[res] += 1;
        h2h.bonus += e.h2hBonus || 0;
        if (e.captainBonus > 0) {
            captainBonus += e.captainBonus;
            if (!captainBest || e.captainBonus > captainBest.bonus) {
                const m = metaById[e.captainTeamId];
                captainBest = { bonus: round(e.captainBonus), school: m ? m.school : null, logo: m ? pickLogo(m.logos) : null, week: weekLabel(e) };
            }
        }
    });
    const h2hGames = h2h.win + h2h.loss + h2h.tie;

    // ---- The national champion, and whether it was on this roster.
    const rosterIds = new Set((mySeason.teams || []).map(t => Number(t.id)));
    const hadChampion = rosterIds.has(Number(champion.teamId));
    const champSchool = champion.school || (metaById[champion.teamId] || {}).school || 'The champion';

    Object.assign(result, {
        ready: true,
        weeks: regularWeeks.length,
        total, rank: finalInfo ? finalInfo.rank : null, rankTie: finalInfo ? finalInfo.tie : false,
        leaderGap, leadGap,
        swing: swing ? { from: swing.from ? swing.from.rank : null, fromTie: !!(swing.from && swing.from.tie), to: swing.to ? swing.to.rank : null, toTie: !!(swing.to && swing.to.tie), points: swing.points, leagueHigh: swing.leagueHigh } : null,
        postMvp: postMvp ? { school: postMvp.school, score: postMvp.score, cfp: postMvp.cfp, logo: postMvp.logo } : null,
        mvp: mvp ? { school: mvp.school, score: mvp.score, logo: mvp.logo } : null,
        mvpShare: mvp && baseTotal > 0 ? Math.round(mvp.score / baseTotal * 100) : null,
        bestWeek: bestWeek && bestWeek.score > 0 ? { label: weekLabel(bestWeek.entry), score: round(bestWeek.score), leagueHigh: bestWeek.score >= leagueBestWeek - 0.05 } : null,
        h2h: h2hGames ? { win: h2h.win, loss: h2h.loss, tie: h2h.tie, bonus: round(h2h.bonus) } : null,
        captain: captainBonus > 0 ? { bonus: round(captainBonus), best: captainBest } : null,
        champion: { school: champSchool, logo: championLogo || logoOf(champion.teamId, champion.school), onRoster: hadChampion }
    });
    result.slides = buildFullSeasonSlides(result);
    return result;
}

// The weekly story's slide shape ({ id, kicker, title, big?, logo?, text?,
// sub?, tone, cta? }), so public/weekly-recap.js draws it. The last slide is
// always the national champion, with the way to the Hall of Fame.
function buildFullSeasonSlides(r) {
    const slides = [];
    const rankPlace = place({ rank: r.rank, tie: r.rankTie });
    const champ = r.rank === 1 && !r.rankTie;

    slides.push({ id: 'hook', kicker: 'Season Recap', title: `${r.season} season`, big: String(r.total), sub: 'points, bowls and the CFP included', tone: 'neutral' });

    if (r.rank != null) {
        const sub = r.leadGap != null ? `won it by ${r.leadGap} pts`
            : r.rank === 1 ? 'tied at the top'
            : `${r.leaderGap} pts back of 1st`;
        slides.push({ id: 'rank', kicker: 'Final standing', title: champ ? 'League champion' : 'Where you finished', big: rankPlace, sub, tone: r.rank === 1 ? 'good' : 'neutral' });
    }

    if (r.swing && r.swing.from != null && r.swing.to != null) {
        const from = place({ rank: r.swing.from, tie: r.swing.fromTie }), to = place({ rank: r.swing.to, tie: r.swing.toTie });
        const moved = r.swing.to < r.swing.from ? 'good' : (r.swing.to > r.swing.from ? 'bad' : 'neutral');
        const title = moved === 'good' ? 'You climbed' : moved === 'bad' ? 'You slipped' : 'You held your spot';
        slides.push({ id: 'swing', kicker: 'The postseason', title, big: from === to ? to : `${from} → ${to}`, sub: `+${r.swing.points} pts from bowls and the CFP${r.swing.leagueHigh ? ', the most in the league' : ''}`, tone: moved });
    }

    if (r.postMvp) {
        const where = r.postMvp.cfp > 0 ? (r.postMvp.cfp >= r.postMvp.score ? 'all of it in the CFP' : `${r.postMvp.cfp} of it in the CFP`) : 'from its bowl game';
        slides.push({ id: 'postmvp', kicker: 'Postseason MVP', title: r.postMvp.school, big: String(r.postMvp.score), logo: r.postMvp.logo, sub: where, tone: 'good' });
    }

    if (r.mvp) {
        slides.push({ id: 'mvp', kicker: 'Season MVP', title: r.mvp.school, big: String(r.mvp.score), logo: r.mvp.logo, sub: r.mvpShare != null ? `${r.mvpShare}% of your points` : 'your top team', tone: 'good' });
    }

    if (r.bestWeek) {
        slides.push({ id: 'bestweek', kicker: 'Best week', title: r.bestWeek.label, big: String(r.bestWeek.score), sub: r.bestWeek.leagueHigh ? 'the best single week in the league all season' : 'your biggest week of the year', tone: 'good' });
    }

    if (r.h2h) {
        const rec = `${r.h2h.win}-${r.h2h.loss}${r.h2h.tie ? '-' + r.h2h.tie : ''}`;
        slides.push({ id: 'h2h', kicker: 'Head-to-head', title: 'Your record', big: rec, sub: `+${r.h2h.bonus} bonus pts`, tone: r.h2h.win > r.h2h.loss ? 'good' : (r.h2h.win < r.h2h.loss ? 'bad' : 'neutral') });
    }

    if (r.captain) {
        const b = r.captain.best;
        slides.push({ id: 'captain', kicker: 'Captain calls', title: 'Captain bonus', big: `+${r.captain.bonus}`, logo: b && b.logo, sub: b && b.school ? `best call: ${b.school}, ${b.week} (+${b.bonus})` : 'extra points from your Captain', tone: 'good' });
    }

    const c = r.champion;
    slides.push({
        id: 'champion', kicker: 'National champion', title: c.school, logo: c.logo,
        text: `${c.onRoster ? 'They were on your roster.' : 'That\'s a wrap on the year.'} See you in ${r.season + 1}.`,
        tone: c.onRoster ? 'good' : 'neutral',
        cta: { href: '/hall-of-fame', label: 'See the Hall of Fame →' }
    });

    return slides;
}

module.exports = { buildFullSeasonRecap, buildFullSeasonSlides, POSTSEASON_WEEK };
