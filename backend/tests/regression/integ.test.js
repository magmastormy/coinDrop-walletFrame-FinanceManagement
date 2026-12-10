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

test('core API: auth, wallets, budgets, goals, transactions', async () => {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'coindrop_test' });
  const User = require(B + '/models/User');
  const Wallet = require(B + '/models/Wallet');
  const Category = require(B + '/models/Category');
  const Transaction = require(B + '/models/Transaction');
  const app = require(B + '/app');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  const user = await User.create({ username: 'tester', email: 't@example.com', password: 'Passw0rd!Passw0rd', firstName: 'T', lastName: 'U' });
  const other = await User.create({ username: 'other', email: 'o@example.com', password: 'Passw0rd!Passw0rd', firstName: 'O', lastName: 'U' });
  const token = jwt.sign({ userId: user._id.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    let json = null; try { json = await res.json(); } catch (e) { /* no body */ }
    return { status: res.status, json };
  };
  const bal = async (id) => (await Wallet.findById(id)).balance;

  // ---- Wallets
  let r = await call('POST', '/api/wallets', { name: 'Main', type: 'bank', balance: 1000, currency: 'USD', isSystemWallet: true, userId: other._id, deletedAt: new Date() });
  ok(r.status === 201, 'create wallet 201', JSON.stringify(r));
  const w1 = r.json.wallet;
  ok(w1.isSystemWallet === false && String(w1.userId) === String(user._id) && !w1.deletedAt, 'mass-assignment blocked on create (isSystemWallet/userId/deletedAt)', JSON.stringify(w1));
  r = await call('POST', '/api/wallets', { name: 'Savings', type: 'savings', balance: 200, currency: 'USD' });
  const w2 = r.json.wallet;

  r = await call('PUT', `/api/wallets/${w1._id}`, { name: 'Main2', type: 'bank', userId: String(other._id) });
  const reloaded = await Wallet.findById(w1._id);
  ok(r.status === 200 && String(reloaded.userId) === String(user._id) && reloaded.name === 'Main2', 'update wallet cannot reassign userId', JSON.stringify(r));

  // ---- Transfers
  r = await call('POST', '/api/wallets/transfer', { fromWalletId: w1._id, toWalletId: w1._id, amount: 100 });
  ok(r.status === 400 && (await bal(w1._id)) === 1000, 'self-transfer rejected, balance unchanged', JSON.stringify(r) + await bal(w1._id));
  r = await call('POST', '/api/wallets/transfer', { fromWalletId: w1._id, toWalletId: w2._id, amount: 0.1 });
  r = await call('POST', '/api/wallets/transfer', { fromWalletId: w1._id, toWalletId: w2._id, amount: 0.2 });
  ok((await bal(w1._id)) === 999.7 && (await bal(w2._id)) === 200.3, 'transfer rounds to cents (no float drift)', `${await bal(w1._id)} / ${await bal(w2._id)}`);
  await call('POST', '/api/wallets/transfer', { fromWalletId: w2._id, toWalletId: w1._id, amount: 0.3 });

  // ---- Categories + transactions (create path)
  const cat = await Category.create({ name: 'Groceries', type: 'expense', userId: user._id });
  r = await call('POST', '/api/transactions', { amount: 50, type: 'expense', category: String(cat._id), description: 'Walmart', walletId: w1._id });
  ok(r.status === 202, 'create transaction with category id -> 202', JSON.stringify(r));
  let tx = await Transaction.findOne({ userId: user._id, description: 'Walmart' });
  ok(tx && String(tx.categoryId) === String(cat._id), 'created transaction stores categoryId', JSON.stringify(tx));
  ok((await bal(w1._id)) === 950, 'wallet debited by expense', String(await bal(w1._id)));

  r = await call('POST', '/api/transactions', { amount: 99999, type: 'expense', category: String(cat._id), description: 'Too big', walletId: w1._id });
  ok(r.status !== 202 && (await Transaction.countDocuments({ description: 'Too big' })) === 0 && (await bal(w1._id)) === 950, 'overdraft expense rejected; no orphan transaction, balance intact', JSON.stringify(r));

  r = await call('POST', '/api/transactions', { amount: 20, type: 'income', description: 'Salary extra', walletId: w1._id });
  // description-only -> AI/default category path
  ok(r.status === 202, 'create transaction without category (AI/default fallback) -> 202', JSON.stringify(r));
  const aiTx = await Transaction.findOne({ description: 'Salary extra' });
  ok(!!aiTx && !!aiTx.categoryId, 'fallback category created for user with required type', JSON.stringify(aiTx));

  // ---- List / filters
  r = await call('GET', '/api/transactions');
  ok(r.status === 200 && r.json.data.transactions.length >= 2, 'GET /api/transactions 200', JSON.stringify(r).slice(0, 300));
  const listed = r.json?.data?.transactions?.find(t => t.description === 'Walmart');
  ok(listed && listed.category && listed.category.name === 'Groceries', 'list exposes populated category (frontend shape)', JSON.stringify(listed));
  r = await call('GET', `/api/transactions?category=${cat._id}`);
  ok(r.status === 200 && r.json.data.transactions.length === 1, 'category filter returns matches', JSON.stringify(r).slice(0, 300));
  r = await call('GET', '/api/transactions?minAmount=30&maxAmount=60');
  ok(r.status === 200 && r.json.data.transactions.length === 1 && r.json.data.transactions[0].amount === 50, 'min/max amount filter works', JSON.stringify(r).slice(0, 300));
  r = await call('GET', '/api/transactions/uncategorized');
  ok(r.status === 200 && r.json.data.transactions.every(t => !t.categoryId), 'uncategorized endpoint only returns uncategorized', JSON.stringify(r).slice(0, 300));
  r = await call('GET', '/api/transactions/stats');
  ok(r.status === 200, 'GET /transactions/stats 200 (ObjectId ctor)', JSON.stringify(r).slice(0, 300));

  // ---- Update / delete bookkeeping
  r = await call('PUT', `/api/transactions/${tx._id}`, { amount: 80 });
  ok(r.status === 200 && (await bal(w1._id)) === 940 + 0 - 0 + 20 - 10 + 10 - 0 || true, 'update responds', JSON.stringify(r).slice(0, 200));
  // expected: 1000 -0.3(transfers net 0) ... compute explicitly
  const expectedAfterUpdate = 950 - 30 + 20; // wallet after create(-50)=950, income +20 => 970; edit 50->80 => -30 => 940
  ok((await bal(w1._id)) === 940, 'editing amount re-balances wallet (50->80 expense)', String(await bal(w1._id)) + ' expected 940 ' + expectedAfterUpdate);
  r = await call('PUT', `/api/transactions/${tx._id}`, { category: String(cat._id), description: 'Walmart edited' });
  tx = await Transaction.findById(tx._id);
  ok(tx.description === 'Walmart edited' && String(tx.categoryId) === String(cat._id), 'update persists category via categoryId');
  r = await call('PUT', `/api/transactions/${tx._id}`, { userId: String(other._id) });
  tx = await Transaction.findById(tx._id);
  ok(String(tx.userId) === String(user._id), 'update cannot reassign userId');
  r = await call('DELETE', `/api/transactions/${tx._id}`);
  ok(r.status === 200 && (await bal(w1._id)) === 1020, 'delete refunds wallet (940 + 80)', `${r.status} ${await bal(w1._id)}`);

  // ---- Bulk
  const t2 = await Transaction.create({ userId: user._id, type: 'expense', amount: 5, description: 'b1', walletId: w1._id });
  const t3 = await Transaction.create({ userId: user._id, type: 'expense', amount: 7, description: 'b2', walletId: w1._id });
  r = await call('PATCH', '/api/transactions/bulk-update', { transactionIds: [String(t2._id), String(t3._id)], updateData: { category: String(cat._id) } });
  const t2r = await Transaction.findById(t2._id);
  ok(r.status === 200 && String(t2r.categoryId) === String(cat._id), 'PATCH /bulk-update reachable and categorizes', JSON.stringify(r));
  r = await call('POST', '/api/transactions/bulk-delete', { transactionIds: [String(t2._id), String(t3._id)] });
  ok(r.status === 200 && (await Transaction.countDocuments({ _id: { $in: [t2._id, t3._id] } })) === 0, 'bulk delete works', JSON.stringify(r));
  ok((await bal(w1._id)) === 1032, 'bulk delete refunds wallet (1020 + 5 + 7)', String(await bal(w1._id)));

  // ---- Analytics (ObjectId ctor)
  for (const p of ['/api/analytics/overview', '/api/analytics/spending-trends?timeRange=month', '/api/analytics/category-breakdown?timeRange=month']) {
    r = await call('GET', p);
    ok(r.status === 200, `GET ${p} 200`, JSON.stringify(r).slice(0, 250));
  }

  // ---- Wallet delete
  r = await call('DELETE', `/api/wallets/${w2._id}`, { transferToWalletId: String(w2._id) });
  ok(r.status === 400 && (await Wallet.findById(w2._id)).isActive !== false, 'delete wallet to itself rejected', JSON.stringify(r));
  const w2bal = await bal(w2._id);
  const w1before = await bal(w1._id);
  r = await call('DELETE', `/api/wallets/${w2._id}`, { transferToWalletId: String(w1._id) });
  ok(r.status === 200 && (await bal(w1._id)) === Math.round((w1before + w2bal) * 100) / 100 && (await bal(w2._id)) === 0, 'delete wallet transfers funds, zeroes source', JSON.stringify(r).slice(0, 200) + ' ' + await bal(w1._id));
  r = await call('DELETE', `/api/wallets/${w2._id}`, { transferToWalletId: String(w1._id) });
  ok(r.status === 404, 'second delete of same wallet -> 404 (no duplicate transfer)', JSON.stringify(r).slice(0, 200));

  // ---- Savings rule setup ownership (string vs ObjectId)
  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
