// Season Recap — the full-screen story. Draws the `story` block of
// GET /standings/full-season-recap (modules/season-story.js) as a run of
// full-bleed slides: flat colour, giant type, one college-football object per
// slide. Opened by public/weekly-recap.js once the national champion is in.
//
// It waits on the cover until the first tap, then advances every DUR ms
// (press and hold pauses; tap the left edge to go back). The last slide is a
// ticket stub that shares as a PNG through the phone's own share sheet.
(function () {
    const DUR = 6500;
    const FONT_HREF = 'https://fonts.googleapis.com/css2?family=Anton&family=Graduate&family=IBM+Plex+Mono:wght@400;600&display=swap';

    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    function ordinal(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return s[(v - 20) % 10] || s[v] || s[0]; }
    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : (many || one + 's'));
    const d = (s) => ` style="--d:${s}s"`;
    const kick = (n, label) => `<div class="ss-kick ss-a-rise"><span>${String(n).padStart(2, '0')}</span>${esc(label)}</div>`;
    const lines = (arr, start, step) => arr.map((t, k) => `<span class="ss-ln ss-a-slam"${d(start + k * step)}>${esc(t)}</span>`).join('');
    // Long names break the 3.5rem headline; split on spaces into ≤ ~11-char lines.
    function wrapWords(text, max) {
        const out = [];
        String(text).split(/\s+/).forEach(w => {
            const last = out[out.length - 1];
            if (last && (last + ' ' + w).length <= max) out[out.length - 1] = last + ' ' + w; else out.push(w);
        });
        return out;
    }

    // ---- Slides. Pure: story + context in, [{ cls, ink, style, mascot, html, confetti, last }] out.
    function buildSlides(story, ctx) {
        ctx = ctx || {};
        const s = story, out = [];
        let n = 0;
        const next = () => ++n;
        const league = ctx.leagueName || '';

        // 1 · Cover
        out.push({ cls: 'ss-cover ss-halftone', ink: '#14172b', mascot: 'cheer', html: `
            <div class="ss-frame"></div>
            <div class="ss-cover-in">
                <div class="ss-official ss-a-rise"${d(0.5)}><span>Official program</span><span>Season recap</span></div>
                <div class="ss-year ss-a-slam"${d(0.65)}>${esc(s.season)}</div>
                <div class="ss-franchise ss-a-rise"${d(1)}>${esc(s.franchise)}${league ? ' · ' + esc(league) : ''}</div>
                <div class="ss-cover-foot">
                    <div class="ss-cover-pts ss-a-rise"${d(1.15)}><span data-count="${s.total}" data-delay="1150">0</span><small>points</small></div>
                    <div class="ss-price ss-a-pop"${d(1.5)}><div>Souvenir<b>${esc(String(s.season).slice(2))}</b>edition</div></div>
                </div>
            </div>
            <div class="ss-mascot ss-a-pop"${d(1.2)}></div>` });

        // 2 · Final standing
        const st = s.standing;
        if (st && st.rank != null) {
            const lad = st.ladder || [];
            const meIdx = lad.findIndex(r => r.me);
            // A tie after Week 1 or 2 is everyone at 0-ish; it is not a peak.
            const peak = st.peak && st.peak.rank < st.rank && !(st.peak.tie && st.peak.week < 3) ? st.peak : null;
            const rh = lad.length > 10 ? 28 : lad.length > 8 ? 34 : 40;
            const peakIdx = peak ? Math.max(0, lad.findIndex(r => r.rank >= peak.rank)) : meIdx;
            const rows = lad.map((r, i) => {
                const up = peak && i >= peakIdx && i < meIdx;
                const from = r.me && peak ? ` style="top:${i * rh}px;--from:${(peakIdx - meIdx) * rh}px"` : ` style="top:${i * rh}px"`;
                return `<div class="ss-r${r.me ? ' ss-me' : ''}${up ? ' ss-up' : ''}"${from}><i>${r.rank}${ordinal(r.rank)}</i><span>${esc(r.name)}</span><b>${r.total}</b></div>`;
            }).join('');
            const gapLine = st.leadGap != null ? `Won it by ${st.leadGap} pts.`
                : st.rank === 1 ? 'Tied at the top.'
                : `${st.leaderGap} pts back of ${esc(st.leader)} in 1st.`;
            const peakLine = peak ? `${peak.tie ? 'Tied for ' + peak.rank + ordinal(peak.rank) : 'As high as ' + esc(peak.place)} after Week ${peak.week}.<br>` : '';
            const big = st.tie ? esc(st.place.replace(/(st|nd|rd|th)$/, '')) + '<sup>' + ordinal(st.rank) + '</sup>'
                : `<span data-count="${st.rank}" data-from="${peak ? peak.rank : st.rank}" data-delay="1100" data-dur="1400">${st.rank}</span><sup data-ord>${ordinal(st.rank)}</sup>`;
            out.push({ cls: 'ss-rank', ink: '#f1e8d4', html: `
                ${kick(next(), 'Final standing')}
                <div class="ss-place ss-a-slam"${d(0.2)}>${big}</div>
                <div class="ss-caption ss-a-rise"${d(0.4)}>${peakLine}${gapLine}</div>
                <div class="ss-ladder" style="height:${lad.length * rh}px;--rh:${rh}px">${rows}</div>` });
        }

        // 3 · The postseason swing
        if (s.swing && s.swing.fromPlace && s.swing.toPlace) {
            const w = s.swing;
            const head = w.to < w.from ? ['You', 'climbed.'] : w.to > w.from ? ['You', 'slipped.'] : ['You held', 'your ground.'];
            const lead = w.leagueHigh || (w.leader && w.leader.me) ? 'The most in the league.'
                : w.leader ? `${esc(w.leader.name)} led the league with ${w.leader.points}.` : '';
            // Same place before and after: a "5TH → 5TH" board says nothing, so
            // it shows your bowl points against the league's best instead.
            const held = w.to === w.from;
            const cmp = held && w.leader && !w.leader.me;
            const cells = cmp
                ? [['Your bowl pts', '+<span data-count="' + w.points + '" data-delay="700">0</span>'], ['League best', '<span data-count="' + w.leader.points + '" data-delay="1100">0</span>']]
                : [['Before bowls', esc(w.fromPlace.toUpperCase())], ['Final', esc(w.toPlace.toUpperCase())]];
            const foot = held ? `Held ${esc(w.toPlace)} through bowl season.` : `${esc(w.fromPlace)} before the bowls, ${esc(w.toPlace)} after.`;
            out.push({ cls: 'ss-swing', ink: '#f1e8d4', html: `
                ${kick(next(), 'The postseason')}
                <h1 class="ss-head">${lines(head, 0.1, 0.1)}</h1>
                <div class="ss-board ss-a-rise"${d(0.35)}>
                    ${cells.map((c, k) => `<div class="ss-cell"><label>${c[0]}</label><div class="ss-flip"><b${d(0.6 + k * 0.4)}>${c[1]}</b></div></div>`).join('')}
                </div>
                ${cmp
                    ? `<div class="ss-bigplus ss-a-rise"${d(1.2)}>${esc(w.toPlace.toUpperCase())}<small>Where you finished, same as before the bowls.${w.leader ? `<br>${esc(w.leader.name)} had the league's most bowl points.` : ''}</small></div>`
                    : `<div class="ss-bigplus ss-a-rise"${d(1.2)}>+<span data-count="${w.points}" data-delay="1300">0</span><small>points from bowls and the CFP. ${foot}${lead ? '<br>' + lead : ''}</small></div>`}` });
        }

        // 4 · Season MVP
        if (s.mvp) {
            const m = s.mvp;
            out.push({ cls: 'ss-spot ss-halftone', ink: m.ink || '#f1e8d4', style: teamVars(m), pattern: m.mascot || m.school, html: `
                <div class="ss-pattern" aria-hidden="true"></div>
                ${kick(next(), 'Season MVP')}
                ${m.logo ? `<img class="ss-logo ss-a-pop"${d(0.3)} src="${esc(m.logo)}" alt="">` : ''}
                <h1 class="ss-head">${lines(wrapWords(m.school, 11).concat(['carried you.']), 0.45, 0.1)}</h1>
                <div class="ss-num ss-a-rise"${d(0.7)}><span data-count="${m.score}" data-delay="700">0</span>
                    <small>points${m.share != null ? ` · ${m.share}% of your season` : ''}</small>
                    ${m.share != null ? `<div class="ss-meter" style="--w:${Math.min(100, m.share)}%"><i></i></div>` : ''}</div>` });
        }

        // 5 · Postseason MVP
        if (s.postMvp) {
            const p = s.postMvp;
            const same = s.mvp && s.mvp.school === p.school;
            const where = p.cfp > 0 ? (p.cfp >= p.score ? 'All of it in the CFP' : `${p.cfp} of it in the CFP`) : 'From its bowl game';
            out.push({ cls: 'ss-spot-dark' + (contrast(p.color, '#111111') < 3 ? ' ss-lowc' : ''), ink: '#f1e8d4', style: teamVars(p), pattern: (p.games || []).length ? p.games.join(' · ') : (p.cfp > 0 ? 'Playoff' : 'Bowl season'), html: `
                <div class="ss-pattern" aria-hidden="true"></div>
                ${kick(next(), 'Postseason MVP')}
                <h1 class="ss-head">${lines(same ? wrapWords(p.school + ',', 11).concat(['again.']) : wrapWords(p.school, 11), 0.2, 0.1)}</h1>
                <div class="ss-seal ss-a-pop"${d(0.6)}>${esc(where)}</div>
                <div class="ss-num ss-a-rise"${d(0.7)}><span data-count="${p.score}" data-delay="800">0</span><small>${s.swing && s.swing.points ? `of your ${s.swing.points} postseason pts` : 'points in bowls and the CFP'}</small></div>` });
        }

        // 6 · Best week
        if (s.bestWeek && s.bestWeek.week && (s.bestWeek.bars || []).length) {
            const b = s.bestWeek;
            const max = Math.max.apply(null, b.bars.map(x => x.score).concat([1]));
            const bars = b.bars.map((x, i) => `<div class="${x.week === b.week ? 'ss-top' : ''}" data-v="${x.score}" style="--h:${(x.score / max * 100).toFixed(1)}%;--i:${i}"></div>`).join('');
            out.push({ cls: 'ss-best', ink: '#f1e8d4', mascot: 'griddy', html: `
                ${kick(next(), 'Best week')}
                <div class="ss-wk ss-a-slam"${d(0.15)}>WEEK <span>${b.week}</span></div>
                <p class="ss-body ss-a-rise"${d(0.3)}>${b.score} points, your best week of the regular season${b.avg ? `; you averaged ${b.avg}` : ''}.${b.leagueHigh || !b.leagueBest ? ' Nobody in the league had a bigger one.' : ` League best: ${b.leagueBest.score}, ${esc(b.leagueBest.name)} in ${esc(b.leagueBest.label)}.`}</p>
                <div class="ss-weekbars">${bars}${b.avg ? `<span class="ss-avg" style="bottom:${(b.avg / max * 100).toFixed(1)}%"><em>avg ${b.avg}</em></span>` : ''}</div>
                <div class="ss-axis"><span>WEEK ${b.bars[0].week}</span><span>Your points each week</span><span>WEEK ${b.bars[b.bars.length - 1].week}</span></div>
                <div class="ss-mascot ss-a-pop"${d(1.3)}></div>` });
        }

        // 7 · Draft in hindsight
        if (s.draft) {
            const dr = s.draft, steal = dr.steal, reach = dr.reach;
            const tag = (p, kind, delay) => `<div class="ss-tag ss-${kind} ss-a-drop"${d(delay)}>${p.logo ? `<img src="${esc(p.logo)}" alt="">` : '<span></span>'}<div><span class="ss-n">${esc(p.school)}</span><span class="ss-m">Rd ${p.round} · #${p.overall} overall · ${p.score} season pts</span></div><span class="ss-stampword">${kind === 'steal' ? 'Steal' : 'Reach'}</span></div>`;
            const lead = steal
                ? `Your Round ${steal.round} pick outscored ${plural(steal.beat, 'team')} you took before it.`
                : `${esc(reach.school)} went in Round ${reach.round}, and ${plural(reach.beatenBy, 'later pick')} outscored it.`;
            out.push({ cls: 'ss-draft', ink: '#f1e8d4', html: `
                ${kick(next(), 'Draft board, revisited')}
                <div class="ss-round ss-a-slam"${d(0.3)}>RD<span>${steal ? steal.round : reach.round}</span></div>
                ${steal ? '' : `<h1 class="ss-head ss-head-sm">${lines(['Round ' + reach.round + ' hurt.'], 0.4, 0)}</h1>`}
                <p class="ss-body ss-a-rise"${d(0.45)}>${lead}</p>
                ${steal ? tag(steal, 'steal', 0.8) : ''}${reach ? tag(reach, 'reach', 1.05) : ''}
                ${dr.first ? `<div class="ss-gain ss-a-rise"${d(1.3)}>First pick: ${esc(dr.first.school)} (#${dr.first.overall}), <b>${dr.first.score}</b>&nbsp;pts${dr.first.isMvp ? ', your MVP' : ''}.</div>` : ''}` });
        }

        // 8 · Captain report card
        if (s.captain) {
            const c = s.captain;
            const rows = [];
            if (c.best) rows.push(`<tr class="ss-a-type"${d(1.5)}><td>Best call: ${esc(c.best.school)}, ${esc(c.best.week)}<small>${c.best.points} → ${c.best.points * 2} pts with the double</small></td><td>+${c.best.points}</td></tr>`);
            if (c.bonus) rows.push(`<tr class="ss-a-type"${d(1.7)}><td>Captain bonus, all season</td><td>+${c.bonus}</td></tr>`);
            out.push({ cls: 'ss-cap', ink: '#14172b', html: `
                <div class="ss-cap-in">
                    ${kick(next(), 'Captain report card')}
                    <h1 class="ss-head ss-head-sm">${lines(['Your Captain', 'calls.'], 0.1, 0.1)}</h1>
                    <p class="ss-note ss-paperbg ss-a-rise"${d(0.3)}>A hit: your Captain was your top scorer that week. A = 80%+ hits, B+ = 65%+, B = 50%+, C = 35%+.</p>
                    <div class="ss-stamp"><b>${esc(c.grade)}</b><span>${c.hits} OF ${c.picks} HIT</span></div>
                    <table class="ss-box"><tr class="ss-a-type"${d(1.3)}><th>The bonus</th><th>Pts</th></tr>${rows.join('')}</table>
                    ${c.missed ? `<p class="ss-teacher ss-a-type"${d(1.9)}>Teacher's note: in ${esc(c.missed.week)}, ${esc(c.missed.school)} outscored your Captain, ${esc(c.missed.captain)}, by ${c.missed.gap}.</p>` : ''}
                </div>` });
        }

        // 9 · Nemesis
        if (s.nemesis && s.nemesis.top) {
            const nm = s.nemesis, t = nm.top;
            const head = nm.beatYou ? wrapWords(t.name, 11).concat(['had your', 'number.']) : ['Nobody had', 'your number.'];
            const rows = nm.rows.map((r, i) => `<tr class="${i === 0 && nm.beatYou ? 'ss-hot ' : ''}ss-a-rise"${d(1 + i * 0.08)}><td>${esc(r.name)}</td><td>${r.w}–${r.l}${r.t ? '–' + r.t : ''}</td></tr>`).join('');
            const body = nm.beatYou
                ? `They beat you ${plural(t.l, 'time')} head-to-head. You beat them ${t.w}${t.t ? `, tied ${t.t}` : ''}.`
                : `Your head-to-head record against everyone you played. Nobody beat you more often than you beat them.`;
            out.push({ cls: 'ss-nem ss-halftone', ink: '#f1e8d4', mascot: nm.beatYou ? 'handL' : 'cheer', html: `
                ${kick(next(), 'Scouting report')}
                <h1 class="ss-head">${lines(head, 0.15, 0.1)}</h1>
                <p class="ss-body ss-a-rise"${d(0.55)}>${body}</p>
                ${nm.beatYou ? `<div class="ss-ghost ss-a-wipe"${d(0.6)} aria-hidden="true">${t.w}–${t.l}${t.t ? '–' + t.t : ''}</div>` : ''}
                <div class="ss-mascot ss-a-pop"${d(1.1)}></div>
                <table class="ss-box"><tr class="ss-a-rise"${d(0.9)}><th>Head-to-head, you vs</th><th>W–L–T</th></tr>${rows}</table>` });
        }

        // 10 · The banquet: the league's awards and who won each. Your wins
        // go on the pennant; a shutout says so.
        if (s.awards) {
            const aw = s.awards;
            const won = aw.filter(a => a.mine);
            const who = (a) => a.winners.length > 2
                ? (a.mine ? `You &amp; ${a.winners.length - 1} others` : `${a.winners.length}-way tie`)
                : a.winners.map(w => esc(w.me ? 'You' : w.name)).join(' &amp; ');
            const row = (a, i) => `<li class="ss-a-rise${a.mine ? ' ss-me' : ''}"${d(1.1 + i * 0.08)}><div><span>${esc(a.title)}</span><b>${who(a)}</b></div><em>${esc(a.winners[0].stat)}<small>${esc(a.winners[0].tag)}</small></em></li>`;
            const list = (arr, head, at) => `<div class="ss-banquet"><div class="ss-awhead ss-a-rise"${d(1)}>${head}</div><ul>${arr.map((a, i) => row(a, i + at)).join('')}</ul></div>`;
            // Five or fewer fit beside the pennant. More: the first slide is
            // your result (with the rows you won), the next the whole banquet.
            const fits = aw.length <= 5;
            const head = `The ${esc(s.season)} banquet`;
            out.push({ cls: 'ss-awd ss-halftone', ink: '#14172b', mascot: won.length ? 'trophy' : 'handL', html: `
                ${kick(next(), 'League awards')}
                <div class="ss-pennant"><b>${won.length === 1 ? esc(won[0].title) : won.length ? `${won.length} awards` : 'Shut out'}</b></div>
                <div class="ss-mascot ss-a-pop"${d(0.9)}></div>
                <p class="ss-body ss-a-rise"${d(0.8)}>${won.length
                    ? `You took home ${['one', 'two', 'three', 'four'][won.length - 1] || won.length} of the league's ${aw.length} awards.`
                    : `No hardware this year. ${aw.length} awards, none with your name on them.`}</p>
                ${fits ? list(aw, head, 0) : won.length ? list(won, 'Your hardware', 0) : ''}` });
            if (!fits) {
                out.push({ cls: 'ss-awd ss-awd-cont ss-halftone', ink: '#14172b', html: `
                    ${kick(next(), 'The banquet')}
                    ${list(aw, head, 0)}` });
            }
        }

        // 11 · National champion
        const ch = s.champion;
        if (ch) {
            const owner = ch.owner
                ? (ch.owner.me ? `${ch.owner.points} pts for you this season` : `${ch.owner.points} pts for ${esc(ch.owner.name)} this season`)
                : 'Nobody in the league had them';
            out.push({ cls: 'ss-champ ss-halftone', ink: ch.ink || '#f1e8d4', style: teamVars(ch), confetti: true, html: `
                ${kick(next(), 'National champion')}
                ${ch.logo ? `<div class="ss-ring"><img src="${esc(ch.logo)}" alt=""></div>` : ''}
                <div class="ss-school ss-a-slam"${d(0.9)}>${esc(ch.school)}</div>
                <div class="ss-owner ss-a-pop"${d(1.3)}>${owner}</div>
                <p class="ss-body ss-a-rise"${d(1.5)}>${ch.owner && ch.owner.me ? 'You rode the champ. ' : ''}See you in ${s.season + 1}.</p>
                <a class="ss-hof ss-a-rise"${d(1.7)} href="/hall-of-fame">Hall of Fame →</a>` });
        }

        // 12 · Share: the ticket stub
        const t = ticketFacts(s);
        out.push({ cls: 'ss-share', ink: '#f1e8d4', last: true, html: `
            ${kick(next(), 'Your season, stamped')}
            <div class="ss-slot"></div>
            <div class="ss-ticket-wrap"><div class="ss-ticket">
                <div class="ss-stub"><span>Admit one · ${esc(s.season)}</span></div>
                <div class="ss-tmain">
                    <div class="ss-tlg">${esc(league ? league + ' · ' : '')}Final</div>
                    <div class="ss-tfr">${esc(s.franchise)}</div>
                    <div class="ss-tplace">${esc(t.place)}<small>OF ${s.managers}</small></div>
                    <dl>${t.facts.map(f => `<dt>${esc(f[0])}</dt><dd>${esc(f[1])}</dd>`).join('')}</dl>
                    <div class="ss-barcode"></div><div class="ss-serial">${esc(t.serial)}</div>
                </div>
            </div></div>
            <div class="ss-actions ss-a-rise"${d(2.2)}><button class="ss-share-btn" type="button" data-share>Share</button></div>` });

        return out;
    }

    // WCAG contrast ratio between two #rrggbb colours (1 when unknown).
    function contrast(a, b) {
        const lum = (c) => {
            const m = /^#?([0-9a-f]{6})$/i.exec(String(c || ''));
            if (!m) return null;
            const [r, g, bl] = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255)
                .map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
        };
        const x = lum(a), y = lum(b);
        if (x == null || y == null) return 1;
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    }

    function teamVars(t) {
        if (!t || !t.color) return '';
        return `--ss-team:${t.color};--ss-team-ink:${t.ink || '#f1e8d4'}`;
    }

    // The ticket's lines, shared by the slide and the share image.
    function ticketFacts(s) {
        const facts = [];
        facts.push(['Points', `${s.total} for the season`]);
        if (s.mvp) facts.push(['MVP', `${s.mvp.school} · ${s.mvp.score} pts`]);
        if (s.bestWeek && s.bestWeek.week) facts.push(['Best week', `Week ${s.bestWeek.week} · ${s.bestWeek.score} pts`]);
        if (s.draft && s.draft.steal) facts.push(['Steal', `${s.draft.steal.school}, Rd ${s.draft.steal.round}`]);
        if (s.nemesis && s.nemesis.beatYou) facts.push(['Nemesis', `${s.nemesis.top.name} (${s.nemesis.top.w}–${s.nemesis.top.l}${s.nemesis.top.t ? '–' + s.nemesis.top.t : ''})`]);
        const myAwards = (s.awards || []).filter(a => a.mine).map(a => a.title);
        if (myAwards.length) facts.push([myAwards.length > 1 ? 'Awards' : 'Award', myAwards.join(', ')]);
        const st = s.standing || {};
        const initials = String(s.franchise || '').split(/\s+/).map(w => w[0] || '').join('').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'CC';
        return {
            place: (st.place || '').toUpperCase(),
            facts: facts.slice(0, 6),
            serial: `CC-${s.season}-${String(st.rank || 0).padStart(4, '0')}-${initials}`
        };
    }

    // ---- Share image: the ticket redrawn on a canvas (1080×1350, a 4:5
    // post). Drawn, not screenshotted, so it is sharp and needs no library.
    function drawTicket(story, leagueName) {
        const W = 1080, H = 1350, c = document.createElement('canvas');
        c.width = W; c.height = H;
        const x = c.getContext('2d');
        const INK = '#14172b', PAPER = '#f1e8d4', RED = '#d43d2c', GOLD = '#f0b22e';
        const t = ticketFacts(story);
        x.fillStyle = INK; x.fillRect(0, 0, W, H);
        x.fillStyle = GOLD; x.font = '600 30px "IBM Plex Mono", monospace';
        const tx = 90, tw = W - 180, stub = 150;
        const th = 420 + t.facts.length * 62 + 230;
        const ty = Math.round((H - th) / 2) + 30;
        x.fillText('CAMPUS CLASH · SEASON RECAP', 90, ty - 60);
        x.fillStyle = PAPER; x.fillRect(tx, ty, tw, th);
        x.fillStyle = INK;
        [ty, ty + th].forEach(yy => { x.beginPath(); x.arc(tx + stub, yy, 26, 0, Math.PI * 2); x.fill(); });
        x.strokeStyle = 'rgba(20,23,43,0.35)'; x.lineWidth = 5; x.setLineDash([16, 12]);
        x.beginPath(); x.moveTo(tx + stub, ty + 30); x.lineTo(tx + stub, ty + th - 30); x.stroke(); x.setLineDash([]);
        x.save(); x.translate(tx + stub / 2 + 14, ty + th / 2); x.rotate(-Math.PI / 2);
        x.fillStyle = INK; x.font = '44px Graduate, serif'; x.textAlign = 'center';
        x.fillText('ADMIT ONE · ' + story.season, 0, 0); x.restore();
        const lx = tx + stub + 50;
        let y = ty + 90;
        x.fillStyle = 'rgba(20,23,43,0.7)'; x.font = '600 28px "IBM Plex Mono", monospace';
        x.fillText(((leagueName ? leagueName + ' · ' : '') + 'FINAL').toUpperCase(), lx, y);
        y += 70; x.fillStyle = INK; x.font = '700 52px Poppins, sans-serif'; x.fillText(fit(x, story.franchise || '', tw - stub - 100), lx, y);
        y += 270; x.fillStyle = RED; x.font = '240px Anton, Impact, sans-serif'; x.fillText(t.place, lx - 6, y);
        const pw = x.measureText(t.place).width;
        x.fillStyle = INK; x.font = '600 36px "IBM Plex Mono", monospace'; x.fillText('OF ' + story.managers, lx + pw + 16, y);
        y += 90;
        t.facts.forEach(f => {
            x.fillStyle = 'rgba(20,23,43,0.65)'; x.font = '600 28px "IBM Plex Mono", monospace'; x.fillText(f[0].toUpperCase(), lx, y);
            x.fillStyle = INK; x.font = '600 31px "IBM Plex Mono", monospace'; x.fillText(fit(x, f[1], tx + tw - (lx + 210) - 30), lx + 210, y);
            y += 62;
        });
        const by = ty + th - 170;
        x.fillStyle = INK;
        for (let bx = lx, k = 0; bx < tx + tw - 60; k++) { const w = [5, 3, 8, 2, 4][k % 5]; x.fillRect(bx, by, w, 90); bx += w + [5, 7, 3, 6, 4][k % 5]; }
        x.font = '400 26px "IBM Plex Mono", monospace'; x.fillStyle = 'rgba(20,23,43,0.7)';
        x.fillText(t.serial.split('').join(' '), lx, by + 130);
        return c;
    }
    function fit(x, text, max) {
        let s = String(text);
        while (s.length > 1 && x.measureText(s).width > max) s = s.slice(0, -2) + '…';
        return s;
    }

    async function prepareShareFile(story, leagueName) {
        try {
            if (document.fonts && document.fonts.load) {
                await Promise.all(['240px Anton', '44px Graduate', '600 31px "IBM Plex Mono"', '700 52px Poppins'].map(f => document.fonts.load(f).catch(() => null)));
            }
            const canvas = drawTicket(story, leagueName);
            const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
            if (!blob) return null;
            return new File([blob], `campus-clash-${story.season}-recap.png`, { type: 'image/png' });
        } catch (e) { return null; }
    }

    // Must run straight from the tap: iOS refuses a share sheet once the
    // gesture has been spent on an await, so the file is made in advance.
    function share(file, story) {
        const text = `My ${story.season} Campus Clash season: ${(story.standing && story.standing.place) || ''} of ${story.managers}.`;
        if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
            return navigator.share({ files: [file] }).catch(() => null);
        }
        if (file) {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(file); a.download = file.name;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 4000);
            return Promise.resolve();
        }
        if (navigator.share) return navigator.share({ text }).catch(() => null);
        return Promise.resolve();
    }

    // ---- The player.
    let current = null;

    function ensureFonts() {
        // Confetti is only on some pages' <head>; the champion slide wants it.
        if (!window.startConfetti && !document.querySelector('script[data-ss-confetti]')) {
            const sc = document.createElement('script');
            sc.src = '/confetti.js'; sc.setAttribute('data-ss-confetti', '');
            document.head.appendChild(sc);
        }
        if (document.querySelector('link[data-ss-fonts]')) return;
        const l = document.createElement('link');
        l.rel = 'stylesheet'; l.href = FONT_HREF; l.setAttribute('data-ss-fonts', '');
        document.head.appendChild(l);
    }

    function open(data, opts) {
        opts = opts || {};
        if (!data || !data.story) return false;
        close();
        ensureFonts();
        const story = data.story;
        const leagueName = opts.leagueName || (window.ccLeague && window.ccLeague.name && window.ccLeague.name(data.league)) || '';
        const slides = buildSlides(story, { leagueName });

        const root = document.createElement('div');
        root.className = 'ss-overlay';
        root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', `${story.season} season recap`);
        root.innerHTML = `<div class="ss-stage ss-waiting">
            <div class="ss-chrome"><div class="ss-bars">${slides.map(() => '<div class="ss-bar"><b></b></div>').join('')}</div>
                <div class="ss-paused-chip">PAUSED</div>
                <div class="ss-btns"><button type="button" class="ss-btn-icon" data-restart aria-label="Restart">↺ Restart</button><button type="button" class="ss-btn-icon ss-x" data-close aria-label="Close">×</button></div></div>
            <div class="ss-hint">Tap anywhere to start</div>
            ${slides.map((sl, i) => `<section class="ss-slide ${sl.cls}" data-i="${i}"${sl.style ? ` style="${sl.style}"` : ''}>${sl.html}</section>`).join('')}
        </div>`;
        document.body.appendChild(root);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        const stage = root.querySelector('.ss-stage');
        const chrome = root.querySelector('.ss-chrome');
        const els = [].slice.call(root.querySelectorAll('.ss-slide'));
        const bars = [].slice.call(root.querySelectorAll('.ss-bar'));
        bars.forEach(b => b.style.setProperty('--ss-dur', DUR + 'ms'));

        els.forEach((el, i) => {
            const sl = slides[i];
            const m = el.querySelector('.ss-mascot');
            if (m && sl.mascot && window.ccMascot) m.innerHTML = window.ccMascot.html({ sport: 'football', pose: sl.mascot, size: 'full' });
            const p = el.querySelector('.ss-pattern');
            if (p && sl.pattern) {
                const row = esc((String(sl.pattern).toUpperCase() + ' · ').repeat(9));
                p.innerHTML = new Array(5).join(`<div>${row}</div>`);
            }
        });

        const state = { i: -1, timers: [], paused: false, waiting: true, file: null, filePending: null };
        current = { root, state, prevOverflow, story, leagueName };

        function countUp(el) {
            const to = +el.dataset.count, from = +(el.dataset.from || 0);
            const delay = +(el.dataset.delay || 0), dur = +(el.dataset.dur || 1100);
            const ord = el.parentNode.querySelector('[data-ord]');
            const show = (v) => { el.textContent = v; if (ord) ord.textContent = ordinal(v); };
            show(from);
            state.timers.push(setTimeout(() => {
                let t0 = performance.now();
                const step = (now) => {
                    if (!current || current.state !== state) return;
                    if (state.paused) { t0 += 16; requestAnimationFrame(step); return; }
                    const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3);
                    show(Math.round(from + (to - from) * e));
                    if (p < 1) requestAnimationFrame(step);
                };
                requestAnimationFrame(step);
            }, delay));
        }

        function go(n, dir) {
            if (n < 0 || n >= els.length || n === state.i) return;
            state.timers.forEach(clearTimeout); state.timers = [];
            const old = els[state.i];
            if (old) {
                if (slides[state.i].confetti && window.removeConfetti) window.removeConfetti();
                old.classList.remove('ss-on', 'ss-from-right', 'ss-from-left');
                old.classList.add('ss-leaving');
                setTimeout(() => old.classList.remove('ss-leaving'), 560);
            }
            state.i = n;
            const el = els[n], sl = slides[n];
            el.classList.remove('ss-on', 'ss-from-right', 'ss-from-left');
            void el.offsetWidth;
            el.classList.add('ss-on', dir === 'back' ? 'ss-from-left' : 'ss-from-right');
            chrome.style.color = sl.ink;
            stage.classList.toggle('ss-at-cover', n === 0);
            bars.forEach((b, k) => {
                b.className = 'ss-bar' + (k < n ? ' ss-done' : k === n ? ' ss-cur' : '');
                const f = b.querySelector('b'); f.style.animation = 'none'; void f.offsetWidth; f.style.animation = '';
            });
            if (!el.classList.contains('ss-fit-checked')) {
                el.classList.add('ss-fit-checked');
                if (el.scrollHeight > el.clientHeight + 1) el.classList.add('ss-tight');
            }
            el.querySelectorAll('[data-count]').forEach(countUp);
            if (sl.confetti && window.startConfetti) {
                state.timers.push(setTimeout(() => {
                    window.startConfetti(['#f1e8d4', '#f0b22e', '#ffffff', '#d43d2c']);
                    // confetti.js puts its canvas on <body> at z-index 999999, over
                    // the × and Restart; move it into the stage, under the chrome.
                    const cv = [].slice.call(document.body.children).find(c => c.tagName === 'CANVAS' && c.style.zIndex === '999999');
                    if (cv) { cv.style.zIndex = '5'; cv.style.left = '0'; stage.appendChild(cv); }
                }, 1000));
                state.timers.push(setTimeout(() => window.stopConfetti && window.stopConfetti(), 3800));
            }
            // Build the share image while the ticket prints, so the tap can
            // hand it straight to the share sheet.
            if (sl.last && !state.file && !state.filePending) {
                state.filePending = prepareShareFile(story, leagueName).then(f => { state.file = f; });
            }
        }

        bars.forEach((b, k) => b.querySelector('b').addEventListener('animationend', () => {
            if (k === state.i && !state.waiting && !slides[state.i].last) go(state.i + 1);
        }));

        const setPaused = (p) => { state.paused = p; stage.classList.toggle('ss-paused', p); };
        const restart = () => {
            state.waiting = true; stage.classList.add('ss-waiting'); setPaused(false);
            els.forEach(el => el.classList.remove('ss-on', 'ss-leaving', 'ss-from-right', 'ss-from-left'));
            if (window.removeConfetti) window.removeConfetti();
            state.i = -1; go(0);
        };

        let holdT = null, held = false;
        const isControl = (t) => t.closest && t.closest('button, a');
        stage.addEventListener('pointerdown', (e) => {
            if (isControl(e.target)) return;
            held = false;
            holdT = setTimeout(() => { held = true; setPaused(true); }, 250);
        });
        stage.addEventListener('pointerup', (e) => {
            clearTimeout(holdT);
            if (isControl(e.target)) return;
            if (held) { setPaused(false); return; }
            if (state.waiting) { state.waiting = false; stage.classList.remove('ss-waiting'); return; }
            const r = stage.getBoundingClientRect();
            if (e.clientX - r.left < r.width * 0.3) go(state.i - 1, 'back'); else go(state.i + 1);
        });
        stage.addEventListener('pointercancel', () => { clearTimeout(holdT); setPaused(false); });
        root.addEventListener('click', (e) => {
            if (e.target.closest('[data-close]')) close();
            else if (e.target.closest('[data-restart], [data-again]')) restart();
            else if (e.target.closest('[data-share]')) share(state.file, story);
        });
        state.onKey = (e) => {
            if (e.key === 'Escape') close();
            else if (e.key === 'ArrowRight') { state.waiting = false; stage.classList.remove('ss-waiting'); go(state.i + 1); }
            else if (e.key === 'ArrowLeft') go(state.i - 1, 'back');
        };
        document.addEventListener('keydown', state.onKey);
        state.go = go;
        go(0);
        return true;
    }

    function close() {
        if (!current) return;
        const { root, state, prevOverflow } = current;
        state.timers.forEach(clearTimeout);
        if (state.onKey) document.removeEventListener('keydown', state.onKey);
        if (window.removeConfetti) window.removeConfetti();
        root.remove();
        document.body.style.overflow = prevOverflow || '';
        current = null;
    }

    const api = { open, close, buildSlides, ticketFacts, prepareShareFile, share, _go: (n) => current && current.state.go(n), _current: () => current };
    if (typeof window !== 'undefined') window.ccSeasonStory = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
