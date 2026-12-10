const os = require('os');
const fs = require('fs');
const logger = require('./logger');

const SAMPLE_INTERVAL_MS = 30000;
const MAX_SAMPLES = 120; // one hour at the default interval
const MAX_ALERTS = 100;
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;

const DEFAULT_THRESHOLDS = { cpu: 80, memory: 85, disk: 90, responseTime: 1000, errorRate: 5 };

const samples = [];
const alerts = [];
const lastAlertAt = new Map();
let windowStats = { count: 0, errors: 0, totalMs: 0, startedAt: Date.now() };
let previousCpu = null;
let timer = null;
let thresholds = { ...DEFAULT_THRESHOLDS };
let alertCounter = 0;

const readCpuTimes = () => {
    let idle = 0;
    let total = 0;
    for (const cpu of os.cpus()) {
        for (const type of Object.keys(cpu.times)) {
            total += cpu.times[type];
        }
        idle += cpu.times.idle;
    }
    return { idle, total };
};

const readCpuPercent = () => {
    const current = readCpuTimes();
    const previous = previousCpu || { idle: 0, total: 0 };
    previousCpu = current;

    const totalDelta = current.total - previous.total;
    if (totalDelta <= 0) {
        return 0;
    }
    return Math.round((1 - (current.idle - previous.idle) / totalDelta) * 1000) / 10;
};

const readDiskPercent = () => {
    try {
        const stats = fs.statfsSync(process.cwd());
        if (!stats.blocks) {
            return 0;
        }
        return Math.round((1 - stats.bavail / stats.blocks) * 1000) / 10;
    } catch (error) {
        return 0;
    }
};

const readMemoryPercent = () => {
    return Math.round((1 - os.freemem() / os.totalmem()) * 1000) / 10;
};

/**
 * Express middleware that records request volume, errors and latency for the performance dashboard
 */
const totals = { requests: 0, errors: 0 };

const requestTracker = (req, res, next) => {
    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
        totals.requests++;
        if (res.statusCode >= 500) {
            totals.errors++;
        }
        windowStats.count++;
        windowStats.totalMs += Number(process.hrtime.bigint() - startedAt) / 1e6;
        if (res.statusCode >= 500) {
            windowStats.errors++;
        }
    });
    next();
};

const raiseAlert = (type, message, severity) => {
    const last = lastAlertAt.get(type) || 0;
    if (Date.now() - last < ALERT_COOLDOWN_MS) {
        return;
    }
    lastAlertAt.set(type, Date.now());
    alerts.unshift({ id: `alert-${++alertCounter}`, type, message, severity, timestamp: new Date().toISOString() });
    alerts.length = Math.min(alerts.length, MAX_ALERTS);
    logger.warn(`Performance alert: ${message}`);
};

const checkThresholds = (sample) => {
    const checks = [
        ['cpu', sample.cpu, thresholds.cpu, '%', 'CPU usage'],
        ['memory', sample.memory, thresholds.memory, '%', 'Memory usage'],
        ['disk', sample.disk, thresholds.disk, '%', 'Disk usage'],
        ['responseTime', sample.responseTime, thresholds.responseTime, 'ms', 'Average response time'],
        ['errorRate', sample.errorRate, thresholds.errorRate, '%', 'Server error rate']
    ];

    for (const [type, value, limit, unit, label] of checks) {
        if (value > limit) {
            raiseAlert(type, `${label} is ${value}${unit} (threshold ${limit}${unit})`, value > limit * 1.2 ? 'error' : 'warning');
        }
    }
};

/**
 * Take a sample of system and request metrics and reset the request window
 */
const takeSample = () => {
    const now = Date.now();
    const seconds = Math.max((now - windowStats.startedAt) / 1000, 1);
    const sample = {
        timestamp: new Date(now).toISOString(),
        cpu: readCpuPercent(),
        memory: readMemoryPercent(),
        disk: readDiskPercent(),
        responseTime: windowStats.count > 0 ? Math.round((windowStats.totalMs / windowStats.count) * 10) / 10 : 0,
        requestsPerSecond: Math.round((windowStats.count / seconds) * 100) / 100,
        errorRate: windowStats.count > 0 ? Math.round((windowStats.errors / windowStats.count) * 1000) / 10 : 0,
        uptime: Math.round(process.uptime())
    };

    windowStats = { count: 0, errors: 0, totalMs: 0, startedAt: now };
    samples.push(sample);
    if (samples.length > MAX_SAMPLES) {
        samples.shift();
    }
    checkThresholds(sample);
    return sample;
};

const startMonitor = () => {
    if (timer) {
        return;
    }
    readCpuPercent(); // establish the CPU baseline
    timer = setInterval(takeSample, SAMPLE_INTERVAL_MS);
    timer.unref();
};

const stopMonitor = () => {
    if (timer) {
        clearInterval(timer);
        timer = null;
    }
};

const getLatestSample = () => samples[samples.length - 1] || takeSample();

const getHistory = (minutes = 60) => {
    const since = Date.now() - minutes * 60 * 1000;
    return samples.filter(sample => new Date(sample.timestamp).getTime() >= since);
};

const getAlerts = () => alerts.slice();

const setThresholds = (next = {}) => {
    thresholds = { ...DEFAULT_THRESHOLDS, ...thresholds, ...next };
    return { ...thresholds };
};

const getThresholds = () => ({ ...thresholds });

module.exports = {
    requestTracker,
    startMonitor,
    stopMonitor,
    getLatestSample,
    getTotals: () => ({ ...totals }),
    getHistory,
    getAlerts,
    getThresholds,
    setThresholds
};
