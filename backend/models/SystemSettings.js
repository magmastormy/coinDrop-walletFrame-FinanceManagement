const mongoose = require('mongoose');

/**
 * Platform-wide settings (a single document, key "system")
 */
const SystemSettingsSchema = new mongoose.Schema({
    key: {
        type: String,
        default: 'system',
        unique: true
    },
    maintenanceMode: {
        type: Boolean,
        default: false
    },
    betaFeatures: {
        type: Boolean,
        default: true
    },
    apiAccess: {
        type: Boolean,
        default: true
    },
    alertThresholds: {
        cpu: { type: Number, default: 80, min: 1, max: 100 },
        memory: { type: Number, default: 85, min: 1, max: 100 },
        disk: { type: Number, default: 90, min: 1, max: 100 },
        responseTime: { type: Number, default: 1000, min: 1 },
        errorRate: { type: Number, default: 5, min: 0, max: 100 }
    },
    updatedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    }
}, {
    timestamps: true
});

/**
 * Get the settings document, creating it with defaults on first use
 */
SystemSettingsSchema.statics.getSettings = async function() {
    return this.findOneAndUpdate(
        { key: 'system' },
        { $setOnInsert: { key: 'system' } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
    );
};

module.exports = mongoose.model('SystemSettings', SystemSettingsSchema);
