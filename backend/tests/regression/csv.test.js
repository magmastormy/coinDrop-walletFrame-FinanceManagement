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

test('CSV import', async () => {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'csv_test' });
  const User = require(B + '/models/User'), Wallet = require(B + '/models/Wallet'), Transaction = require(B + '/models/Transaction'), Category = require(B + '/models/Category');
  const app = require(B + '/app');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const user = await User.create({ username: 'tester', email: 't@example.com', password: 'Passw0rd@Passw0rd', firstName: 'T', lastName: 'U' });
  const token = jwt.sign({ userId: user._id.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const upload = async (csv, name = 'tx.csv') => {
    const fd = new FormData(); fd.append('file', new Blob([csv], { type: 'text/csv' }), name);
    const res = await fetch(base + '/api/transactions/import-csv', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: fd });
    let json = null; try { json = await res.json(); } catch (e) {}
    return { status: res.status, json };
  };
  let r = await upload('amount,date\n10,2026-01-01\n');
  ok(r.status === 400, 'no wallet -> 400', JSON.stringify(r));
  const w = await Wallet.create({ userId: user._id, name: 'Main Wallet', type: 'bank', balance: 100, currency: 'USD' });
  const csv = 'date,amount,type,description,category,wallet\n2026-01-05,25.50,expense,"Lunch, with team",Food,Main Wallet\n2026-01-06,200,income,Salary,Income,\n2026-01-07,-10,,Coffee,Food,\nbad-date,5,expense,x,Food,\n2026-01-08,9999,expense,Too big,Food,\n2026-01-09,5,expense,y,Food,Nope\n';
  r = await upload(csv);
  ok(r.status === 200 && r.json.importedCount === 3 && r.json.skippedCount === 3, 'imports valid rows, skips bad ones', JSON.stringify(r));
  const bal = (await Wallet.findById(w._id)).balance;
  ok(Math.abs(bal - (100 - 25.5 + 200 - 10)) < 0.001, 'wallet balance adjusted (264.5)', String(bal));
  const tx = await Transaction.find({ userId: user._id }).populate('categoryId');
  ok(tx.length === 3 && tx.every(t => t.categoryId && t.categoryId.name), 'transactions have categories', JSON.stringify(tx.map(t => [t.description, t.categoryId && t.categoryId.name])));
  ok(tx.some(t => t.description === 'Lunch, with team'), 'quoted comma preserved');
  const cats = await Category.find({ userId: user._id });
  ok(cats.length === 2 && cats.find(c => c.name === 'Food').type === 'expense', 'categories created once with type', JSON.stringify(cats.map(c => [c.name, c.type])));
  r = await upload('hello', 'x.txt'); ok(r.status === 400, 'non-csv rejected', JSON.stringify(r));
  r = await upload('foo,bar\n1,2\n'); ok(r.status === 400, 'missing columns rejected', JSON.stringify(r));
  const res = await fetch(base + '/api/transactions/import-csv', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  ok(res.status === 400, 'no file -> 400', String(res.status));
  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
