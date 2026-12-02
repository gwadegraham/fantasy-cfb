#!/usr/bin/env node
//
// In-season backtest of the basketball projection's per-game odds: does
// Torvik TODAY (the weekly HoopsTorvikRank snapshot) beat the preseason path?
//
//   MONGO_URI=<read-only uri> MONGO_DB=prod node scripts/hoops-projection-inseason-backtest.js [season]
//
// Reads only. For every week W with a snapshot, every team's games are
// projected as of the start of W (games in W and later marked unplayed) and
// the week-W odds are scored against the results. Each snapshot is frozen
// before its week's first tip (modules/hoops-torvik-job.js), so nothing here
// knows a result it is predicting.
//
//   A  preseason barthag, calibrated to the preseason rate + record (K = 30)
//      — the projection before snapshots
//   B  today's barthag under that same calibration
//   C  today's barthag, uncalibrated — what ships (buildHoopsPoolContext
//      `current`)
//   D  preseason barthag, uncalibrated
//
// Scored from ONE side per game (home; with POOL=1, the drafted-calibre
// side), with a paired C−A difference and its 95% interval, the calibration
// slope, and the bias (mean predicted − mean actual).
//
// Run 2 Dec 2026 on prod, 2026-27:
//   weeks 2-5, 1,026 games   A 0.5037  C 0.4833   C−A −0.0204 ± 0.0114
//   week 1 (pre-tip), 329    A 0.3728  C 0.3774   C−A +0.0046 ± 0.0045
//   POOL=1 weeks 2-5, 539    A 0.3920  C 0.3661   C−A −0.0259 ± 0.0160,
//                            bias A +0.035, C +0.004
// The old path read drafted teams ~3.5 points of win chance too high a game
// (the "preseason projection runs ~9% HIGH" in hoops-projection's header);
// Projected Finish fell 30-57 points a manager when this shipped, for that
// reason. Re-run in January and March: if C−A ever closes, the calibration
// question is open again.

const mongoose = require('mongoose');
const P = require('../modules/hoops-projection');
const { resolveConfig } = require('../modules/scoring-defaults');

// Deliberately no DATABASE_URL fallback: that is the dev tenant, whose
// snapshots stop at its last sync, and a quiet dev run reads as prod numbers.
const URI = process.env.MONGO_URI;
const SEASON = Number(process.argv[2]) || 2027;
const POOL = process.env.POOL === '1';

