// Ported from the regression suites used while fixing bugs.
const path = require('path');
const B = path.resolve(__dirname, '..', '..');
process.chdir(B);
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require(B + '/node_modules/mongoose');
const jwt = require(B + '/node_modules/jsonwebtoken');
const mounts = {
  '/api/receipts': 'receiptRoutes', '/api/clerk': 'clerkSyncRoutes', '/api/auth': 'authRoutes', '/api/transactions': 'transactionRoutes',
  '/api/wallets': 'walletRoutes', '/api/budgets': 'budgetRoutes', '/api/settings': 'settingsRoutes', '/api/profile': 'profileRoutes',
  '/api/categories': 'categoryRoutes', '/api/education': 'educationRoutes', '/api/saving-accounts': 'savingsAccountRoutes',
  '/api/saving-goals': 'savingsGoalRoutes', '/api/savings-rules': 'savingsRuleRoutes', '/api/zhipuai': 'zhipuaiRoutes', '/api/images': 'imageRoutes',
  '/api/reports': 'reportRoutes', '/api/analytics': 'analyticsRoutes', '/api/crypto': 'cryptoRoutes', '/api/admin': 'adminRoutes', '/api/integrations': 'thirdPartyIntegrationRoutes'
};
test('every GET route answers without a server error', async () => {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'sweep' });
  const User = require(B + '/models/User');
  const app = require(B + '/app');
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const admin = await User.create({ username: 'adm', email: 'a@example.com', password: 'Passw0rd!Passw0rd', firstName: 'A', lastName: 'D', role: 'admin' });
  const token = jwt.sign({ userId: admin._id.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const oid = new mongoose.Types.ObjectId().toString();
  const results = [];
  for (const [prefix, file] of Object.entries(mounts)) {
    let router; try { router = require(`${B}/routes/${file}`); } catch (e) { results.push({ prefix, err: 'LOAD ' + e.message }); continue; }
    for (const layer of router.stack) {
      if (!layer.route) continue;
      for (const method of Object.keys(layer.route.methods)) {
        if (method !== 'get') continue;
        const path = prefix + layer.route.path.replace(/:[A-Za-z]+/g, oid);
        try {
          const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
          const res = await fetch(base + path, { headers: { authorization: `Bearer ${token}` }, signal: ctl.signal });
          clearTimeout(t);
          let body = ''; try { body = (await res.text()).slice(0, 160).replace(/\s+/g, ' '); } catch {}
          results.push({ method: 'GET', path: prefix + layer.route.path, status: res.status, body });
        } catch (e) { results.push({ method: 'GET', path: prefix + layer.route.path, status: 'ERR', body: e.message }); }
      }
    }
  }
  results.filter(r => [201,410,400,401].includes(r.status)).forEach(r => console.log('NOTE', r.status, r.path, r.body));
  const bad = results.filter(r => r.err || r.status === 'ERR' || r.status >= 500);
  console.log(`swept ${results.length} GET routes; ${bad.length} with 5xx/errors`);
  bad.forEach(r => console.log(`${r.status || ''} ${r.path || r.prefix}  ${r.err || r.body}`));
  const codes = {}; results.forEach(r => { codes[r.status] = (codes[r.status] || 0) + 1; }); console.log('status histogram', JSON.stringify(codes));
  server.close(); await mongoose.disconnect(); await mongod.stop(); expect(bad.map(r => `${r.status || ''} ${r.path || r.prefix} ${r.err || r.body}`)).toEqual([]);
  expect(results.length).toBeGreaterThan(40);
}, 240000);
