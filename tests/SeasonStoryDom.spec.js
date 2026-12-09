/**
 * @jest-environment jsdom
 */
// public/season-story.js: the full-screen Season Recap player. The rules that
// matter are behavioural — it must not start on its own, Restart must bring
// back the cover, a slide with no data must not appear as an empty page, and
// Share must still do something on a browser without a file share sheet.

const story = (over) => Object.assign({
    season: 2025, franchise: 'Lee Side', managers: 6, total: 163,
    standing: { rank: 5, tie: false, place: '5th', leaderGap: 77, leadGap: null, leader: 'Bo Ray',
        ladder: [{ name: 'Bo Ray', total: 240, rank: 1, me: false }, { name: 'Lee Side', total: 163, rank: 5, me: true }],
        peak: { rank: 1, tie: true, week: 1, place: 'T-1st' } },
    swing: { from: 5, to: 5, fromPlace: '5th', toPlace: '5th', points: 24, leader: { name: 'Bo Ray', points: 58, me: false } },
    mvp: { school: 'Georgia', score: 41, share: 25, logo: 'g.png', color: '#ba0c2f', ink: '#f1e8d4' },
    postMvp: { school: 'Georgia', score: 12, cfp: 12 },
    bestWeek: { label: 'Week 8', week: 8, score: 16, bars: [{ week: 1, score: 13 }, { week: 8, score: 16 }] },
    draft: null,
    captain: null,
    nemesis: { rows: [{ name: 'Bo Ray', w: 3, l: 9, t: 2 }], games: 14, top: { name: 'Bo Ray', w: 3, l: 9, t: 2 }, beatYou: true },
    awards: [{ key: 'late', title: 'Late-Round Genius', mine: false, stat: '62 pts', tag: 'Rounds 8–10 picks', winners: [{ name: 'Bo Ray', me: false, stat: '62 pts', tag: 'Rounds 8–10 picks' }] }],
    champion: { school: 'Indiana', logo: 'i.png', owner: { name: 'Bo Ray', points: 58, me: false } }
}, over || {});

let ss;
beforeEach(() => {
    jest.resetModules();
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    ss = require('../public/season-story.js');
});
afterEach(() => ss.close());

