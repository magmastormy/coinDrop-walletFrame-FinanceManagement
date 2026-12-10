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

test('AI controller', async () => {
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


  const Category = require(B + '/models/Category'), Transaction = require(B + '/models/Transaction'), CategoryAIPattern = require(B + '/models/CategoryAIPattern');
  const ta = mk(user), tb = mk(admin);
  const mkCat = (u, name) => Category.create({ userId: u._id, name, type: 'expense' });
  const aCoffee = await mkCat(user, 'Coffee shops'), aFuel = await mkCat(user, 'Fuel');
  const bCafe = await mkCat(admin, 'Cafe drinks'), bRent = await mkCat(admin, 'Rent');
  const S = '/api/categories/auto-categorize';

  // ---- isolation under concurrency
  const reqs = [];
  for (let i = 0; i < 12; i++) {
    reqs.push(call('POST', `${S}/suggest`, { description: 'coffee shops' }, ta).then(r => ['A', r]));
    reqs.push(call('POST', `${S}/suggest`, { description: 'cafe drinks' }, tb).then(r => ['B', r]));
  }
  const results = await Promise.all(reqs);
  const ownA = new Set([String(aCoffee._id), String(aFuel._id)]), ownB = new Set([String(bCafe._id), String(bRent._id)]);
  const leaked = results.filter(([who, r]) => r.status !== 200 || (r.json && r.json.categoryId && !(who === 'A' ? ownA : ownB).has(String(r.json.categoryId))));
  ok(leaked.length === 0, 'concurrent suggestions never return another user\'s category', JSON.stringify(leaked.slice(0, 2).map(([w, r]) => [w, r.status, r.text])));
  ok(results.filter(([w, r]) => w === 'A' && r.json && String(r.json.categoryId) === String(aCoffee._id)).length === 12, 'A always gets A\'s matching category');
  ok(results.filter(([w, r]) => w === 'B' && r.json && String(r.json.categoryId) === String(bCafe._id)).length === 12, 'B always gets B\'s matching category');
  let r = await call('POST', `${S}/suggest`, {}, ta);
  ok(r.status === 400, 'suggest without description is 400 (was 500)', r.status + r.text);

  // ---- learning is per user
  r = await call('POST', `${S}/train`, { transactions: [{ description: 'Blue Bottle', category: String(aFuel._id) }, { description: 'Hacked', category: String(bRent._id) }] }, ta);
  ok(r.status === 200, 'train works', r.status + r.text);
  ok(!(await CategoryAIPattern.findOne({ description: 'hacked' })), "cannot teach a pattern for another user's category");
  r = await call('POST', `${S}/train`, { transactions: [{ description: 'Blue Bottle', category: String(bRent._id) }] }, tb);
  ok(r.status === 200, 'B trains the same description');
  ok(await CategoryAIPattern.countDocuments({ description: 'blue bottle' }) === 2, 'same description kept separately per user (was globally unique)', String(await CategoryAIPattern.countDocuments({ description: 'blue bottle' })));
  r = await call('POST', `${S}/suggest`, { description: 'Blue Bottle' }, ta);
  ok(r.json && String(r.json.categoryId) === String(aFuel._id) && r.json.confidence === 1, "A's learned pattern is A's", r.text);
  r = await call('POST', `${S}/suggest`, { description: 'Blue Bottle' }, tb);
  ok(r.json && String(r.json.categoryId) === String(bRent._id), "B's learned pattern is B's", r.text);
  r = await call('POST', `${S}/train`, { transactions: 'nope' }, ta);
  ok(r.status === 400, 'train with bad payload is 400 (was 500)', r.status);
  const catA = await Category.findById(aFuel._id);
  ok(catA.patterns.length === 1 && catA.patterns[0].pattern === 'Blue Bottle', 'train now persists category patterns (silently dropped before)', JSON.stringify(catA.patterns));
  r = await call('POST', `${S}/train`, { transactions: [{ description: 'Blue Bottle', category: String(aFuel._id) }] }, ta);
  ok((await Category.findById(aFuel._id)).patterns.length === 1, 'training twice does not duplicate patterns');

  // ---- patterns endpoint (lookup used the wrong field)
  const w = await Wallet.create({ userId: user._id, name: 'Main', type: 'bank', balance: 100, currency: 'USD' });
  const tx = await Transaction.create({ userId: user._id, walletId: w._id, type: 'expense', amount: 5, categoryId: aCoffee._id, description: 'Morning latte' });
  r = await call('GET', '/api/categories/patterns', null, ta);
  ok(r.status === 200 && r.json['Morning latte'] && String(r.json['Morning latte'].categoryId) === String(aCoffee._id), 'GET /patterns reflects categorised transactions', r.text);
  r = await call('POST', `${S}/patterns`, { categoryId: String(aCoffee._id), patterns: [{ pattern: ' espresso ', confidence: 5 }, { nope: 1 }] }, ta);
  ok(r.status === 200 && (await Category.findById(aCoffee._id)).patterns.length === 1, 'update patterns stores cleaned patterns', r.text);
  ok((await Category.findById(aCoffee._id)).patterns[0].confidence === 1 && (await Category.findById(aCoffee._id)).patterns[0].pattern === 'espresso', 'pattern trimmed and confidence clamped');
  r = await call('POST', `${S}/patterns`, { categoryId: String(bRent._id), patterns: [{ pattern: 'x' }] }, ta);
  ok(r.status === 404, "cannot edit another user's category patterns", r.status);

  // ---- batch categorise
  r = await call('POST', `${S}/batch`, { transactionIds: [String(tx._id)], categoryId: String(bRent._id) }, ta);
  ok(r.status === 404 && String((await Transaction.findById(tx._id)).categoryId) === String(aCoffee._id), "cannot move transactions into another user's category", r.status + r.text);
  r = await call('POST', `${S}/batch`, { transactionIds: ['not-an-id'], categoryId: String(aFuel._id) }, ta);
  ok(r.status === 400, 'invalid transaction ids are 400', r.status);
  r = await call('POST', `${S}/batch`, { transactionIds: [String(tx._id)], categoryId: String(aFuel._id) }, ta);
  ok(r.status === 200 && r.json.modifiedCount === 1 && String((await Transaction.findById(tx._id)).categoryId) === String(aFuel._id), 'batch categorise own category works', r.text);

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
