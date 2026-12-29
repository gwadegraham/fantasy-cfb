// The score card data sent to the iOS app (modules/alert-card.js), and that it
// reaches the app and nobody else.
const { logoFor, teamInfo, buildCard } = require('../modules/alert-card');
const apns = require('../modules/apns');
const push = require('../modules/push-notify');

const LOGOS = ['http://cdn.example/500/61.png', 'http://cdn.example/dark/256/61.png', 'http://cdn.example/256/61.png'];
const game = () => ({
    id: 1, homeId: 333, awayId: 61, homeTeam: 'Alabama', awayTeam: 'Georgia', outlet: 'ABC',
    home: teamInfo({ abbreviation: 'ALA', color: '#9e1b32', logos: LOGOS }, 'Alabama'),
    away: teamInfo({ abbreviation: 'UGA', color: '#ba0c2f', logos: LOGOS }, 'Georgia')
});

test('logoFor picks the light 256px logo over https, else the first', () => {
    expect(logoFor(LOGOS)).toBe('https://cdn.example/256/61.png');
    expect(logoFor(['https://cdn.example/a.png'])).toBe('https://cdn.example/a.png');
    expect(logoFor(undefined)).toBeNull();
});

test('a team we hold nothing for keeps its name', () => {
    expect(teamInfo(undefined, 'Georgia')).toEqual({ name: 'Georgia', abbr: 'Georgia', color: null, logo: null });
    expect(teamInfo({ abbreviation: 'LIU', color: '#null' }, 'LIU').color).toBeNull();
});

test('no card without both teams', () => {
    expect(buildCard({ homeTeam: 'Alabama' })).toBeUndefined();
});

describe('the card on each alert', () => {
    const at = { homePoints: 14, awayPoints: 16, period: 3, clock: '10:38' };

    test('a go-ahead score is about the team that scored', () => {
        const [p] = push.payloadsFor([Object.assign({ type: 'score', side: 'away', delta: 6 }, at),
            Object.assign({ type: 'leadChange', side: 'away' }, at)], game(), {}, [61]);
        expect(p.title).toBe('⚡ Go-ahead TD: Georgia');
        expect(p.body).toBe('UGA 16 – ALA 14 · Q3 · 10:38');
        expect(p.card).toMatchObject({ status: 'Q3 · 10:38', note: 'UGA leads', tone: 'gold', mine: 'away',
            home: { abbr: 'ALA', points: 14 }, away: { abbr: 'UGA', points: 16, color: '#ba0c2f' } });
    });

    test('crunch time shows your side and its chances', () => {
        const p = push.buildPayload({ type: 'closeGame', homePoints: 17, awayPoints: 20, period: 4, clock: '02:00',
            possession: 'home', homeWinProb: 0.205 }, game(), [61]);
        expect(p.body).toBe('UGA 20 – ALA 17 · Q4 · 2:00\nALA ball · UGA 80% to win · On ABC');
        expect(p.card).toMatchObject({ mine: 'away', note: 'UGA 80% to win' });
    });

    test('with both teams and no odds it is about the leader', () => {
        const card = push.buildPayload({ type: 'closeGame', homePoints: 17, awayPoints: 20 }, game(), [61, 333]).card;
        expect(card).toMatchObject({ mine: 'away', note: '' });
    });

    test('a final shows the points and the Captain, with the score on its own line', () => {
        const p = push.buildFinalPayload(Object.assign(game(), { homePoints: 17, awayPoints: 20 }), 'Georgia',
            { total: 1, matched: [{ label: 'Win' }] }, 1);
        expect(p.body).toBe('+2 pts — Win · 👑 Captain bonus +1\nUGA 20 – ALA 17');
        expect(p.card).toMatchObject({ status: 'Final', note: '+2 pts', tone: 'good', captain: true, mine: 'away' });
    });

    test('a loss says no points, without a color', () => {
        const p = push.buildFinalPayload(Object.assign(game(), { homePoints: 17, awayPoints: 20 }), 'Alabama', { total: 0, matched: [] });
        expect(p.body).toBe('No points · UGA 20 – ALA 17');
        expect(p.card).toMatchObject({ note: 'No points', tone: '', captain: false, mine: 'home' });
    });
});

test('only an alert with a card asks iOS to run the extension', () => {
    const card = buildCard(game(), { status: 'Final' });
    expect(apns.requestBody({ title: 'T', card })).toMatchObject({ card, aps: { 'mutable-content': 1 } });
    const plain = apns.requestBody({ title: 'T' });
    expect(plain.card).toBeUndefined();
    expect(plain.aps['mutable-content']).toBeUndefined();
});

// Apple refuses anything over 4 KB, which would lose the whole alert.
test('the longest card leaves plenty of room', () => {
    const long = Object.assign(game(), { homeTeam: 'X'.repeat(40) });
    const body = apns.requestBody(push.buildPayload({ type: 'closeGame', homePoints: 100, awayPoints: 100, period: 6, clock: '10:00', homeWinProb: 0.5, possession: 'home' }, long, [61]));
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(2048);
});
