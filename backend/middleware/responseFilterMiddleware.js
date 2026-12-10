const logger = require('../utils/logger');

/**
 * Response Filter Middleware
 *
 * Prevents credential leakage in API responses by filtering sensitive fields.
 * Implements field-level access control with explicit whitelisting.
 */

// Default sensitive fields to exclude
const DEFAULT_SENSITIVE_FIELDS = [
  'credentials',
  'encryptedCredentials',
  'encryptionMetadata',
  'webhookConfig.secret',
  'apiKey',
  'apiSecret',
  'privateKey',
  'password',
  'token',
  'secret',
  'dek',
  'kek'
];

// Fields that require explicit permission to view
const PERMISSION_REQUIRED_FIELDS = [
  'credentials',
  'encryptedCredentials',
  'encryptionMetadata.encryptedDEK'
];

/**
 * Check if user has permission to view sensitive field
 * @param {Object} req - Express request
 * @param {string} field - Field name
 * @returns {boolean} Whether user has permission
 */
const hasFieldPermission = (req, field) => {
  // Check if MFA was verified for this request
  if (!req.mfaVerified) {
    return false;
  }

  // Check user role/permissions
  const userRole = req.user?.role;
  if (userRole === 'superadmin' || userRole === 'security_admin') {
    return true;
  }

  // Check for explicit permission
  const permissions = req.user?.permissions || [];
  return permissions.includes('view_credentials') ||
    permissions.includes('view_integration_secrets');
};

/**
 * Copy a value the way res.json would serialise it (Mongoose documents, ObjectIds and Dates included)
 * so filtering never touches the original object
 * @param {*} value - Value to copy
 * @returns {*} Plain copy
 */
const toPlain = (value) => {
  if (value === undefined) {
    return value;
  }
  return JSON.parse(JSON.stringify(value));
};

/**
 * Remove (or redact) sensitive fields at every depth of an already plain value
 * @param {*} value - Plain value to walk
 * @param {Array} sensitiveFields - Field names, or dotted paths such as 'webhookConfig.secret'
 * @param {Object} options - canView keeps permission-gated fields, redact replaces instead of removing
 * @returns {*} Filtered copy
 */
const stripSensitiveFields = (value, sensitiveFields, { canView = false, redact = false } = {}) => {
  const names = new Set();
  const paths = [];
  sensitiveFields.forEach(field => {
    if (field.includes('.')) {
      paths.push(field.split('.'));
    } else {
      names.add(field);
    }
  });

  const isAllowed = (field) => canView && PERMISSION_REQUIRED_FIELDS.includes(field);

  const isSensitive = (trail) => {
    const key = trail[trail.length - 1];
    if (names.has(key) && !isAllowed(key)) {
      return true;
    }

    return paths.some(parts => {
      if (trail.length < parts.length) {
        return false;
      }
      const tail = trail.slice(-parts.length);
      return tail.every((part, index) => part === parts[index]) && !isAllowed(parts.join('.'));
    });
  };

  const walk = (node, trail) => {
    if (Array.isArray(node)) {
      return node.map(item => walk(item, trail));
    }

    if (node && typeof node === 'object') {
      const result = {};
      for (const [key, child] of Object.entries(node)) {
        const childTrail = [...trail, key];
        if (isSensitive(childTrail)) {
          if (redact) {
            result[key] = '[REDACTED]';
          }
          continue;
        }
        result[key] = walk(child, childTrail);
      }
      return result;
    }

    return node;
  };

  return walk(value, []);
};

/**
 * Filter sensitive fields from object
 * @param {Object} obj - Object to filter
 * @param {Array} sensitiveFields - Fields to remove
 * @param {Object} options - Filter options
 * @returns {Object} Filtered object
 */
const filterSensitiveFields = (obj, sensitiveFields = DEFAULT_SENSITIVE_FIELDS, options = {}) => {
  if (!obj || typeof obj !== 'object') {
    return obj;
  }

  const { keepMetadata = true, userPermissions = [] } = options;

  const filtered = stripSensitiveFields(toPlain(obj), sensitiveFields, {
    canView: userPermissions.includes('view_credentials')
  });

  // Add metadata about filtered fields if requested
  if (keepMetadata && !Array.isArray(filtered)) {
    filtered._metadata = {
      filtered: true,
      filteredFields: sensitiveFields,
      timestamp: new Date().toISOString()
    };
  }

  return filtered;
};

/**
 * Response Filter Middleware
 * Filters sensitive data from JSON responses
 */
const responseFilterMiddleware = (options = {}) => {
  const {
    sensitiveFields = DEFAULT_SENSITIVE_FIELDS,
    excludePaths = [], // Paths to skip filtering
    includeMetadata = true
  } = options;

  return (req, res, next) => {
    // Skip filtering for excluded paths
    if (excludePaths.some(path => req.path.startsWith(path))) {
      return next();
    }

    // Store original json method
    const originalJson = res.json.bind(res);

    // Override json method
    res.json = function (data) {
      if (!data || typeof data !== 'object') {
        return originalJson(data);
      }

      try {
        // Permission-gated fields need MFA and an explicit permission, see hasFieldPermission
        const userPermissions = hasFieldPermission(req) ? ['view_credentials'] : [];

        // The whole payload is filtered, sensitive fields can be nested at any depth
        const filtered = stripSensitiveFields(toPlain(data), sensitiveFields, {
          canView: userPermissions.includes('view_credentials')
        });

        if (includeMetadata) {
          const addMetadata = (item) => (
            item && typeof item === 'object' && !Array.isArray(item)
              ? { ...item, _metadata: { filtered: true, filteredFields: sensitiveFields, timestamp: new Date().toISOString() } }
              : item
          );

          if (Array.isArray(filtered)) {
            return originalJson(filtered.map(addMetadata));
          }

          if (filtered.data && typeof filtered.data === 'object' && !Array.isArray(filtered.data)) {
            filtered.data = addMetadata(filtered.data);
            if (Array.isArray(filtered.data.integrations)) {
              filtered.data.integrations = filtered.data.integrations.map(addMetadata);
            }
          }
        }

        return originalJson(filtered);
      } catch (error) {
        // Fail closed: an unfiltered response could leak credentials
        logger.error('Response filtering failed', { error: error.message });
        res.status(500);
        return originalJson({
          success: false,
          message: 'Response could not be safely filtered'
        });
      }
    };

    next();
  };
};

