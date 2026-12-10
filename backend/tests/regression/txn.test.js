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

test('transactions', async () => {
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



  const Category = require(B + '/models/Category'), Transaction = require(B + '/models/Transaction'), Budget = require(B + '/models/Budget');
  const other = await User.create({ username: 'eve', email: 'eve@example.com', password: 'Passw0rd@Passw0rd', firstName: 'E', lastName: 'V' });
  const ot = mk(other);
  const w1 = await Wallet.create({ userId: user._id, name: 'Main', balance: 1000, type: 'cash' });
  const w2 = await Wallet.create({ userId: user._id, name: 'Spare', balance: 50, type: 'cash' });
  const ow = await Wallet.create({ userId: other._id, name: 'Eves', balance: 500, type: 'cash' });
  const food = await Category.create({ userId: user._id, name: 'Food', type: 'expense' });
  const fun = await Category.create({ userId: user._id, name: 'Fun', type: 'expense' });
  const oc = await Category.create({ userId: other._id, name: 'EveCat', type: 'expense' });
  const bud = await Budget.create({ userId: user._id, name: 'Food budget', amount: 500, category: food._id, walletId: w1._id, type: 'expense', startDate: new Date('2020-01-01'), period: 'monthly' }).catch(e => ({ err: e.message }));
  ok(!bud.err, 'budget fixture created', bud.err);
  const T = '/api/transactions';
  const bal = async (w) => (await Wallet.findById(w._id)).balance;
  const spent = async () => (await Budget.findById(bud._id)).spent || 0;

  let r = await call('POST', T, { amount: 100, type: 'expense', category: String(food._id), walletId: String(w1._id), description: 'lunch' }, ut);
  ok(r.status === 202, 'create expense', r.status + r.text);
  ok(await bal(w1) === 900 && await spent() === 100, 'wallet debited and budget spent updated on create', `${await bal(w1)} ${await spent()}`);
  const tx = await Transaction.findOne({ userId: user._id });

  r = await call('PUT', `${T}/${tx._id}`, { amount: 150 }, ut);
  ok(r.status === 200 && await bal(w1) === 850, 'edit amount adjusts wallet', r.status + ' ' + await bal(w1));
  ok(await spent() === 150, 'edit amount adjusts budget spent (was left at the old value)', await spent());

  r = await call('PUT', `${T}/${tx._id}`, { walletId: String(ow._id) }, ut);
  ok(r.status === 404, 'cannot move a transaction onto someone else\'s wallet', r.status + r.text.slice(0, 120));
  r = await call('PUT', `${T}/${tx._id}`, { category: String(oc._id) }, ut);
  ok(r.status === 404, 'cannot use someone else\'s category', r.status + r.text.slice(0, 120));
  ok(await bal(ow) === 500, 'other wallet untouched');

  r = await call('PUT', `${T}/${tx._id}`, { amount: 5000 }, ut);
  ok(r.status === 400 && await bal(w1) === 850, 'edit cannot overdraw the wallet', r.status + ' ' + await bal(w1));

  r = await call('PUT', `${T}/${tx._id}`, { category: String(fun._id) }, ut);
  ok(r.status === 200 && await spent() === 0, 'recategorising moves spend out of the food budget', r.status + ' ' + await spent());
  r = await call('PUT', `${T}/${tx._id}`, { category: String(food._id) }, ut);
  ok(await spent() === 150, 'and back again', await spent());

  r = await call('DELETE', `${T}/${tx._id}`, null, ut);
  ok(r.status === 200 && await bal(w1) === 1000 && await spent() === 0, 'delete refunds wallet and budget', `${r.status} ${await bal(w1)} ${await spent()}`);

  // bulk
  for (let i = 0; i < 3; i++) await call('POST', T, { amount: 10, type: 'expense', category: String(food._id), walletId: String(w1._id), description: 'b' + i }, ut);
  const ids = (await Transaction.find({ userId: user._id })).map(t => String(t._id));
  r = await call('PATCH', `${T}/bulk-update`, { transactionIds: ['nope'], updateData: { description: 'x' } }, ut);
  ok(r.status === 400, 'bulk update with a bad id is 400 (was 500)', r.status + r.text.slice(0, 120));
  r = await call('PATCH', `${T}/bulk-update`, { transactionIds: [ids[0], ids[0]], updateData: { description: 'dup' } }, ut);
  ok(r.status === 200, 'duplicate ids are tolerated (was 403)', r.status + r.text.slice(0, 160));
  r = await call('PATCH', `${T}/bulk-update`, { transactionIds: ids, updateData: { category: String(oc._id) } }, ut);
  ok(r.status === 404, 'bulk recategorise to foreign category rejected', r.status + r.text.slice(0, 120));
  r = await call('PATCH', `${T}/bulk-update`, { transactionIds: ids, updateData: { category: String(fun._id) } }, ut);
  ok(r.status === 200 && await spent() === 0, 'bulk recategorise moves budget spend', r.status + ' ' + await spent());
  r = await call('POST', `${T}/bulk-delete`, { transactionIds: ids }, ut);
  ok(r.status === 200 && await bal(w1) === 1000, 'bulk delete refunds wallet', r.status + ' ' + await bal(w1));
  r = await call('POST', `${T}/bulk-delete`, { transactionIds: ['zzz'] }, ut);
  ok(r.status === 400, 'bulk delete bad id is 400', r.status);
  r = await call('POST', `${T}/bulk-delete`, { transactionIds: Array.from({ length: 201 }, () => String(new mongoose.Types.ObjectId())) }, ut);
  ok(r.status === 400, 'bulk size capped', r.status);

  // listing
  await call('POST', T, { amount: 20, type: 'expense', category: String(food._id), walletId: String(w1._id), description: 'a', date: '2024-03-01T00:00:00Z' }, ut);
  await call('POST', T, { amount: 30, type: 'expense', category: String(food._id), walletId: String(w1._id), description: 'b', date: '2024-06-01T00:00:00Z' }, ut);
  r = await call('GET', `${T}?startDate=2024-05-01T00:00:00Z`, null, ut);
  ok(r.status === 200 && r.json.data.transactions.length === 1, 'startDate on its own filters', r.status + r.text.slice(0, 200));
  r = await call('GET', `${T}?endDate=2024-04-01T00:00:00Z`, null, ut);
  ok(r.status === 200 && r.json.data.transactions.length === 1, 'endDate on its own filters', r.status + r.text.slice(0, 200));
  r = await call('GET', `${T}?sortBy=userId&sortOrder=asc`, null, ut);
  ok(r.status === 200, 'unknown sort field falls back instead of sorting by anything', r.status);
  r = await call('GET', `${T}`, null, ot);
  ok(r.status === 200 && r.json.data.transactions.length === 0, 'other user sees none of them');
  r = await call('POST', T, { amount: 5, type: 'expense', category: String(food._id), walletId: String(w2._id), description: 'x' }, ut);
  ok(r.status === 202 && await bal(w2) === 45, 'create on second wallet', r.status);
  r = await call('POST', T, { amount: 5000, type: 'expense', category: String(food._id), walletId: String(w2._id), description: 'x' }, ut);
  ok(r.status === 400 && await bal(w2) === 45, 'create cannot overdraw', r.status);

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
