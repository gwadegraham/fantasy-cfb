// Deleting your own account: DELETE /users/me/account and the /privacy page.

const path = require('path');
const ejs = require('ejs');
const express = require('express');
const request = require('supertest');
const { useMongo } = require('./helpers/mongo');
const Account = require('../models/account');
const Franchise = require('../models/franchise');
const User = require('../models/user');
const Draft = require('../models/draft');
const League = require('../models/league');
const BettingGroup = require('../models/bettingGroup');
const PushLog = require('../models/pushLog');
const AuditLog = require('../models/auditLog');
const auth0 = require('../modules/auth0-management');
const repo = require('../modules/franchise-repo');
const { decideIdentity } = require('../modules/identity-guard');
const { decideInvite } = require('../modules/invite-bind');
const usersRouter = require('../routes/users');

useMongo();

const LEAGUE = 'graham-league';
const PHOTO = 'https://res.cloudinary.com/test/image/upload/me.jpg';

let login = null;
const app = express();
app.use(express.json());
app.use((req, res, next) => {
    req.oidc = { isAuthenticated: () => !!login, user: login };
    next();
});
app.use('/users', usersRouter);

const loginFor = (id) => ({ sub: 'auth0|current', user_metadata: { metadata: { userId: String(id) } } });
const remove = (body = { confirm: 'DELETE' }) => request(app).delete('/users/me/account').send(body);

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(auth0, 'findUserIds').mockResolvedValue(['google-oauth2|2', 'auth0|current']);
    jest.spyOn(auth0, 'deleteUser').mockResolvedValue();
});
afterEach(() => { jest.restoreAllMocks(); login = null; });

async function seed() {
    const person = { firstName: 'Pat', lastName: 'Tester', email: 'pat@example.test', color: '#ED5858' };
    const account = await Account.create({
        ...person, authSub: 'auth0|stored', avatarUrl: PHOTO,
        pushSubscriptions: [{ endpoint: 'https://push.example.test/1', keys: { p256dh: 'a', auth: 'b' } }]
    });
    const id = account._id;
    await User.create({ _id: id, ...person, league: LEAGUE });
    await Franchise.create({
        accountId: id, league: LEAGUE, avatarUrl: null,
        seasons: [
            { season: 2025, franchiseName: 'Pat Pack', cumulativeScore: 12, weeklyScore: [{ week: 1, score: 12 }] },
            { season: 2027, franchiseName: 'Next Year' }
        ]
    });
    await Draft.create({ league: LEAGUE, season: 2027, status: 'scheduled', draftOrder: [id] });
    await League.create({ code: LEAGUE, name: 'League', commissioners: [id] });
    await BettingGroup.create({ season: 2026, members: [id] });
    await PushLog.create({ kind: 'setting', accountId: id, expireAt: new Date(Date.now() + 1e7) });
    await AuditLog.create({ action: 'user.invite', actorName: 'Pat Tester', actorEmail: 'pat@example.test',
        summary: 'Created an invite link for Pat Tester' });
    login = loginFor(id);
    return id;
}

test('removes the person and keeps the league results', async () => {
    const id = await seed();

    const res = await remove();
    expect(res.body).toEqual({ deleted: true });

    // Every login, the session's own last.
    expect(auth0.deleteUser.mock.calls.map(c => c[0])).toEqual(['google-oauth2|2', 'auth0|stored', 'auth0|current']);

    const account = await Account.findById(id).lean();
    expect(account).toMatchObject({ firstName: 'Former', lastName: 'Manager', color: '#8A90A8' });
    expect(account.deletedAt).toBeInstanceOf(Date);
    for (const key of ['email', 'authSub', 'avatarUrl', 'pushSubscriptions']) expect(account[key]).toBeUndefined();

    const franchise = await Franchise.findOne({ accountId: id }).lean();
    expect(franchise.avatarUrl).toBeUndefined();
    expect(franchise.seasons.map(s => s.season)).toEqual([2025]);
    expect(franchise.seasons[0].franchiseName).toBeUndefined();
    expect(franchise.seasons[0].weeklyScore[0].score).toBe(12);

    expect((await User.findById(id).lean()).email).toBeUndefined();
    expect((await Draft.findOne().lean()).draftOrder).toEqual([]);
    expect((await League.findOne().lean()).commissioners).toEqual([]);
    expect((await BettingGroup.findOne().lean()).members).toEqual([]);
    expect(await PushLog.countDocuments()).toBe(0);

    const invite = await AuditLog.findOne({ action: 'user.invite' }).lean();
    expect(invite).toMatchObject({ actorName: 'Former manager', actorEmail: null,
        summary: 'Created an invite link for Former manager' });
    const trail = await AuditLog.findOne({ action: 'account.delete' }).lean();
    expect(trail.meta.photos).toEqual([PHOTO]);

    expect(await repo.isDeleted(id)).toBe(true);
    await expect(repo.addFranchise(id, 'claunts-league', {})).rejects.toMatchObject({ status: 404 });
    expect((await remove()).status).toBe(404);
});

