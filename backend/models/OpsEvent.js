const mongoose = require('mongoose');

/**
 * Operational events triggered from the admin console (backups, failovers)
 * Keeps a durable history so the admin UI can show past runs
 */
const OpsEventSchema = new mongoose.Schema({
    type: {
        type: String,
        enum: ['backup', 'failover'],
        required: true,
        index: true
    },
    status: {
        type: String,
        enum: ['running', 'completed', 'failed'],
        default: 'running'
    },
    reason: {
        type: String,
        trim: true,
        maxlength: 500,
        default: ''
    },
    triggeredBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    },
    startedAt: {
        type: Date,
        default: Date.now
    },
    finishedAt: Date,
    durationMs: Number,
    sizeBytes: Number,
    error: String
}, {
    timestamps: true
});

OpsEventSchema.index({ type: 1, startedAt: -1 });

module.exports = mongoose.model('OpsEvent', OpsEventSchema);