/**
 * Field-Level Permission Middleware
 * Checks if user has permission to access specific fields
 */
const fieldPermissionMiddleware = (requiredFields = []) => {
  return (req, res, next) => {
    try {
      // Check if any sensitive fields are being requested
      const requestedFields = req.query.fields || req.body.fields || [];

      if (!Array.isArray(requestedFields)) {
        return next();
      }

      // Find intersection of requested fields and permission-required fields
      const sensitiveRequested = requestedFields.filter(field =>
        PERMISSION_REQUIRED_FIELDS.includes(field)
      );

      if (sensitiveRequested.length === 0) {
        return next();
      }

      // Check if user has permission for sensitive fields
      if (!hasFieldPermission(req, sensitiveRequested[0])) {
        logger.warn('Unauthorized field access attempt', {
          userId: req.user?.userId,
          fields: sensitiveRequested,
          path: req.path
        });

        return res.status(403).json({
          success: false,
          message: 'Insufficient permissions to access requested fields',
          code: 'FIELD_PERMISSION_DENIED'
        });
      }

      next();
    } catch (error) {
      logger.error('Field permission check failed', { error: error.message });
      next(error);
    }
  };
};

/**
 * Selective Field Middleware
 * Allows explicit inclusion of fields with permission checks
 */
const selectiveFieldMiddleware = (options = {}) => {
  const {
    defaultFields = [], // Fields to include by default
    sensitiveFields = PERMISSION_REQUIRED_FIELDS // Fields requiring permission
  } = options;

  return (req, res, next) => {
    // Parse fields query parameter
    let requestedFields = req.query.fields;

    if (requestedFields) {
      // Convert comma-separated string to array
      if (typeof requestedFields === 'string') {
        requestedFields = requestedFields.split(',').map(f => f.trim());
      }

      // Check for sensitive fields
      const sensitiveRequested = requestedFields.filter(field =>
        sensitiveFields.some(sf => field === sf || field.startsWith(`${sf}.`))
      );

      if (sensitiveRequested.length > 0 && !hasFieldPermission(req, sensitiveRequested[0])) {
        logger.warn('Unauthorized sensitive field access', {
          userId: req.user?.userId,
          fields: sensitiveRequested
        });

        // Remove sensitive fields from request
        requestedFields = requestedFields.filter(field =>
          !sensitiveFields.some(sf => field === sf || field.startsWith(`${sf}.`))
        );
      }

      // Store filtered fields for use in controller
      req.allowedFields = requestedFields;
    } else {
      // Use default fields
      req.allowedFields = defaultFields;
    }

    next();
  };
};

/**
 * Sanitize Response Data
 * Utility function to manually sanitize data
 * @param {Object} data - Data to sanitize
 * @param {Object} options - Sanitization options
 * @returns {Object} Sanitized data
 */
const sanitizeResponseData = (data, options = {}) => {
  const {
    removeFields = DEFAULT_SENSITIVE_FIELDS,
    redactInsteadOfRemove = false
  } = options;

  if (!data || typeof data !== 'object') {
    return data;
  }

  const sanitized = stripSensitiveFields(toPlain(data), removeFields, { redact: redactInsteadOfRemove });

  return sanitized;
};

/**
 * Credential View Middleware
 * Special middleware for credential viewing endpoint
 */
const credentialViewMiddleware = async (req, res, next) => {
  try {
    // Require MFA
    if (!req.mfaVerified) {
      return res.status(403).json({
        success: false,
        message: 'MFA verification required to view credentials',
        code: 'MFA_REQUIRED'
      });
    }

    // Require explicit permission
    const permissions = req.user?.permissions || [];
    if (!permissions.includes('view_credentials')) {
      logger.warn('Unauthorized credential view attempt', {
        userId: req.user?.userId,
        path: req.path
      });

      return res.status(403).json({
        success: false,
        message: 'Insufficient permissions to view credentials',
        code: 'CREDENTIAL_VIEW_DENIED'
      });
    }

    // Log credential access
    logger.info('Credential view authorized', {
      userId: req.user?.userId,
      integrationId: req.params.id,
      ip: req.clientIP || req.ip
    });

    // Mark request as authorized for credential view
    req.credentialViewAuthorized = true;

    next();
  } catch (error) {
    logger.error('Credential view middleware error', { error: error.message });
    next(error);
  }
};

module.exports = {
  responseFilterMiddleware,
  fieldPermissionMiddleware,
  selectiveFieldMiddleware,
  credentialViewMiddleware,
  filterSensitiveFields,
  sanitizeResponseData,
  hasFieldPermission,
  DEFAULT_SENSITIVE_FIELDS,
  PERMISSION_REQUIRED_FIELDS
};
