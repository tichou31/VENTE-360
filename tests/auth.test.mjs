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
 const data=await r.json();assert.equal(data.utilisateur.role,'administrateur');assert.ok(!JSON.stringify(data).includes('mot_de_passe_hash'));
 const raw=adminCookie.split('=')[1], row=sqlite.prepare('SELECT * FROM auth_sessions').get();
 assert.notEqual(row.token_hash,raw);assert.equal(row.token_hash,createHash('sha256').update(raw).digest('hex'));
});
test('authenticated session, protected dashboard, and real accounts list',async()=>{
 const r=await call('/api/auth/session',{cookie:adminCookie});assert.equal(r.status,200);assert.equal((await r.json()).utilisateur.nom,'Admin');
 const page=await call('/index.html',{cookie:adminCookie});assert.equal(page.status,200);assert.match(await page.text(),/VENTE 360 V0.8/);assert.equal(page.headers.get('etag'),null);
 const rows=await(await call('/api/auth/collaborateurs',{cookie:adminCookie})).json();assert.equal(rows.collaborateurs.length,2);assert.ok(!JSON.stringify(rows).includes('mot_de_passe_hash'));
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
 for(const name of ['index.html','setup-admin.html','login.html','collaborateur.html','mot-de-passe.html']){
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

const provisional='temp-test-uniquement-123';
const personal='nouveau-test-personnel-456';
let managerCookie, createdId, temporaryCookie, employeeCookie, secondAdminCookie;
const manage=(action,data,c=managerCookie,from=origin)=>call('/api/auth/collaborateurs/'+action,{method:'POST',body:data,cookie:c,from});
const change=(c,old,next,ip='192.0.2.42')=>call('/api/auth/changer-mot-de-passe',{method:'POST',body:{currentPassword:old,newPassword:next},cookie:c,ip});
const newAccount={nom:'Nouveau',prenom:'Test',email:'new@example.test',role:'collaborateur',password:provisional};
test('existing admin can create real accounts; duplicate email and invalid roles rejected',async()=>{
 const r=await login(undefined,undefined,{ip:'192.0.2.41'});assert.equal(r.status,200);managerCookie=cookie(r);
 const created=await manage('creer',newAccount);assert.equal(created.status,201);
 const row=sqlite.prepare('SELECT * FROM collaborateurs WHERE email=?').get(newAccount.email);createdId=row.id;
 assert.match(row.mot_de_passe_hash,/^temporary\$pbkdf2_sha256_hmac_v1\$/);
 assert.ok(!row.mot_de_passe_hash.includes(provisional));
 assert.equal((await manage('creer',newAccount)).status,409);
 assert.equal((await manage('creer',{...newAccount,email:'other2@example.test',role:'superadmin'})).status,400);
 assert.equal((await manage('creer',{...newAccount,email:'other3@example.test',password:'short'})).status,400);
 assert.equal((await manage('creer',{...newAccount,email:'other4@example.test'},managerCookie,'https://evil.example')).status,403);
 assert.equal((await manage('creer',newAccount,'')).status,401);
 const list=await(await call('/api/auth/collaborateurs',{cookie:managerCookie})).json();
 assert.equal(list.collaborateurs.find(x=>x.id===createdId).mot_de_passe_a_modifier,1);
 assert.ok(!JSON.stringify(list).includes(row.mot_de_passe_hash));
});
test('temporary passwords require change; all business and admin routes blocked until changed',async()=>{
 const r=await login(newAccount.email,provisional,{ip:'192.0.2.42'});assert.equal(r.status,200);temporaryCookie=cookie(r);
 assert.equal((await r.json()).utilisateur.mot_de_passe_a_modifier,true);
 for(const path of ['/','/index.html','/collaborateur.html']) assert.equal((await call(path,{cookie:temporaryCookie})).headers.get('location'),'/mot-de-passe');
 assert.equal((await call('/mot-de-passe',{cookie:temporaryCookie})).status,200);
 assert.equal((await call('/api/auth/collaborateurs',{cookie:temporaryCookie})).status,403);
 assert.equal((await manage('creer',newAccount,temporaryCookie)).status,403);
 assert.equal((await change(temporaryCookie,provisional,provisional)).status,400);
 assert.equal((await change(temporaryCookie,'invalid',personal)).status,401);
 const changed=await change(temporaryCookie,provisional,personal);assert.equal(changed.status,200);assert.match(changed.headers.get('set-cookie'),/Max-Age=0/);
 assert.equal((await call('/api/auth/session',{cookie:temporaryCookie})).status,401);
 assert.equal((await login(newAccount.email,provisional,{ip:'192.0.2.42'})).status,401);
 const fresh=await login(newAccount.email,personal,{ip:'192.0.2.42'});assert.equal(fresh.status,200);employeeCookie=cookie(fresh);
 assert.equal((await fresh.json()).utilisateur.mot_de_passe_a_modifier,false);
 assert.equal((await manage('modifier',{...newAccount,id:createdId,statut:'actif'},employeeCookie)).status,403);
 assert.match(await(await call('/',{cookie:employeeCookie})).text(),/Espace collaborateur/);
});
test('administrator cannot disable, demote or reset own account',async()=>{
 const own={id:1,nom:'Admin',prenom:'Test',email:'admin@example.test',role:'collaborateur',statut:'inactif'};
 assert.equal((await manage('modifier',own)).status,403);
 assert.equal((await manage('reinitialiser',{id:1,password:provisional})).status,403);
 assert.equal((await call('/api/auth/session',{cookie:managerCookie})).status,200);
});
test('deactivation invalidates sessions; reactivation requires new login',async()=>{
 const data={...newAccount,id:createdId,statut:'inactif'};delete data.password;
 assert.equal((await manage('modifier',data)).status,200);
 assert.equal((await call('/api/auth/session',{cookie:employeeCookie})).status,401);
 assert.equal((await login(newAccount.email,personal,{ip:'192.0.2.42'})).status,401);
 assert.equal((await manage('modifier',{...data,statut:'actif'})).status,200);
 assert.equal((await call('/api/auth/session',{cookie:employeeCookie})).status,401);
 const r=await login(newAccount.email,personal,{ip:'192.0.2.42'});assert.equal(r.status,200);employeeCookie=cookie(r);
});
test('password reset invalidates existing sessions and requires personalization again',async()=>{
 const newTemp='second-temporaire-987';
 assert.equal((await manage('reinitialiser',{id:createdId,password:newTemp})).status,200);
 assert.equal((await call('/api/auth/session',{cookie:employeeCookie})).status,401);
 assert.equal((await login(newAccount.email,personal,{ip:'192.0.2.42'})).status,401);
 const r=await login(newAccount.email,newTemp,{ip:'192.0.2.42'});assert.equal(r.status,200);
 assert.equal((await r.json()).utilisateur.mot_de_passe_a_modifier,true);
 assert.equal((await change(cookie(r),newTemp,personal)).status,200);
});
test('new administrators cannot access management until changing temporary password',async()=>{
 const profile={...newAccount,email:'admin2@example.test',role:'administrateur'};
 assert.equal((await manage('creer',profile)).status,201);
 const r=await login(profile.email,provisional,{ip:'192.0.2.43'});assert.equal(r.status,200);
 const c=cookie(r);
 assert.equal((await call('/api/auth/collaborateurs',{cookie:c})).status,403);
 assert.equal((await manage('creer',newAccount,c)).status,403);
 assert.equal((await call('/',{cookie:c})).headers.get('location'),'/mot-de-passe');
 assert.equal((await change(c,provisional,personal,'192.0.2.43')).status,200);
 const next=await login(profile.email,personal,{ip:'192.0.2.43'});assert.equal(next.status,200);secondAdminCookie=cookie(next);
 assert.equal((await call('/api/auth/collaborateurs',{cookie:secondAdminCookie})).status,200);
});
test('role changes close previous sessions; demoted admin cannot manage accounts',async()=>{
 const row=sqlite.prepare('SELECT id FROM collaborateurs WHERE email=?').get('admin2@example.test');
 assert.equal((await manage('modifier',{id:row.id,nom:'Nouveau',prenom:'Test',email:'admin2@example.test',role:'collaborateur',statut:'actif'})).status,200);
 assert.equal((await call('/api/auth/session',{cookie:secondAdminCookie})).status,401);
 const r=await login('admin2@example.test',personal,{ip:'192.0.2.43'});assert.equal(r.status,200);
 assert.equal((await call('/api/auth/collaborateurs',{cookie:cookie(r)})).status,403);
 assert.equal((await manage('modifier',{id:createdId,nom:'Nouveau',prenom:'Test',email:'admin2@example.test',role:'collaborateur',statut:'actif'})).status,409);
 const count=sqlite.prepare("SELECT COUNT(*) AS n FROM collaborateurs WHERE role='administrateur' AND statut='actif'").get();assert.equal(count.n,1);
});

let businessRev,businessState;
const businessGet=(c=managerCookie)=>call('/api/business',{cookie:c});
const businessSave=(state=businessState,revision=businessRev,extra={},c=managerCookie)=>call('/api/business/save',{method:'POST',cookie:c,body:{state,revision,...extra}});
const businessSale=(lines,clientId='',revision=businessRev)=>call('/api/business/sale',{method:'POST',cookie:managerCookie,body:{revision,lines,clientId}});
const readBusiness=async r=>{assert.equal(r.status,200);const data=await r.json();businessRev=data.revision;businessState=data.state;return data;};
test('commercial records initialize only for authenticated administrators',async()=>{
 assert.equal((await businessGet('')).status,401);
 const staff=await login('admin2@example.test',personal,{ip:'192.0.2.52'});assert.equal(staff.status,200);
 assert.equal((await businessGet(cookie(staff))).status,403);
 assert.equal((await businessSave({},0,{},cookie(staff))).status,403);
 const emptyShop=await call('/api/shop/catalog');assert.equal(emptyShop.status,200);assert.deepEqual(await emptyShop.json(),{products:[],hasMore:false});
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='v08_workspace'").get().n,0);
 await readBusiness(await businessGet());assert.equal(businessRev,0);assert.equal(businessState.products.length,0);
});
test('all commercial configuration and entities persist in D1 records',async()=>{
 const state=structuredClone(businessState);
 state.company={name:'Entreprise test',email:'test@example.test',city:'Toulouse',vat:'20'};
 state.families=['Accessoires'];state.features.services=true;
 state.categories=[{id:'cat-1',name:'Accessoires',parent:'',family:'Accessoires'}];
 state.suppliers=[{id:'sup-1',name:'Fournisseur test',contact:'',email:'',phone:'',city:'',notes:'',active:true}];
 state.products=[{id:'prod-1',sku:'P1',name:'Produit test',category:'cat-1',supplierId:'sup-1',supplier:'',description:'',cost:5,price:12.34,vat:20,stock:10,min:2,variants:'',status:'Actif',photo:''}];
 state.movements=[{id:'move-1',date:'2026-12-28',product:'Produit test',delta:10}];
 state.clients=[{id:'cl-1',name:'Client test',email:'',phone:'',city:'',notes:''}];
 await readBusiness(await businessSave(state));
 assert.equal(businessRev,1);assert.equal(businessState.company.name,'Entreprise test');
 assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM v08_records').get().n,6);
 const other=await (await businessGet()).json();assert.deepEqual(other.state,businessState);
});
test('invalid data, stale revisions and cross-origin updates do not overwrite records',async()=>{
 let s=structuredClone(businessState);s.products[0].stock=-1;
 assert.equal((await businessSave(s)).status,400);
 s=structuredClone(businessState);s.categories=[];assert.equal((await businessSave(s)).status,400);
 assert.equal((await businessSave(businessState,0)).status,409);
 assert.equal((await call('/api/business/save',{method:'POST',cookie:managerCookie,from:'https://evil.example',body:{state:businessState,revision:businessRev}})).status,403);
 const after=await(await businessGet()).json();assert.equal(after.revision,businessRev);assert.equal(after.state.products[0].stock,10);
});
test('record update, client creation and record deletion persist atomically',async()=>{
 let s=structuredClone(businessState);s.company.name='Entreprise test modifiée';s.clients.push({id:'cl-2',name:'Autre client',email:'',phone:'',city:'',notes:''});
 await readBusiness(await businessSave(s));assert.equal(businessState.clients.length,2);
 s=structuredClone(businessState);s.clients=s.clients.filter(x=>x.id!=='cl-2');
 await readBusiness(await businessSave(s));assert.equal(businessState.clients.length,1);assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM v08_records WHERE collection='clients' AND record_id='cl-2'").get().n,0);
});
test('sale uses server price, records immutable history and decrements stock transactionally',async()=>{
 const response=await businessSale([{productId:'prod-1',qty:3,unitCents:1}],'cl-1');
 assert.equal(response.status,201);const data=await response.json();businessRev=data.revision;businessState=data.state;
 assert.equal(businessState.products[0].stock,7);assert.equal(businessState.sales[0].totalCents,3702);assert.equal(businessState.movements.at(-1).delta,-3);
 assert.equal(businessState.sales[0].clientName,'Client test');
 assert.equal((await businessSale([{productId:'prod-1',qty:3}],'cl-1',businessRev-1)).status,409);
 assert.equal((await businessSale([{productId:'prod-1',qty:8}])).status,400);
 let s=structuredClone(businessState);s.sales=[];s.company.name='Après vente';await readBusiness(await businessSave(s));
 assert.equal(businessState.sales.length,1);assert.equal(businessState.products[0].stock,7);
});
test('client linked to sale cannot be erased, global import is blocked after first sale',async()=>{
 let s=structuredClone(businessState);s.clients=[];assert.equal((await businessSave(s)).status,400);
 assert.equal((await businessSave(businessState,businessRev,{mode:'import'})).status,400);
 const saved=await(await businessGet()).json();assert.equal(saved.state.sales.length,1);assert.equal(saved.state.clients.length,1);
});

const shop=(path='/api/shop/catalog',opts={})=>call(path,opts);
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0yQAAAAASUVORK5CYII=';
test('public catalogue starts empty despite existing active internal products',async()=>{
 const r=await shop();assert.equal(r.status,200);assert.deepEqual(await r.json(),{products:[],hasMore:false});
 assert.match(r.headers.get('cache-control'),/no-store/);
 assert.equal((await shop('/api/shop/image/prod-1')).status,404);
 assert.equal((await shop('/api/shop/catalog',{method:'POST',body:{}})).status,405);
 assert.equal((await shop('/api/shop/catalog?limit=999')).status,400);
});
test('only explicitly published active products appear, with strict public DTO',async()=>{
 const s=structuredClone(businessState),base=s.products[0];
 Object.assign(base,{published:true,photo:png,description:'Description publique',cost:5,supplier:'Fournisseur privé',variants:'Variante interne'});
 s.products.push({...base,id:'private-2',sku:'P2',name:'Privé',published:false,photo:png});
 s.products.push({...base,id:'inactive-3',sku:'P3',name:'Inactif',published:true,status:'Inactif',photo:png});
 s.products.push({...base,id:'soldout-4',sku:'P4',name:'Rupture',published:true,stock:0,photo:''});
 await readBusiness(await businessSave(s));
 const r=await shop();const data=await r.json();assert.equal(r.status,200);
 assert.deepEqual(data.products.map(p=>p.id),['prod-1','soldout-4']);
 assert.deepEqual(data.products[0],{id:'prod-1',name:'Produit test',description:'Description publique',priceCents:1234,currency:'EUR',category:'Accessoires',available:true,imageUrl:'/api/shop/image/prod-1'});
 assert.equal(data.products[1].available,false);assert.equal(data.products[1].imageUrl,null);
 for(const privateField of ['cost','supplier','stock','sku','variants','email','mot_de_passe_hash'])assert.ok(!Object.hasOwn(data.products[0],privateField));
 assert.equal((await shop('/api/shop/catalog?limit=1')).status,200);
 const first=await(await shop('/api/shop/catalog?limit=1')).json();assert.equal(first.products.length,1);assert.equal(first.hasMore,true);
 const next=await(await shop('/api/shop/catalog?limit=1&offset=1')).json();assert.equal(next.products[0].id,'soldout-4');assert.equal(next.hasMore,false);
 const filtered=await(await shop('/api/shop/catalog?q=Rupture&category=Accessoires')).json();assert.deepEqual(filtered.products.map(p=>p.id),['soldout-4']);
});
test('product images are served without private details only when visible',async()=>{
 const r=await shop('/api/shop/image/prod-1');assert.equal(r.status,200);
 assert.equal(r.headers.get('content-type'),'image/png');assert.match(r.headers.get('cache-control'),/no-store/);
 assert.deepEqual(Buffer.from(await r.arrayBuffer()),Buffer.from(png.split(',')[1],'base64'));
 for(const path of ['/api/shop/image/private-2','/api/shop/image/inactive-3','/api/shop/image/soldout-4','/api/shop/image/unknown','/api/shop/image/invalid%20id'])assert.equal((await shop(path)).status,404);
});
test('publication can be revoked immediately and is reserved to admins',async()=>{
 const s=structuredClone(businessState);s.products[0].published=false;
 assert.equal((await businessSave(s,businessRev,{},'')).status,401);
 let invalid=structuredClone(s);invalid.products[0].published='true';assert.equal((await businessSave(invalid)).status,400);
 await readBusiness(await businessSave(s));
 const r=await shop();assert.deepEqual((await r.json()).products.map(p=>p.id),['soldout-4']);
 assert.equal((await shop('/api/shop/image/prod-1')).status,404);
});
test('public GET does not change commercial revision or expose private API',async()=>{
 const before=await(await businessGet()).json();
 await shop();await shop('/api/shop/image/prod-1');
 const after=await(await businessGet()).json();assert.equal(before.revision,after.revision);
 assert.equal((await businessGet('')).status,401);
 assert.equal((await call('/worker.js')).status,404);
 assert.equal((await call('/shop-api.js')).status,404);
});
