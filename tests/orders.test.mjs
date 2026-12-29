import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,createHmac,pbkdf2Sync,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import worker from '../worker.js';
const origin='https://preview.example.test', token='be'.repeat(32), pepper='ab'.repeat(32);
const previewId='845d3df3-22da-4964-a20f-9ff0db214da5';
const digest=s=>createHash('sha256').update(s).digest('hex');
const password='mot-de-passe-test-long';
function fixture({enabled=true,marked=true,schema=true}={}){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec(`CREATE TABLE v08_workspace(id INTEGER PRIMARY KEY,revision INTEGER NOT NULL,commit_id TEXT,updated_at TEXT);
 INSERT INTO v08_workspace VALUES(1,1,'test','');
 CREATE TABLE v08_records(collection TEXT,record_id TEXT,position INTEGER,data TEXT,PRIMARY KEY(collection,record_id));
 CREATE TABLE collaborateurs(id INTEGER PRIMARY KEY,nom TEXT,prenom TEXT,email TEXT UNIQUE,mot_de_passe_hash TEXT,role TEXT,statut TEXT,date_creation TEXT DEFAULT CURRENT_TIMESTAMP);`);
 const salt=randomBytes(16),key=pbkdf2Sync(password,salt,100000,32,'sha256');
 const hash='pbkdf2_sha256_hmac_v1$100000$'+salt.toString('hex')+'$'+createHmac('sha256',Buffer.from(pepper,'hex')).update(key).digest('hex');
 for(const [id,role] of [[1,'administrateur'],[2,'collaborateur']])sqlite.prepare('INSERT INTO collaborateurs(id,nom,prenom,email,mot_de_passe_hash,role,statut) VALUES(?,?,?,?,?,?,?)').run(id,'Test','Compte',role+'@example.test',hash,role,'actif');
 const put=(id,p)=>sqlite.prepare('INSERT OR REPLACE INTO v08_records VALUES(?,?,?,?)').run('products',id,0,JSON.stringify({id,sku:'TEST-'+id,name:'Produit '+id,price:19.90,stock:10,published:true,status:'Actif',cost:3,supplier:'Privé',...p}));
 put('p1',{});put('p2',{price:5.25});put('hidden',{published:false});put('inactive',{status:'Inactif'});put('sold',{stock:0});
 if(schema)sqlite.exec(readFileSync(new URL('../orders-test-schema.sql',import.meta.url),'utf8'));
 if(schema&&marked)sqlite.prepare('INSERT INTO v10_shop_test_marker VALUES(1,?,?)').run(previewId,digest(token));
 const db={prepare(sql){return {sql,args:[],bind(...args){this.args=args;return this;},
 async first(){return sqlite.prepare(sql).get(...this.args)||null;},async all(){return {results:sqlite.prepare(sql).all(...this.args)};},
 async run(){if(f.onWrite&&sql.startsWith('INSERT INTO v10_shop_orders'))f.onWrite();return {meta:sqlite.prepare(sql).run(...this.args)};}};},
 async batch(stmts){sqlite.exec('BEGIN');try{const result=stmts.map(s=>/RETURNING/i.test(s.sql)?{results:sqlite.prepare(s.sql).all(...s.args)}:{meta:sqlite.prepare(s.sql).run(...s.args)});sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 const env={DB:db,SHOP_TEST_ORDERS_ENABLED:enabled?'true':'false',SHOP_TEST_ORDERS_TOKEN:token,PASSWORD_PEPPER:pepper,
 ASSETS:{async fetch(req){return new Response(readFileSync(new URL('../'+new URL(req.url).pathname.slice(1),import.meta.url),'utf8'),{headers:{'Content-Type':'text/html'}});}}};
 const f={sqlite,env,put,onWrite:null,
 call(path,{method='GET',body,cookie,ip='192.0.2.1',from=origin,headers={}}={}){return worker.fetch(new Request(origin+path,{method,headers:{'CF-Connecting-IP':ip,...(method==='POST'?{Origin:from}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})}),env);},
 async login(role='administrateur'){const r=await f.call('/api/auth/login',{method:'POST',body:{email:role+'@example.test',password}});assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];},
 order(body,opts={}){return f.call('/api/shop/orders',{method:'POST',body,...opts});},
 count(){return sqlite.prepare('SELECT count(*) AS n FROM v10_shop_orders').get().n;},
 revision(){return sqlite.prepare('SELECT revision FROM v08_workspace').get().revision;}
 };return f;
}
const sample=(overrides={})=>({requestId:randomUUID(),lines:[{productId:'p1',quantity:2,expectedUnitCents:1990}],customer:{firstName:'Test',lastName:'Demo',email:'test@example.test'},fulfillment:{mode:'pickup'},expectedTotalCents:3980,...overrides});
const code=async(r,status,c)=>{assert.equal(r.status,status);assert.equal((await r.json()).code,c);};
test('fail closed: flag absent, marker absent, wrong token, missing schema; no initialization',async()=>{
 for(const opt of [{enabled:false},{marked:false},{schema:false}]){
  const f=fixture(opt);
  assert.deepEqual(await(await f.call('/api/shop/order-capabilities')).json(),{enabled:false,mode:'simulation',currency:'EUR'});
  await code(await f.order(sample()),403,'SIMULATION_DISABLED');
  if(opt.schema===false)assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'v10_%'").get().n,0);
  else assert.equal(f.count(),0);
 }
 const f=fixture();f.env.SHOP_TEST_ORDERS_TOKEN='ef'.repeat(32);
 await code(await f.order(sample()),403,'SIMULATION_DISABLED');assert.equal(f.count(),0);
});
test('enabled capability and valid order: immutable server snapshot, no business changes',async()=>{
 const f=fixture(),before=f.sqlite.prepare('SELECT * FROM v08_records ORDER BY record_id').all();
 assert.deepEqual(await(await f.call('/api/shop/order-capabilities')).json(),{enabled:true,mode:'simulation',currency:'EUR'});
 const r=await f.order(sample());assert.equal(r.status,201);const data=await r.json();
 assert.match(data.reference,/^WEB-[A-Za-z0-9_-]{1,60}$/);assert.equal(data.status,'pending');assert.equal(data.totalCents,3980);assert.equal(data.currency,'EUR');assert.equal(data.mode,'simulation');
 assert.deepEqual(Object.keys(data).sort(),['currency','mode','orderId','reference','status','totalCents']);
 const row=f.sqlite.prepare('SELECT * FROM v10_shop_orders').get();assert.equal(JSON.parse(row.lines)[0].unitCents,1990);assert.equal(JSON.parse(row.lines)[0].subtotalCents,3980);
 assert.ok(!row.lines.includes('Privé'));assert.equal(f.revision(),1);assert.deepEqual(f.sqlite.prepare('SELECT * FROM v08_records ORDER BY record_id').all(),before);
});
test('hidden, inactive, sold out, insufficient stock, unknown, changed price and total are definite 409',async()=>{
 const f=fixture();
 for(const [id,qty,price,total] of [['hidden',1,1990,1990],['inactive',1,1990,1990],['sold',1,1990,1990],['p1',10,1990,19900],['unknown',1,1990,1990],['p1',1,1,1],['p1',1,1990,1]]){
  if(qty===10)f.put('p1',{stock:9});
  await code(await f.order(sample({lines:[{productId:id,quantity:qty,expectedUnitCents:price}],expectedTotalCents:total})),409,'CATALOG_CHANGED');
 }
 assert.equal(f.count(),0);
});
test('input, duplicate lines, real email, external origin, media type and oversize are definite errors',async()=>{
 const f=fixture();
 for(const x of [sample({requestId:'invalid'}),sample({customer:{firstName:'Test',lastName:'Demo',email:'test@gmail.com'}}),sample({lines:[{productId:'p1',quantity:0,expectedUnitCents:1990}]}),sample({lines:[{productId:'p1',quantity:11,expectedUnitCents:1990}]}),sample({lines:[{productId:'p1',quantity:1,expectedUnitCents:1990},{productId:'p1',quantity:1,expectedUnitCents:1990}]}),sample({fulfillment:{mode:'real'}}),sample({extra:'x'})])await code(await f.order(x),400,'INVALID_REQUEST');
 await code(await f.order(sample(),{from:'https://evil.example'}),403,'ORIGIN_FORBIDDEN');
 await code(await f.order(sample(),{headers:{'Content-Type':'text/plain'}}),415,'UNSUPPORTED_MEDIA_TYPE');
 await code(await f.order(sample({extra:'x'.repeat(40000)})),413,'BODY_TOO_LARGE');
 assert.equal(f.count(),0);
});
test('identical replay returns original pending receipt even after private state change; mismatch 409',async()=>{
 const f=fixture(),body=sample(),r=await f.order(body),first=await r.json();
 f.sqlite.exec("UPDATE v10_shop_orders SET status='reviewed'");
 f.put('p1',{stock:0,price:55});
 const repeat=await f.order(body);assert.equal(repeat.status,200);assert.deepEqual(await repeat.json(),first);
 await code(await f.order({...body,customer:{...body.customer,firstName:'Different'}}),409,'IDEMPOTENCY_CONFLICT');
 assert.equal(f.count(),1);
});
test('two concurrent identical requests create once; divergent requestId never overwrites',async()=>{
 const f=fixture(),body=sample();
 const results=await Promise.all([f.order(body),f.order(body)]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,201]);assert.deepEqual(await results[0].json(),await results[1].json());assert.equal(f.count(),1);
 const second=sample(),other={...second,customer:{...second.customer,firstName:'Other'}};
 const conflict=await Promise.all([f.order(second),f.order(other)]);
 assert.deepEqual(conflict.map(r=>r.status).sort(),[201,409]);assert.equal(f.count(),2);
});
test('revision changes between validation and insert fail atomically',async()=>{
 const f=fixture();f.onWrite=()=>{f.sqlite.exec('UPDATE v08_workspace SET revision=revision+1');f.onWrite=null;};
 const body=sample();await code(await f.order(body),409,'CATALOG_CHANGED');assert.equal(f.count(),0);
 assert.equal((await f.order(body)).status,201);
});
test('marker revoked between validation and insert blocks write',async()=>{
 const f=fixture();f.onWrite=()=>{f.sqlite.exec('DELETE FROM v10_shop_test_marker');f.onWrite=null;};
 await code(await f.order(sample()),403,'SIMULATION_DISABLED');assert.equal(f.count(),0);
});
test('rate limit per IP and global, no raw IP, replay unaffected',async()=>{
 const f=fixture(),body=sample();
 assert.equal((await f.order(body)).status,201);
 for(let i=0;i<9;i++)assert.equal((await f.order(sample())).status,201);
 const r=await f.order(sample());assert.equal(r.status,429);assert.ok(Number(r.headers.get('retry-after'))>0);
 assert.equal((await f.order(body)).status,200);
 for(let i=0;i<49;i++)assert.equal((await f.order(sample(),{ip:'192.0.2.'+(i+2)})).status,201);
 await code(await f.order(sample(),{ip:'192.0.2.250'}),429,'RATE_LIMITED');
 assert.ok(!JSON.stringify(f.sqlite.prepare('SELECT * FROM v10_shop_attempts').all()).includes('192.0.2.'));
});
test('admin access, list/detail, transitions, stale update and private data isolation',async()=>{
 const f=fixture(),receipt=await(await f.order(sample())).json(),base='/api/admin/shop/orders';
 await code(await f.call(base),401,'AUTH_REQUIRED');
 const staff=await f.login('collaborateur');await code(await f.call(base,{cookie:staff}),403,'FORBIDDEN');
 const admin=await f.login();const list=await(await f.call(base,{cookie:admin})).json();assert.equal(list.orders.length,1);assert.equal(list.orders[0].customer.email,'test@example.test');
 const detail=await(await f.call(base+'/'+receipt.orderId,{cookie:admin})).json();assert.equal(detail.order.reference,receipt.reference);
 const update=(body,opts={})=>f.call(base+'/'+receipt.orderId+'/status',{method:'POST',cookie:admin,body,...opts});
 await code(await update({expectedStatus:'pending',status:'reviewed'},{from:'https://evil.example'}),403,'ORIGIN_FORBIDDEN');
 assert.equal((await update({expectedStatus:'pending',status:'reviewed'})).status,200);
 await code(await update({expectedStatus:'pending',status:'cancelled'}),409,'STATUS_CHANGED');
 assert.equal((await update({expectedStatus:'reviewed',status:'cancelled'})).status,200);
 await code(await update({expectedStatus:'cancelled',status:'pending'}),400,'INVALID_REQUEST');
 assert.equal((await f.call('/api/shop/orders/'+receipt.orderId)).status,404);
 assert.equal((await f.call('/api/shop/orders')).status,405);
 assert.equal(f.revision(),1);assert.equal(f.count(),1);
 assert.equal((await f.call('/commandes-web')).headers.get('location'),'/login');
 assert.equal((await f.call('/orders-admin.html',{cookie:staff})).status,403);
 const page=await f.call('/commandes-web',{cookie:admin});assert.equal(page.status,200);
 const script=(await page.text()).match(/<script>([\s\S]*?)<\/script>/)[1];
 assert.ok(page.headers.get('content-security-policy').includes("'sha256-"+createHash('sha256').update(script).digest('base64')+"'"));
 assert.equal((await f.call('/orders-test-schema.sql')).status,404);
 assert.equal((await f.call('/orders-api.js')).status,404);
});
