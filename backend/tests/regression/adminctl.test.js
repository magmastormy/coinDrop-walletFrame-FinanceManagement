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

test('admin user management', async () => {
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


  const Category = require(B + '/models/Category'), Transaction = require(B + '/models/Transaction');
  const A = '/api/admin';
  let r = await call('POST', `${A}/users`, { username: 'newbie', email: 'newbie@example.com', password: 'Passw0rd@Passw0rd', firstName: 'New', lastName: 'Bie' });
  ok(r.status === 201, 'admin can create a user', r.status + r.text);
  r = await call('POST', '/api/auth/login', { email: 'newbie@example.com', password: 'Passw0rd@Passw0rd' }, null);
  ok(r.status === 200, 'created user can log in with the password that was set (single hash)', r.status + r.text);
  const newbieId = (await User.findOne({ username: 'newbie' }))._id.toString();
  const newbieToken = r.json.token || r.json.accessToken || (r.json.tokens && r.json.tokens.accessToken);
  r = await call('POST', `${A}/users`, { username: 'weak', email: 'weak@example.com', password: 'weakpass', firstName: 'W', lastName: 'K' });
  ok(r.status === 400, 'weak password rejected', r.status);
  r = await call('POST', `${A}/users`, { username: 'newbie', email: 'other@example.com', password: 'Passw0rd@Passw0rd', firstName: 'N', lastName: 'B' });
  ok(r.status === 409, 'duplicate username is 409', r.status);

  r = await call('GET', `${A}/users?search=${encodeURIComponent('(((')}`);
  ok(r.status === 200, 'regex characters in search no longer crash (was 500)', r.status + r.text);
  r = await call('GET', `${A}/users?search=newb`);
  ok(r.status === 200 && r.json.data.users.length === 1 && r.json.data.users[0].username === 'newbie', 'search finds users', r.text.slice(0, 200));
  r = await call('GET', `${A}/users?sortBy=password&limit=100`);
  ok(r.status === 200 && r.json.data.pagination.page === 1, 'sort field whitelisted (no password ordering)', r.status + r.text.slice(0, 200));

  r = await call('PUT', `${A}/users/${newbieId}`, { firstName: 'Renamed', loginAttempts: 99, tokens: [{ token: 'x' }], isDeleted: true });
  const nu = await User.findById(newbieId);
  ok(r.status === 200 && nu.firstName === 'Renamed' && nu.loginAttempts === 0 && !nu.isDeleted && nu.tokens.length <= 1, 'update only touches allowed fields', r.status + r.text.slice(0, 200));
  r = await call('PUT', `${A}/users/${admin._id}`, { role: 'user' });
  ok(r.status === 400, 'admin cannot change their own role', r.status);
  r = await call('DELETE', `${A}/users/${admin._id}`);
  ok(r.status === 400, 'admin cannot delete themselves', r.status);

  r = await call('DELETE', `${A}/users/${newbieId}`);
  ok(r.status === 200, 'delete user', r.status + r.text);
  const gone = await User.findById(newbieId);
  ok(gone.isDeleted === true && gone.deletedAt && String(gone.deletedBy) === String(admin._id), 'soft delete is actually stored (was silently dropped)');
  r = await call('POST', '/api/auth/login', { email: 'newbie@example.com', password: 'Passw0rd@Passw0rd' }, null);
  ok(r.status === 401, 'deleted user can no longer log in', r.status);
  if (newbieToken) { r = await call('GET', '/api/wallets', null, newbieToken); ok(r.status === 401, 'their existing token stops working', r.status); }
  r = await call('GET', `${A}/users?search=newb`);
  ok(r.json.data.users.length === 0, 'deleted users are hidden from the list');
  r = await call('GET', `${A}/users?search=newb&includeDeleted=true`);
  ok(r.json.data.users.length === 1, 'includeDeleted shows them');

  // transactions
  const w = await Wallet.create({ userId: user._id, name: 'Main', type: 'bank', balance: 100, currency: 'USD' });
  const cat = await Category.create({ userId: user._id, name: 'Food', type: 'expense' });
  const t1 = await Transaction.create({ userId: user._id, walletId: w._id, type: 'expense', amount: 30, categoryId: cat._id, description: 'lunch' });
  await Transaction.create({ userId: user._id, walletId: w._id, type: 'income', amount: 100, description: 'pay' });
  r = await call('GET', `${A}/transactions?category=${cat._id}`);
  ok(r.status === 200 && r.json.data.transactions.length === 1, 'category filter works (queried a field that does not exist)', r.status + r.text.slice(0, 200));
  r = await call('GET', `${A}/transactions?startDate=garbage`);
  ok(r.status === 400, 'invalid date is 400 (was 500)', r.status);
  r = await call('GET', `${A}/transactions/${t1._id}`);
  ok(r.status === 200 && r.json.data, 'transaction details load (populate of missing paths threw)', r.status + r.text.slice(0, 200));
  r = await call('GET', `${A}/transactions/statistics?userId=${user._id}`);
  ok(r.status === 200 && r.json.data.totals.expense && r.json.data.totals.expense.totalAmount === 30, 'statistics userId filter works', r.status + r.text.slice(0, 300));
  ok(r.json.data.categoryBreakdown.some(c => c.category.name === 'Food'), 'statistics category breakdown has real names', JSON.stringify(r.json.data.categoryBreakdown));

  r = await call('GET', `${A}/system/metrics`);
  ok(r.status === 200 && r.json.data.requests.total > 0 && /^\d/.test(r.json.data.performance.cpuUsage), 'system metrics have real request counts', r.status + r.text.slice(0, 300));

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
