const { getSystemSettings } = require('../utils/systemSettingsCache');

// Paths that keep working in maintenance mode so admins can switch it off again
const ALWAYS_AVAILABLE = ['/api/health', '/api/admin', '/api/auth', '/api/clerk', '/api-docs'];

/**
 * Enforces the admin console's "maintenance mode" and "API access" switches
 * - maintenanceMode: every non-exempt API route answers 503
 * - apiAccess off: third-party integration routes answer 403
 */
const maintenanceMiddleware = async (req, res, next) => {
    if (!req.path.startsWith('/api') || ALWAYS_AVAILABLE.some(prefix => req.path.startsWith(prefix))) {
        return next();
    }

    const settings = await getSystemSettings();

    if (settings.maintenanceMode) {
        res.set('Retry-After', '300');
        return res.status(503).json({
            status: 'maintenance',
            message: 'The platform is undergoing scheduled maintenance. Please try again shortly.'
        });
    }

    if (settings.apiAccess === false && req.path.startsWith('/api/integrations')) {
        return res.status(403).json({
            status: 'fail',
            message: 'API access is currently disabled by an administrator.'
        });
    }

    next();
};

module.exports = maintenanceMiddleware;
