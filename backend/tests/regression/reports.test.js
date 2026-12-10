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

test('reports', async () => {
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


  const ExcelJS = require(B + '/node_modules/exceljs');
  const Transaction = require(B + '/models/Transaction'), Budget = require(B + '/models/Budget');
  const now = new Date();
  const lastYear = new Date(now.getFullYear() - 1, now.getMonth(), 5);
  const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 5);
  const wallet = await Wallet.create({ userId: user._id, name: 'Main', type: 'bank', balance: 500, currency: 'USD' });
  const mkTx = (type, amount, date) => Transaction.collection.insertOne({ userId: user._id, walletId: wallet._id, type, amount, date, description: 'x', createdAt: date, updatedAt: date });
  await mkTx('income', 1000, now); await mkTx('expense', 200, now);
  await mkTx('income', 9999, lastYear); await mkTx('expense', 5000, lastYear);
  await mkTx('income', 400, prevMonth);
  await Budget.collection.insertOne({ userId: user._id, name: 'Groceries', amount: 300, spent: 150, period: 'monthly', isActive: true, startDate: now, createdAt: now, updatedAt: now });

  const gen = async (body) => {
    const r = await call('POST', '/api/reports/generate', body, ut);
    if (r.status !== 200) return { r };
    const st = await call('GET', `/api/reports/${r.json.reportId}/status`, null, ut);
    const dl = await fetch(`${base}/api/reports/${r.json.reportId}/download`, { headers: { authorization: `Bearer ${ut}` } });
    return { r, st, dl, buf: Buffer.from(await dl.arrayBuffer()) };
  };

  // the report button's real payload
  let g = await gen({ accountId: null, isGlobal: true, format: 'PDF', reportType: 'financial-summary' });
  ok(g.r.status === 200 && g.st.json.status === 'completed', 'UI payload (reportType) generates a report', g.r.status + g.r.text);
  ok(g.dl.status === 200 && g.buf.slice(0, 4).toString() === '%PDF' && /filename=report-financial-summary\.pdf/.test(g.dl.headers.get('content-disposition')), 'PDF downloads with .pdf', g.dl.headers.get('content-disposition'));

  g = await gen({ type: 'financial-summary', format: 'excel' });
  ok(g.r.status === 200, 'lowercase format accepted', g.r.text);
  ok(/filename=report-financial-summary\.xlsx/.test(g.dl.headers.get('content-disposition')), 'Excel downloads as .xlsx (was .excel)', g.dl.headers.get('content-disposition'));
  let wb = new ExcelJS.Workbook(); await wb.xlsx.load(g.buf);
  let rows = []; wb.worksheets[0].eachRow(row => rows.push(row.values.slice(1).join('|')));
  ok(rows.some(x => x === 'Monthly Income|$1000.00') && rows.some(x => x === 'Monthly Expenses|$200.00'), 'monthly totals ignore the same month of last year', rows.join(' ; '));
  ok(rows.some(x => x === 'Savings Rate|80.0%'), 'savings rate from this month only');
  const fsx = require('fs');
  ok(fsx.readdirSync(path.join(B, 'reports')).some(f => f.endsWith('.xlsx')), 'stored with the .xlsx extension');

  g = await gen({ type: 'budget-analysis', format: 'EXCEL' });
  wb = new ExcelJS.Workbook(); await wb.xlsx.load(g.buf);
  rows = []; wb.worksheets[0].eachRow(row => rows.push(row.values.slice(1).join('|')));
  ok(rows.some(x => x === 'Groceries|300|150|150|50'), 'budget analysis lists budgets', rows.join(' ; '));

  g = await gen({ type: 'savings-report', format: 'EXCEL' });
  wb = new ExcelJS.Workbook(); await wb.xlsx.load(g.buf);
  rows = []; wb.worksheets[0].eachRow(row => rows.push(row.values.slice(1).join('|')));
  const thisKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  ok(rows.some(x => x === `${thisKey}|1000|200|800`) && rows.some(x => x.startsWith(`${now.getFullYear() - 1}-`)), 'savings report has a row per month', rows.join(' ; '));

  for (const t of ['budget-analysis', 'savings-report']) {
    g = await gen({ type: t, format: 'PDF' });
    ok(g.r.status === 200 && g.buf.slice(0, 4).toString() === '%PDF', `${t} PDF generates`, g.r.text);
  }

  // explicit period: only that range is reported
  const from = new Date(now.getFullYear(), now.getMonth() - 1, 1).toISOString(), to = new Date(now.getFullYear(), now.getMonth() - 1, 28).toISOString();
  g = await gen({ type: 'financial-summary', format: 'EXCEL', startDate: from, endDate: to });
  wb = new ExcelJS.Workbook(); await wb.xlsx.load(g.buf);
  rows = []; wb.worksheets[0].eachRow(row => rows.push(row.values.slice(1).join('|')));
  ok(rows.some(x => x === 'Monthly Income|$400.00') && rows.some(x => x === 'Monthly Expenses|$0.00'), 'start/end dates are honoured', rows.join(' ; '));

  let r = await call('POST', '/api/reports/generate', { type: 'nope', format: 'PDF' }, ut);
  ok(r.status === 400, 'unknown report type is 400', r.status);
  r = await call('POST', '/api/reports/generate', { type: 'financial-summary', format: ['PDF'] }, ut);
  ok(r.status === 400, 'non-string format is 400 (was 500)', r.status + r.text);
  r = await call('POST', '/api/reports/generate', { format: 'PDF' }, ut);
  ok(r.status === 400, 'missing type is 400', r.status);

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
