// Ported from the regression suites used while fixing bugs.
const path = require('path');
const B = path.resolve(__dirname, '..', '..');
let pass=0,fail=0;const failures=[];const ok=(c,n)=>{c?pass++:(fail++,failures.push(n))};

test('response filter hides secrets and fails closed',()=>{
const f=require(B+'/middleware/responseFilterMiddleware');

const run=(mw,req,payload)=>{let out,code=200;const res={json(d){out=d;return this},status(c){code=c;return this}};mw(req,res,()=>{});res.json(payload);return {out,code}};
const fields=['credentials','encryptedCredentials','encryptionMetadata','webhookConfig.secret','apiKey','token','secret'];
const mw=f.responseFilterMiddleware({sensitiveFields:fields,includeMetadata:true});
const doc={name:'x',credentials:{apiKey:'K'},webhookConfig:{url:'u',secret:'S'}};
let r=run(mw,{path:'/',user:{role:'admin'}},{success:true,data:[doc,doc]});
ok(Array.isArray(r.out.data)&&r.out.data.every(i=>!('credentials' in i)&&!('secret' in i.webhookConfig)&&i.webhookConfig.url==='u'),'array under data is filtered');
r=run(mw,{path:'/',user:{role:'admin'}},{success:true,data:{integration:doc,test:1}});
ok(!('credentials' in r.out.data.integration)&&!('secret' in r.out.data.integration.webhookConfig),'nested object is filtered');
ok(doc.credentials&&doc.webhookConfig.secret==='S','original object not mutated');
r=run(mw,{path:'/',user:{role:'admin'}},{success:true,integration:doc});
ok(!('credentials' in r.out.integration),'payload without data key is filtered');
r=run(mw,{path:'/',user:{role:'admin',permissions:['view_credentials']}},{data:doc});
ok(!('credentials' in r.out.data),'permission without MFA does not reveal credentials');
r=run(mw,{path:'/',mfaVerified:true,user:{role:'admin',permissions:['view_credentials']}},{data:doc});
ok(r.out.data.credentials&&r.out.data.credentials.apiKey===undefined&&r.out.data.webhookConfig.secret===undefined,'MFA + permission reveals credentials only, other secrets stay hidden');
const cyc={};cyc.self=cyc;
r=run(mw,{path:'/',user:{}},{data:cyc});
ok(r.code===500&&r.out.success===false,'filter failure fails closed');
ok(f.sanitizeResponseData({a:{password:'p'},b:1},{redactInsteadOfRemove:true}).a.password==='[REDACTED]','sanitizeResponseData redacts deeply');


expect(failures).toEqual([]);
});
