#!/usr/bin/env node

/**
 * One-off data fixes for databases created before the latest bug-fix round.
 *
 * 1. categoryaipatterns: drops the old global `description_1` unique index so learned
 *    patterns are stored per user (the model uses { userId, description }).
 * 2. users: removes `clerkId: null` so the unique clerkId index only sees real Clerk ids.
 *
 * Safe to run more than once. Use DRY_RUN=true to see what it would change.
 *
 *   MONGODB_URI=mongodb://... node scripts/migrateIndexesAndClerk.js
 */

const mongoose = require('mongoose');

const DRY_RUN = process.env.DRY_RUN === 'true';

const dropOldPatternIndex = async (db) => {
    const collection = db.collection('categoryaipatterns');
    const indexes = await collection.indexes().catch(() => []);
    const oldIndex = indexes.find((index) => index.name === 'description_1');

    if (!oldIndex) {
        console.log('categoryaipatterns: no description_1 index, nothing to do');
        return;
    }
    if (DRY_RUN) {
        console.log('categoryaipatterns: would drop index description_1');
        return;
    }
    await collection.dropIndex('description_1');
    console.log('categoryaipatterns: dropped index description_1');
};

const unsetNullClerkIds = async (db) => {
    const users = db.collection('users');
    const filter = { clerkId: null, $expr: { $eq: [{ $type: '$clerkId' }, 'null'] } };
    const count = await users.countDocuments(filter);

    if (!count) {
        console.log('users: no documents with clerkId: null, nothing to do');
        return;
    }
    if (DRY_RUN) {
        console.log(`users: would unset clerkId on ${count} documents`);
        return;
    }
    const result = await users.updateMany(filter, { $unset: { clerkId: 1 } });
    console.log(`users: unset clerkId on ${result.modifiedCount} documents`);
};

const run = async () => {
    const mongoURI = process.env.MONGODB_URI || process.env.MONGO_URI || 'mongodb://localhost:27017/coindrop';
    await mongoose.connect(mongoURI);
    const db = mongoose.connection.db;

    console.log(`${DRY_RUN ? '[dry run] ' : ''}Connected to ${db.databaseName}`);
    await dropOldPatternIndex(db);
    await unsetNullClerkIds(db);

    await mongoose.disconnect();
};

run().catch(async (error) => {
    console.error('Migration failed:', error.message);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
});
