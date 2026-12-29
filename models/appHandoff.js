const mongoose = require('mongoose');

// A sign-in waiting to move into the iOS app's web view (modules/app-auth.js).
// Written when the Auth0 code is exchanged, deleted the first time it is used.
// Both secrets are stored as hashes. expireAt drops abandoned rows.
const appHandoffSchema = new mongoose.Schema({
    codeHash: { type: String, required: true, unique: true },
    binderHash: { type: String, required: true },
    idToken: { type: String, required: true },
    expireAt: { type: Date, required: true, expires: 0 }
});

module.exports = mongoose.model('AppHandoff', appHandoffSchema);
