const crypto = require('crypto');
const mongoose = require('mongoose');

/**
 * Tamper evidence for audit log entries
 * Each entry gets a gap-free sequence number and an HMAC over its accountability fields.
 * Editing an entry breaks its HMAC; deleting one leaves a gap in the sequence.
 */
const getSecret = () => process.env.AUDIT_HMAC_SECRET || process.env.JWT_SECRET || 'coindrop-audit-seal';

const idOf = (value) => (value === null || value === undefined ? '' : String(value._id || value));

const canonicalise = (entry) => JSON.stringify([
    entry.sequence,
    idOf(entry.adminId),
    entry.action,
    entry.entityType,
    idOf(entry.entityId),
    entry.status,
    new Date(entry.timestamp).toISOString(),
    (entry.metadata && entry.metadata.ipAddress) || ''
]);

const computeHash = (entry) => crypto.createHmac('sha256', getSecret()).update(canonicalise(entry)).digest('hex');

/**
 * Atomically allocate the next audit sequence number
 */
const nextSequence = async () => {
    const result = await mongoose.connection.collection('counters').findOneAndUpdate(
        { _id: 'auditlog' },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'after' }
    );
    // Driver 6 returns the document, older drivers wrap it in { value }
    return (result && result.seq !== undefined) ? result.seq : result.value.seq;
};

module.exports = { computeHash, nextSequence };
