/**
 * Admin Operations Controller
 * Disaster recovery, audit trail, security logs, access controls, performance and system settings
 * for the admin console
 */
const mongoose = require('mongoose');
const crypto = require('crypto');
const logger = require('../utils/logger');
const User = require('../models/User');
const Role = require('../models/Role');
const AuditLog = require('../models/AuditLog');
const OpsEvent = require('../models/OpsEvent');
const SystemSettings = require('../models/SystemSettings');
const backupService = require('../services/backupService');
const opsMonitor = require('../utils/opsMonitor');
const { computeHash } = require('../utils/auditSeal');
const { clearSystemSettingsCache } = require('../utils/systemSettingsCache');

const ADMIN_ID = (req) => req.authUserId || req.user?._id || req.user?.userId;
const MAX_AUDIT_ROWS = 1000;
const MAX_EXPORT_ROWS = 10000;

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const formatBytes = (bytes) => {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(2))} ${units[i]}`;
};

const formatDuration = (ms) => {
    if (ms === undefined || ms === null) return '-';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
};

const formatDate = (date) => (date ? new Date(date).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '-');

/**
 * Spreadsheet formulas in exported cells would execute when the CSV is opened
 */
const csvCell = (value) => {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) {
        text = `'${text}`;
    }
    return `"${text.replace(/"/g, '""')}"`;
};

const sendCsv = (res, filename, headers, rows) => {
    const lines = [headers.map(csvCell).join(',')];
    rows.forEach(row => lines.push(row.map(csvCell).join(',')));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(lines.join('\n'));
};

/**
 * Record what an admin did in the audit trail
 */
const audit = (req, { action, entityType, entityId = null, changes = null, status = 'SUCCESS', errorMessage = null }) => {
    AuditLog.logAction({
        adminId: ADMIN_ID(req),
        action,
        entityType,
        entityId,
        changes,
        metadata: {
            ipAddress: req.ip || null,
            userAgent: req.headers['user-agent'] || null
        },
        status,
        errorMessage
    }).catch(() => {});
};

const serverError = (res, message, error) => {
    logger.error(message, { error: error.message, stack: error.stack });
    if (res.headersSent) return;
    return res.status(500).json({ success: false, message });
};

// ============================================
// Audit helpers
// ============================================

const AUDIT_ACTIONS = ['CREATE', 'UPDATE', 'DELETE', 'VIEW', 'LOGIN', 'LOGOUT', 'EXPORT', 'SYSTEM_CONFIG'];
const AUDIT_ENTITIES = ['USER', 'TRANSACTION', 'CATEGORY', 'WALLET', 'BUDGET', 'SAVINGS_GOAL', 'SAVINGS_ACCOUNT', 'ROLE', 'BACKUP', 'SYSTEM'];
const PAST_TENSE = { CREATE: 'created', UPDATE: 'updated', DELETE: 'deleted', VIEW: 'viewed', EXPORT: 'exported' };

const titleCase = (value) => {
    const text = value.toLowerCase().replace(/_/g, ' ');
    return text.charAt(0).toUpperCase() + text.slice(1);
};

/**
 * Human readable action, e.g. "User created", "Login attempted"
 */
const describeAction = (log) => {
    if (log.action === 'LOGIN') return 'Login attempted';
    if (log.action === 'LOGOUT') return 'Logout';
    if (log.action === 'SYSTEM_CONFIG') return 'System settings updated';
    return `${titleCase(log.entityType)} ${PAST_TENSE[log.action] || log.action.toLowerCase()}`;
};

/**
 * Machine readable event type for the security log, e.g. USER_REGISTERED, TRANSACTION_CREATED
 */
const describeEventType = (log) => {
    if (log.action === 'LOGIN') return 'USER_LOGIN';
    if (log.action === 'LOGOUT') return 'USER_LOGOUT';
    if (log.action === 'SYSTEM_CONFIG') return 'SYSTEM_CONFIG_UPDATED';
    if (log.action === 'CREATE' && log.entityType === 'USER') return 'USER_REGISTERED';
    return `${log.entityType}_${(PAST_TENSE[log.action] || log.action).toUpperCase()}`;
};

const EVENT_TYPE_FILTERS = (() => {
    const map = { USER_LOGIN: { action: 'LOGIN' }, USER_LOGOUT: { action: 'LOGOUT' }, SYSTEM_CONFIG_UPDATED: { action: 'SYSTEM_CONFIG' } };
    AUDIT_ENTITIES.forEach(entityType => {
        Object.keys(PAST_TENSE).forEach(action => {
            map[describeEventType({ action, entityType })] = { action, entityType };
        });
    });
    return map;
})();

