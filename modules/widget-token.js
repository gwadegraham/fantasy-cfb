// The credential inside the phone widget's script.
//
// A widget has no login session, so it carries a signed token naming one
// account. It opens exactly one thing: GET /widget/data (read-only).
//
// Signed with a key DERIVED from AUTH_SECRET rather than AUTH_SECRET itself.
// The draft socket and the invite link verify the same token format with the
// raw secret, so a widget token signed with it would be a valid signature
// there too. With its own key, neither kind can stand in for the other.
//
// Nothing is stored, so one link cannot be revoked on its own: it ends when it
// expires, or when AUTH_SECRET is rotated (which signs everyone out).

const crypto = require('crypto');
const draftToken = require('./draft-token');

// A little over a year: one paste lasts a full football + basketball cycle.
const TTL_MS = 400 * 24 * 60 * 60 * 1000;

const keyFrom = (secret) => crypto.createHmac('sha256', secret).update('phone-widget').digest('hex');

function sign(accountId, secret, ttlMs = TTL_MS) {
    if (!accountId || !secret) return null;
    return draftToken.sign({ widget: String(accountId) }, keyFrom(secret), ttlMs);
}

// The account id, or null for anything invalid, tampered with or expired.
function verify(token, secret) {
    if (!secret) return null;
    const body = draftToken.verify(token, keyFrom(secret));
    return body && body.widget ? String(body.widget) : null;
}

module.exports = { sign, verify, TTL_MS };
