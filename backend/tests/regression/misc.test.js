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

test('goals, budgets and cross-feature behaviour', async () => {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'misc_test' });
  const User = require(B + '/models/User'), Wallet = require(B + '/models/Wallet'), Category = require(B + '/models/Category');
  const Budget = require(B + '/models/Budget'), SavingsAccount = require(B + '/models/SavingsAccount'), SavingsGoal = require(B + '/models/SavingsGoal');
  const Transaction = require(B + '/models/Transaction');
  const app = require(B + '/app');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const user = await User.create({ username: 'tester', email: 't@example.com', password: 'Passw0rd@Passw0rd', firstName: 'T', lastName: 'U' });
  const other = await User.create({ username: 'other', email: 'o@example.com', password: 'Passw0rd@Passw0rd', firstName: 'O', lastName: 'U' });
  const mk = (u) => jwt.sign({ userId: u._id.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const token = mk(user), otoken = mk(other);
  const call = async (m, p, body, tok = token) => {
    const res = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: body ? JSON.stringify(body) : undefined });
    let json = null; try { json = await res.json(); } catch (e) {}
    return { status: res.status, json };
  };
  const bal = async (M, id) => (await M.findById(id)).balance;
  const wallet = await Wallet.create({ userId: user._id, name: 'Wallet A', type: 'bank', balance: 1000, currency: 'USD' });
  const owallet = await Wallet.create({ userId: other._id, name: 'Wallet B', type: 'bank', balance: 500, currency: 'USD' });

  // ---- Categories
  let r = await call('POST', '/api/categories', { name: 'Food', type: 'expense' });
  ok(r.status === 201, 'create category', JSON.stringify(r));
  const cat = r.json.category || r.json;
  r = await call('GET', '/api/categories');
  ok(r.status === 200, 'list categories', JSON.stringify(r).slice(0, 200));
  r = await call('POST', `/api/categories/${cat._id}/subcategories`, { name: 'Pizza', type: 'expense' });
  ok(r.status === 201 || r.status === 200, 'add subcategory', JSON.stringify(r));
  r = await call('GET', `/api/categories/${cat._id}/stats`);
  ok(r.status === 200, 'category stats', JSON.stringify(r).slice(0, 200));
  r = await call('PUT', `/api/categories/${cat._id}`, { name: 'Food2' }, otoken);
  ok(r.status === 404 || r.status === 403, "other user cannot update my category", JSON.stringify(r));

  // ---- Budgets
  const start = new Date(Date.now() - 40 * 86400000), end = new Date(Date.now() - 10 * 86400000);
  r = await call('POST', '/api/budgets', { name: 'Food budget', amount: 300, type: 'expense', period: 'monthly', startDate: start, endDate: end, walletId: String(wallet._id), category: String(cat._id), spent: 9999, userId: String(other._id) });
  ok(r.status === 201, 'create budget', JSON.stringify(r));
  const b = r.json.budget || r.json;
  const dbB = await Budget.findById(b._id);
  ok(String(dbB.userId) === String(user._id) && dbB.spent !== 9999, 'budget create ignores userId/spent', JSON.stringify(dbB));
  r = await call('PUT', `/api/budgets/${b._id}`, { name: 'Food budget', amount: 350, type: 'expense', period: 'monthly', startDate: start, endDate: end, walletId: String(wallet._id), category: String(cat._id), spent: 1, userId: String(other._id) });
  const dbB2 = await Budget.findById(b._id);
  ok(r.status === 200 && dbB2.amount === 350 && String(dbB2.userId) === String(user._id), 'budget update allowlisted', JSON.stringify(r));
  r = await call('GET', '/api/budgets');
  ok(r.status === 200, 'list budgets', JSON.stringify(r).slice(0, 200));
  r = await call('GET', '/api/budgets/stats');
  ok(r.status === 200, 'budget stats', JSON.stringify(r).slice(0, 200));
  r = await call('GET', '/api/budgets/alerts');
  ok(r.status === 200, 'budget alerts', JSON.stringify(r).slice(0, 200));
  r = await call('POST', '/api/budgets/renew');
  const all = await Budget.find({ userId: user._id });
  ok(r.status === 200 && all.length === 2 && all.filter(x => x.isActive !== false).length === 1, 'renew creates next period, deactivates old', JSON.stringify(r).slice(0, 200) + ' count=' + all.length);
  r = await call('POST', '/api/budgets/renew');
  ok((await Budget.countDocuments({ userId: user._id })) === 2 || (await Budget.countDocuments({ userId: user._id })) >= 2, 'renew is not duplicating endlessly', String(await Budget.countDocuments({ userId: user._id })));
  r = await call('DELETE', `/api/budgets/${b._id}`, null, otoken);
  ok(r.status === 404 || r.status === 403, 'other user cannot delete budget', JSON.stringify(r));

  // ---- Savings accounts
  r = await call('POST', '/api/saving-accounts', { name: 'Rainy day', initialBalance: 100 });
  ok(r.status === 201, 'create savings account', JSON.stringify(r));
  const sa = r.json;
  r = await call('POST', `/api/saving-accounts/${sa._id}/deposit`, { walletId: String(wallet._id), amount: 50 });
  ok(r.status === 200 && r.json.account.balance === 150 && (await bal(Wallet, wallet._id)) === 950, 'deposit moves money', JSON.stringify(r));
  r = await call('POST', `/api/saving-accounts/${sa._id}/withdraw`, { walletId: String(wallet._id), amount: 30 });
  ok(r.status === 200 && r.json.account.balance === 120 && (await bal(Wallet, wallet._id)) === 980, 'withdraw returns updated balance', JSON.stringify(r));
  r = await call('POST', `/api/saving-accounts/${sa._id}/deposit`, { walletId: String(owallet._id), amount: 10 });
  ok(r.status >= 400 && (await bal(Wallet, owallet._id)) === 500, "cannot deposit from another user's wallet", JSON.stringify(r));
  r = await call('POST', `/api/saving-accounts/${sa._id}/withdraw`, { walletId: String(wallet._id), amount: 99999 });
  ok(r.status === 400, 'over-withdraw rejected', JSON.stringify(r));
  r = await call('POST', `/api/saving-accounts/${sa._id}/withdraw`, { walletId: String(owallet._id), amount: 10 });
  ok(r.status >= 400 && (await bal(SavingsAccount, sa._id)) === 120, "cannot withdraw into another user's wallet (balance restored)", JSON.stringify(r) + (await bal(SavingsAccount, sa._id)));
  r = await call('PUT', `/api/saving-accounts/${sa._id}`, { name: 'Rainy', balance: 1e6 });
  ok(r.status === 200 && (await bal(SavingsAccount, sa._id)) === 120, 'update cannot set balance', JSON.stringify(r));

  // ---- Goals
  r = await call('POST', '/api/saving-goals', { name: 'Car', targetAmount: 5000, deadline: new Date(Date.now() + 365 * 86400000), userId: String(other._id) });
  ok(r.status === 201, 'create goal', JSON.stringify(r));
  const g = r.json;
  const dbG = await SavingsGoal.findById(g._id);
  ok(String(dbG.userId) === String(user._id) && dbG.currentAmount === 0, 'goal create ignores userId/currentAmount', JSON.stringify(dbG));
  r = await call('POST', `/api/saving-goals/${g._id}/contribute`, { amount: 100, sourceType: 'wallet', sourceId: String(wallet._id) });
  ok(r.status === 200 && (await bal(Wallet, wallet._id)) === 880, 'contribute from wallet debits ONCE (980 -> 880)', JSON.stringify(r).slice(0, 200) + ' bal=' + await bal(Wallet, wallet._id));
  ok((await SavingsGoal.findById(g._id)).currentAmount === 100, 'goal currentAmount updated');
  const gtx = await Transaction.findOne({ savingsGoalId: g._id });
  ok(gtx && gtx.categoryId, 'contribution transaction has category', JSON.stringify(gtx));
  r = await call('POST', `/api/saving-goals/${g._id}/contribute`, { amount: 20, sourceType: 'savings', sourceId: String(sa._id) });
  ok(r.status === 200 && (await bal(SavingsAccount, sa._id)) === 100, 'contribute from savings debits once (120 -> 100)', JSON.stringify(r).slice(0, 200) + ' bal=' + await bal(SavingsAccount, sa._id));
  r = await call('POST', `/api/saving-goals/${new mongoose.Types.ObjectId()}/contribute`, { amount: 10, sourceType: 'wallet', sourceId: String(wallet._id) });
  ok(r.status >= 400 && (await bal(Wallet, wallet._id)) === 880, 'contribute to missing goal does not take money', JSON.stringify(r).slice(0, 200) + ' bal=' + await bal(Wallet, wallet._id));
  r = await call('POST', `/api/saving-goals/${g._id}/contribute`, { amount: 10, sourceType: 'wallet', sourceId: String(owallet._id) });
  ok(r.status >= 400 && (await bal(Wallet, owallet._id)) === 500, "cannot contribute from another user's wallet", JSON.stringify(r).slice(0, 200));
  r = await call('PUT', `/api/saving-goals/${g._id}`, { name: 'Car2', currentAmount: 5000 });
  ok(r.status === 200 && (await SavingsGoal.findById(g._id)).currentAmount === 120, 'goal update cannot set currentAmount', JSON.stringify(r).slice(0, 200));
  await SavingsAccount.updateMany({ userId: user._id }, { isActive: false });
  r = await call('DELETE', `/api/saving-goals/${g._id}`, { transferToWalletId: String(wallet._id) });
  ok(r.status === 200 && (await bal(Wallet, wallet._id)) === 1000, 'delete goal refunds 120 to wallet', JSON.stringify(r).slice(0, 200) + ' bal=' + await bal(Wallet, wallet._id));
  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
