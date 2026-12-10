// Ported from the regression suites used while fixing bugs.
const path = require('path');
const B = path.resolve(__dirname, '..', '..');
const express = require(B + '/node_modules/express');
const { ipGeoMiddleware, ipRateLimitMiddleware, getClientIP } = require(B + '/middleware/ipGeoMiddleware');
let pass = 0, fail = 0;
const failures = [];
const ok = (c, n, e = '') => { c ? pass++ : fail++; if (!c) failures.push(n + '  -> ' + e); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  -> ' + e}`); };
test('IP allow-list, proxy headers and per-IP rate limit', async () => {
  const app = express(); // no trust proxy: headers must not be believed
  app.get('/locked', ipGeoMiddleware({ allowedIPs: ['203.0.113.7', '198.51.100.0/24'], allowPrivateIPs: false }), (req, res) => res.json({ ip: req.clientIP }));
  app.get('/open', ipRateLimitMiddleware({ windowMs: 60000, maxRequests: 2 }), (req, res) => res.json({ ok: true }));
  app.use((err, req, res, next) => res.status(err.statusCode || 500).json({ error: err.message }));
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  let r = await fetch(base + '/locked', { headers: { 'x-forwarded-for': '203.0.113.7' } });
  ok(r.status === 403, 'spoofed X-Forwarded-For does not satisfy the allowlist', r.status);
  r = await fetch(base + '/locked', { headers: { 'x-real-ip': '198.51.100.9' } });
  ok(r.status === 403, 'spoofed X-Real-IP does not either', r.status);
  const app2 = express(); app2.set('trust proxy', 1);
  app2.get('/locked', ipGeoMiddleware({ allowedIPs: ['203.0.113.7', '198.51.100.0/24'], allowPrivateIPs: false }), (req, res) => res.json({ ip: req.clientIP }));
  app2.use((err, req, res, next) => res.status(err.statusCode || 500).json({ error: err.message }));
  const s2 = app2.listen(0); const b2 = `http://127.0.0.1:${s2.address().port}`;
  r = await fetch(b2 + '/locked', { headers: { 'x-forwarded-for': '203.0.113.7' } });
  ok(r.status === 200, 'behind a trusted proxy the forwarded address is honoured', r.status);
  r = await fetch(b2 + '/locked', { headers: { 'x-forwarded-for': '198.51.100.200' } });
  ok(r.status === 200, 'CIDR entry matches', r.status);
  r = await fetch(b2 + '/locked', { headers: { 'x-forwarded-for': '198.51.101.1' } });
  ok(r.status === 403, 'outside the CIDR is refused', r.status);
  ok(getClientIP({ ip: '::ffff:10.1.1.1' }) === '10.1.1.1', 'IPv4-mapped address normalised');
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await fetch(base + '/open')).status);
  ok(codes.join() === '200,200,429', 'per-IP rate limit', codes.join());
  server.close(); s2.close();
  expect(failures).toEqual([]);
}, 60000);
