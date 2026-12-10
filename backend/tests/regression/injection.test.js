// Query values that arrive as objects (for example ?walletId[$ne]=x) must never act as Mongo operators
const path = require('path');
const B = path.resolve(__dirname, '..', '..');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

let pass = 0, fail = 0;
const failures = [];
const ok = (c, n, e = '') => { c ? pass++ : fail++; if (!c) failures.push(`${n}  -> ${String(e).slice(0, 400)}`); };

process.chdir(B);

test('object-valued ids and filters are rejected or ignored', async () => {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'injection_test' });
  const User = require(B + '/models/User'), Wallet = require(B + '/models/Wallet'), Transaction = require(B + '/models/Transaction'), Category = require(B + '/models/Category');
  const { toIdString, toIdStrings } = require(B + '/utils/idUtils');
  const { safeUploadExtension } = require(B + '/utils/uploadUtils');
  const { parseCsv } = require(B + '/utils/csvParser');
  const app = require(B + '/app');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const user = await User.create({ username: 'joe', email: 'joe@example.com', password: 'Passw0rd@Passw0rd', firstName: 'J', lastName: 'O' });
  const ut = jwt.sign({ userId: user._id.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const call = async (m, p, body) => {
    const res = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${ut}` }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: res.status, json, text };
  };

  // helpers
  ok(toIdString('507f1f77bcf86cd799439011') === '507f1f77bcf86cd799439011', 'valid id passes');
  ok(toIdString({ $ne: null }) === null, 'operator object is refused');
  ok(toIdString(new mongoose.Types.ObjectId()) !== null, 'ObjectId instance passes');
  ok(toIdString(undefined) === null && toIdString('nope') === null, 'missing and malformed ids are refused');
  ok(toIdStrings(['507f1f77bcf86cd799439011', { $gt: '' }]) === null, 'list with an operator object is refused');
  ok(safeUploadExtension('../../evil.PNG') === '.png' && safeUploadExtension('x.<script>') === '', 'upload extension is whitelisted');
  let tooLarge = null;
  try { parseCsv('a'.repeat(5 * 1024 * 1024 + 1)); } catch (e) { tooLarge = e; }
  ok(tooLarge && tooLarge.statusCode === 413, 'oversized CSV text is refused', tooLarge && tooLarge.message);

  // data
  const w1 = await Wallet.create({ name: 'Main', balance: 100, userId: user._id });
  const w2 = await Wallet.create({ name: 'Other', balance: 100, userId: user._id });
  const cat = await Category.create({ name: 'Food', type: 'expense', userId: user._id });
  await Transaction.create({ userId: user._id, amount: 5, type: 'expense', walletId: w1._id, categoryId: cat._id, date: new Date() });
  await Transaction.create({ userId: user._id, amount: 7, type: 'expense', walletId: w2._id, categoryId: cat._id, date: new Date() });

  // a filter object must be ignored rather than turned into { $ne: ... }
  let r = await call('GET', `/api/transactions?walletId[$ne]=${w1._id}`);
  ok(r.status === 400, 'walletId[$ne] is rejected by the route validator', r.status + r.text.slice(0, 200));
  // the service itself must also ignore operator objects when called directly
  const TransactionService = require(B + '/services/transactionService');
  const direct = await TransactionService.getTransactionsWithFilters(user._id, { walletId: { $ne: w1._id }, category: { $ne: null }, type: { $ne: 'x' } });
  ok(direct.transactions.length === 2, 'service ignores operator objects in filters', JSON.stringify(direct).slice(0, 200));
  r = await call('GET', `/api/transactions?walletId=${w1._id}`);
  const one = (r.json && r.json.data && r.json.data.transactions) || [];
  ok(r.status === 200 && one.length === 1, 'a real walletId still filters', r.status + r.text.slice(0, 200));

  // bodies carrying operator objects are rejected
  r = await call('POST', '/api/saving-accounts/transfer', { walletId: { $ne: null }, amount: 5 });
  ok(r.status === 400, 'transfer with an operator wallet id is 400', r.status);
  r = await call('POST', '/api/saving-accounts/transfer', { walletId: String(w1._id), accountId: { $ne: null }, amount: 5 });
  ok(r.status === 400, 'transfer with an operator account id is 400', r.status);
  r = await call('POST', '/api/categories/batch-categorize', { transactionIds: [{ $ne: null }], categoryId: String(cat._id) });
  ok(r.status === 400 || r.status === 404, 'batch categorize with an operator id is refused', r.status + r.text.slice(0, 120));
  ok((await Wallet.findById(w1._id)).balance === 100, 'no money moved');

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
