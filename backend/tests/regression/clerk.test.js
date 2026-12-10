// Clerk is replaced with a fake so the sign-in flow can be exercised without network access.
const path = require('path');
const B = path.resolve(__dirname, '..', '..');

const mockFakeUsers = {
  user_new1: { id: 'user_new1', firstName: 'Neo', lastName: 'One', username: 'neo', primaryEmailAddressId: 'e1', emailAddresses: [{ id: 'e1', emailAddress: 'neo@example.com', verification: { status: 'verified' } }] },
  user_link: { id: 'user_link', firstName: 'Pat', lastName: 'W', username: 'patnew', primaryEmailAddressId: 'e2', emailAddresses: [{ id: 'e2', emailAddress: 'pat@example.com', verification: { status: 'verified' } }] },
  user_unv: { id: 'user_unv', firstName: 'Eve', lastName: 'X', username: 'eve', primaryEmailAddressId: 'e3', emailAddresses: [{ id: 'e3', emailAddress: 'pat@example.com', verification: { status: 'unverified' } }] },
  user_dup: { id: 'user_dup', firstName: 'Dup', lastName: 'U', username: 'taken', primaryEmailAddressId: 'e4', emailAddresses: [{ id: 'e4', emailAddress: 'dup@example.com', verification: { status: 'verified' } }] },
};

jest.mock('@clerk/express', () => ({
    requireAuth: () => (rq, rs, next) => { const id = rq.headers['x-clerk']; if (!id) return rs.status(401).json({ error: 'unauth' }); rq.auth = { userId: id, sessionId: 'sess' }; next(); },
    clerkClient: { users: { getUser: async (id) => { await new Promise(r => setTimeout(r, 30)); return mockFakeUsers[id]; } } },
    clerkMiddleware: () => (rq, rs, n) => n(),
    getAuth: (rq) => rq.auth || {},
}));

process.env.CLERK_SECRET_KEY = 'sk_test_dummy';
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
let pass = 0, fail = 0;
const failures = [];
const ok = (c, n, e = '') => { c ? pass++ : fail++; if (!c) failures.push(`${n}  -> ${e}`); };

test('Clerk sign-in links, creates and refuses accounts safely', async () => {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'clerk_test' });
  const User = require(B + '/models/User');
  await User.init();
  const { clerkAuthMiddleware } = require(B + '/middleware/clerkAuthMiddleware');
  const express = require('express');
  const app = express();
  app.get('/me', clerkAuthMiddleware, (rq, rs) => rs.json({ id: rq.authUserId }));
  app.use((err, rq, rs, n) => rs.status(500).json({ err: err.message }));
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const hit = async (id) => { const r = await fetch(base + '/me', { headers: id ? { 'x-clerk': id } : {} }); return { status: r.status, json: await r.json().catch(() => null) }; };
  let rs = await Promise.all([1, 2, 3, 4, 5].map(() => hit('user_new1')));
  ok(rs.every(r => r.status === 200), '5 concurrent first requests all succeed', JSON.stringify(rs.map(r => r.status)));
  ok((await User.countDocuments({ clerkId: 'user_new1' })) === 1, 'exactly one user created');
  ok(new Set(rs.map(r => r.json.id)).size === 1, 'all requests resolve to same user');
  const pat = await User.create({ username: 'pat', email: 'pat@example.com', password: 'Passw0rd@Passw0rd', firstName: 'P', lastName: 'W' });
  let r = await hit('user_unv');
  ok(r.status === 409, 'unverified Clerk email is refused (409), not merged', JSON.stringify(r));
  await User.deleteOne({ clerkId: 'user_unv' });
  r = await hit('user_link');
  ok(r.status === 200 && r.json.id === String(pat._id), 'verified Clerk email links to existing account', JSON.stringify(r));
  await User.create({ username: 'taken', email: 'someone@example.com', password: 'Passw0rd@Passw0rd', firstName: 'S', lastName: 'W' });
  r = await hit('user_dup');
  ok(r.status === 200, 'username collision gets a suffix instead of 500', JSON.stringify(r));
  r = await hit(null);
  ok(r.status === 401, 'unauthenticated still 401', JSON.stringify(r));
  server.close(); await mongoose.disconnect(); await mongod.stop();
  expect(failures).toEqual([]);
}, 120000);
