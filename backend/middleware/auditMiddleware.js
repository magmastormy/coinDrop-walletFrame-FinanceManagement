const logger = require('../utils/logger');

const AuditLog = require('../models/AuditLog');

/**
 * Audit Logging Middleware
 * Logs all financial operations for compliance and security
 */
const auditMiddleware = async (req, res, next) => {
    // Skip audit logging for certain routes (e.g., auth, public endpoints)
    const skipRoutes = ['/api/auth/', '/api/health', '/api/public'];
    if (skipRoutes.some(route => req.path.startsWith(route))) {
        return next();
    }

    // Store original send method
    const originalSend = res.send;
    
    // Capture response body
    let responseBody;
    res.send = function(data) {
        try {
            responseBody = JSON.parse(data);
        } catch (e) {
            responseBody = { status: res.statusCode };
        }
        originalSend.call(this, data);
    };

    // Log after response is sent
    res.on('finish', async () => {
        try {
            // Reads are not audited (they would drown out the writes that matter)
            if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
                return;
            }

            // req.path is relative to the mounted router by now, so use the original URL
            const fullPath = (req.originalUrl || '').split('?')[0];
            const entityType = getEntityType(fullPath);

            // Only log financial operations
            if (!entityType) {
                return;
            }

            const userId = req.user?.userId || req.authUserId;

            // Only create audit log if userId exists (required field)
            if (!userId) {
                return;
            }

            // Determine if this is a large transfer requiring special reporting
            const amount = Number(req.body?.amount) || 0;
            const requiresReporting = amount >= 10000; // $10,000 threshold
            const idInPath = fullPath.split('/').find(segment => /^[0-9a-fA-F]{24}$/.test(segment));

            await AuditLog.logAction({
                adminId: userId,
                action: getAuditAction(req.method),
                entityType,
                entityId: idInPath || null,
                changes: { before: null, after: sanitizeRequestBody(req.body) },
                metadata: {
                    ipAddress: req.ip || req.connection.remoteAddress || 'unknown',
                    userAgent: req.headers['user-agent'] || 'unknown',
                    additionalInfo: {
                        method: req.method,
                        path: fullPath,
                        statusCode: res.statusCode,
                        type: getAuditType(req.method, fullPath),
                        requiresReporting,
                        responseBody: summariseResponse(sanitizeResponseBody(responseBody))
                    }
                },
                status: res.statusCode >= 200 && res.statusCode < 400 ? 'SUCCESS' : 'FAILED',
                errorMessage: res.statusCode >= 400 ? `HTTP ${res.statusCode}` : null
            });
        } catch (error) {
            logger.error('Audit logging error:', error);
            // Don't fail the request if audit logging fails
        }
    });

    next();
};

const AUDITED_ENTITIES = [
    ['/api/wallets', 'WALLET'],
    ['/api/transactions', 'TRANSACTION'],
    ['/api/budgets', 'BUDGET'],
    ['/api/saving-goals', 'SAVINGS_GOAL'],
    ['/api/saving-accounts', 'SAVINGS_ACCOUNT'],
    ['/api/categories', 'CATEGORY']
];

// Keep audit documents small: large response bodies are replaced by a marker
function summariseResponse(body) {
    return JSON.stringify(body).length > 2000 ? { truncated: true } : body;
}

function getEntityType(path) {
    const match = AUDITED_ENTITIES.find(([prefix]) => path.startsWith(prefix));
    return match ? match[1] : null;
}

function getAuditAction(method) {
    if (method === 'POST') return 'CREATE';
    if (method === 'DELETE') return 'DELETE';
    return 'UPDATE';
}

/**
 * Sanitize request body before logging (remove sensitive data)
 */
function sanitizeRequestBody(body) {
    if (!body) return {};
    
    const sanitized = { ...body };
    const sensitiveFields = ['password', 'token', 'accessToken', 'refreshToken', 'csrfToken'];
    
    sensitiveFields.forEach(field => {
        if (sanitized[field]) {
            sanitized[field] = '[REDACTED]';
        }
    });
    
    return sanitized;
}

/**
 * Sanitize response body before logging
 */
function sanitizeResponseBody(body) {
    if (!body) return {};
    
    const sanitized = { ...body };
    const sensitiveFields = ['password', 'token', 'accessToken', 'refreshToken', 'csrfToken'];
    
    sensitiveFields.forEach(field => {
        if (sanitized[field]) {
            sanitized[field] = '[REDACTED]';
        }
    });
    
    return sanitized;
}

/**
 * Determine audit type based on request
 */
function getAuditType(method, path) {
    if (path.includes('/wallets')) return 'WALLET_OPERATION';
    if (path.includes('/transactions')) return 'TRANSACTION_OPERATION';
    if (path.includes('/budgets')) return 'BUDGET_OPERATION';
    if (path.includes('/saving-goals')) return 'SAVINGS_GOAL_OPERATION';
    if (path.includes('/saving-accounts')) return 'SAVINGS_ACCOUNT_OPERATION';
    return 'FINANCIAL_OPERATION';
}

module.exports = auditMiddleware;
