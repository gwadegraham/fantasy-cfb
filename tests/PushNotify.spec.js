// Notification text and the rollout gate (modules/push-notify.js).
//
// Two things are worth locking down here. The wording, because a notification is
// the only surface in this app with no room to explain itself — it is one line
// on a lock screen. And who receives one, because that is the part that can wake
// up the wrong phone.
//
// The rollout is over: a manager's own subscription is the opt-in, so unset
// means EVERY subscribed manager. PUSH_RECIPIENT_IDS survives only as a
// narrowing override for an emergency — the inverse of what it meant during the
// initial deploy, when empty meant nobody.

const push = require('../modules/push-notify');
const { resolveConfig } = require('../modules/scoring-defaults');

const GAME = {
    id: 401628319,
    homeTeam: 'Georgia', awayTeam: 'Alabama',
    homeId: 61, awayId: 333
};

const withAllowlist = async (value, fn) => {
    const before = process.env.PUSH_RECIPIENT_IDS;
    process.env.PUSH_RECIPIENT_IDS = value;
    try { return await fn(); }
    finally {
        if (before === undefined) delete process.env.PUSH_RECIPIENT_IDS;
        else process.env.PUSH_RECIPIENT_IDS = before;
    }
};

describe('buildPayload — live events', () => {
    it('names the team that scored and shows the scoreline away-at-home', () => {
        const p = push.buildPayload(
            { type: 'score', side: 'home', delta: 7, homePoints: 14, awayPoints: 7, period: 2, clock: '8:31' }, GAME);
        expect(p.title).toBe('🏈 Georgia touchdown');
        expect(p.body).toBe('Alabama 7 – Georgia 14 · Q2 · 8:31');
        expect(p.url).toBe('/game/401628319');
    });

    it('names the team that took the lead', () => {
        const p = push.buildPayload(
            { type: 'leadChange', side: 'away', homePoints: 14, awayPoints: 17, period: 3, clock: '4:12' }, GAME);
        expect(p.title).toBe('⚡ Alabama takes the lead');
    });

    it('says how the score happened when the play text does', () => {
        const p = push.buildPayload({ type: 'score', side: 'home', delta: 6, homePoints: 13, awayPoints: 7, period: 2, clock: '5:35',
            lastPlay: '(05:39) #16 A.Manning pass complete short right to #0 R.Brown caught at BAMA02, for 4 yards to the BAMA00 TOUCHDOWN, clock 05:35' }, GAME);
        expect(p.body).toBe('Alabama 7 – Georgia 13 · Q2 · 5:35\nA. Manning 4-yd TD pass to R. Brown');
    });

    describe('crunch time', () => {
        const close = { type: 'closeGame', homePoints: 24, awayPoints: 21, period: 4, clock: '1:42', possession: 'away', homeWinProb: 0.712 };
        const onTv = Object.assign({ outlet: 'ESPN' }, GAME);

        it('names your team, who has the ball, your odds and the channel', () => {
            const p = push.buildPayload(close, onTv, [61]);
            expect(p.title).toBe('⏰ Crunch time: Georgia');
            expect(p.body).toBe('Alabama 21 – Georgia 24 · Q4 · 1:42\nAlabama ball · Georgia 71% to win · On ESPN');
        });

        it('gives the odds from your side when you have the away team', () => {
            expect(push.buildPayload(close, onTv, [333]).body).toContain('Alabama 29% to win');
        });

        it('says so when you have both teams, with the favorite\'s odds', () => {
            const p = push.buildPayload(Object.assign({}, close, { homeWinProb: 0.3 }), onTv, [61, 333]);
            expect(p.title).toBe('⏰ Crunch time: both your teams');
            expect(p.body).toContain('Alabama 70% to win');
        });

        it('never calls a live game 100%', () => {
            expect(push.buildPayload(Object.assign({}, close, { homeWinProb: 0.999 }), GAME, [61]).body).toContain('Georgia 99% to win');
        });
    });

    it('stops trying a phone that is offline once the moment has passed', () => {
        ['score', 'leadChange', 'closeGame'].forEach(type =>
            expect(push.buildPayload({ type, side: 'home', delta: 7, homePoints: 7, awayPoints: 0 }, GAME).ttl).toBe(900));
    });

    it('labels crunch time without naming a side', () => {
        const p = push.buildPayload(
            { type: 'closeGame', homePoints: 24, awayPoints: 21, period: 4, clock: '1:42' }, GAME);
        expect(p.title).toBe('⏰ Crunch time');
        expect(p.body).toContain('Q4 · 1:42');
    });

    // Same tag = the device replaces the banner instead of stacking one per
    // touchdown. Without it a busy game leaves six notifications on a lock screen.
    it('tags every live event with its game so banners collapse', () => {
        const score = push.buildPayload({ type: 'score', side: 'home', homePoints: 7, awayPoints: 0 }, GAME);
        const close = push.buildPayload({ type: 'closeGame', homePoints: 7, awayPoints: 0 }, GAME);
        expect(score.tag).toBe('game-401628319');
        expect(close.tag).toBe(score.tag);
    });

    // Emoji are the only visual these notifications can rely on: body text is
    // plain text, and iOS substitutes its own app icon for the `icon` slot.
    it('leads every alert type with an emoji', () => {
        const titles = [
            push.buildPayload({ type: 'score', side: 'home', delta: 7, homePoints: 7, awayPoints: 0 }, GAME).title,
            push.buildPayload({ type: 'leadChange', side: 'home', homePoints: 7, awayPoints: 0 }, GAME).title,
            push.buildPayload({ type: 'closeGame', homePoints: 7, awayPoints: 0 }, GAME).title,
            push.buildFinalPayload(Object.assign({}, GAME, { homePoints: 24, awayPoints: 21 }), 'Georgia', null).title,
            push.buildFinalPayload(Object.assign({}, GAME, { homePoints: 21, awayPoints: 24 }), 'Georgia', null).title,
            push.buildFinalPayload(Object.assign({}, GAME, { homePoints: 21, awayPoints: 21 }), 'Georgia', null).title
        ];
        titles.forEach(t => expect(t).toMatch(/^[^\w\s]/u));
    });

    it('returns nothing for an event type it does not know', () => {
        expect(push.buildPayload({ type: 'kickoff' }, GAME)).toBeNull();
    });
});

