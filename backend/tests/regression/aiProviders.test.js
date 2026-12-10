// Ported from the regression suites used while fixing bugs.
const path = require('path');
const B = path.resolve(__dirname, '..', '..');
const http = require('http');
let pass = 0, fail = 0;
const failures = [];
const ok = (c, n, e = '') => { c ? pass++ : fail++; if (!c) failures.push(n + '  -> ' + e); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  -> ' + e}`); };
const hits = [];
const mock = (name, status = 200) => new Promise(res => {
  const s = http.createServer((req, rsp) => {
    let body = ''; req.on('data', d => body += d); req.on('end', () => {
      const b = JSON.parse(body || '{}'); hits.push({ name, auth: req.headers.authorization, referer: req.headers['http-referer'], title: req.headers['x-title'], model: b.model, url: req.url });
      rsp.setHeader('content-type', 'application/json');
      if (s.status !== 200) { rsp.statusCode = s.status; return rsp.end(JSON.stringify({ error: { message: 'boom' } })); }
      rsp.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'from ' + name }, finish_reason: 'stop' }] }));
    });
  });
  s.status = status; s.listen(0, () => res(s));
});
const reset = () => { for (const k of Object.keys(process.env)) if (/^(AI_|OPENROUTER_|GROQ_|NVIDIA_)/.test(k)) delete process.env[k]; hits.length = 0; };
test('provider switching: OpenRouter, Groq and NVIDIA', async () => {
  const or = await mock('openrouter'), gq = await mock('groq'), nv = await mock('nvidia');
  const url = (s) => `http://127.0.0.1:${s.address().port}/v1`;
  const wire = () => { process.env.OPENROUTER_BASE_URL = url(or); process.env.GROQ_BASE_URL = url(gq); process.env.NVIDIA_BASE_URL = url(nv); };
  const load = () => { delete require.cache[require.resolve(B + '/services/aiClient')]; return require(B + '/services/aiClient'); };
  const msgs = [{ role: 'user', content: 'hi' }];

  reset(); let ai = load();
  ok(ai.getProviderInfo().configured === false, 'no key -> not configured');
  await ai.send(msgs).then(() => ok(false, 'throws without a key'), e => ok(/No AI provider/.test(e.message), 'clear error without a key', e.message));

  reset(); wire(); process.env.OPENROUTER_API_KEY = 'or-key'; process.env.AI_APP_NAME = 'TestApp'; ai = load();
  let r = await ai.send(msgs);
  ok(r === 'from openrouter' && hits[0].auth === 'Bearer or-key' && hits[0].model === 'meta-llama/llama-3.3-70b-instruct' && hits[0].title === 'TestApp' && !!hits[0].referer, 'OpenRouter: key, default model, attribution headers', JSON.stringify(hits[0]));

  reset(); wire(); process.env.GROQ_API_KEY = 'gq-key'; ai = load();
  r = await ai.send(msgs);
  ok(r === 'from groq' && hits[0].model === 'llama-3.3-70b-versatile', 'Groq auto-selected when it is the only key', JSON.stringify(hits[0]));

  reset(); wire(); process.env.NVIDIA_API_KEY = 'nv-key'; ai = load();
  r = await ai.send(msgs);
  ok(r === 'from nvidia' && hits[0].model === 'meta/llama-3.3-70b-instruct', 'NVIDIA works with only its key (previous behaviour)', JSON.stringify(hits[0]));

  reset(); wire(); Object.assign(process.env, { OPENROUTER_API_KEY: 'a', GROQ_API_KEY: 'b', NVIDIA_API_KEY: 'c', AI_PROVIDER: 'groq', AI_MODEL: 'my/model' }); ai = load();
  r = await ai.send(msgs);
  ok(r === 'from groq' && hits[0].model === 'my/model', 'AI_PROVIDER + AI_MODEL override', JSON.stringify(hits[0]));
  ok(ai.getProviderInfo().provider === 'groq' && JSON.stringify(ai.getProviderInfo()).indexOf('"b"') === -1, 'provider info hides keys');

  reset(); wire(); Object.assign(process.env, { OPENROUTER_API_KEY: 'a', GROQ_API_KEY: 'b', AI_PROVIDER: 'openrouter', GROQ_MODEL: 'groq/own' }); or.status = 500; ai = load();
  hits.length = 0; r = await ai.send(msgs);
  ok(r === 'from groq' && hits.map(h => h.name).join() === 'openrouter,groq' && hits[1].model === 'groq/own', 'fails over to the next keyed provider with its own model', JSON.stringify(hits));
  or.status = 200;

  reset(); wire(); Object.assign(process.env, { OPENROUTER_API_KEY: 'a', GROQ_API_KEY: 'b', AI_PROVIDER: 'openrouter', AI_FALLBACK: 'false' }); or.status = 500; ai = load();
  hits.length = 0; await ai.send(msgs).then(() => ok(false, 'AI_FALLBACK=false throws'), e => ok(/AI service error/.test(e.message) && hits.length === 1, 'AI_FALLBACK=false does not fail over', hits.length));
  or.status = 200;

  reset(); wire(); Object.assign(process.env, { OPENROUTER_API_KEY: 'a', AI_PROVIDER: 'openrouter' }); or.status = 401; ai = load();
  await ai.send(msgs).then(() => ok(false, '401 throws'), e => ok(/authentication/i.test(e.message), '401 -> authentication error', e.message));
  or.status = 200;

  reset(); process.env.AI_PROVIDER = 'gemini'; process.env.GROQ_API_KEY = 'x'; ai = load();
  ok(ai.getProviderInfo().configured === false && /Unknown AI_PROVIDER/.test(ai.getProviderInfo().error), 'unknown provider is reported');
  reset(); process.env.AI_PROVIDER = 'groq'; process.env.NVIDIA_API_KEY = 'x'; ai = load();
  ok(/GROQ_API_KEY is not set/.test(ai.getProviderInfo().error), 'selected provider without a key is reported');

  reset(); wire(); Object.assign(process.env, { OPENROUTER_API_KEY: 'a', AI_PROVIDER: 'openrouter', AI_FALLBACK: 'false' }); or.status = 500; ai = load();
  for (let i = 0; i < 3; i++) await ai.send(msgs).catch(() => {});
  hits.length = 0; await ai.send(msgs).catch(e => ok(/temporarily unavailable/.test(e.message) && hits.length === 0, 'circuit breaker opens after repeated failures', e.message + hits.length));
  [or, gq, nv].forEach(s => s.close());
  expect(failures).toEqual([]);
}, 60000);
