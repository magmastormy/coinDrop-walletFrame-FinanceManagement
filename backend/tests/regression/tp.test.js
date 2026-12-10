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

test('third-party integrations', async () => {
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





  const C = require(B + '/controllers/thirdPartyIntegrationController');
  const TP = require(B + '/models/ThirdPartyIntegration');
  const run = async (fn, req) => {
    let out = { status: 200, body: null, err: null };
    const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
    await C[fn]({ user: { userId: String(admin._id), role: 'admin' }, authUserId: String(admin._id), headers: {}, params: {}, query: {}, body: {}, path: '/x', method: 'POST', ...req }, res, (e) => { out.err = e; });
    return out;
  };
  let r = await run('createIntegration', { body: { type: 'payment_gateway', provider: 'Stripe', name: 'Stripe live', credentials: { apiKey: 'sk_live_abc' }, isDeleted: true, status: 'active' } });
  ok(r.status === 201 && !r.err, 'create integration', JSON.stringify(r.err && r.err.message) + JSON.stringify(r.body).slice(0, 200));
  const id = String(r.body.data._id);
  const dump = JSON.stringify(r.body);
  ok(!/sk_live_abc/.test(dump) && !('encryptedCredentials' in r.body.data) && r.body.data.hasCredentials === true, 'create response carries no credential material', dump.slice(0, 400));
  ok(!r.body.data.encryptionMetadata || !('encryptedDEK' in r.body.data.encryptionMetadata), 'wrapped key not returned');
  r = await run('getIntegrationDetails', { params: { id } });
  ok(r.status === 200 && !('encryptedCredentials' in r.body.data) && r.body.data.hasCredentials === true, 'details hide ciphertext', JSON.stringify(r.body).slice(0, 300));
  r = await run('listIntegrations', { query: { provider: '((' } });
  ok(r.status === 200 && !r.err && r.body.data.integrations.length === 0, 'regex characters in provider no longer crash', JSON.stringify(r.err && r.err.message));
  r = await run('listIntegrations', { query: { provider: 'stri', sortBy: 'encryptedCredentials', limit: '500', page: '-4' } });
  ok(r.status === 200 && !r.err && r.body.data.integrations.length === 1 && !('encryptedCredentials' in r.body.data.integrations[0]), 'list hides ciphertext and survives bad sort/paging', JSON.stringify(r.err && r.err.message) + JSON.stringify(r.body).slice(0, 200));
  ok(r.body.data.pagination.limit === 100 && r.body.data.pagination.page === 1, 'paging clamped', JSON.stringify(r.body.data.pagination));
  r = await run('updateIntegration', { params: { id }, body: { name: 'Stripe renamed', isDeleted: true, status: 'error', updatedBy: 'x', encryptedCredentials: 'zzz', credentials: { apiKey: 'sk_live_new' } } });
  const row = await TP.findById(id).select('+credentials');
  ok(r.status === 200 && row.name === 'Stripe renamed' && row.isDeleted === false && row.status !== 'error' && row.encryptedCredentials !== 'zzz', 'update only touches allowed fields', JSON.stringify(r.err && r.err.message) + JSON.stringify(row).slice(0, 200));
  r = await run('viewCredentials', { params: { id } });
  ok(r.body && r.body.data.credentials.apiKey === 'sk_live_new', 'credentials still decrypt after update (view endpoint)', JSON.stringify(r.err && r.err.message) + JSON.stringify(r.body));
  r = await run('testIntegration', { params: { id } });
  ok(r.status === 200 && r.body.data.testResult.status === 'success' && /not contacted/.test(r.body.data.testResult.details) && !('encryptedCredentials' in r.body.data.integration), 'test is an honest configuration check', JSON.stringify(r.err && r.err.message) + JSON.stringify(r.body).slice(0, 300));
  const bare = await TP.create({ type: 'analytics', provider: 'Nobody', name: 'No creds' });
  r = await run('testIntegration', { params: { id: String(bare._id) } });
  ok(r.body.data.testResult.status === 'error', 'integration without credentials fails the check', JSON.stringify(r.body).slice(0, 300));
  r = await run('updateIntegrationStatus', { params: { id }, body: { isEnabled: 'false' } });
  ok(r.status === 200 && r.body.data.isEnabled === false, 'string "false" no longer enables', JSON.stringify(r.err && r.err.message) + JSON.stringify(r.body).slice(0, 200));
  r = await run('rotateKeys', { params: { id } });
  ok(r.status === 200, 'rotate keys works', JSON.stringify(r.err && r.err.message));
  r = await run('viewCredentials', { params: { id } });
  ok(r.body && r.body.data.credentials.apiKey === 'sk_live_new', 'credentials intact after rotation', JSON.stringify(r.err && r.err.message));
  r = await run('deleteIntegration', { params: { id } });
  ok(r.status === 200, 'delete integration', JSON.stringify(r.err && r.err.message));
  r = await run('getIntegrationDetails', { params: { id } });
  ok(r.err && r.err.statusCode === 404, 'deleted integration is gone', JSON.stringify(r.err && r.err.message));

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