const kicks = (slides) => slides.map(s => (/class="ss-kick[^"]*"><span>\d+<\/span>([^<]+)</.exec(s.html) || [])[1] || 'cover');
const tap = (x) => {
    const stage = document.querySelector('.ss-stage');
    stage.getBoundingClientRect = () => ({ left: 0, width: 400, top: 0, height: 800 });
    const ev = (type) => { const e = new Event(type, { bubbles: true }); e.clientX = x; return e; };
    stage.dispatchEvent(ev('pointerdown'));
    stage.dispatchEvent(ev('pointerup'));
};
const onIndex = () => [...document.querySelectorAll('.ss-slide')].findIndex(el => el.classList.contains('ss-on'));

describe('buildSlides', () => {
    test('a slide with no data does not appear, and the numbering has no gap', () => {
        const slides = ss.buildSlides(story(), { leagueName: 'The League' });
        expect(kicks(slides)).toEqual(['cover', 'Final standing', 'The postseason', 'Season MVP', 'Postseason MVP',
            'Best week', 'Scouting report', 'League awards', 'National champion', 'Your season, stamped']);
        expect(slides.map(s => (/<span>(\d+)<\/span>/.exec(s.html) || [])[1]).filter(Boolean))
            .toEqual(['01', '02', '03', '04', '05', '06', '07', '08', '09']);
    });

    test('draft and captain appear when there is data for them', () => {
        const slides = ss.buildSlides(story({
            draft: { steal: { school: 'Iowa State', round: 10, overall: 58, score: 14, beat: 4 }, reach: null, first: null },
            captain: { picks: 10, hits: 7, grade: 'B+', bonus: 40, best: null, missed: null }
        }));
        expect(kicks(slides)).toContain('Draft board, revisited');
        expect(kicks(slides)).toContain('Captain report card');
    });

    test('each banquet row names the award, the winner, the number and what it measured', () => {
        const html = ss.buildSlides(story()).find(s => /League awards/.test(s.html)).html;
        expect(html).toContain('Late-Round Genius');
        expect(html).toContain('Bo Ray');
        expect(html).toContain('62 pts');
        expect(html).toContain('Rounds 8–10 picks');
        expect(html).toContain('Shut out');   // nothing with your name on it
    });

    test('a place held through the bowls compares bowl points, not "5TH → 5TH"', () => {
        const html = ss.buildSlides(story()).find(x => /The postseason/.test(x.html)).html;
        expect(html).toContain('Your bowl pts');
        expect(html).toContain('League best');
        expect(html).not.toContain('Before bowls');
        const moved = ss.buildSlides(story({ swing: { from: 5, to: 3, fromPlace: '5th', toPlace: '3rd', points: 40, leader: null } }))
            .find(x => /The postseason/.test(x.html)).html;
        expect(moved).toContain('Before bowls');
    });

    test('the held-place board counts both numbers up like a ticker', () => {
        const slide = ss.buildSlides(story()).find(x => /The postseason/.test(x.html));
        const board = slide.html.slice(slide.html.indexOf('ss-board'), slide.html.indexOf('ss-bigplus'));
        expect((board.match(/data-count="/g) || []).length).toBe(2);
    });

    test('the cover and draft slides carry no explainer lines', () => {
        const slides = ss.buildSlides(story({
            draft: { steal: { school: 'Iowa State', round: 10, overall: 58, score: 14, beat: 4 }, reach: null, first: null }
        }));
        expect(slides[0].html).not.toMatch(/whole|included/i);
        const draft = slides.find(s => /Draft board, revisited/.test(s.html)).html;
        expect(draft).not.toMatch(/Steal: beat/);
    });

    test('a tied peak after Week 1 is not shown as a peak', () => {
        const html = ss.buildSlides(story()).find(x => /Final standing/.test(x.html)).html;
        expect(html).not.toMatch(/after Week 1/);
        const later = ss.buildSlides(story({ standing: { ...story().standing, peak: { rank: 2, tie: false, week: 6, place: '2nd' } } }))
            .find(x => /Final standing/.test(x.html)).html;
        expect(later).toContain('As high as 2nd after Week 6.');
    });

    const award = (key, mine, n) => ({ key, title: 'T ' + key, mine, stat: '1 pts', tag: 'tag', winners: Array.from({ length: n || 1 }, (_, i) =>
        ({ name: 'W' + i, me: mine && i === 0, stat: '1 pts', tag: 'tag' })) });

    test('no slide calls the awards a banquet or heads them "Who won what"', () => {
        const nine = story({ awards: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(k => award(k, false)) });
        ss.buildSlides(nine).forEach(x => expect(x.html.replace(/ss-banquet/g, '')).not.toMatch(/banquet/i));
        ss.buildSlides(nine).forEach(x => expect(x.html).not.toMatch(/who won what/i));
    });

    test('Laces is drawn with his idle loops on, so he moves on every slide he is on', () => {
        window.ccMascot = { html: jest.fn(() => '<i></i>') };
        ss.open({ story: story() });
        expect(window.ccMascot.html).toHaveBeenCalled();
        window.ccMascot.html.mock.calls.forEach(([o]) => expect(o.busy).toBe(true));
        delete window.ccMascot;
    });

    test('every award is on one slide; past five it compacts, your wins highlighted', () => {
        const five = story({ awards: ['a', 'b', 'c', 'd', 'e'].map(k => award(k, false)) });
        const fiveSlide = ss.buildSlides(five).filter(x => /League awards/.test(x.html));
        expect(fiveSlide.length).toBe(1);
        expect(fiveSlide[0].cls).not.toContain('ss-awd-many');

        const nine = story({ awards: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((k, i) => award(k, i === 1 || i === 7)) });
        const slides = ss.buildSlides(nine).filter(x => /League awards/.test(x.html));
        expect(slides.length).toBe(1);
        expect(slides[0].cls).toContain('ss-awd-many');
        expect((slides[0].html.match(/<li /g) || []).length).toBe(9);
        expect((slides[0].html.match(/ss-me/g) || []).length).toBe(2);
        expect(slides[0].html).toContain('2 awards');
        expect(slides[0].html).toContain('You took home two of the league');
    });

    test('Hall of Fame is on the last slide, after Share, not before it', () => {
        const slides = ss.buildSlides(story());
        expect(slides.filter(x => /hall-of-fame/.test(x.html)).map(x => x.last)).toEqual([true]);
    });

    test('the champion ring uses the light-background logo when there is one', () => {
        const ring = (c) => ss.buildSlides(story({ champion: { ...story().champion, ...c } })).find(x => /National champion/.test(x.html)).html;
        expect(ring({ ringLogo: 'light.png' })).toContain('src="light.png"');
        expect(ring({})).toContain('src="i.png"');
    });

    test('a three-way tie is a count, with you named when you are in it', () => {
        const row = (mine) => ss.buildSlides(story({ awards: [award('w', mine, 3)] })).find(x => /League awards/.test(x.html)).html;
        expect(row(false)).toContain('3-way tie');
        expect(row(true)).toContain('You &amp; 2 others');
    });

    test('the MVP background drifts the team nickname, falling back to the school', () => {
        const mvp = (m) => ss.buildSlides(story({ mvp: { ...story().mvp, ...m } })).find(x => /Season MVP/.test(x.html)).pattern;
        expect(mvp({ mascot: 'Bulldogs' })).toBe('Bulldogs');
        expect(mvp({ mascot: null })).toBe('Georgia');
    });

    test('the Postseason MVP background names its bowls, else a plain word, never "CFP"', () => {
        const pat = (pm) => ss.buildSlides(story({ postMvp: { ...story().postMvp, ...pm } })).find(x => /Postseason MVP/.test(x.html)).pattern;
        expect(pat({ games: ['Sugar Bowl', 'Peach Bowl'] })).toBe('Sugar Bowl · Peach Bowl');
        expect(pat({ games: [] })).toBe('Playoff');
        expect(pat({ games: [], cfp: 0 })).toBe('Bowl season');
    });

    test('names are escaped', () => {
        const html = ss.buildSlides(story({ franchise: '<img src=x onerror=1>' }))[0].html;
        expect(html).not.toContain('<img src=x');
        expect(html).toContain('&lt;img');
    });
});

describe('the player', () => {
    test('opens on the cover and waits for the first tap', () => {
        expect(ss.open({ story: story() })).toBe(true);
        const stage = document.querySelector('.ss-stage');
        expect(stage.classList.contains('ss-waiting')).toBe(true);
        expect(onIndex()).toBe(0);
        // The progress bar finishing does not advance while waiting.
        document.querySelector('.ss-bar b').dispatchEvent(new Event('animationend'));
        expect(onIndex()).toBe(0);
        tap(300);
        expect(stage.classList.contains('ss-waiting')).toBe(false);
        expect(onIndex()).toBe(0);   // the first tap starts the clock, not the next slide
        tap(300);
        expect(onIndex()).toBe(1);
        tap(20);                     // left edge goes back
        expect(onIndex()).toBe(0);
    });

    test('Restart returns to the cover and waits again', () => {
        ss.open({ story: story() });
        tap(300); tap(300); tap(300);
        expect(onIndex()).toBe(2);
        document.querySelector('[data-restart]').click();
        expect(onIndex()).toBe(0);
        expect(document.querySelector('.ss-stage').classList.contains('ss-waiting')).toBe(true);
    });

    test('close removes it and gives the page its scroll back', () => {
        ss.open({ story: story() });
        expect(document.body.style.overflow).toBe('hidden');
        document.querySelector('[data-close]').click();
        expect(document.querySelector('.ss-overlay')).toBeNull();
        expect(document.body.style.overflow).toBe('');
    });

    test('no story → does not open', () => {
        expect(ss.open({ slides: [] })).toBe(false);
        expect(document.querySelector('.ss-overlay')).toBeNull();
    });
});

describe('share', () => {
    const file = () => new File(['x'], 'campus-clash-2025-recap.png', { type: 'image/png' });
    afterEach(() => { delete navigator.share; delete navigator.canShare; });

    test('uses the share sheet when it takes files', async () => {
        navigator.canShare = jest.fn(() => true);
        navigator.share = jest.fn(() => Promise.resolve());
        const f = file();
        await ss.share(f, story());
        expect(navigator.share).toHaveBeenCalledWith({ files: [f] });
    });

    test('downloads the PNG when the browser cannot share files', async () => {
        URL.createObjectURL = jest.fn(() => 'blob:x');
        URL.revokeObjectURL = jest.fn();
        const clicked = [];
        const orig = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () { clicked.push(this.download); };
        try {
            await ss.share(file(), story());
        } finally { HTMLAnchorElement.prototype.click = orig; }
        expect(clicked).toEqual(['campus-clash-2025-recap.png']);
    });

    test('a share sheet that refuses files still gets the download, not a text-only share', async () => {
        navigator.canShare = jest.fn(() => false);
        navigator.share = jest.fn(() => Promise.resolve());
        URL.createObjectURL = jest.fn(() => 'blob:x');
        URL.revokeObjectURL = jest.fn();
        const clicked = [];
        const orig = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () { clicked.push(this.download); };
        try {
            await ss.share(file(), story());
        } finally { HTMLAnchorElement.prototype.click = orig; }
        expect(navigator.share).not.toHaveBeenCalled();
        expect(clicked).toEqual(['campus-clash-2025-recap.png']);
    });

    test('falls back to a text share when no image could be made', async () => {
        navigator.share = jest.fn(() => Promise.resolve());
        await ss.share(null, story());
        expect(navigator.share).toHaveBeenCalledWith({ text: 'My 2025 Campus Clash season: 5th of 6.' });
    });

    test('the ticket lists only facts that exist', () => {
        const t = ss.ticketFacts(story());
        expect(t.place).toBe('5TH');
        expect(t.facts.map(f => f[0])).toEqual(['Points', 'MVP', 'Best week', 'Nemesis']);   // no award won
        expect(t.facts[3][1]).toBe('Bo Ray (3–9–2)');   // ties shown, as on the slide
        expect(t.serial).toBe('CC-2025-0005-LS');
        const won = ss.ticketFacts(story({ awards: [{ title: 'Win Machine', mine: true, winners: [] }, { title: 'Captain Clutch', mine: true, winners: [] }] }));
        expect(won.facts.find(f => f[0] === 'Awards')).toEqual(['Awards', 'Win Machine, Captain Clutch']);
    });
});
