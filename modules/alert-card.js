// The score card the iOS app draws on a game alert: both logos, the score, and
// one line under it. This builds the DATA; the drawing is in
// ios-app/ios/App/NotificationService/ScoreCard.swift. Browsers never get it.
// DB-free.

// The logo sits on a white disc, so it is the light-background version. 256px
// is plenty for a 76pt disc and a third of the 500px file.
function logoFor(logos) {
    const list = (logos || []).filter(u => typeof u === 'string');
    const url = list.find(u => /\/256\//.test(u) && !/dark/.test(u)) || list[0];
    return url ? url.replace(/^http:/, 'https:') : null;
}

// What an alert needs to know about one team, from a Team or HoopsTeam doc.
// A team we hold no doc for still gets its name.
function teamInfo(doc, name) {
    return {
        name,
        abbr: (doc && doc.abbreviation) || name,
        color: doc && /^#[0-9a-f]{6}$/i.test(doc.color || '') ? doc.color : null,
        logo: logoFor(doc && doc.logos)
    };
}

// `mine`: the side the alert is about, whose logo is the small Lock Screen
// picture. `tone` colors the note: good, bad, gold, or none.
function buildCard(game, { homePoints, awayPoints, status, note, tone, captain, mine } = {}) {
    if (!game.home || !game.away) return undefined;
    const side = (info, points) => Object.assign({}, info, typeof points === 'number' ? { points } : {});
    return {
        home: side(game.home, homePoints),
        away: side(game.away, awayPoints),
        status: status || '',
        note: note || '',
        tone: tone || '',
        captain: !!captain,
        mine: mine === 'away' ? 'away' : 'home'
    };
}

module.exports = { logoFor, teamInfo, buildCard };