const describeDetails = (log) => {
    const info = log.metadata?.additionalInfo;
    if (info?.method && info?.path) {
        return `${info.method} ${info.path} -> ${info.statusCode}`;
    }
    if (log.errorMessage) return log.errorMessage;
    return describeAction(log);
};

/**
 * Accepts the UI's phrases ("User created", "Logout") as well as raw actions ("CREATE")
 */
const parseActionFilter = (value) => {
    const text = String(value || '').trim().toLowerCase();
    if (!text) return {};
    if (text === 'logout') return { action: 'LOGOUT' };
    if (text.startsWith('login')) return { action: 'LOGIN' };
    if (text.startsWith('system settings')) return { action: 'SYSTEM_CONFIG' };

    if (AUDIT_ACTIONS.includes(text.toUpperCase())) return { action: text.toUpperCase() };

    const [entityWord, verbWord] = text.split(' ');
    const filter = {};
    const entityType = AUDIT_ENTITIES.find(entity => entity.toLowerCase() === entityWord);
    const action = Object.keys(PAST_TENSE).find(key => PAST_TENSE[key] === verbWord);
    if (entityType) filter.entityType = entityType;
    if (action) filter.action = action;
    return filter;
};

const parseDateParam = (value, endOfDay = false) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    if (endOfDay && String(value).length <= 10) {
        date.setUTCHours(23, 59, 59, 999);
    }
    return date;
};

/**
 * Turn UI filters into a Mongo query on AuditLog
 */
const buildAuditQuery = async ({ startDate, endDate, action, user, status, eventType }) => {
    const query = {};

    const from = parseDateParam(startDate);
    const to = parseDateParam(endDate, true);
    if (from || to) {
        query.timestamp = {};
        if (from) query.timestamp.$gte = from;
        if (to) query.timestamp.$lte = to;
    }

    Object.assign(query, parseActionFilter(action));

    if (eventType && EVENT_TYPE_FILTERS[eventType]) {
        Object.assign(query, EVENT_TYPE_FILTERS[eventType]);
    }

    if (status) {
        const normalised = String(status).toUpperCase();
        if (['SUCCESS', 'FAILED'].includes(normalised)) {
            query.status = normalised;
        }
    }

    if (user) {
        const pattern = new RegExp(escapeRegExp(String(user).slice(0, 100)), 'i');
        const users = await User.find({
            $or: [{ username: pattern }, { email: pattern }, { firstName: pattern }, { lastName: pattern }]
        }).select('_id').limit(200).lean();
        query.adminId = { $in: users.map(u => u._id) };
    }

    return query;
};

const loadAuditLogs = async (query, limit) => AuditLog.find(query)
    .sort({ timestamp: -1 })
    .limit(limit)
    .populate('adminId', 'username email')
    .lean();

const actorName = (log) => log.adminId?.username || log.adminId?.email || 'Unknown';

// ============================================
// Audit integrity
// ============================================

let lastIntegrityResult = null;

const runIntegrityCheck = async () => {
    const issues = [];
    const digest = crypto.createHash('sha256');
    let checked = 0;
    let unsealed = 0;
    let expectedSequence = null;
    const MAX_ISSUES = 50;

    const cursor = AuditLog.find({}).sort({ sequence: 1, _id: 1 }).lean().cursor();
    for await (const entry of cursor) {
        if (!entry.sequence || !entry.hash) {
            unsealed++; // written before sealing existed
            continue;
        }

        checked++;
        if (expectedSequence !== null && entry.sequence !== expectedSequence && issues.length < MAX_ISSUES) {
            issues.push({ type: 'missing_entries', from: expectedSequence, to: entry.sequence - 1 });
        }
        expectedSequence = entry.sequence + 1;

        if (computeHash(entry) !== entry.hash) {
            if (issues.length < MAX_ISSUES) {
                issues.push({ type: 'modified_entry', sequence: entry.sequence, id: String(entry._id) });
            }
        }
        digest.update(entry.hash);
    }

    // Entries deleted from the end of the chain show up as a counter ahead of the last entry
    const counter = await mongoose.connection.collection('counters').findOne({ _id: 'auditlog' });
    if (counter && expectedSequence !== null && counter.seq >= expectedSequence && issues.length < MAX_ISSUES) {
        issues.push({ type: 'missing_entries', from: expectedSequence, to: counter.seq });
    }

    const tamperDetected = issues.length > 0;
    lastIntegrityResult = {
        status: tamperDetected ? 'Compromised' : 'Verified',
        lastVerification: new Date().toISOString(),
        hash: digest.digest('hex'),
        tamperDetected,
        entriesChecked: checked,
        unsealedEntries: unsealed,
        issues
    };
    return lastIntegrityResult;
};

