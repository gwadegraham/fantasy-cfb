// The data behind the full-screen Season Recap story (public/season-story.js).
// Pure and DB-free, like modules/full-season-recap.js, whose summary it builds
// on: that module decides WHEN the recap is ready and the headline numbers;
// this one adds the league-relative pieces the story draws — the standings
// ladder, the season as weekly bars, the draft in hindsight, the Captain
// report card, the week-by-week nemesis, one award per manager, and who
// rostered the national champion.
//
// Every piece is null when its data is missing (no draft stored, no Captain
// picks, a league of one), and the client skips that slide.

const { pickLogo } = require('../public/logo.js');
const { baseWeekScore } = require('./h2h');
const { effWeek, weekLabel, rankAt } = require('./weekly-recap');

const POSTSEASON_WEEK = 17;
// A regular week counts toward a manager's best/worst only when most of the
// roster played. Conference-championship week (a handful of teams) would
// otherwise read as everyone's worst week.
const CORE_WEEK_MIN_TEAMS = 3;

const round = (v) => Math.round((v || 0) * 10) / 10;
const rosterPoints = (e) => baseWeekScore(e) - ((e && e.captainBonus) || 0);
const seasonOf = (u, season) => (u && u.seasons || []).find(s => String(s.season) === String(season)) || null;

function displayName(u, season) {
    const s = seasonOf(u, season);
    const own = s && s.franchiseName && String(s.franchiseName).trim();
    return own || [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || 'A manager';
}

// '#ba0c2f' / 'ba0c2f' → '#ba0c2f'; anything else → null.
function hex(c) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(c || '').trim());
    return m ? '#' + m[1].toLowerCase() : null;
}
// Dark ink on light team colours, paper on dark ones (WCAG relative luminance).
function inkOn(color) {
    const h = hex(color);
    if (!h) return null;
    const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
        .map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#14172b' : '#f1e8d4';
}

