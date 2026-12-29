// A manager deleting their own account (App Store guideline 5.1.1(v)).
//
// Personal details and logins are removed. League results stay, under a
// placeholder name, because other managers' records are built on them.

const franchiseRepo = require('./franchise-repo');
const auth0 = require('./auth0-management');
const activeSeason = require('./active-season');
const User = require('../models/user');
const Draft = require('../models/draft');
const League = require('../models/league');
const BettingGroup = require('../models/bettingGroup');
const PushLog = require('../models/pushLog');
const AuditLog = require('../models/auditLog');

const NAME = 'Former manager';
const PLACEHOLDER = { firstName: 'Former', lastName: 'Manager', color: '#8A90A8' };

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Logins go first. If Auth0 refuses, nothing here has changed and the person is
// told it failed; the other order would leave a login pointing at a scrubbed
// record.
async function removeLogins(accountId, known) {
    const found = await auth0.findUserIds(accountId);
    // The session's own login goes last, so a partial failure can be retried.
    const [current, stored] = known;
    const subs = [...new Set([...found, stored].filter(s => s && s !== current))];
    if (current) subs.push(current);
    for (const s of subs) await auth0.deleteUser(s);
}

// The audit trail is otherwise append-only. Deletion is the exception: it names
// people.
async function scrubAuditLog({ email, fullName }) {
    if (email) {
        await AuditLog.updateMany(
            { actorEmail: new RegExp(`^${escapeRegex(email)}$`, 'i') },
            { $set: { actorName: NAME, actorEmail: null } });
    }
    const named = await AuditLog.find({ summary: new RegExp(escapeRegex(fullName)) }, { summary: 1 }).lean();
    for (const row of named) {
        await AuditLog.updateOne({ _id: row._id }, { $set: { summary: row.summary.split(fullName).join(NAME) } });
    }
}

async function deleteAccount(accountId, { sub } = {}) {
    const account = await franchiseRepo.byAccountId(accountId,
        { fields: ['firstName', 'lastName', 'email', 'authSub', 'avatarUrl', 'deletedAt'] });
    if (!account || account.deletedAt) {
        const err = new Error('no account to delete');
        err.status = 404;
        throw err;
    }
    const id = account._id;

    await removeLogins(id, [sub, account.authSub]);

    // A draft that hasn't started drops them. One in progress keeps them, or the
    // pick order would shift under everyone else.
    const drafts = await Draft.find({ draftOrder: id, status: { $ne: 'complete' } },
        { league: 1, season: 1, status: 1 }).lean();
    const inProgress = new Set(drafts.filter(d => d.status === 'active').map(d => `${d.league}:${d.season}`));
    await Draft.updateMany({ draftOrder: id, status: { $in: ['pending', 'scheduled'] } }, { $pull: { draftOrder: id } });

    await BettingGroup.updateMany({ members: id }, { $pull: { members: id } });
    await League.updateMany({ commissioners: id }, { $pull: { commissioners: id } });
    await activeSeason.prime();
    await PushLog.deleteMany({ accountId: id });
    await scrubAuditLog({ email: account.email, fullName: `${account.firstName} ${account.lastName}` });

    // The pre-#313 `users` copy is frozen, but it still holds these details.
    await User.updateOne({ _id: id }, {
        $set: PLACEHOLDER,
        $unset: { email: '', authSub: '', avatarUrl: '', pushSubscriptions: '', pushPrefs: '', 'seasons.$[].franchiseName': '' }
    });

    // The app can upload to Cloudinary but not delete from it, so the file has
    // to be erased by hand. This is the only record of which file it was.
    const photos = await franchiseRepo.photoUrls(id);

    await franchiseRepo.anonymizeManager(id, {
        placeholder: PLACEHOLDER,
        dropSeasons: (f) => (f.seasons || [])
            .filter(s => !(s.teams || []).length && !(s.teamRefs || []).length && !(s.weeklyScore || []).length
                && !inProgress.has(`${f.league}:${s.season}`))
            .map(s => s.season)
    });

    await AuditLog.create({
        action: 'account.delete', actorName: NAME, actorRole: 'member',
        summary: photos.length
            ? `A manager deleted their account. Erase ${photos.length} photo file(s) from Cloudinary within 30 days.`
            : 'A manager deleted their account',
        meta: { userId: String(id), photos }
    });
}

module.exports = { deleteAccount, PLACEHOLDER };