describe('payloadsFor — a score that takes the lead', () => {
    const at = { homePoints: 14, awayPoints: 10, period: 3, clock: '4:12' };
    const events = [Object.assign({ type: 'score', side: 'home', delta: 7 }, at), Object.assign({ type: 'leadChange', side: 'home' }, at)];
    const titles = (prefs, teamIds = [61], list = events) => push.payloadsFor(list, GAME, { pushPrefs: prefs }, teamIds).map(p => p.title);

    it('is one alert, not two', () => {
        const out = push.payloadsFor(events, GAME, {}, [61]);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ type: 'leadChange', title: '⚡ Go-ahead TD: Georgia' });
    });

    it('keeps the plain alert for whichever half is not muted', () => {
        expect(titles({ leadChange: false })).toEqual(['🏈 Georgia touchdown']);
        expect(titles({ score: false })).toEqual(['⚡ Georgia takes the lead']);
        expect(titles({ score: false, leadChange: false })).toEqual([]);
    });

    it('reads properly when the kind of score is unknown', () => {
        expect(titles({}, [61], [Object.assign({}, events[0], { delta: 14 }), events[1]])).toEqual(['⚡ Georgia takes the lead']);
    });

    it('stays silent for a manager who only has the other team', () => {
        expect(titles({}, [333])).toEqual([]);
    });
});

describe('scoreLabel — inferring the play from the score delta', () => {
    // CFBD gives a delta, not a play type. 7 is a touchdown with the PAT already
    // counted, 6 one whose PAT has not landed yet, 8 a two-point conversion.
    it('reads 6, 7 and 8 as touchdowns', () => {
        [6, 7, 8].forEach(d => expect(push.scoreLabel(d)).toEqual({ emoji: '🏈', verb: 'touchdown' }));
    });

    // Every +2 used to be announced as a safety; most are conversions.
    it('reads 2 from the play text, and does not guess without it', () => {
        expect(push.scoreLabel(2, '(S. Humphrey Run For Two-point Conversion)').verb).toBe('two-point conversion');
        expect(push.scoreLabel(2, '#7 A.Graham SAFETY, clock 05:15').verb).toBe('safety');
        expect(push.scoreLabel(2, 'End of 1st quarter.').verb).toBe('scored 2 points');
    });

    it('reads 3 as a field goal, 1 as an extra point', () => {
        expect(push.scoreLabel(3).verb).toBe('field goal');
        expect(push.scoreLabel(1).verb).toBe('extra point');
    });

    // Two scores inside one 10-second tick produce a delta no play can explain.
    // Falling back to "scored" keeps the alert honest rather than confidently
    // announcing a play that never happened.
    it('falls back to generic wording for a delta no single play explains', () => {
        expect(push.scoreLabel(14).verb).toBe('scored');
        expect(push.scoreLabel(undefined).verb).toBe('scored');
        expect(push.scoreLabel(0).verb).toBe('scored');
    });

    it('always supplies an emoji, whatever the delta', () => {
        [undefined, 0, 1, 2, 3, 6, 7, 8, 14, 99].forEach(d => {
            expect(push.scoreLabel(d).emoji).toBeTruthy();
        });
    });
});