// "Tony the Tiger Sun Bowl" → "Sun Bowl", "College Football Playoff
// Semifinal at the Chick-fil-A Peach Bowl" → "Peach Bowl". Names carry their
// sponsor in front, so keep only the word before "Bowl" (two for the bowls
// named after a two-word place).
const TWO_WORD_BOWLS = /\b(Music City|New Mexico|Las Vegas|New Orleans|Boca Raton|Armed Forces|First Responder|Salute to Veterans|Holiday|Hawai[ʻ']?i)\s+Bowl\b/i;
function shortBowlName(name) {
    const n = String(name || '').replace(/\s+presented by.*$/i, '').trim();
    if (!n) return null;
    if (/national championship/i.test(n)) return 'National Championship';
    const two = TWO_WORD_BOWLS.exec(n);
    if (two) return two[0];
    const one = /(\S+)\s+Bowl\b/i.exec(n);
    if (one) return one[1] + ' Bowl';
    if (/first round/i.test(n)) return 'Playoff First Round';
    return null;
}
// The game ids of a manager's postseason, team by team.
function postseasonGameIds(u, season, school) {
    const s = seasonOf(u, season);
    return (s && s.weeklyScore || []).filter(e => effWeek(e) >= POSTSEASON_WEEK)
        .flatMap(e => (e.scoreByTeam || []).filter(st => !school || st.team === school).map(st => st.gameId))
        .filter(id => id != null);
}

function ordinalSuffix(n) {
    const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return s[(v - 20) % 10] || s[v] || s[0];
}
const place = (rank, tie) => rank == null ? null : (tie ? 'T-' : '') + rank + ordinalSuffix(rank);

// One manager's season, reduced to what the story compares.
function profile(u, season, champTeamId) {
    const s = seasonOf(u, season);
    if (!s) return null;
    const weekly = s.weeklyScore || [];
    const regular = {}, coreWeeks = {}, teamPts = {};
    let post = 0, total = 0;
    weekly.forEach(e => {
        total += e.score || 0;
        const W = effWeek(e);
        if (W >= POSTSEASON_WEEK) post += e.score || 0;
        else {
            regular[W] = (regular[W] || 0) + rosterPoints(e);
            if ((e.scoreByTeam || []).length >= CORE_WEEK_MIN_TEAMS) coreWeeks[W] = regular[W];
        }
        (e.scoreByTeam || []).forEach(st => {
            const k = st.teamId != null ? Number(st.teamId) : st.team;
            const t = teamPts[k] || (teamPts[k] = { teamId: st.teamId, school: st.team, score: 0 });
            t.score += st.score || 0;
        });
    });
    const teams = Object.values(teamPts).map(t => ({ ...t, score: round(t.score) })).sort((a, b) => b.score - a.score);
    const core = Object.values(coreWeeks);
    const best = core.length ? Math.max(...core) : null;
    const bestW = best == null ? null : Object.keys(coreWeeks).find(W => coreWeeks[W] === best);
    const champ = champTeamId != null ? teamPts[Number(champTeamId)] : null;
    return {
        id: String(u._id), name: displayName(u, season), season: s, weekly,
        total: round(total), post: round(post), regular, coreWeeks, teams,
        best: best == null ? null : round(best), worst: core.length ? round(Math.min(...core)) : null,
        bestLabel: bestW ? 'Week ' + bestW : '',
        champPts: champ ? round(champ.score) : null,
        topShare: teams.length && total > 0 ? { school: teams[0].school, pct: Math.round(teams[0].score / total * 100) } : null,
        latePts: null, fast: null, closer: null
    };
}

// ---- Awards. Each manager gets at most one, handed out in this order to the
// best manager still without one. Every description names what was measured,
// the number, and where it ranked in the league ("the 2nd-most …"), so it
// explains itself to someone who did not win it, and never claims a league
// best that someone else holds (the Bowl Season Hero who is 2nd also names
// the manager who led, whom the postseason slide already mentioned).
const AWARDS = [
    { key: 'champ', title: 'Rode the Champ', metric: (p) => p.champPts,
      desc: (p, r, ctx) => `Drafted ${ctx.champSchool}, the national champion: ${p.champPts} pts from them.` },
    { key: 'bigweek', title: 'Biggest Week', metric: (p) => p.best, sup: 'best', noun: 'single week', lead: true,
      detail: (p) => `${p.best} pts, in ${p.bestLabel}` },
    { key: 'boom', title: 'Boom or Bust', metric: (p) => p.best != null ? p.best - p.worst : null, sup: 'widest', noun: 'week-to-week swing',
      detail: (p) => `worst week ${p.worst} pts, best week ${p.best}` },
    { key: 'bowl', title: 'Bowl Season Hero', metric: (p) => p.post, sup: 'most', noun: 'bowl and CFP points', lead: true,
      detail: (p) => `${p.post}` },
    { key: 'oneteam', title: 'One-Team Band', metric: (p) => p.topShare ? p.topShare.pct : null, sup: 'biggest', noun: 'one-team share',
      detail: (p, ctx, you) => `${p.topShare.pct}% of ${you ? 'your' : 'their'} season came from ${p.topShare.school}` },
    { key: 'bench', title: 'Bench Mob', metric: (p) => p.latePts, sup: 'most', noun: 'points from late-round picks', lead: true,
      detail: (p, ctx) => `${p.latePts} from Rounds ${ctx.lateFrom}–${ctx.rounds}, the back half of the draft` },
    { key: 'fast', title: 'Fast Start', metric: (p) => p.fast, sup: 'most', noun: 'points over Weeks 1–4', lead: true,
      detail: (p) => `${p.fast}` },
    { key: 'closer', title: 'Strong Finish', metric: (p) => p.closer, sup: 'most', noun: 'points over the last four regular-season weeks', lead: true,
      detail: (p) => `${p.closer}` },
    { key: 'steady', title: 'Mr. Consistent', metric: (p) => p.best != null ? -(p.best - p.worst) : null, sup: 'steadiest', noun: 'season',
      detail: (p) => `every full week between ${p.worst} and ${p.best} pts` }
];
const rankWord = (r) => r === 1 ? 'The ' : `The ${r}${ordinalSuffix(r)}-`;
function awardDesc(a, p, rank, ctx, you, leader) {
    if (a.desc) return a.desc(p, rank, ctx, you);
    const tail = rank > 1 && a.lead && leader ? ` (${leader.name} had ${leader.v})` : '';
    return `${rankWord(rank)}${a.sup} ${a.noun} in the league: ${a.detail(p, ctx, you)}${tail}.`;
}

function handOutAwards(profiles, ctx, meId) {
    const winners = {};
    AWARDS.forEach((a, order) => {
        const scored = profiles.map(p => ({ p, v: a.metric(p) }))
            .filter(x => x.v != null && Number.isFinite(x.v) && (a.key === 'steady' || x.v > 0));
        if (!scored.length) return;
        const open = scored.filter(x => !winners[x.p.id]).sort((x, y) => y.v - x.v);
        if (!open.length) return;
        const w = open[0];
        const rank = 1 + scored.filter(x => x.v > w.v).length;
        const top = scored.slice().sort((x, y) => y.v - x.v)[0];
        winners[w.p.id] = { key: a.key, order, title: a.title, name: w.p.name, rank,
            desc: awardDesc(a, w.p, rank, ctx, w.p.id === meId, { name: top.p.name, v: round(top.v) }) };
    });
    return winners;
}

//   recap   — buildFullSeasonRecap()'s result (must be ready)
//   user, leagueUsers, season, bracket — as for buildFullSeasonRecap
//   draft   — the league's stored Draft for the season (lean), or null
function buildSeasonStory({ recap, user, leagueUsers, season, bracket, draft, gameNames }) {
    if (!recap || !recap.ready) return null;
    const champTeamId = bracket && bracket.champion ? bracket.champion.teamId : null;
    const profiles = (leagueUsers || []).map(u => profile(u, season, champTeamId)).filter(Boolean);
    const me = profiles.find(p => p.id === String(user._id));
    if (!me) return null;
    const myTeams = me.season.teams || [];
    const metaOf = (teamId, school) => myTeams.find(t => (teamId != null && Number(t.id) === Number(teamId)) || (school && t.school === school)) || null;

    // Regular weeks the league played, and the "full" ones most managers fielded.
    const playedSet = new Set();
    profiles.forEach(p => p.weekly.forEach(e => { if ((e.scoreByTeam || []).length) playedSet.add(effWeek(e)); }));
    const regularWeeks = [...playedSet].filter(W => W < POSTSEASON_WEEK).sort((a, b) => a - b);
    const fullWeeks = regularWeeks.filter(W => profiles.filter(p => p.coreWeeks[W] != null).length * 2 > profiles.length);
    const lastFour = fullWeeks.slice(-4);
    profiles.forEach(p => {
        p.fast = round([1, 2, 3, 4].reduce((s, W) => s + (p.regular[W] || 0), 0));
        p.closer = lastFour.length === 4 ? round(lastFour.reduce((s, W) => s + (p.regular[W] || 0), 0)) : null;
    });

    // ---- Standings ladder, and the best place held along the way.
    const ladder = profiles
        .map(p => ({ name: p.name, total: p.total, me: p === me }))
        .sort((a, b) => b.total - a.total || (b.me ? 1 : 0) - (a.me ? 1 : 0))
        .map((row, i, all) => ({ ...row, rank: 1 + all.filter(o => o.total > row.total).length }));
    const leagueSeasons = profiles.map(p => ({ userId: p.id, weekly: p.weekly }));
    let peak = null;
    regularWeeks.forEach(W => {
        const r = rankAt(leagueSeasons, W, me.id);
        if (r && (!peak || r.rank < peak.rank)) peak = { rank: r.rank, tie: r.tie, week: W, place: place(r.rank, r.tie) };
    });

    // ---- Draft in hindsight: the pick that outscored the most picks you made
    // BEFORE it (steal), and the one outscored by the most you made AFTER it
    // (reach). Also sets each manager's late-round points for Bench Mob.
    let draftStory = null, lateFrom = null;
    if (draft && Array.isArray(draft.picks) && draft.picks.length) {
        lateFrom = Math.floor((draft.totalRounds || 10) / 2) + 1;
        const ptsFor = (p) => { const m = {}; p.teams.forEach(t => { if (t.teamId != null) m[Number(t.teamId)] = t.score; }); return m; };
        profiles.forEach(p => {
            const pts = ptsFor(p);
            const late = draft.picks.filter(k => String(k.userId) === p.id && k.round >= lateFrom && k.team);
            p.latePts = late.length ? round(late.reduce((s, k) => s + (pts[Number(k.team.id)] || 0), 0)) : null;
        });
        const pts = ptsFor(me);
        const picks = draft.picks
            .filter(p => String(p.userId) === me.id && p.team)
            .map(p => ({ round: p.round, overall: p.overall, school: p.team.school, teamId: Number(p.team.id),
                         logo: pickLogo(p.team.logos), score: pts[Number(p.team.id)] || 0 }))
            .sort((a, b) => a.overall - b.overall);
        if (picks.length >= 3) {
            picks.forEach((p, i) => {
                p.beat = picks.slice(0, i).filter(q => p.score > q.score).length;
                p.beatenBy = picks.slice(i + 1).filter(q => q.score > p.score).length;
            });
            const steal = picks.slice().sort((a, b) => b.beat - a.beat || b.round - a.round)[0];
            const reach = picks.slice().sort((a, b) => b.beatenBy - a.beatenBy || a.round - b.round)[0];
            const first = picks[0];
            const s = steal.beat > 0 ? steal : null;
            const r = reach.beatenBy > 0 && reach !== s ? reach : null;
            if (s || r) draftStory = { steal: s, reach: r, first: { ...first, isMvp: !!(recap.mvp && recap.mvp.school === first.school) } };
        }
    }

    // ---- Captain report card. A "hit" is a week your Captain was your
    // top-scoring team (ties count); the miss is the week the gap was widest.
    let captain = null;
    const capWeeks = me.weekly.filter(e => e.captainTeamId != null && effWeek(e) < POSTSEASON_WEEK && (e.scoreByTeam || []).length);
    if (capWeeks.length) {
        let hits = 0, best = null, missed = null;
        capWeeks.forEach(e => {
            const rows = e.scoreByTeam || [];
            const top = rows.reduce((m, st) => (!m || (st.score || 0) > (m.score || 0)) ? st : m, null);
            const cap = rows.find(st => Number(st.teamId) === Number(e.captainTeamId));
            const capPts = cap ? cap.score || 0 : 0;
            if (capPts >= (top.score || 0)) hits += 1;
            const school = (metaOf(e.captainTeamId) || {}).school || (cap && cap.team) || 'Your Captain';
            if (!best || capPts > best.points) best = { school, week: weekLabel(e), points: round(capPts) };
            const gap = (top.score || 0) - capPts;
            if (gap > 0 && (!missed || gap > missed.gap)) missed = { school: top.team, week: weekLabel(e), gap: round(gap), captain: school };
        });
        const rate = hits / capWeeks.length;
        const grade = rate >= 0.8 ? 'A' : rate >= 0.65 ? 'B+' : rate >= 0.5 ? 'B' : rate >= 0.35 ? 'C' : 'D';
        captain = { picks: capWeeks.length, hits, grade, bonus: recap.captain ? recap.captain.bonus : 0, best, missed };
    }

    // ---- Nemesis: your real head-to-head record against each opponent you
    // played (modules/h2h.js stamps h2hOpponentId + h2hResult on each week).
    // A season without H2H has none, and the slide is skipped: comparing
    // weekly scores with managers you never played read as fake records.
    let nemesis = null;
    const byId = {};
    profiles.forEach(p => { byId[p.id] = p; });
    const vs = {};
    const seenWeek = {};
    (me.weekly || []).forEach(e => {
        if (e.season === 'postseason' || !e.h2hOpponentId || !e.h2hResult) return;
        const opp = byId[String(e.h2hOpponentId)];
        if (!opp || opp === me || seenWeek[e.week]) return;
        seenWeek[e.week] = true;
        const r = vs[opp.id] || (vs[opp.id] = { name: opp.name, w: 0, l: 0, t: 0 });
        if (e.h2hResult === 'W') r.w++; else if (e.h2hResult === 'L') r.l++; else r.t++;
    });
    const h2hRows = Object.values(vs).sort((a, b) => (a.w - a.l) - (b.w - b.l) || b.l - a.l);
    if (h2hRows.length) {
        nemesis = { rows: h2hRows, games: Object.keys(seenWeek).length, top: h2hRows[0], beatYou: h2hRows[0].l > h2hRows[0].w };
    }

    // ---- Awards.
    const champSchool = recap.champion ? recap.champion.school : 'the champion';
    const winners = handOutAwards(profiles, { champSchool, lateFrom: lateFrom || 6, rounds: (draft && draft.totalRounds) || 10 }, me.id);
    const mine = winners[me.id] || null;
    const others = profiles.filter(p => p !== me && winners[p.id]).map(p => winners[p.id]).sort((a, b) => a.order - b.order);

    // ---- The national champion, and whose roster it was on.
    const ownerP = profiles.filter(p => p.champPts != null).sort((a, b) => b.champPts - a.champPts)[0];
    const leagueBest = profiles.filter(p => p.best != null).sort((a, b) => b.best - a.best)[0] || null;
    const postLeader = profiles.slice().sort((a, b) => b.post - a.post)[0];
    const colorOf = (school) => { const m = metaOf(null, school); return m ? hex(m.color) : null; };
    const mvpColor = recap.mvp ? colorOf(recap.mvp.school) : null;
    // The MVP slide's drifting background reads the team's nickname
    // ("BULLDOGS"), not the school name the headline already says.
    const mvpMascot = recap.mvp ? ((metaOf(null, recap.mvp.school) || {}).mascot || null) : null;
    const postColor = recap.postMvp ? colorOf(recap.postMvp.school) : null;
    // The bowls the Postseason MVP played in, for its slide's background.
    const postGames = recap.postMvp ? [...new Set(postseasonGameIds(user, season, recap.postMvp.school)
        .map(id => shortBowlName((gameNames || {})[id])).filter(Boolean))] : [];

    return {
        season: Number(season),
        franchise: me.name,
        managers: profiles.length,
        total: recap.total,
        standing: {
            rank: recap.rank, tie: recap.rankTie, place: place(recap.rank, recap.rankTie),
            leaderGap: recap.leaderGap, leadGap: recap.leadGap, leader: ladder[0] ? ladder[0].name : null, ladder, peak
        },
        swing: recap.swing ? {
            ...recap.swing, fromPlace: place(recap.swing.from, recap.swing.fromTie), toPlace: place(recap.swing.to, recap.swing.toTie),
            leader: postLeader && postLeader.post > 0 ? { name: postLeader.name, points: postLeader.post, me: postLeader === me } : null
        } : null,
        mvp: recap.mvp ? { ...recap.mvp, share: recap.mvpShare, color: mvpColor, ink: inkOn(mvpColor), mascot: mvpMascot } : null,
        postMvp: recap.postMvp ? { ...recap.postMvp, color: postColor, ink: inkOn(postColor), games: postGames } : null,
        bestWeek: recap.bestWeek ? {
            ...recap.bestWeek, week: Number(String(recap.bestWeek.label).replace(/\D/g, '')) || null,
            bars: fullWeeks.map(W => ({ week: W, score: round(me.regular[W] || 0) })),
            avg: fullWeeks.length ? round(fullWeeks.reduce((t, W) => t + (me.regular[W] || 0), 0) / fullWeeks.length) : null,
            leagueBest: leagueBest && leagueBest !== me ? { name: leagueBest.name, score: leagueBest.best, label: leagueBest.bestLabel } : null
        } : null,
        draft: draftStory,
        captain,
        nemesis,
        awards: (mine || others.length) ? { mine, others } : null,
        champion: { ...recap.champion, owner: ownerP ? { name: ownerP.name, points: ownerP.champPts, me: ownerP === me } : null }
    };
}

module.exports = { buildSeasonStory, postseasonGameIds, shortBowlName, handOutAwards, AWARDS, awardDesc, inkOn, hex, displayName, CORE_WEEK_MIN_TEAMS };
