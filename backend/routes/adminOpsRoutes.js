/**
 * Admin operations routes
 * Disaster recovery, audit trail, security logs, access controls, performance and system settings.
 * Mounted under /api/admin by adminRoutes.
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const { body, param, validationResult } = require('express-validator');
const { authMiddleware } = require('../middleware/authMiddleware');
const { isAdmin } = require('../middleware/roleMiddleware');
const { sanitizationMiddleware } = require('../middleware/validationMiddleware');
const adminOpsController = require('../controllers/adminOpsController');

const router = express.Router();

// The performance page polls, so this is more generous than the 100/15min limiter on the other admin routes
const opsRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 1000,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many requests, please slow down' }
});

const handleValidationErrors = (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, message: errors.array()[0].msg, details: errors.array() });
    }
    next();
};

const roleValidation = (required) => [
    body('name').if(() => required).isString().trim().isLength({ min: 2, max: 100 }).withMessage('Role name must be 2-100 characters'),
    body('name').optional().isString().trim().isLength({ min: 2, max: 100 }).withMessage('Role name must be 2-100 characters'),
    body('description').optional().isString().isLength({ max: 500 }).withMessage('Description cannot exceed 500 characters'),
    body('level').if(() => required).isInt({ min: 0, max: 100 }).withMessage('Level must be between 0 and 100'),
    body('level').optional().isInt({ min: 0, max: 100 }).withMessage('Level must be between 0 and 100'),
    body('permissions').optional().isArray({ max: 100 }).withMessage('Permissions must be a list'),
    handleValidationErrors
];

// Every route below requires an authenticated admin
const adminOnly = [authMiddleware, isAdmin, sanitizationMiddleware, opsRateLimiter];
router.use(['/disaster-recovery', '/audit-trail', '/audit', '/security', '/access-controls', '/performance', '/system/settings'], adminOnly);

// Disaster recovery
router.get('/disaster-recovery/replica-set', adminOpsController.getReplicaSetStatus);
router.get('/disaster-recovery/backup', adminOpsController.getBackupStatus);
router.post('/disaster-recovery/backup', adminOpsController.initiateBackup);
router.get('/disaster-recovery/backup-history', adminOpsController.getBackupHistory);
router.post('/disaster-recovery/failover', body('reason').optional().isString().isLength({ max: 500 }), handleValidationErrors, adminOpsController.initiateFailover);
router.get('/disaster-recovery/failover-history', adminOpsController.getFailoverHistory);

// Audit trail
router.get('/audit-trail/logs', adminOpsController.getAuditLogs);
router.get('/audit-trail/export', adminOpsController.exportAuditLogs);
router.get('/audit-trail/integrity', adminOpsController.getIntegrityStatus);
router.post('/audit-trail/integrity/verify', adminOpsController.verifyIntegrity);
router.get('/audit/statistics', adminOpsController.getAuditStatistics);

// Security logs
router.get('/security/logs/export', adminOpsController.exportSecurityLogs);
router.get('/security/logs', adminOpsController.getSecurityLogs);

// Access controls
router.get('/access-controls/roles', adminOpsController.getRoles);
router.post('/access-controls/roles', roleValidation(true), adminOpsController.createRole);
router.put('/access-controls/roles/:id', param('id').isMongoId().withMessage('Invalid role ID'), roleValidation(false), adminOpsController.updateRole);
router.delete('/access-controls/roles/:id', param('id').isMongoId().withMessage('Invalid role ID'), handleValidationErrors, adminOpsController.deleteRole);
router.get('/access-controls/permissions', adminOpsController.getPermissions);
router.get('/access-controls/sod-constraints', adminOpsController.getSodConstraints);

// Performance
router.get('/performance/metrics', adminOpsController.getPerformanceMetrics);
router.get('/performance/history', adminOpsController.getPerformanceHistory);
router.get('/performance/alerts', adminOpsController.getAlerts);
router.put('/performance/alerts/configure', adminOpsController.configureAlerts);
router.post('/performance/load-test', adminOpsController.runLoadTest);
router.get('/performance/load-test/:id', adminOpsController.getLoadTestResults);

// System settings
router.get('/system/settings', adminOpsController.getSystemSettings);
router.put('/system/settings', adminOpsController.updateSystemSettings);

module.exports = router;