describe('clockLabel', () => {
    it('renders regulation quarters and overtime', () => {
        expect(push.clockLabel(3, '4:12')).toBe('Q3 · 4:12');
        expect(push.clockLabel(5, '1:00')).toBe('OT1 · 1:00');
        expect(push.clockLabel(6, '1:00')).toBe('OT2 · 1:00');
    });

    // CFBD withholds the clock between periods. Inventing "0:00" there would put
    // a wrong time on a lock screen, which is worse than putting none.
    it('drops the zero CFBD pads the minutes with', () => {
        expect(push.clockLabel(4, '02:00')).toBe('Q4 · 2:00');
        expect(push.clockLabel(4, '00:41')).toBe('Q4 · 0:41');
    });

    it('omits the clock rather than inventing one', () => {
        expect(push.clockLabel(3, null)).toBe('Q3');
        expect(push.clockLabel(null, '4:12')).toBe('');
    });
});

describe('buildFinalPayload', () => {
    // Both leagues score on WINS (modules/scoring-defaults.js), so this is the
    // only alert of the four that reports a real change to a manager's total.
    it('reports a win with the points it banked and why', () => {
        const p = push.buildFinalPayload(
            Object.assign({}, GAME, { homePoints: 24, awayPoints: 21 }),
            'Georgia',
            { matched: [{ label: 'Win' }, { label: 'Ranked Top 25' }], total: 4 });
        expect(p.title).toBe('✅ Georgia won');
        expect(p.body).toContain('+4 pts');
        expect(p.body).toContain('Win + Ranked Top 25');
    });

    it('says so plainly when a loss banked nothing', () => {
        const p = push.buildFinalPayload(
            Object.assign({}, GAME, { homePoints: 21, awayPoints: 24 }),
            'Georgia',
            { matched: [], total: 0 });
        expect(p.title).toBe('❌ Georgia lost');
        expect(p.body).toContain('No points');
    });

    it('reads the result from the rostered team, not from the home side', () => {
        const final = Object.assign({}, GAME, { homePoints: 21, awayPoints: 24 });
        expect(push.buildFinalPayload(final, 'Alabama', { matched: [], total: 3 }).title).toBe('✅ Alabama won');
        expect(push.buildFinalPayload(final, 'Georgia', { matched: [], total: 0 }).title).toBe('❌ Georgia lost');
    });

    // A breakdown we could not compute must not become a confident "+0" claim
    // about a game that was actually won.
    it('falls back to the scoreline when the breakdown is missing', () => {
        const p = push.buildFinalPayload(Object.assign({}, GAME, { homePoints: 24, awayPoints: 21 }), 'Georgia', null);
        expect(p.body).toContain('Alabama 21 – Georgia 24');
    });

    it('does not declare a winner in a tie', () => {
        const p = push.buildFinalPayload(Object.assign({}, GAME, { homePoints: 21, awayPoints: 21 }), 'Georgia', { matched: [], total: 0 });
        expect(p.title).not.toMatch(/won|lost/);
    });

    it('tags each side apart, so rostering both teams leaves both finals', () => {
        const final = Object.assign({}, GAME, { homePoints: 24, awayPoints: 21 });
        const tags = ['Georgia', 'Alabama'].map(t => push.buildFinalPayload(final, t, null).tag);
        expect(tags).toEqual(['final-401628319-61', 'final-401628319-333']);
    });

    it('tags finals apart from live events so a result is not swallowed', () => {
        const final = push.buildFinalPayload(Object.assign({}, GAME, { homePoints: 24, awayPoints: 21 }), 'Georgia', null);
        const live = push.buildPayload({ type: 'score', side: 'home', homePoints: 24, awayPoints: 21 }, GAME);
        expect(final.tag).not.toBe(live.tag);
    });
});

describe('explainForTeam — the argument that shipped broken', () => {
    // Florida 52, Campbell 3: a non-conference regular-season win, worth the
    // base win point in the Graham model.
    const BLOWOUT = {
        id: 401628400, seasonType: 'regular', week: 3,
        homeId: 57, homeTeam: 'Florida', homeConference: 'SEC', homePoints: 52,
        awayId: 2000, awayTeam: 'Campbell', awayConference: 'Big South', awayPoints: 3
    };
    const cfg = resolveConfig('graham-league', null);

    // THE REGRESSION. explainGame's `team` parameter is a TEAM ID; its context
    // builder compares `game.homeId == team`. Passing a team OBJECT matched
    // neither side, so `won` was false, every rule scored 0, and this 52-3 win
    // went out to a real phone as "No points". Nothing errored, nothing logged,
    // and the standings disagreed silently — they are scored by another path.
    it('scores a win for a team passed by id', () => {
        const explain = push.explainForTeam(cfg, 57, BLOWOUT, [], null);
        expect(explain.total).toBeGreaterThan(0);
        expect(explain.matched.map(m => m.key)).toContain('baseWin');
    });

    it('builds a final notification that reports the points, not "No points"', () => {
        const explain = push.explainForTeam(cfg, 57, BLOWOUT, [], null);
        const payload = push.buildFinalPayload(BLOWOUT, 'Florida', explain);
        expect(payload.title).toBe('✅ Florida won');
        expect(payload.body).toContain('+1 pts');
        expect(payload.body).not.toContain('No points');
    });

    it('scores zero for the team that actually lost', () => {
        expect(push.explainForTeam(cfg, 2000, BLOWOUT, [], null).total).toBe(0);
    });

    it('returns null rather than throwing when the breakdown cannot be computed', () => {
        expect(push.explainForTeam(cfg, 57, null, [], null)).toBeNull();
    });
});

