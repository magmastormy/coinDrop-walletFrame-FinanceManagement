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

test('user settings', async () => {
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


  const fs = require('fs'), path = require('path');
  const cloud = require(B + '/node_modules/cloudinary').v2;
  let n = 0; const destroyed = [];
  cloud.uploader.upload = async (p) => { if (!fs.existsSync(p)) throw new Error('temp file missing'); n++; return { secure_url: `https://img.test/${n}.png`, public_id: `pid${n}`, width: 10, height: 10, format: 'png', resource_type: 'image' }; };
  cloud.uploader.destroy = async (id) => { destroyed.push(id); return { result: 'ok' }; };
  const form = (name, filename, type, size) => { const fd = new FormData(); fd.append(name, new Blob([Buffer.alloc(size, 1)], { type }), filename); return fd; };
  const up = async (p, fd, tok = ut) => { const res = await fetch(base + p, { method: 'POST', headers: { authorization: `Bearer ${tok}` }, body: fd }); const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {} return { status: res.status, json, text }; };
  const tmpFiles = () => fs.existsSync(path.join(B, 'uploads')) ? fs.readdirSync(path.join(B, 'uploads')).filter(f => f.endsWith('.png')) : [];

  // ---- settings
  let r = await call('PUT', '/api/settings/notifications', { email: false }, ut);
  ok(r.status === 200 && r.json.notifications.email === false && r.json.notifications.push === true && r.json.notifications.budgetAlerts === true, 'partial notification update keeps other fields, works without prior GET', r.text);
  r = await call('PUT', '/api/settings/notifications', {}, ut);
  ok(r.status === 400, 'empty notification update is 400', r.text);
  r = await call('PUT', '/api/settings/preferences', { theme: 'Dark' }, ut);
  ok(r.status === 200 && r.json.preferences.theme === 'Dark' && r.json.preferences.language === 'English' && r.json.preferences.defaultCurrency === 'USD', 'partial preference update keeps other fields', r.text);
  r = await call('PUT', '/api/settings/preferences', { theme: 'Neon' }, ut);
  ok(r.status === 400, 'invalid theme rejected');
  r = await call('PUT', '/api/settings/security', { twoFactorAuth: true }, ut);
  ok(r.status === 200 && r.json.security.twoFactorAuth === true && r.json.security.biometricLogin === false, 'security update accepts a single field', r.text);
  r = await call('PUT', '/api/settings/security', { transactionPinEnabled: true }, ut);
  ok(r.status === 400, 'enabling PIN without a PIN is 400', r.text);
  r = await call('PUT', '/api/settings/security', { transactionPinEnabled: true, newPin: '1234' }, ut);
  ok(r.status === 200 && r.json.security.transactionPinEnabled === true && !('transactionPin' in r.json.security) && r.json.security.twoFactorAuth === true, 'PIN can be set, hash never returned', r.text);
  r = await call('GET', '/api/settings', null, ut);
  ok(r.status === 200 && !('transactionPin' in r.json.security) && r.json.security.transactionPinEnabled === true, 'GET settings hides PIN');
  r = await call('POST', '/api/settings/verify-pin', { pin: '1234' }, ut);
  ok(r.status === 200 && r.json.valid === true, 'right PIN verifies', r.text);
  r = await call('POST', '/api/settings/verify-pin', { pin: '0000' }, ut);
  ok(r.status === 200 && r.json.valid === false, 'wrong PIN is invalid');
  r = await call('POST', '/api/settings/verify-pin', { pin: 'abc' }, ut);
  ok(r.status === 400, 'non-numeric PIN is 400 (was 500)', r.status);
  r = await call('POST', '/api/settings/verify-pin', {}, ut);
  ok(r.status === 400, 'missing PIN is 400 (was 500)', r.status);
  let last;
  for (let i = 0; i < 8; i++) last = await call('POST', '/api/settings/verify-pin', { pin: '9999' }, ut);
  ok(last.status === 429, 'PIN guessing is rate limited', last.status);
  r = await call('POST', '/api/settings/verify-pin', { pin: '1234' }, mk(admin));
  ok(r.status === 400, 'another user has their own PIN state and limiter bucket', r.status);
  r = await call('PUT', '/api/settings/security', { transactionPinEnabled: false }, ut);
  ok(r.status === 200 && r.json.security.transactionPinEnabled === false, 'PIN can be disabled', r.text);

  // ---- profile + education images
  const Image = require(B + '/models/Image');
  r = await up('/api/profile/me/upload-image', (() => { const fd = new FormData(); fd.append('x', 'y'); return fd; })());
  ok(r.status === 400, 'profile upload without file is 400 (was 500)', r.status + r.text);
  r = await up('/api/profile/me/upload-image', form('image', 'p.png', 'image/png', 100));
  ok(r.status === 200 && r.json.profile.profilePicture === 'https://img.test/1.png', 'profile image upload works (was always broken)', r.status + r.text);
  ok(tmpFiles().length === 0, 'profile temp upload removed');
  r = await up('/api/profile/me/upload-image', form('image', 'p2.png', 'image/png', 100));
  ok(r.status === 200 && r.json.profile.profilePicture === 'https://img.test/2.png' && destroyed.includes('pid1') && !(await Image.findOne({ publicId: 'pid1' })), 'replacing the picture removes the old asset', JSON.stringify(destroyed));
  r = await up('/api/profile/me/upload-image?type=cover', form('image', 'c.png', 'image/png', 100));
  ok(r.status === 200 && r.json.profile.coverPhoto === 'https://img.test/3.png', 'cover upload works', r.text);
  r = await call('DELETE', '/api/profile/me/delete-image', null, ut);
  ok(r.status === 200 && destroyed.includes('pid2') && !(await Image.findOne({ publicId: 'pid2' })), 'profile image delete removes asset', r.text);
  r = await call('GET', '/api/profile/me', null, ut);
  ok(r.json.profile.profilePicture === null || !r.json.profile.profilePicture, 'profile picture cleared');
  r = await call('PUT', '/api/profile/me', { bio: 'x'.repeat(200) }, ut);
  ok(r.status === 400, 'overlong bio rejected by route validation', r.status);
  r = await call('PUT', '/api/profile/me', { profilePicture: 'not a url' }, ut);
  ok(r.status === 400, 'invalid picture url rejected', r.status);
  r = await call('PUT', '/api/profile/me', { bio: 'hello', profilePicture: '' }, ut);
  ok(r.status === 200 && r.json.profile.bio === 'hello', 'valid profile update', r.text);
  r = await up('/api/education/upload-image', form('image', 'e.png', 'image/png', 100));
  ok(r.status === 200 && r.json.url === 'https://img.test/4.png' && r.json.public_id === 'pid4' && r.json._id, 'education image upload works (was always broken)', r.status + r.text);
  ok(tmpFiles().length === 0, 'education temp upload removed');
  const edu = await call('POST', '/api/education', { title: 'Budgeting basics', details: '<p>Track every dollar you spend this month.</p>', images: [r.json._id], featuredImage: r.json._id }, mk(admin));
  console.log('   education create status', edu.status, edu.text.slice(0,1500));
  if (edu.status === 201) {
    const d = await call('DELETE', '/api/education/' + edu.json._id, null, mk(admin));
    ok(d.status === 200 && destroyed.includes('pid4') && !(await Image.findOne({ publicId: 'pid4' })), 'deleting a post deletes its images', d.status + d.text);
  }

  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
