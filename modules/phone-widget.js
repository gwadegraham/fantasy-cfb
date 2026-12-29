// The iPhone home-screen widget, by way of the free Scriptable app.
//
//   GET /widget       signed in: your copy of scriptable/campus-clash.js, with
//                     a Copy button and the steps
//   GET /widget/data  the widget itself: what needs you now, and rank per league
//
// The key goes in the Authorization header, never the URL, because the host's
// router logs every URL.

const fs = require('fs');
const path = require('path');
const widgetToken = require('./widget-token');
const franchiseRepo = require('./franchise-repo');
const { widgetData } = require('./widget-data');

const SCRIPT = path.join(__dirname, '..', 'scriptable', 'campus-clash.js');
// The app's font as letter outlines: iOS gives widgets only its own fonts, so
// the script draws the letters itself.
const FONT = path.join(__dirname, '..', 'scriptable', 'poppins.json');

const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function scriptFor(site, key) {
    return fs.readFileSync(SCRIPT, 'utf8')
        .replace('__SITE__', () => String(site || '').replace(/\/$/, ''))
        .replace('__KEY__', () => key)
        .replace('__FONT__', () => fs.readFileSync(FONT, 'utf8').trim());
}

function page(script) {
    return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
        + '<meta name="viewport" content="width=device-width, initial-scale=1">'
        + '<meta name="robots" content="noindex"><title>Campus Clash widget</title><style>'
        + 'body{margin:0;background:#101322;color:#f4f6fb;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}'
        + 'main{max-width:480px;margin:0 auto;padding:28px 20px 40px}h1{font-size:1.5rem;margin:0 0 16px}'
        + 'ol{padding-left:1.3em;margin:0 0 20px}li{margin:0 0 12px}a{color:#ff8080}'
        + 'button{width:100%;min-height:52px;border:0;border-radius:10px;background:#c93f3f;color:#fff;font-family:inherit;font-size:1.05rem;font-weight:600}'
        + 'textarea{box-sizing:border-box;width:100%;height:120px;margin-top:16px;padding:10px;border:1px solid #2a2e42;border-radius:10px;'
        + 'background:#1a1f33;color:#a4a9c2;font:16px ui-monospace,Menlo,monospace}p{color:#a4a9c2;font-size:.9rem}'
        + '</style></head><body><main><h1>Campus Clash on your home screen</h1><ol>'
        + '<li>Install <a href="https://apps.apple.com/app/scriptable/id1405459188">Scriptable</a> (free).</li>'
        + '<li>Tap <b>Copy script</b> below.</li>'
        + '<li>In Scriptable tap <b>+</b>, paste, tap the title to name it <b>Campus Clash</b>, then tap <b>Done</b>.</li>'
        + '<li>Hold your home screen, tap <b>Edit</b>, <b>Add Widget</b>, then <b>Scriptable</b>. Pick small or medium.</li>'
        + '<li>Hold the new widget, tap <b>Edit Widget</b>, and choose <b>Campus Clash</b> as the script.</li>'
        + '<li>Already have the widget? Open your old script in Scriptable, delete everything in it, and paste the new one.</li>'
        + '</ol><button id="copy" type="button">Copy script</button>'
        + '<textarea id="script" readonly aria-label="Widget script">' + esc(script) + '</textarea>'
        + '<p>This script has your private key in it. Anyone who has it can see your teams’ games, your rank and points, '
        + 'and whether you’ve picked a Captain, but can’t change anything.</p></main><script>'
        + 'document.getElementById("copy").onclick=async function(){var t=document.getElementById("script"),ok=true;'
        + 'try{await navigator.clipboard.writeText(t.value)}catch(e){t.focus();t.select();ok=document.execCommand("copy")}'
        + 'this.textContent=ok?"Copied":"Select the text below and copy it"};'
        + '</script></body></html>';
}

function sessionAccountId(req) {
    const user = req.oidc && req.oidc.user;
    const meta = user && user.user_metadata && user.user_metadata.metadata;
    return (meta && meta.userId) || null;
}

function mount(app, { requiresAuth, secret = () => process.env.AUTH_SECRET, site = () => process.env.URL }) {
    app.get('/widget', requiresAuth(), (req, res) => {
        const key = widgetToken.sign(sessionAccountId(req), secret());
        if (!key) return res.status(404).send('No team is linked to this login.');
        res.set('Cache-Control', 'no-store').type('html').send(page(scriptFor(site(), key)));
    });

    app.get('/widget/data', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const sent = /^Bearer (\S+)$/.exec(req.get('Authorization') || '');
        const accountId = sent && widgetToken.verify(sent[1], secret());
        if (!accountId) return res.status(401).json({ message: 'Unauthorized' });
        // Express 4 does not catch a rejected handler, and that exits the dyno.
        try {
            if (await franchiseRepo.isDeleted(accountId)) return res.status(401).json({ message: 'Unauthorized' });
            res.json(await widgetData(accountId));
        } catch (err) {
            console.error('widget:', err.message);
            res.status(500).json({ message: 'Could not load the widget' });
        }
    });
}

module.exports = { mount, scriptFor, page };