describe('who may receive an alert', () => {
    // The opt-in is the manager's own subscription, so an unset env var must mean
    // "everyone who turned them on" — not "nobody", which is what it meant while
    // the feature was being watched through its first live Saturday.
    it('is open to everyone when the narrowing list is unset or empty', async () => {
        await withAllowlist('', () => {
            expect(push.isRestricted()).toBe(false);
            expect(push.isAllowedRecipient('64b1f00000000000000000aa')).toBe(true);
        });
        await withAllowlist('   ', () => {
            expect(push.isRestricted()).toBe(false);
            expect(push.isAllowedRecipient('64b1f00000000000000000bb')).toBe(true);
        });
    });

    it('narrows to exactly the ids listed when one is set', async () => {
        await withAllowlist('64b1f00000000000000000aa', () => {
            expect(push.isRestricted()).toBe(true);
            expect(push.isAllowedRecipient('64b1f00000000000000000aa')).toBe(true);
            expect(push.isAllowedRecipient('64b1f00000000000000000bb')).toBe(false);
        });
    });

    it('tolerates whitespace and trailing commas in the env var', async () => {
        await withAllowlist(' 64b1f00000000000000000aa , 64b1f00000000000000000bb , ', () => {
            expect(push.allowlist().size).toBe(2);
            expect(push.isAllowedRecipient('64b1f00000000000000000bb')).toBe(true);
            expect(push.isAllowedRecipient('64b1f00000000000000000cc')).toBe(false);
        });
    });

    it('compares ids as strings, so an ObjectId from Mongo matches', async () => {
        await withAllowlist('64b1f00000000000000000aa', () => {
            expect(push.isAllowedRecipient({ toString: () => '64b1f00000000000000000aa' })).toBe(true);
        });
    });

    // `_id: { $in: ['none'] }` throws a CastError, and the wrappers swallow it —
    // so an unusable value would mean total silence with one log line a tick.
    // Screened out here instead, and a var whose entries are ALL unusable stays
    // restricted (to nobody) rather than falling through to "everyone".
    it('ignores an entry that is not a User id', async () => {
        await withAllowlist('64b1f00000000000000000aa, not-an-id', () => {
            expect(push.allowlist().size).toBe(1);
            expect(push.isAllowedRecipient('64b1f00000000000000000aa')).toBe(true);
        });
    });

    it('treats a list of nothing but junk as the kill switch, not as open', async () => {
        await withAllowlist('none', () => {
            expect(push.isRestricted()).toBe(true);
            expect(push.allowlist().size).toBe(0);
            expect(push.isAllowedRecipient('64b1f00000000000000000aa')).toBe(false);
        });
    });

    // VAPID keys are now the only thing that makes these free: with push
    // configured, an open list means real recipient lookups on every tick that
    // produced an event.
    it('makes notifyEvents and notifyFinals no-ops when VAPID is not configured', async () => {
        const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
        delete process.env.VAPID_PUBLIC_KEY;
        delete process.env.VAPID_PRIVATE_KEY;
        try {
            expect(push.isConfigured()).toBe(false);
            expect(await push.notifyEvents({ 401628319: [{ type: 'score', side: 'home' }] })).toEqual({ sent: 0 });
            expect(await push.notifyFinals([401628319])).toEqual({ sent: 0 });
        } finally {
            if (pub === undefined) delete process.env.VAPID_PUBLIC_KEY; else process.env.VAPID_PUBLIC_KEY = pub;
            if (priv === undefined) delete process.env.VAPID_PRIVATE_KEY; else process.env.VAPID_PRIVATE_KEY = priv;
        }
    });
});

describe('wantsType', () => {
    it('treats unset preferences as everything on', () => {
        expect(push.wantsType({}, 'score')).toBe(true);
        expect(push.wantsType({ pushPrefs: null }, 'final')).toBe(true);
    });

    it('honours an explicit mute', () => {
        expect(push.wantsType({ pushPrefs: { score: false } }, 'score')).toBe(false);
        expect(push.wantsType({ pushPrefs: { score: false } }, 'final')).toBe(true);
    });
});
