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

test('savings rules', async () => {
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


  const SavingsRule = require(B + '/models/SavingsRule'), SavingsAccount = require(B + '/models/SavingsAccount'), SavingsGoal = require(B + '/models/SavingsGoal'), Transaction = require(B + '/models/Transaction');
  const w1 = await Wallet.create({ userId: user._id, name: 'Joe main', type: 'bank', balance: 1000, currency: 'USD' });
  const w2 = await Wallet.create({ userId: admin._id, name: 'Boss main', type: 'bank', balance: 1000, currency: 'USD' });
  let r = await call('POST', '/api/saving-accounts', { name: 'First account', initialBalance: 0 }, ut);
  const accA = r.json.savingsAccount || r.json; r = await call('POST', '/api/saving-accounts', { name: 'Second account', initialBalance: 0 }, ut);
  const accB = r.json.savingsAccount || r.json;
  const accIdA = accA._id || accA.id, accIdB = accB._id || accB.id;
  r = await call('POST', '/api/saving-goals', { name: 'Vacation', targetAmount: 5000, deadline: new Date(Date.now() + 365 * 86400000) }, ut);
  const goalId = (r.json.savingsGoal || r.json)._id;
  const bal = async (M, id) => (await M.findById(id)).balance;
  const rule = (extra) => ({ name: 'Rule', triggerType: 'income', savePercentage: 10, saveBudgetUnderflow: false, roundUpTransactions: false, savingsPriority: 'medium', ...extra });

  // ---- ownership / mass assignment
  r = await call('POST', '/api/savings-rules', rule({ goalId, sourceWalletId: String(w2._id) }), ut);
  ok(r.status === 400, "rule cannot drain someone else's wallet", r.status + r.text);
  r = await call('POST', '/api/savings-rules', rule({ goalId: String(admin._id) }), ut);
  ok(r.status === 400, 'rule target must be own goal/account', r.status + r.text);
  r = await call('POST', '/api/savings-rules', rule({ goalId, sourceWalletId: String(w1._id), userId: String(admin._id), lastExecuted: new Date() }), ut);
  ok(r.status === 201 && r.json.userId === String(user._id) && !r.json.lastExecuted, 'create ignores userId/lastExecuted from body', r.text);
  const incomeRule = r.json._id;
  r = await call('PUT', `/api/savings-rules/${incomeRule}`, rule({ userId: String(admin._id), sourceWalletId: String(w2._id) }), ut);
  ok(r.status === 400, 'update cannot point at another wallet', r.status + r.text);
  r = await call('PUT', `/api/savings-rules/${incomeRule}`, rule({ userId: String(admin._id), name: 'Renamed' }), ut);
  ok(r.status === 200 && r.json.userId === String(user._id) && r.json.name === 'Renamed', 'update cannot reassign the rule to another user', r.text);

  // ---- income rule moves money from the wallet into the goal
  r = await call('POST', '/api/savings-rules/execute', { transactionData: { type: 'income', amount: 500, walletId: String(w1._id) } }, ut);
  ok(r.status === 200 && r.json.executed === 1 && r.json.details[0].saved === 50, 'income rule saves 10%', r.text);
  ok(await bal(Wallet, w1._id) === 950, 'wallet debited', await bal(Wallet, w1._id));
  ok((await SavingsGoal.findById(goalId)).currentAmount === 50, 'goal credited (not an unrelated account)');
  ok(await bal(SavingsAccount, accIdA) === 0, 'default account untouched');
  const tr = await Transaction.findOne({ userId: user._id, type: 'transfer' });
  ok(tr && String(tr.walletId) === String(w1._id) && tr.amount === 50, 'transfer recorded against the wallet');

  // client-supplied transaction cannot mint money from an empty wallet
  await Wallet.updateOne({ _id: w1._id }, { balance: 10 });
  r = await call('POST', '/api/savings-rules/execute', { transactionData: { type: 'income', amount: 1000000, walletId: String(w1._id) } }, ut);
  ok(r.json.executed === 0 && await bal(Wallet, w1._id) === 10 && (await SavingsGoal.findById(goalId)).currentAmount === 50, 'cannot overdraw the wallet or mint savings', r.text);
  await Wallet.updateOne({ _id: w1._id }, { balance: 1000 });

  // another user's wallet id in the transaction data is ignored
  r = await call('POST', '/api/savings-rules/execute', { transactionData: { type: 'income', amount: 100, walletId: String(w2._id) } }, mk(user));
  ok(await bal(Wallet, w2._id) === 1000, "other user's wallet untouched via transactionData");

  // ---- scheduled auto transfer
  r = await call('POST', '/api/savings-rules/auto-transfer', { sourceWalletId: String(w1._id), targetAccountId: accIdB, amount: 100, frequency: 'weekly' }, ut);
  ok(r.status === 201 && r.json.scheduleAmount === 100, 'auto transfer rule created', r.text);
  r = await call('POST', '/api/savings-rules/auto-transfer', { sourceWalletId: String(w1._id), targetAccountId: accIdB, amount: -5 }, ut);
  ok(r.status === 400, 'negative auto transfer rejected', r.status);
  r = await call('POST', '/api/savings-rules/auto-transfer', { sourceWalletId: String(w2._id), targetAccountId: accIdB, amount: 5 }, ut);
  ok(r.status === 404, "auto transfer from another user's wallet rejected", r.status);
  r = await call('POST', '/api/savings-rules/auto-transfer', { sourceWalletId: String(w1._id), targetAccountId: accIdB, amount: 5, frequency: 'hourly' }, ut);
  ok(r.status === 400, 'unknown frequency rejected', r.status);
  const before = await bal(Wallet, w1._id);
  r = await call('POST', '/api/savings-rules/execute-all', {}, ut);
  ok(r.status === 200 && r.json.executedRules === 1 && r.json.details[0].amount === 100, 'due scheduled rule runs', r.text);
  ok(await bal(Wallet, w1._id) === before - 100 && await bal(SavingsAccount, accIdB) === 100 && await bal(SavingsAccount, accIdA) === 0, 'money lands in the chosen account B, not the first one');
  r = await call('POST', '/api/savings-rules/execute-all', {}, ut);
  ok(r.json.executedRules === 0 && await bal(Wallet, w1._id) === before - 100, 'weekly rule does not run again straight away', r.text);
  // parallel calls on a due rule only run it once
  await SavingsRule.updateMany({ triggerType: 'scheduled' }, { lastExecuted: new Date(Date.now() - 8 * 86400000) });
  const par = await Promise.all([1, 2, 3, 4].map(() => call('POST', '/api/savings-rules/execute-all', {}, ut)));
  ok(par.reduce((n, x) => n + x.json.executedRules, 0) === 1 && await bal(SavingsAccount, accIdB) === 200, 'parallel execute-all runs a due rule exactly once', JSON.stringify(par.map(x => x.json.executedRules)));
  // not enough funds: nothing moves and the rule stays due
  await Wallet.updateOne({ _id: w1._id }, { balance: 20 });
  await SavingsRule.updateMany({ triggerType: 'scheduled' }, { lastExecuted: new Date(Date.now() - 8 * 86400000) });
  r = await call('POST', '/api/savings-rules/execute-all', {}, ut);
  ok(r.json.executedRules === 0 && await bal(Wallet, w1._id) === 20 && await bal(SavingsAccount, accIdB) === 200, 'insufficient funds moves nothing', r.text);
  await Wallet.updateOne({ _id: w1._id }, { balance: 500 });
  r = await call('POST', '/api/savings-rules/execute-all', {}, ut);
  ok(r.json.executedRules === 1, 'rule stays due after a failed attempt', r.text);

  // ---- goal based rule
  r = await call('PUT', `/api/savings-rules/goal-based/${String(admin._id)}`, { autoSaveEnabled: true }, ut);
  ok(r.status === 404, 'goal-based rule needs an own goal', r.status);
  r = await call('PUT', `/api/savings-rules/goal-based/${goalId}`, { autoSaveEnabled: 'yes' }, ut);
  ok(r.status === 200 && r.json.active === true, 'goal-based rule toggles', r.text);

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
