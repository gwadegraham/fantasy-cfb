// Pure, DB-free "Regular Season Recap" for one football manager: the whole
// regular season told as one story, opened once the CFP field is set, ending
// on the bracket page. The weekly recap's sibling (modules/weekly-recap.js),
// and it shares that module's rules for what a played week is and how rank is
// counted, so the two can never disagree about where someone stood.
//
// routes/standings.js gathers the league, the stored CFP bracket and the
// upset index and hands them here.
//
// READY means the CFP bracket is stored — Selection Sunday, after the
// conference championships. Before that there is no field to send anyone to,
// and the regular season's last week is still being played, so the recap
// returns no slides and every surface stays hidden.

const { pickLogo } = require('../public/logo.js');
const { baseWeekScore } = require('./h2h');
const { entryHasScoring } = require('../public/season-scoring.js');
const { effWeek, weekLabel, cumThrough, rankAt } = require('./weekly-recap');

// Football's regular season, as effWeek counts it: 17 is the postseason fold.
const REGULAR_MAX_WEEK = 16;
const H2H_RESULT = { W: 'win', L: 'loss', T: 'tie' };

// What the roster itself scored in a stored week: the stored score less both
// bonuses folded into it — H2H (baseWeekScore) and Captain (modules/scoring.js
// adds captainBonus to score). Best week and the MVP's share are about teams,
// so they are measured on this; the season total keeps the bonuses.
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

// The CFP field from a stored bracket: participants, or [] when there is none.
function fieldOf(bracket) {
    return (bracket && Array.isArray(bracket.participants)) ? bracket.participants : [];
}

