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

test('authentication and tokens', async () => {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'auth_test' });
  const app = require(B + '/app');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (m, p, body, tok) => {
    const res = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let json = null; try { json = await res.json(); } catch (e) {}
    return { status: res.status, json };
  };
  const reg = { username: 'alice', email: 'alice@example.com', password: 'Str0ng@Passw0rd_1', firstName: 'Alice', lastName: 'Smith', phone: '+15551234567' };
  let r = await call('POST', '/api/auth/register', reg);
  ok(r.status === 201 && r.json.accessToken && r.json.refreshToken, 'register 201 + tokens', JSON.stringify(r));
  const t1 = r.json;
  r = await call('POST', '/api/auth/register', { ...reg, username: 'alice2' });
  ok(r.status === 400, 'duplicate email rejected', JSON.stringify(r));
  r = await call('POST', '/api/auth/register', { ...reg, username: 'bob', email: 'bob@example.com' });
  ok(r.status === 201, 'second user can register (clerkId index)', JSON.stringify(r));
  r = await call('GET', '/api/auth/profile', null, t1.accessToken);
  ok(r.status === 200 && r.json.user.email === reg.email, 'profile with access token', JSON.stringify(r));
  r = await call('GET', '/api/auth/profile', null, t1.refreshToken);
  ok(r.status === 401, 'refresh token rejected as access token', JSON.stringify(r));
  r = await call('POST', '/api/auth/login', { email: reg.email, password: reg.password });
  ok(r.status === 200 && r.json.accessToken, 'login', JSON.stringify(r));
  const t2 = r.json;
  r = await call('POST', '/api/auth/login', { email: reg.email, password: 'Wrong@Passw0rd_1' });
  ok(r.status === 401, 'bad password 401', JSON.stringify(r));
  r = await call('POST', '/api/auth/refresh-token', { refreshToken: t2.refreshToken });
  ok(r.status === 200 && r.json.refreshToken && r.json.refreshToken !== t2.refreshToken, 'refresh rotates token', JSON.stringify(r));
  const t3 = r.json;
  r = await call('POST', '/api/auth/refresh-token', { refreshToken: t2.refreshToken });
  ok(r.status === 401, 'old refresh token no longer valid', JSON.stringify(r));
  r = await call('POST', '/api/auth/refresh-token', { refreshToken: t1.accessToken });
  ok(r.status === 401, 'access token cannot refresh', JSON.stringify(r));
  r = await call('POST', '/api/auth/logout', { refreshToken: t3.refreshToken }, t3.accessToken);
  ok(r.status === 200, 'logout', JSON.stringify(r));
  r = await call('POST', '/api/auth/refresh-token', { refreshToken: t3.refreshToken });
  ok(r.status === 401, 'refresh after logout fails', JSON.stringify(r));
  r = await call('POST', '/api/auth/change-password', { currentPassword: reg.password, newPassword: 'N3w@Passw0rd_Longer', confirmPassword: 'N3w@Passw0rd_Longer' }, t3.accessToken);
  ok(r.status === 200, 'change password', JSON.stringify(r));
  r = await call('POST', '/api/auth/login', { email: reg.email, password: 'N3w@Passw0rd_Longer' });
  ok(r.status === 200, 'login with new password', JSON.stringify(r));
  const t4 = r.json;
  r = await call('POST', '/api/auth/logout-all', null, t4.accessToken);
  ok(r.status === 200, 'logout-all', JSON.stringify(r));
  r = await call('POST', '/api/auth/refresh-token', { refreshToken: t4.refreshToken });
  ok(r.status === 401, 'refresh after logout-all fails', JSON.stringify(r));
  r = await call('PUT', '/api/auth/profile', { firstName: 'Alicia', role: 'admin' }, t4.accessToken);
  const User = require(B + '/models/User');
  const u = await User.findOne({ email: reg.email });
  ok(u.role === 'user', 'profile update cannot escalate role', u.role + JSON.stringify(r));
  r = await call('POST', '/api/auth/forgot-password', { email: reg.email, lastName: 'Smith' });
  ok(r.status === 200, 'forgot password', JSON.stringify(r));
  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
  expect(pass).toBeGreaterThan(0);
}, 240000);
