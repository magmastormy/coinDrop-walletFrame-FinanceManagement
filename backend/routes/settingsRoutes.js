const express = require('express');
const router = express.Router();
const { body } = require('express-validator');
const rateLimit = require('express-rate-limit');
const SettingsController = require('../controllers/settingsController');
const AuthController = require('../controllers/authController');
const { authMiddleware } = require('../middleware/authMiddleware');
const { validationMiddleware, sanitizationMiddleware } = require('../middleware/validationMiddleware');

// Validation middleware
const securityValidation = [
    body('twoFactorAuth').optional().isBoolean(),
    body('biometricLogin').optional().isBoolean(),
    body('transactionPinEnabled').optional().isBoolean(),
    body('newPin')
        .optional()
        .isLength({ min: 4, max: 6 })
        .matches(/^\d+$/)
        .withMessage('PIN must be 4-6 digits')
];

const preferencesValidation = [
    body('language')
        .optional()
        .isIn(['English', 'Spanish', 'French', 'German', 'Chinese', 'Japanese']),
    body('theme')
        .optional()
        .isIn(['Light', 'Dark', 'System']),
    body('defaultCurrency')
        .optional()
        .isLength({ min: 3, max: 3 })
        .isUppercase()
];

const notificationValidation = [
    body('email').optional().isBoolean(),
    body('push').optional().isBoolean(),
    body('transactions').optional().isBoolean(),
    body('budgetAlerts').optional().isBoolean(),
    body('communityUpdates').optional().isBoolean()
];

// A 4-6 digit PIN can be guessed quickly, so attempts are limited per user
const pinRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => String(req.authUserId || req.user?._id || req.user?.userId || 'unknown'),
    message: { error: 'Too many PIN attempts, please try again later.' }
});

// Protect all routes
router.use(authMiddleware);
router.use(sanitizationMiddleware);

// Settings routes
router.get('/', sanitizationMiddleware, SettingsController.getUserSettings);
router.put('/notifications', sanitizationMiddleware, notificationValidation, validationMiddleware, SettingsController.updateNotificationSettings);
router.put('/preferences', sanitizationMiddleware, preferencesValidation, validationMiddleware, SettingsController.updatePreferences);
router.put('/security', sanitizationMiddleware, securityValidation, validationMiddleware, SettingsController.updateSecuritySettings);
router.post('/verify-pin', pinRateLimiter, sanitizationMiddleware, SettingsController.verifyTransactionPin);

module.exports = router;
