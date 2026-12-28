import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { pbkdf2Sync, createHmac, randomBytes, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import worker from '../worker.js';

const origin='https://preview.example.test';
const pepper='ab'.repeat(32);
const password='mot-de-passe-test-long';
const secret='setup-test-only';
const sqlite=new DatabaseSync(':memory:');
sqlite.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE collaborateurs(id INTEGER PRIMARY KEY AUTOINCREMENT, nom TEXT NOT NULL, prenom TEXT NOT NULL,
email TEXT NOT NULL UNIQUE, mot_de_passe_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'collaborateur',
statut TEXT NOT NULL DEFAULT 'actif', date_creation TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
function hash(p=password){
 const salt=randomBytes(16),key=pbkdf2Sync(p,salt,100000,32,'sha256');
 return 'pbkdf2_sha256_hmac_v1$100000$'+salt.toString('hex')+'$'+createHmac('sha256',Buffer.from(pepper,'hex')).update(key).digest('hex');
}
sqlite.prepare('INSERT INTO collaborateurs(nom,prenom,email,mot_de_passe_hash,role) VALUES (?,?,?,?,?)').run('Admin','Test','admin@example.test',hash(),'administrateur');
sqlite.prepare('INSERT INTO collaborateurs(nom,prenom,email,mot_de_passe_hash,role) VALUES (?,?,?,?,?)').run('Employé','Test','staff@example.test',hash(),'collaborateur');
const env={ PASSWORD_PEPPER:pepper, ADMIN_SETUP_SECRET:secret,
  DB: { prepare(sql){return {sql,args:[],bind(...args){this.args=args;return this;},
    async first(){return sqlite.prepare(sql).get(...this.args)||null;},
    async all(){return {results:sqlite.prepare(sql).all(...this.args)};},
    async run(){return {meta:sqlite.prepare(sql).run(...this.args)};}};},
    async batch(statements){sqlite.exec('BEGIN');try{let results=[];for(const s of statements){results.push(/RETURNING/i.test(s.sql)?await s.all():await s.run());}sqlite.exec('COMMIT');return results;}catch(e){sqlite.exec('ROLLBACK');throw e;}}
  },
  ASSETS:{async fetch(req){return new Response(readFileSync(new URL('../'+new URL(req.url).pathname.slice(1),import.meta.url),'utf8'),{headers:{'Content-Type':'text/html','ETag':'test'}});}}
};
function call(path,{method='GET',body,cookie,ip='192.0.2.1',from=origin,headers={}}={}){
 return worker.fetch(new Request(origin+path,{method,headers:{'CF-Connecting-IP':ip, ...(method==='POST'?{Origin:from}:{}), ...(body!==undefined?{'Content-Type':'application/json'}:{}), ...(cookie?{Cookie:cookie}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})}),env);
}
const login=(email='admin@example.test',p=password,opts={})=>call('/api/auth/login',{method:'POST',body:{email,password:p},...opts});
const cookie=r=>r.headers.get('set-cookie').split(';')[0];
let adminCookie,staffCookie;
test('public access to all dashboard aliases is blocked and login is public',async()=>{
 for(const path of ['/','/index','/index.html','/collaborateur.html']){const r=await call(path);assert.equal(r.status,303);assert.equal(r.headers.get('location'),'/login');}
 const r=await call('/login');assert.equal(r.status,200);assert.match(await r.text(),/Connexion/);assert.match(r.headers.get('cache-control'),/no-store/);
 assert.equal((await call('/worker.js')).status,404);
 assert.equal((await call('/setup-admin.html')).headers.get('location'),'/login');
});
test('existing administrator detected; setup cannot create another',async()=>{
 const status=await (await call('/api/auth/setup-status')).json();assert.equal(status.administrateur_existant,true);
 const r=await call('/api/auth/setup-admin',{method:'POST',body:{nom:'X',prenom:'X',email:'another@example.test',password,secret}});assert.equal(r.status,409);
});
test('wrong passwords and unknown accounts use same response, no cookie',async()=>{
 const a=await login('admin@example.test','wrong');const b=await login('nobody@example.test','wrong');
 assert.equal(a.status,401);assert.equal(b.status,401);assert.deepEqual(await a.json(),await b.json());assert.equal(a.headers.get('set-cookie'),null);
});
test('cross-origin POST rejected',async()=>{
 assert.equal((await login(undefined,undefined,{from:'https://evil.example'})).status,403);
 assert.equal((await call('/api/auth/logout',{method:'POST',from:'https://evil.example'})).status,403);
});
test('login accepts existing independent PBKDF2/HMAC hash; opaque secure cookie only',async()=>{
 const r=await login(' ADMIN@example.test ');assert.equal(r.status,200);adminCookie=cookie(r);
 const h=r.headers.get('set-cookie');for(const attr of ['Secure','HttpOnly','SameSite=Strict','Path=/','Max-Age=28800'])assert.ok(h.includes(attr));
 const data=await r.json();assert.equal(data.utilisateur.role,'administrateur');assert.ok(!JSON.stringify(data).includes('mot_de_passe'));
 const raw=adminCookie.split('=')[1], row=sqlite.prepare('SELECT * FROM auth_sessions').get();
 assert.notEqual(row.token_hash,raw);assert.equal(row.token_hash,createHash('sha256').update(raw).digest('hex'));
});
test('authenticated session, protected dashboard, and real accounts list',async()=>{
 const r=await call('/api/auth/session',{cookie:adminCookie});assert.equal(r.status,200);assert.equal((await r.json()).utilisateur.nom,'Admin');
 const page=await call('/index.html',{cookie:adminCookie});assert.equal(page.status,200);assert.match(await page.text(),/VENTE 360 V0.7/);assert.equal(page.headers.get('etag'),null);
 const rows=await(await call('/api/auth/collaborateurs',{cookie:adminCookie})).json();assert.equal(rows.collaborateurs.length,2);assert.ok(!JSON.stringify(rows).includes('mot_de_passe'));
 assert.equal((await call('/api/auth/collaborateurs')).status,401);
});
test('collaborator cannot access administrator dashboard or list',async()=>{
 const r=await login('staff@example.test');assert.equal(r.status,200);staffCookie=cookie(r);
 const page=await call('/index.html',{cookie:staffCookie});assert.match(await page.text(),/Espace collaborateur/);
 assert.equal((await call('/api/auth/collaborateurs',{cookie:staffCookie})).status,403);
});
test('account status changes immediately invalidate sessions',async()=>{
 sqlite.exec("UPDATE collaborateurs SET statut='inactif' WHERE email='staff@example.test'");
 assert.equal((await call('/api/auth/session',{cookie:staffCookie})).status,401);
 assert.equal((await login('staff@example.test')).status,401);
});
test('password change invalidates sessions',async()=>{
 sqlite.prepare("UPDATE collaborateurs SET mot_de_passe_hash=? WHERE id=1").run(hash('another-password-long'));
 assert.equal((await call('/api/auth/session',{cookie:adminCookie})).status,401);
 sqlite.prepare("UPDATE collaborateurs SET mot_de_passe_hash=? WHERE id=1").run(hash());
});
test('logout revokes session server-side and expires cookie',async()=>{
 let r=await login();assert.equal(r.status,200);adminCookie=cookie(r);
 r=await call('/api/auth/logout',{method:'POST',cookie:adminCookie});assert.equal(r.status,200);assert.match(r.headers.get('set-cookie'),/Max-Age=0/);
 assert.equal((await call('/api/auth/session',{cookie:adminCookie})).status,401);
});
test('session expiry and fake token are rejected',async()=>{
 const r=await login();assert.equal(r.status,200);const c=cookie(r);
 sqlite.exec('UPDATE auth_sessions SET expires_at=1');
 assert.equal((await call('/api/auth/session',{cookie:c})).status,401);
 assert.equal((await call('/api/auth/session',{cookie:'__Host-vente360_session='+'0'.repeat(64)})).status,401);
});
test('rate limit per IP and per account, with Retry-After',async()=>{
 for(let i=0;i<10;i++){let r=await login('limited@example.test','wrong',{ip:'192.0.2.9'});assert.equal(r.status,401);}
 let r=await login('other@example.test','wrong',{ip:'192.0.2.9'});assert.equal(r.status,429);assert.ok(Number(r.headers.get('retry-after'))>0);
 r=await login('limited@example.test','wrong',{ip:'192.0.2.10'});assert.equal(r.status,429);
});
test('all inline scripts are authorized by exact CSP hashes (no unsafe inline script)',async()=>{
 const r=await call('/login');const csp=r.headers.get('content-security-policy');assert.ok(csp);assert.ok(!csp.match(/script-src[^;]*unsafe-inline/));
 for(const name of ['index.html','setup-admin.html','login.html','collaborateur.html']){
  const html=readFileSync(new URL('../'+name,import.meta.url),'utf8');
  for(const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g))assert.ok(csp.includes("'sha256-"+createHash('sha256').update(match[1]).digest('base64')+"'"));
 }
});
test('malformed, oversize and unsupported requests rejected',async()=>{
 assert.equal((await call('/api/auth/login')).status,405);
 assert.equal((await call('/api/auth/login',{method:'POST',body:{email:123,password:'x'}})).status,400);
 assert.equal((await call('/api/auth/login',{method:'POST',body:{email:'a'.repeat(5000),password:'x'}})).status,413);
 assert.equal((await call('/api/auth/login',{method:'POST',body:{email:'admin@example.test',password},headers:{'Content-Type':'text/plain'}})).status,415);
});
