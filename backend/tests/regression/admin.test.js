// Ported from the regression suites used while fixing bugs: every check runs against a real
// (in-memory) MongoDB through the Express app, so no database setup is needed.
const path = require('path');
const B = path.resolve(__dirname, '..', '..');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

let pass = 0, fail = 0;
const failures = [];
const ok = (c, n, e = '') => { c ? pass++ : fail++; if (!c) failures.push(`${n}  -> ${String(e).slice(0, 400)}`); };

process.chdir(B);

test('admin endpoints', async () => {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'admin_test' });
  const User = require(B + '/models/User'), AuditLog = require(B + '/models/AuditLog'), Role = require(B + '/models/Role'), Wallet = require(B + '/models/Wallet');
  const app = require(B + '/app');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = await User.create({ username: 'boss', email: 'boss@example.com', password: 'Passw0rd@Passw0rd', firstName: 'B', lastName: 'S', role: 'admin' });
  const user = await User.create({ username: 'joe', email: 'joe@example.com', password: 'Passw0rd@Passw0rd', firstName: 'J', lastName: 'O' });
  const mk = (u) => jwt.sign({ userId: u._id.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const at = mk(admin), ut = mk(user);
  const call = async (m, p, body, tok = at, raw = false) => {
    const res = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: res.status, json, text, headers: res.headers };
  };

  // --- access control
  let r = await call('GET', '/api/admin/access-controls/roles', null, ut);
  ok(r.status === 403, 'non-admin blocked from roles', r.status);
  r = await call('GET', '/api/admin/access-controls/roles', null, null);
  ok(r.status === 401, 'anonymous blocked', r.status);

  // seal + audit trail: generate real audit entries through the API
  const w = await Wallet.create({ userId: user._id, name: 'Wallet A', type: 'bank', balance: 100, currency: 'USD' });
  r = await call('POST', '/api/wallets', { name: 'Second', type: 'cash', balance: 5, currency: 'USD' }, ut);
  ok(r.status === 201, 'user creates wallet', r.text);
  await new Promise(x => setTimeout(x, 300));
  let logs = await AuditLog.find({ adminId: user._id }).lean();
  ok(logs.length >= 1 && logs[0].entityType === 'WALLET' && logs[0].action === 'CREATE', 'wallet creation is now recorded in the audit trail', JSON.stringify(logs));
  ok(logs[0].sequence >= 1 && /^[0-9a-f]{64}$/.test(logs[0].hash), 'audit entry is sealed (sequence + hash)', JSON.stringify(logs[0]));
  r = await call('POST', '/api/auth/login', { email: 'joe@example.com', password: 'Passw0rd@Passw0rd' }, null);
  r = await call('POST', '/api/auth/login', { email: 'joe@example.com', password: 'Wrong@Passw0rd1' }, null);
  await new Promise(x => setTimeout(x, 300));

  r = await call('GET', '/api/admin/audit-trail/logs');
  ok(r.status === 200 && Array.isArray(r.json) && r.json.length >= 3, 'audit-trail logs list', r.text);
  ok(r.json[0].user && r.json[0].action && r.json[0].status && ['success', 'failed'].includes(r.json[0].status) && r.json[0].ip, 'audit log row has UI fields', JSON.stringify(r.json[0]));
  r = await call('GET', '/api/admin/audit-trail/logs?action=Login attempted&status=failed');
  ok(r.status === 200 && r.json.length === 1 && r.json[0].action === 'Login attempted', 'filter by action phrase + status', r.text);
  r = await call('GET', '/api/admin/audit-trail/logs?user=joe');
  ok(r.json.length >= 3 && r.json.every(l => l.user === 'joe'), 'filter by user', r.text);
  r = await call('GET', '/api/admin/audit-trail/export?action=CREATE');
  ok(r.status === 200 && /text\/csv/.test(r.headers.get('content-type')) && r.text.split('\n')[0].includes('Timestamp'), 'audit export is CSV', r.text.slice(0, 200));

  r = await call('GET', '/api/admin/audit-trail/integrity');
  ok(r.status === 200 && r.json.tamperDetected === false && r.json.status === 'Verified' && r.json.entriesChecked >= 3, 'integrity verified on clean chain', r.text);
  // tamper: edit an entry directly in the DB
  const victim = await AuditLog.findOne({ adminId: user._id, action: 'CREATE' });
  await AuditLog.collection.updateOne({ _id: victim._id }, { $set: { status: 'FAILED' } });
  r = await call('POST', '/api/admin/audit-trail/integrity/verify');
  ok(r.json.tamperDetected === true && r.json.issues.some(i => i.type === 'modified_entry'), 'edited entry is detected', r.text);
  await AuditLog.collection.updateOne({ _id: victim._id }, { $set: { status: 'SUCCESS' } });
  // tamper: delete an entry in the middle
  const all = await AuditLog.find({ sequence: { $exists: true } }).sort({ sequence: 1 }).lean();
  await AuditLog.collection.deleteOne({ _id: all[1]._id });
  r = await call('POST', '/api/admin/audit-trail/integrity/verify');
  ok(r.json.tamperDetected === true && r.json.issues.some(i => i.type === 'missing_entries'), 'deleted entry is detected as a gap', r.text);
  await AuditLog.collection.insertOne(all[1]);
  r = await call('POST', '/api/admin/audit-trail/integrity/verify');
  ok(r.json.tamperDetected === false, 'restored chain verifies again', r.text);

  r = await call('GET', '/api/admin/audit/statistics');
  ok(r.status === 200 && r.json.activityBreakdown.length === 3 && r.json.total >= 3, 'audit statistics', r.text);

  // --- security logs
  r = await call('GET', '/api/admin/security/logs?eventType=USER_LOGIN');
  ok(r.status === 200 && r.json.length === 2 && r.json.some(l => l.status === 'FAILED'), 'security logs filter by USER_LOGIN', r.text);
  ok(r.json[0].eventType && r.json[0].ipAddress && r.json[0].details, 'security log row has UI fields', JSON.stringify(r.json[0]));
  r = await call('GET', '/api/admin/security/logs/export');
  ok(r.status === 200 && /text\/csv/.test(r.headers.get('content-type')), 'security export csv');
  r = await call('GET', '/api/admin/security/logs?startDate=2999-01-01');
  ok(r.json.length === 0, 'future start date yields nothing');

  // --- roles
  r = await call('GET', '/api/admin/access-controls/roles');
  ok(r.status === 200 && r.json.length === 7 && r.json.every(x => typeof x.permissions === 'number' && typeof x.users === 'number'), 'default roles seeded', r.text.slice(0, 300));
  ok(r.json.find(x => x.name === 'System Administrator').users === 1 && r.json.find(x => x.name === 'Standard User').users === 1, 'legacy admin/user counts mapped');
  r = await call('POST', '/api/admin/access-controls/roles', { name: 'Support Agent', description: 'Helps users', level: 30, permissions: [{ resource: 'tickets', actions: ['read', 'hack'], scope: 'team' }], isSystem: true });
  ok(r.status === 201, 'create role', r.text);
  const roleId = r.json.id;
  ok((await Role.findById(roleId)).isSystem === false, 'client cannot create system role');
  r = await call('POST', '/api/admin/access-controls/roles', { name: 'Support Agent', level: 30 });
  ok(r.status === 409, 'duplicate role name 409', r.text);
  r = await call('POST', '/api/admin/access-controls/roles', { name: 'X', level: 500 });
  ok(r.status === 400, 'invalid role rejected', r.text);
  r = await call('PUT', `/api/admin/access-controls/roles/${roleId}`, { description: 'Updated', level: 35 });
  ok(r.status === 200, 'update role', r.text);
  const sysRole = await Role.findOne({ name: 'Auditor' });
  r = await call('PUT', `/api/admin/access-controls/roles/${sysRole._id}`, { level: 99 });
  ok(r.status === 403, 'system role cannot be edited', r.text);
  r = await call('DELETE', `/api/admin/access-controls/roles/${sysRole._id}`);
  ok(r.status === 403, 'system role cannot be deleted', r.text);
  await User.updateOne({ _id: user._id }, { $push: { roles: roleId } });
  r = await call('DELETE', `/api/admin/access-controls/roles/${roleId}`);
  ok(r.status === 409, 'role with users cannot be deleted', r.text);
  await User.updateOne({ _id: user._id }, { $set: { roles: [] } });
  r = await call('DELETE', `/api/admin/access-controls/roles/${roleId}`);
  ok(r.status === 200, 'delete unused role', r.text);
  r = await call('GET', '/api/admin/access-controls/permissions');
  ok(r.status === 200 && r.json.length > 3 && r.json.every(p => p.resource && Array.isArray(p.actions)), 'permissions list', r.text.slice(0, 200));
  r = await call('GET', '/api/admin/access-controls/sod-constraints');
  ok(r.status === 200 && r.json.length === 2 && r.json[0].name && r.json[0].description, 'SoD constraints deduped', r.text);

  // --- performance
  r = await call('GET', '/api/admin/performance/metrics');
  ok(r.status === 200 && ['cpu', 'memory', 'responseTime', 'requestsPerSecond'].every(k => typeof r.json[k] === 'number'), 'performance metrics', r.text);
  r = await call('GET', '/api/admin/performance/history');
  ok(r.status === 200 && Array.isArray(r.json) && r.json.length >= 1 && r.json[0].time, 'performance history', r.text);
  r = await call('PUT', '/api/admin/performance/alerts/configure', { cpu: 0.5 });
  ok(r.status === 200 && r.json.cpu === 0.5, 'configure alert thresholds', r.text);
  r = await call('PUT', '/api/admin/performance/alerts/configure', { cpu: 500 });
  ok(r.status === 400, 'invalid threshold rejected', r.text);
  r = await call('GET', '/api/admin/performance/alerts');
  ok(r.status === 200 && Array.isArray(r.json), 'alerts list', r.text);
  r = await call('POST', '/api/admin/performance/load-test', { concurrency: 5, duration: 1 });
  ok(r.status === 200 && r.json.maxUsers === 5 && r.json.throughput > 0 && r.json.errorRate === 0 && r.json.id, 'load test runs and returns summary', r.text);
  const lt = r.json.id;
  r = await call('GET', `/api/admin/performance/load-test/${lt}`);
  ok(r.status === 200 && r.json.id === lt, 'load test retrievable');
  r = await call('GET', '/api/admin/performance/load-test/nope');
  ok(r.status === 404, 'unknown load test 404');
  r = await call('POST', '/api/admin/performance/load-test', { concurrency: 99999, duration: 99999 });
  ok(r.status === 200 && r.json.maxUsers === 50 && r.json.duration <= 22, 'load test bounds enforced', r.text.slice(0, 200));

  // --- disaster recovery (standalone mongo)
  r = await call('GET', '/api/admin/disaster-recovery/replica-set');
  ok(r.status === 200 && r.json.mode === 'standalone' && r.json.members.length === 1 && r.json.members[0].host, 'replica-set status on standalone', r.text);
  r = await call('POST', '/api/admin/disaster-recovery/failover');
  ok(r.status === 400, 'failover refused without replica set', r.text);
  r = await call('GET', '/api/admin/disaster-recovery/backup');
  ok(r.status === 200 && r.json.status === 'No backups yet', 'backup status before any backup', r.text);
  r = await call('POST', '/api/admin/disaster-recovery/backup');
  ok(r.status === 202, 'backup accepted', r.text);
  await new Promise(x => setTimeout(x, 2500));
  r = await call('GET', '/api/admin/disaster-recovery/backup-history');
  ok(r.status === 200 && r.json.length === 1 && ['failed', 'completed'].includes(r.json[0].status) && r.json[0].date && r.json[0].duration, 'backup attempt recorded in history', r.text);
  console.log('   backup outcome:', r.json[0].status, r.json[0].error || '');
  r = await call('GET', '/api/admin/disaster-recovery/failover-history');
  ok(r.status === 200 && Array.isArray(r.json), 'failover history');

  // --- system settings + maintenance mode
  r = await call('GET', '/api/admin/system/settings');
  ok(r.status === 200 && r.json.maintenanceMode === false && r.json.betaFeatures === true, 'system settings defaults', r.text);
  r = await call('PUT', '/api/admin/system/settings', { maintenanceMode: 'yes' });
  ok(r.status === 400, 'non-boolean setting rejected');
  r = await call('PUT', '/api/admin/system/settings', { maintenanceMode: true });
  ok(r.status === 200 && r.json.maintenanceMode === true, 'enable maintenance mode', r.text);
  r = await call('GET', '/api/wallets', null, ut);
  ok(r.status === 503 && r.headers.get('retry-after'), 'users get 503 during maintenance', r.status);
  r = await call('GET', '/api/admin/system/settings');
  ok(r.status === 200, 'admin console still works during maintenance');
  r = await call('POST', '/api/auth/login', { email: 'joe@example.com', password: 'Passw0rd@Passw0rd' }, null);
  ok(r.status === 200, 'login still works during maintenance', r.status);
  r = await call('PUT', '/api/admin/system/settings', { maintenanceMode: false, apiAccess: false });
  ok(r.status === 200, 'disable maintenance, disable API access');
  await new Promise(x => setTimeout(x, 16000)); // settings cache TTL on other paths is cleared on write, so this is only a safety margin
  r = await call('GET', '/api/wallets', null, ut);
  ok(r.status === 200, 'users can use the app again', r.status);
  r = await call('GET', '/api/integrations', null, ut);
  ok(r.status === 403, 'integrations blocked when API access is off', r.status);
  r = await call('GET', '/api/admin/audit-trail/logs?action=System settings updated');
  ok(r.json.length >= 2, 'settings changes are audited', r.text.slice(0, 200));

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
