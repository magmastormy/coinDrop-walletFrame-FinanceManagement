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

test('savings accounts', async () => {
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





  const other = await User.create({ username: 'eve', email: 'eve@example.com', password: 'Passw0rd@Passw0rd', firstName: 'E', lastName: 'V' });
  const ot = mk(other);
  const S = '/api/saving-accounts', W = '/api/wallets';
  const SavingsAccount = require(B + '/models/SavingsAccount'), Transaction = require(B + '/models/Transaction');
  const bal = async (id) => (await Wallet.findById(id)).balance;
  const sbal = async (id) => (await SavingsAccount.findById(id)).balance;
  let r = await call('POST', S, { name: 'Vacation', initialBalance: 200, type: 'vacation' }, ut);
  ok(r.status === 201, 'create savings account', r.status + r.text.slice(0, 200));
  const sa = r.json._id || r.json.id;
  // delete with no wallets at all -> a system wallet receives exactly the balance (was doubled)
  r = await call('DELETE', `${S}/${sa}`, null, ut);
  ok(r.status === 200 && r.json.transferredAmount === 200, 'delete savings account (no wallet)', r.status + r.text.slice(0, 300));
  const sys = await Wallet.find({ userId: user._id });
  ok(sys.length === 1 && sys[0].balance === 200 && sys[0].isSystemWallet === true, 'system wallet holds exactly 200 (was 400)', JSON.stringify(sys.map(w => w.balance)));
  const rec = await Transaction.findOne({ userId: user._id, type: 'transfer' });
  ok(rec && rec.categoryId, 'closure transaction keeps its category', JSON.stringify(rec));
  const closed = await SavingsAccount.findById(sa);
  ok(closed.isActive === false && closed.balance === 0 && closed.deletedAt, 'account closed with timestamp');
  r = await call('DELETE', `${S}/${sa}`, null, ut);
  ok(r.status === 404, 'second delete is 404', r.status);

  // wallet delete without target: system-wallet path
  const lone = await Wallet.create({ userId: other._id, name: 'Lonely', balance: 80, type: 'cash' });
  r = await call('DELETE', `${W}/${lone._id}`, null, ot);
  ok(r.status === 200, 'delete only wallet with balance', r.status + r.text.slice(0, 200));
  const eve = await Wallet.find({ userId: other._id, isActive: true });
  ok(eve.length === 1 && eve[0].balance === 80, 'funds moved once to system wallet (was 160)', JSON.stringify(eve.map(w => w.balance)));
  const w2 = await Wallet.create({ userId: other._id, name: 'Second', balance: 10, type: 'cash' });
  const w3 = await Wallet.create({ userId: other._id, name: 'Third', balance: 0, type: 'cash' });
  r = await call('DELETE', `${W}/${w2._id}`, null, ot);
  const after = await Wallet.find({ userId: other._id, isActive: true }).sort({ balance: -1 });
  ok(r.status === 200 && after.reduce((s, w) => s + w.balance, 0) === 90, 'delete with existing wallet keeps total at 90 (was 100)', JSON.stringify(after.map(w => w.balance)));

  // transfer to savings
  const sa2 = (await call('POST', S, { name: 'Rainy', initialBalance: 0, type: 'vacation' }, ut)).json._id;
  const wl = await Wallet.create({ userId: user._id, name: 'Pocket', balance: 100, type: 'cash' });
  const res = await Promise.all(Array.from({ length: 5 }, () => call('POST', `${S}/${sa2}/deposit`, { amount: 40, walletId: String(wl._id) }, ut)));
  ok(res.filter(x => x.status === 200).length === 2 && await bal(wl._id) === 20 && await sbal(sa2) === 80, 'concurrent transfers cannot overdraw', res.map(x => x.status).join() + ' ' + await bal(wl._id));
  r = await call('POST', `${S}/nope/deposit`, { amount: 5, walletId: String(wl._id) }, ut);
  ok(r.status === 400, 'bad account id is 400', r.status + r.text.slice(0, 100));
  r = await call('POST', `${S}/${sa2}/withdraw`, { walletId: String(wl._id), amount: 30 }, ut);
  ok(r.status === 200 && await sbal(sa2) === 50 && await bal(wl._id) === 50, 'withdraw', r.status + r.text.slice(0, 150));
  r = await call('DELETE', `${S}/${sa2}`, { transferToWalletId: String(wl._id) }, ut);
  ok(r.status === 200 && await bal(wl._id) === 100, 'delete with chosen wallet credits once', r.status + ' ' + await bal(wl._id));
  r = await call('DELETE', `${S}/${sa}x`, null, ut);
  ok(r.status === 400, 'bad id on delete is 400', r.status);

  // activity log, profile fields, wired routes
  r = await call('POST', S, { name: 'House', initialBalance: 0, type: 'goal', targetAmount: 5000, currency: 'eur', description: 'Down payment' }, ut);
  ok(r.status === 201 && r.json.type === 'goal' && r.json.targetAmount === 5000 && r.json.currency === 'EUR' && r.json.description === 'Down payment', 'profile fields persist', r.status + r.text.slice(0, 250));
  const sa3 = r.json._id;
  const sa4 = (await call('POST', S, { name: 'Trip', initialBalance: 0 }, ut)).json._id;
  const wl2 = await Wallet.create({ userId: user._id, name: 'Chequing', balance: 300, type: 'bank' });
  r = await call('POST', `${S}/transfer`, { amount: 100, sourceWalletId: String(wl2._id), accountId: sa3 }, ut);
  ok(r.status === 200 && await bal(wl2._id) === 200 && await sbal(sa3) === 100, 'POST /transfer accepts sourceWalletId', r.status + r.text.slice(0, 200));
  await call('POST', `${S}/${sa3}/withdraw`, { walletId: String(wl2._id), amount: 25, description: 'Fees' }, ut);
  r = await call('POST', `${S}/transfer-between-accounts`, { fromAccountId: sa3, toAccountId: sa4, amount: 15 }, ut);
  ok(r.status === 200 && r.json.toAccount.balance === 15, 'transfer between accounts', r.status + r.text.slice(0, 200));
  r = await call('GET', `${S}/account/${sa3}`, null, ut);
  const log = r.json.transactions || [];
  ok(log.length === 3 && log.map(t => t.type).join() === 'income,expense,transfer', 'activity log records each movement', JSON.stringify(log.map(t => t.type)));
  r = await call('GET', `${S}/transactions`, null, ut);
  ok(r.status === 200 && Array.isArray(r.json) && r.json.length >= 4 && r.json.every(t => t.savingsAccountId), 'GET /transactions lists user activity', r.status + r.text.slice(0, 150));
  r = await call('GET', `${S}/transactions`, null, ot);
  ok(r.status === 200 && r.json.length === 0, 'GET /transactions is per user', r.text.slice(0, 120));
  r = await call('PUT', `${S}/transactions/${log[1]._id}`, { description: 'Bank fees' }, ut);
  const fixed = (r.json?.transactions || []).find(t => t._id === log[1]._id);
  ok(r.status === 200 && fixed?.description === 'Bank fees' && fixed.amount === 25 && await sbal(sa3) === 60, 'edit changes description only, never amount/balance', r.status + r.text.slice(0, 200));
  r = await call('PUT', `${S}/transactions/${log[1]._id}`, { amount: 5 }, ut);
  ok(r.status === 400, 'amount-only edit is rejected', r.status);
  r = await call('PUT', `${S}/transactions/${log[1]._id}`, { description: 'hijack' }, ot);
  ok(r.status === 404, "other user's entry is 404", r.status);
  r = await call('PUT', `${S}/${sa3}`, { name: 'House fund', targetAmount: 7500, type: 'bogus' }, ut);
  ok(r.status === 400, 'invalid account type is rejected', r.status);
  r = await call('PUT', `${S}/${sa3}`, { name: 'House fund', targetAmount: 7500 }, ut);
  ok(r.status === 200 && r.json.targetAmount === 7500 && r.json.type === 'goal', 'update persists valid profile fields', r.status + r.text.slice(0, 200));

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