// ============================================
// Load tests
// ============================================

let thresholdsLoaded = false;

// Alert thresholds are saved in SystemSettings; load them into the monitor the first time it is queried
const ensureThresholdsLoaded = async () => {
    if (thresholdsLoaded) return;
    const settings = await SystemSettings.getSettings();
    opsMonitor.setThresholds(settings.alertThresholds.toObject ? settings.alertThresholds.toObject() : settings.alertThresholds);
    thresholdsLoaded = true;
};

const loadTests = new Map();
let loadTestRunning = false;

const adminOpsController = {
    // ----------------------------------------
    // Disaster recovery
    // ----------------------------------------

    getReplicaSetStatus: async (req, res) => {
        try {
            if (mongoose.connection.readyState !== 1) {
                return res.status(200).json({ status: 'Disconnected', mode: 'unknown', members: [], electionId: '' });
            }

            const admin = mongoose.connection.db.admin();
            try {
                const status = await admin.command({ replSetGetStatus: 1 });
                const members = (status.members || []).map(member => ({
                    _id: member._id,
                    host: member.name,
                    stateStr: member.stateStr,
                    health: member.health
                }));
                const primary = (status.members || []).find(member => member.stateStr === 'PRIMARY');
                const healthy = members.every(member => member.health === 1) && !!primary;

                return res.status(200).json({
                    status: healthy ? 'Healthy' : 'Degraded',
                    mode: 'replica-set',
                    set: status.set,
                    members,
                    electionId: primary?.electionTime ? String(primary.electionTime) : ''
                });
            } catch (replError) {
                // Standalone deployments have no replica set; report the single server honestly
                let hello;
                try {
                    hello = await admin.command({ hello: 1 });
                } catch (helloError) {
                    hello = await admin.command({ isMaster: 1 });
                }
                return res.status(200).json({
                    status: 'Standalone (no replica set)',
                    mode: 'standalone',
                    members: [{ _id: 0, host: hello.me || mongoose.connection.host, stateStr: 'PRIMARY', health: 1 }],
                    electionId: ''
                });
            }
        } catch (error) {
            return serverError(res, 'Failed to fetch replica set status', error);
        }
    },

    getBackupStatus: async (req, res) => {
        try {
            const [latest, running] = await Promise.all([
                OpsEvent.findOne({ type: 'backup' }).sort({ startedAt: -1 }).lean(),
                OpsEvent.exists({ type: 'backup', status: 'running' })
            ]);
            const lastCompleted = await OpsEvent.findOne({ type: 'backup', status: 'completed' }).sort({ startedAt: -1 }).lean();

            res.status(200).json({
                lastBackup: lastCompleted?.finishedAt || null,
                status: running ? 'Running' : latest ? (latest.status === 'failed' ? 'Last backup failed' : 'Healthy') : 'No backups yet',
                size: lastCompleted?.sizeBytes ? formatBytes(lastCompleted.sizeBytes) : '-',
                schedule: 'Manual',
                encrypted: !!process.env.BACKUP_ENCRYPTION_KEY,
                retentionDays: parseInt(process.env.BACKUP_RETENTION_DAYS) || 30
            });
        } catch (error) {
            return serverError(res, 'Failed to fetch backup status', error);
        }
    },

    initiateBackup: async (req, res) => {
        try {
            if (await OpsEvent.exists({ type: 'backup', status: 'running' })) {
                return res.status(409).json({ success: false, message: 'A backup is already running' });
            }

            const event = await OpsEvent.create({ type: 'backup', reason: 'Manual backup', triggeredBy: ADMIN_ID(req) });
            audit(req, { action: 'CREATE', entityType: 'BACKUP', entityId: event._id });

            // The dump can take minutes, so run it in the background and report via the history
            (async () => {
                const startedAt = Date.now();
                try {
                    await backupService.initialize();
                    const metadata = await backupService.createFullBackup();
                    event.status = 'completed';
                    event.sizeBytes = metadata.compressedSize || metadata.size || 0;
                } catch (backupError) {
                    event.status = 'failed';
                    event.error = backupError.message;
                } finally {
                    event.finishedAt = new Date();
                    event.durationMs = Date.now() - startedAt;
                    await event.save().catch(saveError => logger.error('Failed to save backup event', { error: saveError.message }));
                }
            })();

            res.status(202).json({ message: 'Backup started', eventId: event._id });
        } catch (error) {
            return serverError(res, 'Failed to start backup', error);
        }
    },

    getBackupHistory: async (req, res) => {
        try {
            const events = await OpsEvent.find({ type: 'backup' }).sort({ startedAt: -1 }).limit(50).lean();
            res.status(200).json(events.map(event => ({
                id: event._id,
                date: formatDate(event.startedAt),
                status: event.status,
                size: event.sizeBytes ? formatBytes(event.sizeBytes) : '-',
                duration: formatDuration(event.durationMs),
                error: event.error || undefined
            })));
        } catch (error) {
            return serverError(res, 'Failed to fetch backup history', error);
        }
    },

    initiateFailover: async (req, res) => {
        try {
            const admin = mongoose.connection.db.admin();
            try {
                await admin.command({ replSetGetStatus: 1 });
            } catch (replError) {
                return res.status(400).json({ success: false, message: 'Failover requires a MongoDB replica set; this deployment is standalone' });
            }

            if (await OpsEvent.exists({ type: 'failover', status: 'running' })) {
                return res.status(409).json({ success: false, message: 'A failover is already in progress' });
            }

            const reason = String(req.body?.reason || 'Manual failover requested by administrator').slice(0, 500);
            const event = await OpsEvent.create({ type: 'failover', reason, triggeredBy: ADMIN_ID(req) });
            audit(req, { action: 'SYSTEM_CONFIG', entityType: 'SYSTEM', entityId: event._id, changes: { before: null, after: { failover: reason } } });

            const startedAt = Date.now();
            try {
                // Step the primary down for 60s so a secondary is elected; the driver reconnects to the new primary
                await admin.command({ replSetStepDown: 60, secondaryCatchUpPeriodSecs: 10 });
            } catch (stepDownError) {
                // A successful step down closes the connection, which surfaces as a network error
                const closedByStepDown = /connection|socket|closed|PoolClear/i.test(stepDownError.message);
                if (!closedByStepDown) {
                    event.status = 'failed';
                    event.error = stepDownError.message;
                    event.finishedAt = new Date();
                    event.durationMs = Date.now() - startedAt;
                    await event.save();
                    return res.status(500).json({ success: false, message: `Failover failed: ${stepDownError.message}` });
                }
            }

            event.status = 'completed';
            event.finishedAt = new Date();
            event.durationMs = Date.now() - startedAt;
            await event.save();
            res.status(200).json({ message: 'Failover initiated: the primary stepped down and an election is in progress' });
        } catch (error) {
            return serverError(res, 'Failed to initiate failover', error);
        }
    },

    getFailoverHistory: async (req, res) => {
        try {
            const events = await OpsEvent.find({ type: 'failover' }).sort({ startedAt: -1 }).limit(50).lean();
            res.status(200).json(events.map(event => ({
                id: event._id,
                date: formatDate(event.startedAt),
                reason: event.reason,
                status: event.status,
                duration: formatDuration(event.durationMs)
            })));
        } catch (error) {
            return serverError(res, 'Failed to fetch failover history', error);
        }
    },

    // ----------------------------------------
    // Audit trail
    // ----------------------------------------

    getAuditLogs: async (req, res) => {
        try {
            const limit = Math.min(parseInt(req.query.limit) || 200, MAX_AUDIT_ROWS);
            const logs = await loadAuditLogs(await buildAuditQuery(req.query), limit);

            res.status(200).json(logs.map(log => ({
                id: String(log._id),
                timestamp: log.timestamp,
                user: actorName(log),
                action: describeAction(log),
                resource: log.entityId ? `${log.entityType}/${log.entityId}` : log.entityType,
                ip: log.metadata?.ipAddress || '-',
                status: log.status === 'SUCCESS' ? 'success' : 'failed'
            })));
        } catch (error) {
            return serverError(res, 'Failed to fetch audit logs', error);
        }
    },

    exportAuditLogs: async (req, res) => {
        try {
            const logs = await loadAuditLogs(await buildAuditQuery(req.query), MAX_EXPORT_ROWS);
            audit(req, { action: 'EXPORT', entityType: 'SYSTEM', changes: { before: null, after: { export: 'audit-trail', rows: logs.length } } });

            sendCsv(res, `audit-logs-${new Date().toISOString().split('T')[0]}.csv`,
                ['Sequence', 'Timestamp', 'User', 'Action', 'Resource', 'IP Address', 'Status', 'Details'],
                logs.map(log => [
                    log.sequence || '',
                    new Date(log.timestamp).toISOString(),
                    actorName(log),
                    describeAction(log),
                    log.entityId ? `${log.entityType}/${log.entityId}` : log.entityType,
                    log.metadata?.ipAddress || '',
                    log.status,
                    describeDetails(log)
                ]));
        } catch (error) {
            return serverError(res, 'Failed to export audit logs', error);
        }
    },

    getIntegrityStatus: async (req, res) => {
        try {
            res.status(200).json(lastIntegrityResult || await runIntegrityCheck());
        } catch (error) {
            return serverError(res, 'Failed to read audit integrity status', error);
        }
    },

    verifyIntegrity: async (req, res) => {
        try {
            const result = await runIntegrityCheck();
            audit(req, { action: 'VIEW', entityType: 'SYSTEM', changes: { before: null, after: { integrityCheck: result.status } } });
            res.status(200).json(result);
        } catch (error) {
            return serverError(res, 'Failed to verify audit integrity', error);
        }
    },

    getAuditStatistics: async (req, res) => {
        try {
            const query = await buildAuditQuery(req.query);
            const [total, failed, breakdown] = await Promise.all([
                AuditLog.countDocuments(query),
                AuditLog.countDocuments({ ...query, status: 'FAILED' }),
                AuditLog.aggregate([
                    { $match: query },
                    { $lookup: { from: 'users', localField: 'adminId', foreignField: '_id', as: 'actor' } },
                    {
                        $group: {
                            _id: {
                                $cond: [
                                    { $or: [{ $eq: ['$entityType', 'SYSTEM'] }, { $eq: ['$action', 'SYSTEM_CONFIG'] }] },
                                    'System Events',
                                    { $cond: [{ $in: ['admin', '$actor.role'] }, 'Admin Actions', 'User Actions'] }
                                ]
                            },
                            value: { $sum: 1 }
                        }
                    }
                ])
            ]);

            const order = ['User Actions', 'Admin Actions', 'System Events'];
            const activityBreakdown = order.map(name => ({ name, value: breakdown.find(item => item._id === name)?.value || 0 }));

            res.status(200).json({ total, failed, activityBreakdown });
        } catch (error) {
            return serverError(res, 'Failed to fetch audit statistics', error);
        }
    },

    // ----------------------------------------
    // Security logs
    // ----------------------------------------

    getSecurityLogs: async (req, res) => {
        try {
            const limit = Math.min(parseInt(req.query.limit) || 500, MAX_AUDIT_ROWS);
            const logs = await loadAuditLogs(await buildAuditQuery(req.query), limit);

            res.status(200).json(logs.map(log => ({
                id: String(log._id),
                timestamp: log.timestamp,
                eventType: describeEventType(log),
                user: actorName(log),
                ipAddress: log.metadata?.ipAddress || '-',
                status: log.status,
                details: describeDetails(log)
            })));
        } catch (error) {
            return serverError(res, 'Failed to fetch security logs', error);
        }
    },

    exportSecurityLogs: async (req, res) => {
        try {
            const logs = await loadAuditLogs(await buildAuditQuery(req.query), MAX_EXPORT_ROWS);
            audit(req, { action: 'EXPORT', entityType: 'SYSTEM', changes: { before: null, after: { export: 'security-logs', rows: logs.length } } });

            sendCsv(res, `security-logs-${new Date().toISOString().split('T')[0]}.csv`,
                ['Timestamp', 'Event Type', 'User', 'IP Address', 'Status', 'Details'],
                logs.map(log => [
                    new Date(log.timestamp).toISOString(),
                    describeEventType(log),
                    actorName(log),
                    log.metadata?.ipAddress || '',
                    log.status,
                    describeDetails(log)
                ]));
        } catch (error) {
            return serverError(res, 'Failed to export security logs', error);
        }
    },

    // ----------------------------------------
    // Access controls
    // ----------------------------------------

    getRoles: async (req, res) => {
        try {
            if (await Role.estimatedDocumentCount() === 0) {
                await Role.initializeDefaultRoles();
            }

            const [roles, assigned, adminCount, userCount] = await Promise.all([
                Role.find({}).sort({ level: -1 }).lean(),
                User.aggregate([{ $unwind: '$roles' }, { $group: { _id: '$roles', count: { $sum: 1 } } }]),
                User.countDocuments({ role: 'admin' }),
                User.countDocuments({ role: 'user' })
            ]);
            const assignedCounts = new Map(assigned.map(item => [String(item._id), item.count]));

            // The coarse user/admin switch on User maps onto the built-in System Administrator / Standard User roles
            const legacyCounts = { 'System Administrator': adminCount, 'Standard User': userCount };

            res.status(200).json(roles.map(role => ({
                id: String(role._id),
                name: role.name,
                description: role.description || '',
                level: role.level,
                isSystem: !!role.isSystem,
                permissions: (role.permissions || []).length,
                users: (assignedCounts.get(String(role._id)) || 0) + (role.isSystem ? (legacyCounts[role.name] || 0) : 0),
                createdAt: formatDate(role.createdAt)
            })));
        } catch (error) {
            return serverError(res, 'Failed to fetch roles', error);
        }
    },

    createRole: async (req, res) => {
        try {
            const { name, description, level, permissions, parentRole, requiresMfa } = req.body || {};
            const role = await Role.create({
                name,
                description,
                level,
                permissions: sanitisePermissions(permissions),
                parentRole: parentRole || null,
                requiresMfa: !!requiresMfa,
                isSystem: false
            });
            audit(req, { action: 'CREATE', entityType: 'ROLE', entityId: role._id, changes: { before: null, after: { name: role.name, level: role.level } } });
            res.status(201).json({ id: String(role._id), name: role.name });
        } catch (error) {
            if (error.code === 11000) {
                return res.status(409).json({ success: false, message: 'A role with that name already exists' });
            }
            if (error.name === 'ValidationError') {
                return res.status(400).json({ success: false, message: error.message });
            }
            return serverError(res, 'Failed to create role', error);
        }
    },

    updateRole: async (req, res) => {
        try {
            if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
                return res.status(400).json({ success: false, message: 'Invalid role ID' });
            }

            const role = await Role.findById(req.params.id);
            if (!role) {
                return res.status(404).json({ success: false, message: 'Role not found' });
            }
            if (role.isSystem) {
                return res.status(403).json({ success: false, message: 'System roles cannot be modified' });
            }

            const before = { name: role.name, level: role.level };
            const { name, description, level, permissions, requiresMfa, isActive } = req.body || {};
            if (name !== undefined) role.name = name;
            if (description !== undefined) role.description = description;
            if (level !== undefined) role.level = level;
            if (permissions !== undefined) role.permissions = sanitisePermissions(permissions);
            if (requiresMfa !== undefined) role.requiresMfa = !!requiresMfa;
            if (isActive !== undefined) role.isActive = !!isActive;
            await role.save();

            audit(req, { action: 'UPDATE', entityType: 'ROLE', entityId: role._id, changes: { before, after: { name: role.name, level: role.level } } });
            res.status(200).json({ id: String(role._id), name: role.name });
        } catch (error) {
            if (error.code === 11000) {
                return res.status(409).json({ success: false, message: 'A role with that name already exists' });
            }
            if (error.name === 'ValidationError') {
                return res.status(400).json({ success: false, message: error.message });
            }
            return serverError(res, 'Failed to update role', error);
        }
    },

    deleteRole: async (req, res) => {
        try {
            if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
                return res.status(400).json({ success: false, message: 'Invalid role ID' });
            }

            const role = await Role.findById(req.params.id);
            if (!role) {
                return res.status(404).json({ success: false, message: 'Role not found' });
            }
            if (role.isSystem) {
                return res.status(403).json({ success: false, message: 'System roles cannot be deleted' });
            }

            const assignedUsers = await User.countDocuments({ roles: role._id });
            if (assignedUsers > 0) {
                return res.status(409).json({ success: false, message: `Role is assigned to ${assignedUsers} user(s)` });
            }

            await Role.deleteOne({ _id: role._id });
            audit(req, { action: 'DELETE', entityType: 'ROLE', entityId: role._id, changes: { before: { name: role.name }, after: null } });
            res.status(200).json({ message: 'Role deleted' });
        } catch (error) {
            return serverError(res, 'Failed to delete role', error);
        }
    },

    getPermissions: async (req, res) => {
        try {
            if (await Role.estimatedDocumentCount() === 0) {
                await Role.initializeDefaultRoles();
            }

            const roles = await Role.find({ isActive: true }).select('name permissions').lean();
            const byResource = new Map();
            roles.forEach(role => {
                (role.permissions || []).forEach(permission => {
                    const entry = byResource.get(permission.resource) || { resource: permission.resource, actions: new Set(), roles: new Set() };
                    (permission.actions || []).forEach(action => entry.actions.add(action));
                    entry.roles.add(role.name);
                    byResource.set(permission.resource, entry);
                });
            });

            res.status(200).json([...byResource.values()].map(entry => ({
                resource: entry.resource,
                actions: [...entry.actions],
                roles: [...entry.roles]
            })));
        } catch (error) {
            return serverError(res, 'Failed to fetch permissions', error);
        }
    },

    getSodConstraints: async (req, res) => {
        try {
            if (await Role.estimatedDocumentCount() === 0) {
                await Role.initializeDefaultRoles();
            }

            const roles = await Role.find({ sodConstraints: { $exists: true, $ne: [] } }).select('name sodConstraints').populate('sodConstraints', 'name').lean();
            const seen = new Set();
            const constraints = [];
            roles.forEach(role => {
                (role.sodConstraints || []).forEach(other => {
                    if (!other?._id) return;
                    const pair = [String(role._id), String(other._id)].sort().join(':');
                    if (seen.has(pair)) return;
                    seen.add(pair);
                    constraints.push({
                        id: pair,
                        name: `${role.name} / ${other.name}`,
                        description: `A user cannot hold both "${role.name}" and "${other.name}" (segregation of duties)`
                    });
                });
            });

            res.status(200).json(constraints);
        } catch (error) {
            return serverError(res, 'Failed to fetch segregation of duties constraints', error);
        }
    },

    // ----------------------------------------
    // Performance
    // ----------------------------------------

    getPerformanceMetrics: async (req, res) => {
        try {
            await ensureThresholdsLoaded();
            const sample = opsMonitor.getLatestSample();
            res.status(200).json({
                cpu: sample.cpu,
                memory: sample.memory,
                disk: sample.disk,
                responseTime: sample.responseTime,
                requestsPerSecond: sample.requestsPerSecond,
                errorRate: sample.errorRate,
                uptime: sample.uptime
            });
        } catch (error) {
            return serverError(res, 'Failed to fetch performance metrics', error);
        }
    },

    getPerformanceHistory: async (req, res) => {
        try {
            const minutes = Math.min(Math.max(parseInt(req.query.minutes) || 60, 1), 1440);
            res.status(200).json(opsMonitor.getHistory(minutes).map(sample => ({
                time: new Date(sample.timestamp).toISOString().slice(11, 19),
                timestamp: sample.timestamp,
                cpu: sample.cpu,
                memory: sample.memory,
                responseTime: sample.responseTime,
                requestsPerSecond: sample.requestsPerSecond
            })));
        } catch (error) {
            return serverError(res, 'Failed to fetch performance history', error);
        }
    },

    getAlerts: async (req, res) => {
        try {
            res.status(200).json(opsMonitor.getAlerts().map(({ id, message, severity, timestamp }) => ({ id, message, severity, timestamp })));
        } catch (error) {
            return serverError(res, 'Failed to fetch alerts', error);
        }
    },

    configureAlerts: async (req, res) => {
        try {
            const updates = {};
            for (const key of ['cpu', 'memory', 'disk', 'responseTime', 'errorRate']) {
                if (req.body?.[key] === undefined) continue;
                const value = Number(req.body[key]);
                const max = key === 'responseTime' ? 600000 : 100;
                if (!Number.isFinite(value) || value <= 0 || value > max) {
                    return res.status(400).json({ success: false, message: `${key} threshold must be a number between 0 and ${max}` });
                }
                updates[`alertThresholds.${key}`] = value;
            }
            if (Object.keys(updates).length === 0) {
                return res.status(400).json({ success: false, message: 'No thresholds provided' });
            }

            const settings = await SystemSettings.findOneAndUpdate(
                { key: 'system' },
                { $set: { ...updates, updatedBy: ADMIN_ID(req) }, $setOnInsert: { key: 'system' } },
                { new: true, upsert: true, setDefaultsOnInsert: true }
            );
            clearSystemSettingsCache();
            const thresholds = opsMonitor.setThresholds(settings.alertThresholds.toObject ? settings.alertThresholds.toObject() : settings.alertThresholds);
            thresholdsLoaded = true;
            audit(req, { action: 'SYSTEM_CONFIG', entityType: 'SYSTEM', changes: { before: null, after: { alertThresholds: thresholds } } });

            res.status(200).json(thresholds);
        } catch (error) {
            return serverError(res, 'Failed to configure alerts', error);
        }
    },

    runLoadTest: async (req, res) => {
        if (loadTestRunning) {
            return res.status(409).json({ success: false, message: 'A load test is already running' });
        }

        // Bounded on purpose: this runs inside the API process
        const concurrency = Math.min(Math.max(parseInt(req.body?.concurrency) || 10, 1), 50);
        // Kept under the 30s request timeout in app.js
        const duration = Math.min(Math.max(parseInt(req.body?.duration) || 5, 1), 20);

        loadTestRunning = true;
        try {
            const performanceService = require('../services/performanceService');
            const db = mongoose.connection.db;
            const results = await performanceService.runLoadTest({
                operation: async () => {
                    await db.admin().ping();
                    await User.findOne({}).select('_id').lean();
                },
                concurrency,
                duration,
                rampUp: 1
            });

            const id = crypto.randomBytes(8).toString('hex');
            const summary = {
                id,
                maxUsers: concurrency,
                averageResponseTime: Math.round((results.avgResponseTime || 0) * 100) / 100,
                throughput: Math.round((results.throughput || 0) * 100) / 100,
                errorRate: results.totalRequests > 0 ? Math.round(results.errorRate * 100) / 100 : 0,
                totalRequests: results.totalRequests,
                p95: results.p95 ?? null,
                p99: results.p99 ?? null,
                duration: results.duration,
                completedAt: new Date().toISOString()
            };

            loadTests.set(id, summary);
            if (loadTests.size > 20) {
                loadTests.delete(loadTests.keys().next().value);
            }
            audit(req, { action: 'SYSTEM_CONFIG', entityType: 'SYSTEM', changes: { before: null, after: { loadTest: { concurrency, duration } } } });

            res.status(200).json(summary);
        } catch (error) {
            return serverError(res, 'Load test failed', error);
        } finally {
            loadTestRunning = false;
        }
    },

    getLoadTestResults: async (req, res) => {
        const result = loadTests.get(req.params.id);
        if (!result) {
            return res.status(404).json({ success: false, message: 'Load test not found' });
        }
        res.status(200).json(result);
    },

    // ----------------------------------------
    // System settings
    // ----------------------------------------

    getSystemSettings: async (req, res) => {
        try {
            const settings = await SystemSettings.getSettings();
            res.status(200).json({
                maintenanceMode: settings.maintenanceMode,
                betaFeatures: settings.betaFeatures,
                apiAccess: settings.apiAccess
            });
        } catch (error) {
            return serverError(res, 'Failed to fetch system settings', error);
        }
    },

    updateSystemSettings: async (req, res) => {
        try {
            const updates = {};
            for (const key of ['maintenanceMode', 'betaFeatures', 'apiAccess']) {
                if (req.body?.[key] === undefined) continue;
                if (typeof req.body[key] !== 'boolean') {
                    return res.status(400).json({ success: false, message: `${key} must be true or false` });
                }
                updates[key] = req.body[key];
            }
            if (Object.keys(updates).length === 0) {
                return res.status(400).json({ success: false, message: 'No settings provided' });
            }

            const before = await SystemSettings.getSettings();
            const settings = await SystemSettings.findOneAndUpdate(
                { key: 'system' },
                { $set: { ...updates, updatedBy: ADMIN_ID(req) } },
                { new: true }
            );
            clearSystemSettingsCache();
            audit(req, {
                action: 'SYSTEM_CONFIG',
                entityType: 'SYSTEM',
                changes: {
                    before: { maintenanceMode: before.maintenanceMode, betaFeatures: before.betaFeatures, apiAccess: before.apiAccess },
                    after: updates
                }
            });

            res.status(200).json({
                maintenanceMode: settings.maintenanceMode,
                betaFeatures: settings.betaFeatures,
                apiAccess: settings.apiAccess
            });
        } catch (error) {
            return serverError(res, 'Failed to update system settings', error);
        }
    }
};

/**
 * Only accept well-formed permission entries from the client
 */
function sanitisePermissions(permissions) {
    const allowedActions = ['create', 'read', 'update', 'delete', 'execute', 'manage'];
    const allowedScopes = ['own', 'team', 'department', 'organization', 'all'];
    if (!Array.isArray(permissions)) return [];

    return permissions
        .filter(permission => permission && typeof permission.resource === 'string' && permission.resource.trim())
        .slice(0, 100)
        .map(permission => ({
            resource: permission.resource.trim().slice(0, 100),
            actions: (Array.isArray(permission.actions) ? permission.actions : []).filter(action => allowedActions.includes(action)),
            scope: allowedScopes.includes(permission.scope) ? permission.scope : 'own'
        }));
}

module.exports = adminOpsController;
