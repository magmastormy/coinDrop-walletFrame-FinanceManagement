const UserSettings = require('../models/UserSettings');
const bcrypt = require('bcryptjs');
const { getAuthenticatedUserId } = require('../utils/authUser');

const NOTIFICATION_FIELDS = ['email', 'push', 'transactions', 'budgetAlerts', 'communityUpdates'];
const PREFERENCE_FIELDS = ['language', 'theme', 'defaultCurrency'];

// Only known fields are written, so a partial body cannot wipe the rest of the section
const pickFields = (body, allowed, prefix) => Object.fromEntries(
    allowed
        .filter(field => body && body[field] !== undefined)
        .map(field => [`${prefix}.${field}`, body[field]])
);

const findOrCreateSettings = async (userId) => {
    const existing = await UserSettings.findOne({ userId: userId });
    if (existing) {
        return existing;
    }

    try {
        return await UserSettings.createDefaultSettings(userId);
    } catch (error) {
        // A parallel request created them first
        if (error.code === 11000) {
            return UserSettings.findOne({ userId: userId });
        }
        throw error;
    }
};

class SettingsController {
    // Get user settings
    static async getUserSettings(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            let settings = await findOrCreateSettings(userId);

            // Remove sensitive data
            settings = settings.toObject();
            delete settings.security.transactionPin;

            res.json(settings);
        } catch (error) {
            res.status(500).json({
                error: 'Failed to retrieve settings',
                details: error.message
            });
        }
    }

    // Update notification settings
    static async updateNotificationSettings(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const updates = pickFields(req.body, NOTIFICATION_FIELDS, 'notifications');
            if (Object.keys(updates).length === 0) {
                return res.status(400).json({
                    error: 'No notification settings provided'
                });
            }

            await findOrCreateSettings(userId);
            const settings = await UserSettings.findOneAndUpdate(
                { userId: userId },
                { $set: updates },
                { new: true, runValidators: true }
            );

            res.json({
                message: 'Notification settings updated',
                notifications: settings.notifications
            });
        } catch (error) {
            res.status(400).json({
                error: 'Failed to update notification settings',
                details: error.message
            });
        }
    }

    // Update preferences
    static async updatePreferences(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const updates = pickFields(req.body, PREFERENCE_FIELDS, 'preferences');
            if (Object.keys(updates).length === 0) {
                return res.status(400).json({
                    error: 'No preferences provided'
                });
            }

            await findOrCreateSettings(userId);
            const settings = await UserSettings.findOneAndUpdate(
                { userId: userId },
                { $set: updates },
                { new: true, runValidators: true }
            );

            res.json({
                message: 'Preferences updated',
                preferences: settings.preferences
            });
        } catch (error) {
            res.status(400).json({
                error: 'Failed to update preferences',
                details: error.message
            });
        }
    }

    // Update security settings
    static async updateSecuritySettings(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const { twoFactorAuth, biometricLogin, transactionPinEnabled, newPin } = req.body;
            await findOrCreateSettings(userId);
            const settings = await UserSettings.findOne({ userId: userId })
                .select('+security.transactionPin');

            if (twoFactorAuth !== undefined) {
                settings.security.twoFactorAuth = twoFactorAuth;
            }
            if (biometricLogin !== undefined) {
                settings.security.biometricLogin = biometricLogin;
            }

            if (transactionPinEnabled === false) {
                settings.security.transactionPinEnabled = false;
                settings.security.transactionPin = undefined;
            } else if (newPin || transactionPinEnabled === true) {
                if (!newPin && !settings.security.transactionPin) {
                    return res.status(400).json({
                        error: 'A new PIN is required to enable the transaction PIN'
                    });
                }
                if (newPin) {
                    settings.security.transactionPin = await bcrypt.hash(newPin, 12);
                }
                settings.security.transactionPinEnabled = true;
            }

            await settings.save();

            // Remove sensitive data before sending response
            const response = settings.toObject();
            delete response.security.transactionPin;

            res.json({
                message: 'Security settings updated',
                security: response.security
            });
        } catch (error) {
            res.status(400).json({
                error: 'Failed to update security settings',
                details: error.message
            });
        }
    }

    // Verify transaction PIN
    static async verifyTransactionPin(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const { pin } = req.body;
            if (typeof pin !== 'string' || !/^\d{4,6}$/.test(pin)) {
                return res.status(400).json({
                    error: 'PIN must be 4-6 digits'
                });
            }

            const settings = await UserSettings.findOne({ userId: userId})
                .select('+security.transactionPin');

            if (!settings || !settings.security.transactionPinEnabled || !settings.security.transactionPin) {
                return res.status(400).json({
                    error: 'Transaction PIN not enabled'
                });
            }

            const isValid = await bcrypt.compare(pin, settings.security.transactionPin);
            
            res.json({
                valid: isValid
            });
        } catch (error) {
            res.status(500).json({
                error: 'Failed to verify PIN',
                details: error.message
            });
        }
    }
}

module.exports = SettingsController;
