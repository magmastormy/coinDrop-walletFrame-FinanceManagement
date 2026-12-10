const logger = require('./logger');

const CACHE_TTL_MS = 15000;
const DEFAULTS = { maintenanceMode: false, betaFeatures: true, apiAccess: true };

let cached = null;
let cachedAt = 0;

/**
 * Get platform settings with a short cache (read on every request by the maintenance middleware)
 * Falls back to permissive defaults when the database is unavailable
 */
const getSystemSettings = async () => {
    if (cached && Date.now() - cachedAt < CACHE_TTL_MS) {
        return cached;
    }

    try {
        const SystemSettings = require('../models/SystemSettings');
        const settings = await SystemSettings.getSettings();
        cached = settings.toObject();
        cachedAt = Date.now();
        return cached;
    } catch (error) {
        logger.warn('Could not load system settings, using defaults', { error: error.message });
        return cached || DEFAULTS;
    }
};

const clearSystemSettingsCache = () => {
    cached = null;
    cachedAt = 0;
};

module.exports = { getSystemSettings, clearSystemSettingsCache };
