#!/usr/bin/env python3
"""Five iOS app icon + splash candidates, with each splash animation previewed.

    python3 design/app-icon/make_ios_options.py

writes design/app-icon/ios-options.html. With --export it also writes the
chosen option (F) into the iOS asset catalog. Glyphs and colours come from
make_options.py, so option A is the shipped web icon exactly.
"""
import json
import os
import subprocess
import sys
import tempfile

from make_options import (HERE, NAVY, RED, CREAM, AMBER, G_C, G_CC, P_C,
                          glyph, collision)


def inner(svg_text):
    """The mark without its navy plate, so a splash can animate it."""
    body = svg_text.split('>', 1)[1].rsplit('</svg>', 1)[0]
    return body.split('/>', 1)[1]


def g(cls, body):
    return f'<g class="{cls}">{body}</g>'


def rect(fill, cls=''):
    return f'<rect class="{cls}" width="1024" height="1024" fill="{fill}"/>'


def letters(block_fill, script_fill, key_fill):
    block = glyph(G_C, 398, 424, 500, block_fill, block_fill, 36)
    script = (glyph(P_C, 612, 612, 470, key_fill, key_fill, 84)
              + glyph(P_C, 612, 612, 470, script_fill, script_fill, 18))
    return block, script


# A -- shipped ------------------------------------------------------------
def a():
    block, script = letters(CREAM, RED, NAVY)
    return (rect(NAVY) + block + script,
            rect(NAVY) + g('a-block', block) + g('a-script', script))


# F -- chosen: A's collision with D's chenille block C ---------------------
def chenille(cx, cy, h):
    d_, (x0, y0, x1, y1) = G_C
    k, s = h / 600, h / (y1 - y0)
    patch = (glyph(G_C, cx, cy, h, RED, RED, 132 * k)
             + glyph(G_C, cx, cy, h, NAVY, NAVY, 84 * k)
             + glyph(G_C, cx, cy, h, CREAM, CREAM, 40 * k))
    place = (f'translate({cx} {cy}) scale({s:.5f}) '
             f'translate({-(x0 + x1) / 2:.1f} {-(y0 + y1) / 2:.1f})')
    return patch + (f'<path transform="{place}" d="{d_}" fill="none" stroke="{RED}" '
                    f'stroke-width="{9 * k / s:.1f}" '
                    f'stroke-dasharray="{24 * k / s:.1f} {18 * k / s:.1f}"/>')


def chosen_letters():
    return chenille(398, 424, 500), letters(CREAM, RED, NAVY)[1]


def f():
    block, script = chosen_letters()
    return (rect(NAVY) + block + script,
            rect(NAVY) + g('a-block', block) + g('a-script', script))


# B -- the same mark on a red field ---------------------------------------
def b():
    block, script = letters(CREAM, NAVY, RED)
    ring = (f'<circle class="b-ring" cx="512" cy="520" r="300" fill="none" '
            f'stroke="{CREAM}" stroke-width="22"/>')
    return (rect(RED) + block + script,
            rect(RED) + ring + g('b-block', block) + g('b-script', script))


# C -- split field ---------------------------------------------------------
def c():
    top = f'<path d="M-1000 -1000H2024L-1000 2024Z" fill="{NAVY}"/>'
    bottom = f'<path d="M2024 -1000V2024H-1000Z" fill="{RED}"/>'
    seam = (f'<line class="c-seam" x1="2024" y1="-1000" x2="-1000" y2="2024" '
            f'stroke="{CREAM}" stroke-width="28"/>')
    block = glyph(G_C, 330, 330, 390, CREAM, CREAM, 32)
    script = glyph(P_C, 694, 694, 400, CREAM, CREAM, 18)
    return (top + bottom + seam + block + script,
            rect(NAVY) + g('c-top', top + block) + g('c-bottom', bottom + script) + seam)


# D -- chenille varsity letter ---------------------------------------------
def d():
    def layer(stroke, width, fill='none', extra=''):
        return glyph(G_C, 512, 512, 600, fill, stroke, width, extra)

    d_, (x0, y0, x1, y1) = G_C
    s = 600 / (y1 - y0)
    place = (f'translate(512 512) scale({s:.5f}) '
             f'translate({-(x0 + x1) / 2:.1f} {-(y0 + y1) / 2:.1f})')
    patch = layer(CREAM, 132, CREAM) + layer(NAVY, 84, NAVY) + layer(RED, 40, RED)
    stitch = (f'<path transform="{place}" d="{d_}" fill="none" stroke="{CREAM}" '
              f'stroke-width="{9 / s:.1f}" stroke-dasharray="{24 / s:.1f} {18 / s:.1f}"/>')
    mask = (f'<mask id="sew" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">'
            f'<path class="d-sew" transform="{place}" d="{d_}" pathLength="100" fill="none" '
            f'stroke="#fff" stroke-width="{30 / s:.1f}" stroke-dasharray="100"/></mask>')
    return (rect(NAVY) + patch + stitch,
            rect(NAVY) + mask + g('d-patch', patch) + f'<g mask="url(#sew)">{stitch}</g>')


