/**
 * @jest-environment jsdom
 */
// public/headshot.js: the one place player photo URLs are built, and the
// no-photo silhouette that replaces a missing one.

const hs = require('../public/headshot');

describe('url', () => {
    test('football and basketball, full size and resized', () => {
        expect(hs.url('football', '4915980')).toBe('https://a.espncdn.com/i/headshots/college-football/players/full/4915980.png');
        expect(hs.url('basketball', 5175007)).toBe('https://a.espncdn.com/i/headshots/mens-college-basketball/players/full/5175007.png');
        expect(hs.url('football', '4915980', { w: 96, h: 70 }))
            .toBe('https://a.espncdn.com/combiner/i?img=/i/headshots/college-football/players/full/4915980.png&w=96&h=70&scale=crop');
    });

    test('a bad id or unknown sport gets no URL, so nothing requests a sure 404', () => {
        for (const bad of [null, undefined, '', '0', '-3', 'abc', '12 34', {}]) expect(hs.url('football', bad)).toBe('');
        expect(hs.url('hockey', '4915980')).toBe('');
        // Half a size is ignored, not half-applied.
        expect(hs.url('football', '1', { w: 96 })).toBe('https://a.espncdn.com/i/headshots/college-football/players/full/1.png');
    });
});

describe('img', () => {
    test('an <img> that falls back on error; the name is beside it, so alt is empty by default', () => {
        const html = hs.img('football', '4915980', { w: 96, h: 70, cls: 'pl-head' });
        expect(html).toMatch(/^<img class="pl-head" src="https:\/\/a\.espncdn\.com\/combiner\/i\?img=[^"]+4915980\.png&amp;w=96&amp;h=70&amp;scale=crop" alt="" loading="lazy" onerror="ccHeadshot\.miss\(this\)">$/);
    });

    test('no usable id: the silhouette straight away, keeping the caller\'s sizing class', () => {
        expect(hs.img('basketball', null, { cls: 'ht-head' })).toBe('<span class="ht-head cc-hs-none" aria-hidden="true"></span>');
        expect(hs.img('basketball', '')).toBe('<span class="cc-hs-none" aria-hidden="true"></span>');
    });

    test('class and alt are escaped', () => {
        expect(hs.img('football', '1', { cls: 'a"b', alt: '<x>' })).toContain('class="a&quot;b"');
        expect(hs.img('football', '1', { alt: '<x>' })).toContain('alt="&lt;x&gt;"');
    });
});

describe('miss (the onerror hook)', () => {
    test('swaps a broken image for the silhouette, keeping its classes', () => {
        document.body.innerHTML = '<div><img class="pl-head big" src="x.png"></div>';
        const img = document.querySelector('img');
        hs.miss(img);
        const span = document.querySelector('div').firstElementChild;
        expect(span.tagName).toBe('SPAN');
        expect(span.className).toBe('pl-head big cc-hs-none');
        expect(span.getAttribute('aria-hidden')).toBe('true');
    });

    test('a detached image is ignored', () => {
        expect(() => hs.miss(document.createElement('img'))).not.toThrow();
        expect(() => hs.miss(null)).not.toThrow();
    });
});
