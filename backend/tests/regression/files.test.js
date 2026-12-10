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

test('file and image uploads', async () => {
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


  const form = (name, filename, type, size) => { const fd = new FormData(); fd.append(name, new Blob([Buffer.alloc(size, 1)], { type }), filename); return fd; };
  const up = async (p, fd, tok = ut) => { const res = await fetch(base + p, { method: 'POST', headers: { authorization: `Bearer ${tok}` }, body: fd }); const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {} return { status: res.status, json, text }; };

  let r = await call('GET', '/api/crypto/prices?ids=a&ids=b', null, null);
  ok(r.status === 400, 'array ids rejected', r.status + r.text);
  r = await call('GET', '/api/crypto/prices?ids=bitcoin;drop', null, null);
  ok(r.status === 400, 'invalid id characters rejected', r.status);
  r = await call('GET', '/api/crypto/prices?ids=' + Array.from({ length: 25 }, (_, i) => 'coin' + i).join(','), null, null);
  ok(r.status === 400, 'too many ids rejected', r.status);
  r = await call('GET', '/api/crypto/prices', null, null);
  ok(r.status === 200 && ['live', 'cache', 'fallback'].includes(r.json.source) && r.json.data.bitcoin, 'default prices include source: ' + (r.json && r.json.source), r.text);
  r = await call('POST', '/api/crypto/refresh?ids=bitcoin', null, ut);
  ok(r.status === 200 && r.json.source, 'refresh works', r.text);

  r = await up('/api/receipts/analyze', form('receipt', 'x.txt', 'text/plain', 100));
  ok(r.status === 400, 'receipt with wrong type is 400 (was 500)', r.status + r.text);
  r = await up('/api/receipts/analyze', form('receipt', 'big.png', 'image/png', 6 * 1024 * 1024));
  ok(r.status === 413, 'oversized receipt is 413', r.status + r.text);
  const fs = require('fs'), path = require('path');
  const dir = path.join(B, '../uploads/receipts');
  const before = fs.readdirSync(dir).length;
  r = await up('/api/receipts/analyze', form('receipt', 'ok.png', 'image/png', 200));
  ok(r.status === 500 && /API key/i.test(r.text), 'receipt analysis without key reports it', r.status + r.text);
  ok(fs.readdirSync(dir).length === before, 'receipt file removed after analysis');
  r = await up('/api/images/upload', form('image', 'x.txt', 'text/plain', 100));
  ok(r.status === 400, 'non-image upload is 400', r.status + r.text);
  r = await up('/api/images/upload', form('image', 'x.png', 'image/png', 100));
  const imgDir = path.join(B, 'uploads');
  ok(r.status === 400, 'image upload without cloudinary fails cleanly', r.status + r.text);
  ok(!fs.existsSync(imgDir) || fs.readdirSync(imgDir).filter(f => f.endsWith('x.png')).length === 0, 'temporary image file removed');
  const Image = require(B + '/models/Image');
  const img = await Image.create({ url: 'u', publicId: 'p', uploadedBy: user._id });
  require(B + '/node_modules/cloudinary').v2.uploader.destroy = async () => ({ result: 'ok' });
  r = await call('DELETE', '/api/images/' + img._id, null, ut);
  ok(r.status === 200 && !(await Image.findById(img._id)), 'image delete works (image.remove no longer exists)', r.status + r.text);

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