# E -- crossed pennants ----------------------------------------------------
def e():
    def pole(x1, x2):
        ends = f'x1="{x1}" y1="250" x2="{x2}" y2="866" stroke-linecap="round"'
        return (f'<line {ends} stroke="{NAVY}" stroke-width="56"/>'
                f'<line {ends} stroke="{AMBER}" stroke-width="28"/>'
                f'<circle cx="{x1}" cy="240" r="30" fill="{AMBER}" stroke="{NAVY}" stroke-width="12"/>')

    left = (pole(410, 660)
            + f'<path d="M418 266L76 318L492 570Z" fill="{RED}" stroke="{NAVY}" stroke-width="16" stroke-linejoin="round"/>'
            + glyph(G_C, 334, 382, 150, CREAM, CREAM, 14))
    right = (pole(614, 364)
             + f'<path d="M606 266L948 318L532 570Z" fill="{CREAM}" stroke="{NAVY}" stroke-width="16" stroke-linejoin="round"/>'
             + glyph(P_C, 694, 382, 160, RED, RED, 12))
    spark = ''.join(
        f'<line x1="512" y1="214" x2="512" y2="140" transform="rotate({r} 512 300)" '
        f'stroke="{AMBER}" stroke-width="24" stroke-linecap="round"/>' for r in (-34, 0, 34))
    return (rect(NAVY) + left + right + spark,
            rect(NAVY) + g('e-left', left) + g('e-right', right) + g('e-spark', spark))


OPTIONS = [
    ('F', 'Letterman Collision (chosen)', 'A, with D’s chenille block C in cream.',
     'The varsity patch drops in, then the red script C crashes through it and both shudder.', f()),
    ('A', 'Collision', 'The web icon, unchanged.',
     'The block C drops in, then the red script C crashes through it and both shudder.', a()),
    ('B', 'Gameday Red', 'Variation: the same mark on a red field. Easier to spot on a Home Screen.',
     'Both letters slam in from opposite corners and a cream shockwave rolls out.', b()),
    ('C', 'Split Field', 'Variation: navy against red, one C on each side of the seam.',
     'The two halves of the field slam together and the seam flashes along the join.', c()),
    ('D', 'Letterman', 'New: a chenille varsity letter, like a jacket patch.',
     'The patch stamps down, then the stitching sews itself around the letter.', d()),
    ('E', 'Rivalry', 'New: two pennants crossed, one in each of the wordmark’s letters.',
     'The pennants swing in from either side, clack together and throw a gold spark.', e()),
]

CSS = """
body{margin:0;background:#0a0c16;color:#F4F6FB;font:15px/1.5 -apple-system,system-ui,sans-serif;padding:24px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:0}
p{margin:4px 0;color:#A4A9C2}
section{display:flex;flex-wrap:wrap;gap:28px;align-items:center;background:#1A1F33;border:1px solid #2A2E42;border-radius:16px;padding:20px;margin-top:18px}
.info{flex:1 1 240px}
.icons{display:flex;gap:16px;align-items:flex-end}
.icons svg{display:block;border-radius:22.4%}
.phone{width:200px;height:420px;border-radius:30px;overflow:hidden;border:4px solid #2A2E42;display:flex;align-items:center;justify-content:center;cursor:pointer}
.phone svg{width:100%;overflow:visible}
button{background:#ed5858;color:#F4F6FB;border:0;border-radius:8px;padding:8px 14px;font:inherit;cursor:pointer;margin-top:10px}

.play g,.play .b-ring{transform-box:view-box;transform-origin:512px 512px}
.play .a-block{animation:a-block .5s cubic-bezier(.2,.9,.3,1.3) both}
.play .a-script{animation:a-script .45s .35s cubic-bezier(.5,0,.8,.4) both}
.play svg.A,.play svg.F{animation:shake .3s .8s linear}
@keyframes a-block{from{opacity:0;transform:translateY(-260px)}}
@keyframes a-script{from{opacity:0;transform:translate(520px,380px) rotate(35deg)}}
@keyframes shake{20%{transform:translate(-5px,-3px)}40%{transform:translate(5px,3px)}60%{transform:translate(-3px,1px)}80%{transform:translate(2px,-1px)}}

.play .b-block{animation:b-block .4s cubic-bezier(.5,0,.9,.5) both}
.play .b-script{animation:b-script .4s cubic-bezier(.5,0,.9,.5) both}
.play .b-ring{animation:b-ring .6s .4s ease-out both}
@keyframes b-block{from{transform:translate(-700px,-700px)}}
@keyframes b-script{from{transform:translate(700px,700px)}}
@keyframes b-ring{0%{opacity:0;transform:scale(.4)}20%{opacity:1}100%{opacity:0;transform:scale(2.4)}}

.play .c-top{animation:c-top .5s cubic-bezier(.6,0,.9,.4) both}
.play .c-bottom{animation:c-bottom .5s cubic-bezier(.6,0,.9,.4) both}
.play .c-seam{animation:c-seam .5s .48s ease-out both;stroke-dasharray:4300}
@keyframes c-top{from{transform:translate(-1100px,-1100px)}}
@keyframes c-bottom{from{transform:translate(1100px,1100px)}}
@keyframes c-seam{from{stroke-dashoffset:4300}}
.play svg.C{animation:shake .3s .5s linear}

.play .d-patch{animation:d-patch .4s cubic-bezier(.4,0,.7,1.4) both}
.play .d-sew{animation:d-sew 1.1s .4s ease-in-out both}
@keyframes d-patch{from{opacity:0;transform:scale(1.9) rotate(-9deg)}}
@keyframes d-sew{from{stroke-dashoffset:100}}

.play .e-left{animation:e-left .55s cubic-bezier(.4,0,.6,1.5) both}
.play .e-right{animation:e-right .55s cubic-bezier(.4,0,.6,1.5) both}
.play .e-left,.play .e-right{transform-origin:512px 790px}
.play .e-spark{transform-origin:512px 260px;animation:e-spark .45s .45s ease-out both}
@keyframes e-left{from{opacity:0;transform:rotate(-75deg)}}
@keyframes e-right{from{opacity:0;transform:rotate(75deg)}}
@keyframes e-spark{from{opacity:0;transform:scale(.2)}}
@media (prefers-reduced-motion:reduce){.play *,.play svg{animation:none!important}}
"""