test('a draft in progress keeps its order and season', async () => {
    const id = await seed();
    await Draft.updateOne({}, { $set: { status: 'active' } });

    await remove();

    expect((await Draft.findOne().lean()).draftOrder.map(String)).toEqual([String(id)]);
    const franchise = await Franchise.findOne({ accountId: id }).lean();
    expect(franchise.seasons.map(s => s.season)).toEqual([2025, 2027]);
});

test('changes nothing when Auth0 refuses', async () => {
    const id = await seed();
    auth0.deleteUser.mockRejectedValue(new Error('Auth0 user DELETE failed: 403'));

    expect((await remove()).status).toBe(500);
    expect((await Account.findById(id).lean()).email).toBe('pat@example.test');
    expect((await Franchise.findOne({ accountId: id }).lean()).seasons).toHaveLength(2);
});

test('needs a session and the typed word', async () => {
    await seed();
    expect((await remove({})).status).toBe(400);
    login = null;
    expect((await remove()).status).toBe(401);
    expect(auth0.deleteUser).not.toHaveBeenCalled();
});

test('an old session or invite link cannot use a deleted account', () => {
    const record = { league: LEAGUE, deletedAt: new Date() };
    expect(decideIdentity({ userId: 'x', tokenEmail: 'a@b.test', record }))
        .toEqual({ ok: false, reason: 'deleted' });
    expect(decideInvite({ invite: { league: LEAGUE }, sub: 's', record }))
        .toEqual({ action: 'refuse', reason: 'no-record' });
});

test('the privacy page names the contact address only when one is set', async () => {
    const view = path.join(__dirname, '..', 'views', 'privacy.ejs');
    expect(await ejs.renderFile(view, { contactEmail: 'help@example.test' })).toContain('mailto:help@example.test');
    expect(await ejs.renderFile(view, { contactEmail: '' })).toContain('contact your league commissioner');
});

describe('Auth0 Management calls', () => {
    const real = { fetch: global.fetch, env: { ...process.env } };
    const reply = (status, body = {}) => ({ ok: status < 300, status, json: async () => body });
    beforeEach(() => {
        auth0.findUserIds.mockRestore();
        auth0.deleteUser.mockRestore();
        auth0._reset();
        Object.assign(process.env, { ISSUER_BASE_URL: 'https://tenant.example.test', AUTH0_M2M_CLIENT_ID: 'i', AUTH0_M2M_CLIENT_SECRET: 's' });
    });
    afterEach(() => { global.fetch = real.fetch; process.env = { ...real.env }; auth0._reset(); });

    test('searches by account id and treats a missing login as deleted', async () => {
        global.fetch = jest.fn()
            .mockResolvedValueOnce(reply(200, { access_token: 't' }))
            .mockResolvedValueOnce(reply(200, [{ user_id: 'auth0|1' }]))
            .mockResolvedValueOnce(reply(404))
            .mockResolvedValueOnce(reply(403));
        expect(await auth0.findUserIds('0123456789abcdef01234567')).toEqual(['auth0|1']);
        await auth0.deleteUser('auth0|1');
        await expect(auth0.deleteUser('auth0|2')).rejects.toThrow('403');
        expect(global.fetch.mock.calls[1][0]).toContain('user_metadata.userId%3A%220123456789abcdef01234567%22');
    });

    test('reports a failed search and forgets a refused token', async () => {
        global.fetch = jest.fn()
            .mockResolvedValueOnce(reply(200, { access_token: 't' }))
            .mockResolvedValueOnce(reply(403))
            .mockResolvedValueOnce(reply(200, { access_token: 't2' }))
            .mockResolvedValueOnce(reply(500));
        await expect(auth0.findUserIds('0123456789abcdef01234567')).rejects.toThrow('403');
        await expect(auth0.findUserIds('0123456789abcdef01234567')).rejects.toThrow('500');
        expect(global.fetch).toHaveBeenCalledTimes(4);
    });

    test('needs configuration and a login to delete', async () => {
        await expect(auth0.deleteUser('')).rejects.toThrow('needs a sub');
        delete process.env.AUTH0_M2M_CLIENT_ID;
        await expect(auth0.findUserIds('0123456789abcdef01234567')).rejects.toThrow('not configured');
        await expect(auth0.deleteUser('auth0|1')).rejects.toThrow('not configured');
    });

    test('refuses a malformed id', async () => {
        await expect(auth0.findUserIds('" OR *')).rejects.toThrow('account id');
    });
});