//   user          — the manager's franchise doc (seasons[] with teams + weeklyScore)
//   leagueUsers   — every franchise in the league, for rank and league bests
//   season        — the season to recap
//   bracket       — the stored CfpBracket for that season (lean), or null
//   upsetByGameId — optional, modules/weekly-recap.js indexUpsets()
// Returns { season, ready, slides, ...summary }. `ready` false ⇒ slides [].
function buildSeasonRecap({ user, leagueUsers, season, bracket, upsetByGameId }) {
    const field = fieldOf(bracket);
    const result = { userId: String(user && user._id), season: Number(season), ready: false, slides: [] };
    const mySeason = seasonOf(user, season);
    if (!field.length || !mySeason) return result;

    const leagueSeasons = (leagueUsers || [])
        .map(u => { const s = seasonOf(u, season); return s ? { userId: String(u._id), weekly: s.weeklyScore || [] } : null; })
        .filter(Boolean);

    // Regular weeks the LEAGUE played (someone banked points) — the weekly
    // recap's rule, bounded to the regular season.
    const played = new Set();
    leagueSeasons.forEach(ls => ls.weekly.forEach(e => {
        const W = effWeek(e);
        if (W <= REGULAR_MAX_WEEK && entryHasScoring(e)) played.add(W);
    }));
    const weeks = [...played].sort((a, b) => a - b);
    if (!weeks.length) return result;
    const lastWeek = weeks[weeks.length - 1];

    const metaById = {}, metaBySchool = {};
    (mySeason.teams || []).forEach(t => { metaById[t.id] = t; metaBySchool[t.school] = t; });
    const metaOf = (teamId, school) => (teamId != null && metaById[teamId]) || metaBySchool[school] || null;
    const logoOf = (teamId, school) => { const m = metaOf(teamId, school); return (m && pickLogo(m.logos)) || null; };

    const mine = (mySeason.weeklyScore || []).filter(e => played.has(effWeek(e)));

    // ---- Standing. Stored scores, Captain and H2H bonuses included — the
    // number the standings page shows.
    const total = round(cumThrough(mySeason.weeklyScore, lastWeek));
    const finalInfo = rankAt(leagueSeasons, lastWeek, user._id);
    const totals = leagueSeasons.map(ls => round(cumThrough(ls.weekly, lastWeek))).sort((a, b) => b - a);
    const leaderGap = round(totals[0] - total);
    const nextBest = totals.find(t => t < total);
    const leadGap = finalInfo && finalInfo.rank === 1 && !finalInfo.tie && nextBest != null ? round(total - nextBest) : null;

    // ---- The ride: rank after every played week.
    let weeksAtTop = 0, best = null, worst = null;
    weeks.forEach(W => {
        const info = rankAt(leagueSeasons, W, user._id);
        if (!info) return;
        if (info.rank === 1) weeksAtTop += 1;
        if (!best || info.rank < best.rank) best = { rank: info.rank, tie: info.tie, week: W };
        if (!worst || info.rank > worst.rank) worst = { rank: info.rank, tie: info.tie, week: W };
    });

    // ---- Best single week (roster points — no H2H or Captain bonus).
    const byWeek = {};
    mine.forEach(e => {
        const W = effWeek(e);
        byWeek[W] = byWeek[W] || { W, entry: e, score: 0 };
        byWeek[W].score += rosterPoints(e);
    });
    let bestWeek = null;
    Object.values(byWeek).forEach(w => { if (!bestWeek || w.score > bestWeek.score) bestWeek = w; });
    let leagueBestWeek = 0;
    leagueSeasons.forEach(ls => {
        const sums = {};
        ls.weekly.forEach(e => { const W = effWeek(e); if (played.has(W)) sums[W] = (sums[W] || 0) + rosterPoints(e); });
        Object.values(sums).forEach(v => { if (v > leagueBestWeek) leagueBestWeek = v; });
    });

    // ---- Teams: season points per rostered team.
    const teamAgg = {};
    mine.forEach(e => (e.scoreByTeam || []).forEach(st => {
        const key = st.teamId != null ? 'id:' + st.teamId : 'nm:' + st.team;
        const m = metaOf(st.teamId, st.team);
        const t = teamAgg[key] || (teamAgg[key] = { school: st.team || (m && m.school), teamId: st.teamId, score: 0, logo: logoOf(st.teamId, st.team) });
        t.score = round(t.score + (st.score || 0));
    }));
    const teams = Object.values(teamAgg).sort((a, b) => b.score - a.score);
    const baseTotal = round(mine.reduce((s, e) => s + rosterPoints(e), 0));
    const mvp = teams.length && teams[0].score > 0 ? teams[0] : null;
    const bust = teams.length > 1 && teams[teams.length - 1].score < teams[0].score ? teams[teams.length - 1] : null;

    // ---- Upset of the year: the biggest underdog win by a rostered team.
    let upset = null;
    if (upsetByGameId) {
        mine.forEach(e => (e.scoreByTeam || []).forEach(st => {
            const u = st.gameId != null ? upsetByGameId[st.gameId] : null;
            if (u && u.winner === st.team && (!upset || u.margin > upset.margin)) {
                upset = { team: st.team, loser: u.loser, loserRank: u.loserRank, margin: u.margin, week: weekLabel(e), logo: logoOf(st.teamId, st.team) };
            }
        }));
    }

    // ---- Game modes. Present only on a league that plays them.
    const h2h = { win: 0, loss: 0, tie: 0, bonus: 0 };
    let captainBonus = 0, captainBest = null;
    mine.forEach(e => {
        // modules/h2h.js resolveWeek stores 'W' / 'L' / 'T'.
        const res = H2H_RESULT[e.h2hResult];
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

    // ---- The playoff: which of my teams are in the field.
    const rosterIds = new Set((mySeason.teams || []).map(t => Number(t.id)));
    const inField = field
        .filter(p => rosterIds.has(Number(p.teamId)))
        .sort((a, b) => (a.seed || 99) - (b.seed || 99))
        .map(p => ({ school: p.school || (metaById[p.teamId] || {}).school, seed: p.seed || null, bye: !!p.firstRoundBye, logo: logoOf(p.teamId, p.school) }));

    Object.assign(result, {
        ready: true,
        weeks: weeks.length,
        total, rank: finalInfo ? finalInfo.rank : null, rankTie: finalInfo ? finalInfo.tie : false,
        leaderGap, leadGap, weeksAtTop, best, worst,
        bestWeek: bestWeek ? { label: weekLabel(bestWeek.entry), score: round(bestWeek.score), leagueHigh: bestWeek.score > 0 && bestWeek.score >= leagueBestWeek - 0.05 } : null,
        mvp, bust, mvpShare: mvp && baseTotal > 0 ? Math.round(mvp.score / baseTotal * 100) : null,
        upset,
        h2h: h2hGames ? { win: h2h.win, loss: h2h.loss, tie: h2h.tie, bonus: round(h2h.bonus) } : null,
        captain: captainBonus > 0 ? { bonus: round(captainBonus), best: captainBest } : null,
        inField, fieldSize: field.length
    });
    result.slides = buildSeasonSlides(result);
    return result;
}

// One idea per slide, the weekly story's shape ({ id, kicker, title, big?,
// logo?/logos?, text?, sub?, tone, cta? }), so public/weekly-recap.js draws it.
// The last slide is always the playoff, and carries the link to the bracket.
function buildSeasonSlides(r) {
    const slides = [];
    const rankPlace = place({ rank: r.rank, tie: r.rankTie });

    slides.push({ id: 'hook', kicker: 'Regular Season Recap', title: `${r.season} regular season`, big: String(r.total), sub: `points over ${plural(r.weeks, 'week')}`, tone: 'neutral' });

    if (r.rank != null) {
        const sub = r.leadGap != null ? `${r.leadGap} pts clear of 2nd`
            : r.rank === 1 ? 'tied at the top'
            : `${r.leaderGap} pts back of 1st`;
        slides.push({ id: 'rank', kicker: 'Heading into the postseason', title: 'Where you finished', big: rankPlace, sub, tone: r.rank === 1 ? 'good' : 'neutral' });
    }

    if (r.weeks > 1 && r.best) {
        if (r.weeksAtTop > 0) {
            slides.push({ id: 'ride', kicker: 'The ride', title: 'Weeks at No. 1', big: String(r.weeksAtTop), sub: r.worst && r.worst.rank > 1 ? `low point: ${place(r.worst)} in Week ${r.worst.week}` : 'never left the top', tone: 'good' });
        } else {
            slides.push({ id: 'ride', kicker: 'The ride', title: 'Highest you climbed', big: place(r.best), sub: `Week ${r.best.week}${r.worst && r.worst.rank > r.best.rank ? ` · low point ${place(r.worst)}` : ''}`, tone: 'neutral' });
        }
    }

    if (r.bestWeek && r.bestWeek.score > 0) {
        slides.push({ id: 'bestweek', kicker: 'Best week', title: r.bestWeek.label, big: String(r.bestWeek.score), sub: r.bestWeek.leagueHigh ? 'the best single week in the league all season' : 'your biggest week of the year', tone: 'good' });
    }

    if (r.mvp) {
        slides.push({ id: 'mvp', kicker: 'Season MVP', title: r.mvp.school, big: String(r.mvp.score), logo: r.mvp.logo, sub: r.mvpShare != null ? `${r.mvpShare}% of your points` : 'your top team', tone: 'good' });
    }
    if (r.bust) {
        slides.push({ id: 'bust', kicker: 'The bust', title: r.bust.school, big: String(r.bust.score), logo: r.bust.logo, sub: 'fewest points on your roster', tone: 'bad' });
    }

    if (r.upset) {
        const foe = `${r.upset.loserRank ? '#' + r.upset.loserRank + ' ' : ''}${r.upset.loser}`;
        slides.push({ id: 'upset', kicker: 'Upset of the year', title: r.upset.team, big: 'UPSET', logo: r.upset.logo, sub: `${r.upset.week}: beat ${foe} as a ${r.upset.margin}-pt underdog`, tone: 'good' });
    }

    if (r.h2h) {
        const rec = `${r.h2h.win}-${r.h2h.loss}${r.h2h.tie ? '-' + r.h2h.tie : ''}`;
        slides.push({ id: 'h2h', kicker: 'Head-to-head', title: 'Your record', big: rec, sub: `+${r.h2h.bonus} bonus pts`, tone: r.h2h.win > r.h2h.loss ? 'good' : (r.h2h.win < r.h2h.loss ? 'bad' : 'neutral') });
    }

    if (r.captain) {
        const b = r.captain.best;
        slides.push({ id: 'captain', kicker: 'Captain calls', title: 'Captain bonus', big: `+${r.captain.bonus}`, logo: b && b.logo, sub: b && b.school ? `best call: ${b.school}, ${b.week} (+${b.bonus})` : 'extra points from your Captain', tone: 'good' });
    }

    // The playoff — always last, always with the way to the bracket.
    const n = r.inField.length;
    const names = r.inField.map(t => `${t.seed ? 'No. ' + t.seed + ' ' : ''}${t.school}${t.bye ? ' (bye)' : ''}`).join(' · ');
    slides.push({
        id: 'cfp', kicker: 'The playoff',
        title: n ? `${plural(n, 'team')} in the field` : 'No teams in the field',
        logos: r.inField.map(t => t.logo).filter(Boolean),
        sub: n ? names : null,
        text: n ? 'Every playoff game is worth points. See who they play and how far they can take you.'
                : `None of your teams made the ${r.fieldSize}. See who is still alive and whose points they are.`,
        tone: n ? 'good' : 'neutral',
        cta: { href: '/cfp-bracket', label: 'See the CFP bracket →' }
    });

    return slides;
}

module.exports = { buildSeasonRecap, buildSeasonSlides, REGULAR_MAX_WEEK };