JS = """
function replay(phone){phone.classList.remove('play');void phone.offsetWidth;phone.classList.add('play')}
document.querySelectorAll('section').forEach(function(s){
  var phone=s.querySelector('.phone');
  phone.onclick=s.querySelector('button').onclick=function(){replay(phone)};
  replay(phone);
});
"""


def page():
    rows = []
    for key, name, why, motion, (icon, splash) in OPTIONS:
        field = RED if key == 'B' else NAVY
        sizes = ''.join(
            f'<svg viewBox="0 0 1024 1024" width="{n}" height="{n}">{icon}</svg>'
            for n in (180, 60, 40))
        rows.append(
            f'<section><div class="info"><h2>{key}. {name}</h2><p>{why}</p>'
            f'<p><b>Splash:</b> {motion}</p><button>Replay</button></div>'
            f'<div class="icons">{sizes}</div>'
            f'<div class="phone" style="background:{field}">'
            f'<svg class="{key}" viewBox="0 0 1024 1024">{splash}</svg></div></section>')
    return ('<!doctype html><meta charset="utf-8"><title>Campus Clash iOS icon options</title>'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<style>{CSS}</style><h1>iOS app icon and splash: options</h1>'
            '<p>Icons at 180, 60 and 40 px. Tap a phone to replay its animation.</p>'
            + ''.join(rows) + f'<script>{JS}</script>\n')


# The app's images, rasterised by headless Chrome -------------------------
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
ASSETS = os.path.join(HERE, '../../ios-app/ios/App/App/Assets.xcassets')


def png(body, size, path):
    # Chrome can exit non-zero after writing the shot, so check for the file.
    if os.path.exists(path):
        os.remove(path)
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, 'a.svg')
        with open(src, 'w') as fh:
            fh.write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" '
                     f'width="{size}" height="{size}">{body}</svg>')
        done = subprocess.run([CHROME, '--headless', '--disable-gpu', '--hide-scrollbars',
                        '--default-background-color=00000000',
                        f'--window-size={size},{size}', f'--screenshot={path}',
                        'file://' + src], capture_output=True)
    if not os.path.exists(path):
        sys.exit(done.stderr.decode())


def export():
    block, script = chosen_letters()
    # The same mark for the app's sign-in page, cropped to the letters.
    with open(os.path.join(HERE, '../../images/app-mark.svg'), 'w') as fh:
        fh.write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="180 110 660 760">'
                 f'{block}{script}</svg>\n')
    png(rect(NAVY) + block + script, 1024,
        os.path.join(ASSETS, 'AppIcon.appiconset/AppIcon-512@2x.png'))
    for name, body in (('SplashBlock', block), ('SplashScript', script)):
        folder = os.path.join(ASSETS, name + '.imageset')
        os.makedirs(folder, exist_ok=True)
        png(body, 1536, os.path.join(folder, name + '.png'))
        with open(os.path.join(folder, 'Contents.json'), 'w') as fh:
            json.dump({'images': [{'idiom': 'universal', 'filename': name + '.png'}],
                       'info': {'author': 'xcode', 'version': 1}}, fh, indent=2)


if __name__ == '__main__':
    if '--export' in sys.argv:
        export()
    with open(os.path.join(HERE, 'ios-options.html'), 'w') as fh:
        fh.write(page())
