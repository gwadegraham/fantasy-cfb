// The data behind the full-screen Season Recap story (public/season-story.js).
// Pure and DB-free, like modules/full-season-recap.js, whose summary it builds
// on: that module decides WHEN the recap is ready and the headline numbers;
// this one adds the league-relative pieces the story draws — the standings
// ladder, the season as weekly bars, the draft in hindsight, the Captain
// report card, the head-to-head nemesis, the league award banquet, and who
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
    let post = 0, total = 0, wins = 0, losses = 0;
    weekly.forEach(e => {
        total += e.score || 0;
        const W = effWeek(e);
        if (W >= POSTSEASON_WEEK) post += e.score || 0;
        else {
            regular[W] = (regular[W] || 0) + rosterPoints(e);
            if ((e.scoreByTeam || []).length >= CORE_WEEK_MIN_TEAMS) coreWeeks[W] = regular[W];
        }
        (e.scoreByTeam || []).forEach(st => {
            // Every win scores at least a point, so 0 is a loss.
            if (W < POSTSEASON_WEEK) { if ((st.score || 0) > 0) wins++; else losses++; }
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
        latePts: null, firstPick: null, wins, losses,
        capBonus: round(weekly.reduce((t, e) => t + (e.captainBonus || 0), 0)),
        h2hW: weekly.filter(e => e.h2hResult === 'W' && effWeek(e) < POSTSEASON_WEEK).length
    };
}

// ---- The banquet: a fixed set of league awards, each to the league's #1 at
// it (ties share it). Nobody is promised one; some managers win two. An award
// nobody can win this season (Captain or H2H off, no draft stored) is left out.
//   metric    higher wins; null = not eligible
//   positive  nobody wins it at 0 (a league with Captain off has no Captain Clutch)
//   tag     one short line under the number: what was measured
//   tieTag  that line when tied winners' tags differ (they name a school)
const BANQUET = [
    { key: 'jackpot', title: 'Hit the Jackpot', metric: (p) => p.teams.length ? p.teams[0].score : null, positive: true,
      tag: (p) => `${p.teams[0].school}, best single team`, tieTag: 'Best single team', stat: (p) => `${p.teams[0].score} pts` },
    { key: 'late', title: 'Late-Round Genius', metric: (p) => p.latePts, positive: true,
      tag: (p, ctx) => `Rounds ${ctx.lateFrom}–${ctx.rounds} picks`, stat: (p) => `${p.latePts} pts` },
    { key: 'flop', title: 'First-Round Flop', metric: (p) => p.firstPick ? -p.firstPick.score : null,
      tag: (p) => `${p.firstPick.school}, Round 1`, tieTag: 'Round 1 pick', stat: (p) => `${p.firstPick.score} pts` },
    { key: 'wins', title: 'Win Machine', metric: (p) => p.wins, positive: true,
      tag: () => 'Most team wins', stat: (p) => `${p.wins} W` },
    { key: 'losses', title: 'Loss Column', metric: (p) => p.losses, positive: true,
      tag: () => 'Most team losses', stat: (p) => `${p.losses} L` },
    { key: 'front', title: 'Front Runner', metric: (p) => p.firstWeeks, positive: true,
      tag: () => 'Weeks in 1st place', stat: (p) => `${p.firstWeeks} wks` },
    { key: 'basement', title: 'Basement Dweller', metric: (p) => p.lastWeeks, positive: true,
      tag: () => 'Weeks in last place', stat: (p) => `${p.lastWeeks} wks` },
    { key: 'captain', title: 'Captain Clutch', metric: (p) => p.capBonus, positive: true,
      tag: () => 'Most Captain bonus pts', stat: (p) => `+${p.capBonus}` },
    { key: 'h2h', title: 'Head-to-Head King', metric: (p) => p.h2hW, positive: true,
      tag: () => 'Most H2H wins', stat: (p) => `${p.h2hW} W` }
];

function banquet(profiles, ctx, meId) {
    return BANQUET.map(a => {
        const scored = profiles.map(p => ({ p, v: a.metric(p) })).filter(x => x.v != null && Number.isFinite(x.v));
        if (scored.length < 2) return null;
        const top = Math.max(...scored.map(x => x.v));
        // A count nobody got off zero (Captain or H2H off, no losses) has no winner.
        if (a.positive && top <= 0) return null;
        const winners = scored.filter(x => x.v === top).map(({ p }) => ({ name: p.name, me: p.id === meId, tag: a.tag(p, ctx), stat: a.stat(p) }));
        // Tied winners share the number; a school-naming tag only holds for one.
        const tag = winners.every(w => w.tag === winners[0].tag) ? winners[0].tag : a.tieTag;
        return { key: a.key, title: a.title, stat: winners[0].stat, tag, winners, mine: winners.some(w => w.me) };
    }).filter(Boolean);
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
    // Weeks each manager spent in 1st and in last, in the real standings
    // (Front Runner, Basement Dweller). Ties count for everyone in them.
    profiles.forEach(p => { p.firstWeeks = 0; p.lastWeeks = 0; });
    regularWeeks.forEach(W => {
        const ranks = profiles.map(p => ({ p, r: (rankAt(leagueSeasons, W, p.id) || {}).rank }));
        const worst = Math.max(...ranks.map(x => x.r || 0));
        ranks.forEach(({ p, r }) => {
            if (r === 1) p.firstWeeks++;
            if (worst > 1 && r === worst) p.lastWeeks++;
        });
    });

    // ---- Draft in hindsight: the pick that outscored the most picks you made
    // BEFORE it (steal), and the one outscored by the most you made AFTER it
    // (reach). Also sets each manager's last-three-rounds points (Late-Round
    // Genius) and first-round pick (First-Round Flop).
    let draftStory = null, lateFrom = null;
    const rounds = (draft && draft.totalRounds) || 10;
    if (draft && Array.isArray(draft.picks) && draft.picks.length) {
        lateFrom = Math.max(2, rounds - 2);
        const ptsFor = (p) => { const m = {}; p.teams.forEach(t => { if (t.teamId != null) m[Number(t.teamId)] = t.score; }); return m; };
        profiles.forEach(p => {
            const pts = ptsFor(p);
            const late = draft.picks.filter(k => String(k.userId) === p.id && k.round >= lateFrom && k.team);
            p.latePts = late.length ? round(late.reduce((s, k) => s + (pts[Number(k.team.id)] || 0), 0)) : null;
            const first = draft.picks.find(k => String(k.userId) === p.id && k.round === 1 && k.team);
            p.firstPick = first ? { school: first.team.school, score: round(pts[Number(first.team.id)] || 0) } : null;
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
    const awards = banquet(profiles, { lateFrom, rounds }, me.id);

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
        awards: awards.length ? awards : null,
        champion: { ...recap.champion, owner: ownerP ? { name: ownerP.name, points: ownerP.champPts, me: ownerP === me } : null }
    };
}

module.exports = { buildSeasonStory, postseasonGameIds, shortBowlName, banquet, BANQUET, inkOn, hex, displayName, CORE_WEEK_MIN_TEAMS };