async function main() {
    if (!URI) throw new Error('set MONGO_URI (a read-only user), and MONGO_DB if the URI names none');
    await mongoose.connect(URI, process.env.MONGO_DB ? { dbName: process.env.MONGO_DB } : {});
    try {
        const db = mongoose.connection.db;
        const cfg = resolveConfig('backtest', { model: 'hoops' });
        const teams = await db.collection('hoopsteams').find({ season: SEASON }, { projection: { id: 1, preseason: 1 } }).toArray();
        const snap = {};
        for (const r of await db.collection('hoopstorvikranks').find({ season: SEASON }).toArray()) {
            (snap[r.week] = snap[r.week] || {})[String(r.teamId)] = { barthag: r.barthag };
        }
        const all = await db.collection('hoopsgames').find({ season: SEASON, seasonType: 'regular' }).toArray();
        const byTeam = {};
        for (const g of all) for (const id of [g.homeTeamId, g.awayTeamId]) (byTeam[id] = byTeam[id] || []).push(g);

        const ctxPre = P.buildHoopsPoolContext(teams, { ranks: {}, cfg });
        const preRank = {};
        teams.forEach(t => { preRank[t.id] = (t.preseason && t.preseason.rank) || 999; });
        const rankOf = (id) => preRank[id] || 999;
        const fin = (g) => g.status === 'final' && g.homePoints != null;
        const won = (id, g) => (g.homeTeamId === id) === (g.homePoints > g.awayPoints);
        // ONE side per game (the home team's): both sides of a game are the
        // same event, and a symmetric model's two biases cancel exactly, so
        // scoring both would report a bias of zero by construction.
        // Per game: the log loss of every variant, for a PAIRED comparison.
        const rows = [];
        const weeks = Object.keys(snap).map(Number).filter(w => w >= 1).sort((a, b) => a - b);
        for (const W of weeks) {
            const ctxNow = P.buildHoopsPoolContext(teams, { ranks: {}, cfg, current: snap[W] });
            // Today's ratings through the OLD calibration: same ctx, flag off,
            // so projectRemaining calibrates exactly as it did on preseason.
            const ctxNowCal = Object.assign({}, ctxNow, { current: false });
            for (const t of teams) {
                const gs = (byTeam[t.id] || []).map(g => (g.week < W ? g : Object.assign({}, g, { status: 'scheduled', _real: g })));
                const open = gs.filter(g => !fin(g));
                const variants = {
                    A: P.projectRemaining(t, gs, ctxPre, { perGame: true }),
                    B: P.projectRemaining(t, gs, ctxNowCal, { perGame: true }),
                    C: P.projectRemaining(t, gs, ctxNow, { perGame: true }),
                    D: P.projectHoopsTeam(t, open, ctxPre, { perGame: true, expectedWins: null })
                };
                const byGame = {};
                for (const [k, proj] of Object.entries(variants)) {
                    for (const pg of proj.perGame || []) {
                        if (pg.week !== W) continue;
                        const real = (gs.find(x => x.id === pg.gameId) || {})._real;
                        if (!real || !fin(real)) continue;
                        // POOL=1: drafted-calibre teams only (preseason rank
                        // 1..120), from the pool team's side (home if both) —
                        // where a bias that cancels across the field shows.
                        const other = real.homeTeamId === t.id ? real.awayTeamId : real.homeTeamId;
                        if (POOL ? (rankOf(t.id) > 120 || (rankOf(other) <= 120 && real.homeTeamId !== t.id))
                            : real.homeTeamId !== t.id) continue;
                        (byGame[pg.gameId] = byGame[pg.gameId] || { week: W, y: won(t.id, real) ? 1 : 0 })[k] = pg.winProb;
                    }
                }
                Object.values(byGame).forEach(r => { if (['A', 'B', 'C', 'D'].every(k => r[k] != null)) rows.push(r); });
            }
        }
        const ll = (p, y) => { const q = Math.min(0.999, Math.max(0.001, p)); return -(y * Math.log(q) + (1 - y) * Math.log(1 - q)); };
        const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
        // Calibration slope: logistic regression of the result on logit(p),
        // by Newton's method. 1 is calibrated; < 1 overconfident.
        const slope = (ps, ys) => {
            const x = ps.map(p => Math.log(Math.min(0.999, Math.max(0.001, p)) / (1 - Math.min(0.999, Math.max(0.001, p)))));
            let a = 0, b = 1;
            for (let it = 0; it < 50; it++) {
                let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0;
                x.forEach((xi, i) => { const p = 1 / (1 + Math.exp(-(a + b * xi))); const w = p * (1 - p); g0 += ys[i] - p; g1 += (ys[i] - p) * xi; h00 += w; h01 += w * xi; h11 += w * xi * xi; });
                const det = h00 * h11 - h01 * h01;
                a += (h11 * g0 - h01 * g1) / det; b += (h00 * g1 - h01 * g0) / det;
            }
            return { a, b };
        };
        const report = (label, set) => {
            if (!set.length) return;
            const ys = set.map(r => r.y);
            const line = ['A', 'B', 'C', 'D'].map(k => {
                const s = slope(set.map(r => r[k]), ys);
                return `${k} ${mean(set.map(r => ll(r[k], r.y))).toFixed(4)} (slope ${s.b.toFixed(2)})`;
            }).join('  ');
            // Paired: C minus A per game, with its standard error.
            const d = set.map(r => ll(r.C, r.y) - ll(r.A, r.y));
            const sd = Math.sqrt(mean(d.map(x => (x - mean(d)) ** 2)) / (d.length - 1));
            const bias = ['A', 'B', 'C', 'D'].map(k => `${k} ${(mean(set.map(r => r[k])) - mean(ys)).toFixed(3)}`).join(' ');
            console.log(`${label.padEnd(8)} ${String(set.length).padStart(5)} games  ${line}  C−A ${mean(d).toFixed(4)} ± ${(1.96 * sd).toFixed(4)}  bias ${bias}`);
        };
        console.log(`season ${SEASON}: games (home side), log loss per variant (calibration slope), C−A with a 95% interval`);
        weeks.forEach(W => report(`week ${W}`, rows.filter(r => r.week === W)));
        report('ALL', rows);
        report('wk 2+', rows.filter(r => r.week >= 2));
    } finally {
        await mongoose.disconnect();
    }
}

main().catch(err => { console.error(err.message); process.exit(1); });
