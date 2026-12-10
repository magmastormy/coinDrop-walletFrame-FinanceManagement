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

test('analytics', async () => {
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


  const Transaction = require(B + '/models/Transaction');
  const now = new Date();
  const wallet = await Wallet.create({ userId: user._id, name: 'Main', type: 'bank', balance: 500, currency: 'USD' });
  const when = (y, m, d, h = 0, min = 30) => new Date(now.getFullYear(), now.getMonth() + m, d, h, min);
  const mkTx = (type, amount, date) => Transaction.collection.insertOne({ userId: user._id, walletId: wallet._id, type, amount, date, description: 'x', createdAt: date, updatedAt: date });
  await mkTx('expense', 100, when(0, 0, 1, 0, 30));      // 1st of this month, early morning
  await mkTx('income', 1000, when(0, 0, 1, 0, 45));
  await mkTx('expense', 200, when(0, -1, 3));             // early last month
  await mkTx('expense', 100, when(0, -1, 25));            // late last month
  for (let i = 5; i >= 1; i--) await mkTx(i % 2 ? 'income' : 'expense', 100 * i, when(0, -i - 1 < -6 ? -6 : -i, 15)); // spread over earlier months

  let r = await call('GET', '/api/analytics/overview', null, ut);
  ok(r.status === 200 && r.json.totalExpenses === 100, 'first-of-month early transaction counts as this month', r.text);
  ok(Math.abs(r.json.expenseChange - (-66.6667)) < 0.01, 'compares against the whole of last month (was partial)', r.text);
  ok(r.json.totalSavings === 900, 'savings = income - expenses this month', r.text);

  r = await call('GET', '/api/analytics/savings-progress', null, ut);
  const labels = r.json.map(x => x.month);
  const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const idx = labels.map(l => mon.indexOf(l));
  // chronological means each month follows the previous one, allowing a year wrap
  const sortedByDate = JSON.stringify(idx) === JSON.stringify([...idx].sort((a, b) => ((a - now.getMonth() - 1 + 12) % 12) - ((b - now.getMonth() - 1 + 12) % 12)));
  ok(r.status === 200 && r.json.length >= 5 && sortedByDate, 'savings progress is chronological: ' + labels.join(','), r.text);
  ok(labels[labels.length - 1] === mon[now.getMonth()], 'ends with the current month', labels.join(','));

  r = await call('GET', '/api/analytics/spending-trends?timeRange=month', null, ut);
  ok(r.status === 200 && r.json.every(x => /^\d{4}-\d{2}-\d{2}$/.test(x._id)), 'month trend is plotted per day', r.text);
  r = await call('GET', '/api/analytics/spending-trends?timeRange=year', null, ut);
  ok(r.status === 200 && r.json.every(x => /^\d{4}-\d{2}$/.test(x._id)), 'year trend is plotted per month', r.text);
  r = await call('GET', '/api/analytics/category-breakdown?timeRange=quarter', null, ut);
  ok(r.status === 200 && Array.isArray(r.json) && r.json.every((x, i, a) => i === 0 || a[i - 1].value >= x.value), 'category breakdown sorted by amount', r.text);

  // community comparison is computed from real data
  {
    const fresh = await User.create({ username: 'cmfresh', email: 'cmfresh@example.com', password: 'Passw0rd@Passw0rd', firstName: 'C', lastName: 'M' });
    r = await call('GET', '/api/analytics/community-comparison', null, mk(fresh));
    ok(r.status === 200 && r.json.available === false && !r.json.percentileRank, 'community comparison: no data -> unavailable, no fake numbers', r.status + r.text.slice(0, 200));
    const mkU = async (n, inc, exp) => { const u = await User.create({ username: 'cm' + n, email: `cm${n}@example.com`, password: 'Passw0rd@Passw0rd', firstName: 'C', lastName: 'M' }); const cat = new mongoose.Types.ObjectId();
      await Transaction.collection.insertMany([{ userId: u._id, type: 'income', amount: inc, categoryId: cat, description: 'i', date: new Date() }, { userId: u._id, type: 'expense', amount: exp, categoryId: cat, description: 'e', date: new Date() }]); return u; };
    const us = [await mkU(1, 1000, 990), await mkU(2, 1000, 800), await mkU(3, 1000, 700), await mkU(4, 1000, 500), await mkU(5, 1000, 100)];
    r = await call('GET', '/api/analytics/community-comparison', null, mk(us[4]));
    ok(r.status === 200 && r.json.available === true && r.json.communitySize >= 5 && r.json.percentileRank.savings >= 80, 'community comparison: top saver ranks high from real data', r.status + r.text.slice(0, 300));
    r = await call('GET', '/api/analytics/community-comparison', null, mk(us[0]));
    ok(r.json.percentileRank?.savings <= 30 && r.json.recommendations.length >= 1, 'lowest saver gets a low percentile and advice', r.text.slice(0, 300));
    ok(!JSON.stringify(r.json).includes(String(us[1]._id)), 'response exposes no other user ids');
  }

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
