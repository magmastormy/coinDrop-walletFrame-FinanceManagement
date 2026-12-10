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

test('wallets', async () => {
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




  const W = '/api/wallets';
  const bal = async (id) => (await Wallet.findById(id)).balance;
  const a = await Wallet.create({ userId: user._id, name: 'Wal A', balance: 100, type: 'cash' });
  const b = await Wallet.create({ userId: user._id, name: 'Wal B', balance: 0, type: 'cash' });
  const dead = await Wallet.create({ userId: user._id, name: 'Dead', balance: 0, type: 'cash', isActive: false });
  let r = await call('POST', `${W}/transfer`, { fromWalletId: String(a._id), toWalletId: String(b._id), amount: 30 }, ut);
  ok(r.status === 200 && await bal(a._id) === 70 && await bal(b._id) === 30, 'transfer moves money', r.status + r.text.slice(0, 200));
  r = await call('POST', `${W}/transfer`, { fromWalletId: String(a._id), toWalletId: String(dead._id), amount: 10 }, ut);
  ok(r.status === 404 && await bal(a._id) === 70, 'cannot transfer into a deleted wallet', r.status + ' ' + await bal(a._id));
  r = await call('POST', `${W}/transfer`, { fromWalletId: String(dead._id), toWalletId: String(a._id), amount: 1 }, ut);
  ok(r.status === 404, 'cannot transfer out of a deleted wallet', r.status);
  const results = await Promise.all(Array.from({ length: 6 }, () => call('POST', `${W}/transfer`, { fromWalletId: String(a._id), toWalletId: String(b._id), amount: 30 }, ut)));
  const okCount = results.filter(x => x.status === 200).length;
  ok(okCount === 2 && await bal(a._id) === 10 && await bal(b._id) === 90, 'concurrent transfers cannot overdraw (2 of 6 succeed)', `${okCount} ${await bal(a._id)} ${await bal(b._id)}`);
  r = await call('POST', `${W}/transfer`, { fromWalletId: String(a._id), toWalletId: String(a._id), amount: 1 }, ut);
  ok(r.status === 400, 'same wallet rejected', r.status);
  r = await call('PUT', `${W}/${dead._id}`, { name: 'zombie' }, ut);
  ok(r.status === 404, 'deleted wallet cannot be edited', r.status + r.text.slice(0, 300));
  r = await call('PUT', `${W}/xyz`, { name: 'n' }, ut);
  ok(r.status === 400, 'bad id on update is 400', r.status + r.text.slice(0, 100));
  r = await call('DELETE', `${W}/${a._id}`, { transferToWalletId: 'nope' }, ut);
  ok(r.status === 400, 'bad transfer target on delete is 400', r.status + r.text.slice(0, 100));
  r = await call('DELETE', `${W}/${a._id}`, { transferToWalletId: String(b._id) }, ut);
  ok(r.status === 200 && await bal(b._id) === 100 && (await Wallet.findById(a._id)).isActive === false, 'delete moves the remaining balance', r.status + ' ' + await bal(b._id));
  r = await call('GET', `${W}/xyz/budgets`, null, ut);
  ok(r.status === 400, 'budgets with bad id is 400 (was 500)', r.status);
  r = await call('GET', W, null, ut);
  ok(r.status === 200 && r.json.wallets.length === 1 && r.json.totalBalance === 100, 'list shows live wallets only', r.status + r.text.slice(0, 150));
  r = await call('POST', W, { name: 'Hack', type: 'cash', balance: 5, userId: String(admin._id), isSystemWallet: true }, ut);
  ok(r.status === 201 && String(r.json.wallet.userId) === String(user._id) && !r.json.wallet.isSystemWallet, 'create ignores userId/isSystemWallet', r.status + r.text.slice(0, 200));

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
