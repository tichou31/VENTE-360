// V1.0 simulation only. Fail closed without both a runtime flag and a marker
// installed manually in the independently verified test database.
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TEST_DB_ID = '845d3df3-22da-4964-a20f-9ff0db214da5';
const TOKEN = /^[0-9a-f]{64}$/i;
const MAX_ORDERS = 1000, WINDOW = 300, MAX_IP = 10, MAX_GLOBAL = 60;
const MAX_BODY = 32768, MAX_PRICE = 1000000000;
const MARKER = 'EXISTS (SELECT 1 FROM v10_shop_test_marker WHERE id=1 AND database_id=? AND token_hash=?)';
const HEADERS = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin'};
const send = (body,status=200,extra={}) => Response.json(body,{status,headers:{...HEADERS,...extra}});
const error = (code,erreur,status,extra={}) => send({code,erreur},status,extra);
const disabled = () => error('SIMULATION_DISABLED','Les commandes de test sont fermées.',403);
const changed = () => error('CATALOG_CHANGED','Le catalogue a changé. Vérifiez le panier.',409);
const unavailable = () => error('UNAVAILABLE','Service temporairement indisponible. Réessayez sans modifier votre demande.',503);
const rateError = retry => error('RATE_LIMITED','Limite de simulation atteinte. Réessayez plus tard.',429,{'Retry-After':String(retry)});
const exact = (obj,keys) => obj && typeof obj==='object' && !Array.isArray(obj) && Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
const cents = v => Number.isSafeInteger(v) && v>=0;
const clean = (v,max) => typeof v==='string' && v.trim().length>0 && v.trim().length<=max && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : null;
const hex = data => Array.from(new Uint8Array(data),b=>b.toString(16).padStart(2,'0')).join('');
const digest = async text => hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)));
async function marker(env) {
  if(env.SHOP_TEST_ORDERS_ENABLED!=='true'||!TOKEN.test(env.SHOP_TEST_ORDERS_TOKEN||'')||!env.DB)return null;
  const hash=await digest(env.SHOP_TEST_ORDERS_TOKEN);
  const args=[TEST_DB_ID,hash];
  try {
    const row=await env.DB.prepare('SELECT 1 AS ok WHERE '+MARKER).bind(...args).first();
    return row?.ok===1 ? args : null;
  } catch(e) {
    if(/no such table: (?:main\.)?v10_shop_test_marker/i.test(e?.message||''))return null;
    throw e;
  }
}
function canonical(data) {
  if(!exact(data,['requestId','lines','customer','fulfillment','expectedTotalCents'])||
     typeof data.requestId!=='string'||!UUID.test(data.requestId)||
     !Array.isArray(data.lines)||!data.lines.length||data.lines.length>100||
     !exact(data.customer,['firstName','lastName','email'])||!exact(data.fulfillment,['mode'])||
     !['pickup','shipping'].includes(data.fulfillment.mode)||!cents(data.expectedTotalCents))return null;
  const firstName=clean(data.customer.firstName,80),lastName=clean(data.customer.lastName,80),email=clean(data.customer.email,120)?.toLowerCase();
  if(!firstName||!lastName||!email||!/^[^\s@]+@example\.test$/.test(email))return null;
  const seen=new Set(),lines=[];
  for(const l of data.lines){
    if(!exact(l,['productId','quantity','expectedUnitCents'])||typeof l.productId!=='string'||!ID.test(l.productId)||
       seen.has(l.productId)||!Number.isSafeInteger(l.quantity)||l.quantity<1||l.quantity>10||
       !cents(l.expectedUnitCents)||l.expectedUnitCents>MAX_PRICE)return null;
    seen.add(l.productId);lines.push({productId:l.productId,quantity:l.quantity,expectedUnitCents:l.expectedUnitCents});
  }
  lines.sort((a,b)=>a.productId<b.productId?-1:a.productId>b.productId?1:0);
  return {requestId:data.requestId.toLowerCase(),lines,customer:{firstName,lastName,email},fulfillment:{mode:data.fulfillment.mode},expectedTotalCents:data.expectedTotalCents};
}
const find = (db,id) => db.prepare('SELECT request_hash,order_id,reference,total_cents FROM v10_shop_orders WHERE request_id=?').bind(id).first();
// Immutable receipt deliberately returns pending even if the private workflow
// has subsequently reviewed or cancelled the request. This is not a status lookup.
const receipt = (row,status) => send({orderId:row.order_id,reference:row.reference,status:'pending',totalCents:row.total_cents,currency:'EUR',mode:'simulation'},status);
function replay(row,hash) {
  if(!row)return null;
  return row.request_hash===hash ? receipt(row,200) : error('IDEMPOTENCY_CONFLICT','Cette clé correspond à une autre demande.',409);
}
async function allowAttempt(db,request,env,mark,now) {
  // Fixed window; total limit bounds the number of per-IP buckets. No raw IP stored.
  const ip=String(request.headers.get('CF-Connecting-IP')||'unknown').slice(0,128);
  const scope='ip:'+await digest(env.SHOP_TEST_ORDERS_TOKEN+':orders:'+ip);
  const start=Math.floor(now/WINDOW)*WINDOW;
  const results=await db.batch([
    db.prepare('DELETE FROM v10_shop_attempts WHERE window_start < ? AND '+MARKER).bind(start,...mark),
    db.prepare(`INSERT INTO v10_shop_attempts(scope,window_start,attempts)
      SELECT 'global',?,1 WHERE ${MARKER}
      ON CONFLICT(scope,window_start) DO UPDATE SET attempts=MIN(attempts+1,61) RETURNING attempts`).bind(start,...mark),
    db.prepare(`INSERT INTO v10_shop_attempts(scope,window_start,attempts)
      SELECT ?,?,1 WHERE ${MARKER} AND EXISTS(SELECT 1 FROM v10_shop_attempts WHERE scope='global' AND window_start=? AND attempts<=?)
      ON CONFLICT(scope,window_start) DO UPDATE SET attempts=MIN(attempts+1,11) RETURNING attempts`).bind(scope,start,...mark,start,MAX_GLOBAL)
  ]);
  const global=Number(results[1].results?.[0]?.attempts),local=Number(results[2].results?.[0]?.attempts);
  return {allowed:global<=MAX_GLOBAL&&local<=MAX_IP,retry:start+WINDOW-now};
}
async function publicOrder(request,env,mark,helpers) {
  if(request.headers.get('Origin')!==new URL(request.url).origin)return error('ORIGIN_FORBIDDEN','Origine refusée.',403);
  if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return error('UNSUPPORTED_MEDIA_TYPE','Format JSON requis.',415);
  let raw;
  try {raw=await helpers.readJson(request,MAX_BODY);}
  catch(e){return e.message==='body_too_large'?error('BODY_TOO_LARGE','Demande trop volumineuse.',413):error('INVALID_REQUEST','Demande invalide.',400);}
  const data=canonical(raw);
  if(!data)return error('INVALID_REQUEST','Vérifiez les données fictives et les articles.',400);
  const db=env.DB;
  // Canonical hash detects a changed request key. It is never exposed.
  const hash=await digest(JSON.stringify(data));
  const existing=replay(await find(db,data.requestId),hash);
  if(existing)return existing;
  const now=helpers.nowSeconds();
  const allowed=await allowAttempt(db,request,env,mark,now);
  if(!allowed.allowed)return replay(await find(db,data.requestId),hash)||rateError(allowed.retry);
  const sameOrChanged=async()=>replay(await find(db,data.requestId),hash)||changed();
  let result;
  try {
    result=await db.prepare(`SELECT w.revision,r.record_id AS id,
      json_extract(r.data,'$.name') AS name,json_extract(r.data,'$.sku') AS sku,
      CAST(ROUND(json_extract(r.data,'$.price')*100) AS INTEGER) AS unitCents,
      json_extract(r.data,'$.stock') AS stock
      FROM v08_workspace w LEFT JOIN v08_records r ON r.collection='products'
      AND json_extract(r.data,'$.published')=1 AND json_extract(r.data,'$.status')='Actif'
      AND r.record_id IN (SELECT value FROM json_each(?)) WHERE w.id=1`).bind(JSON.stringify(data.lines.map(l=>l.productId))).all();
  } catch(e) {
    if(/no such table: (?:main\.)?v08_(workspace|records)/i.test(e?.message||''))return sameOrChanged();
    throw e;
  }
  const rows=result.results||[],revision=rows[0]?.revision;
  if(!Number.isSafeInteger(revision))return sameOrChanged();
  const byId=new Map(rows.map(r=>[r.id,r])),lines=[];
  let total=0;
  for(const l of data.lines){
    const p=byId.get(l.productId);
    if(!p||typeof p.name!=='string'||!cents(p.unitCents)||p.unitCents!==l.expectedUnitCents||
      !Number.isSafeInteger(p.stock)||p.stock<l.quantity)return sameOrChanged();
    const subtotalCents=p.unitCents*l.quantity;
    total+=subtotalCents;
    if(!cents(total))return error('INVALID_REQUEST','Total invalide.',400);
    lines.push({productId:l.productId,sku:p.sku,name:p.name,quantity:l.quantity,unitCents:p.unitCents,subtotalCents});
  }
  if(total!==data.expectedTotalCents)return sameOrChanged();
  const id=crypto.randomUUID(),ref='WEB-'+id,created=new Date().toISOString();
  // One SQLite statement: both the catalog revision and environment marker
  // are checked in the same write as the immutable order snapshot.
  const written=await db.prepare(`INSERT INTO v10_shop_orders
    (request_id,request_hash,order_id,reference,created_at,status,total_cents,customer,fulfillment,lines)
    SELECT ?,?,?,?,?,'pending',?,?,?,? WHERE ${MARKER}
    AND EXISTS(SELECT 1 FROM v08_workspace WHERE id=1 AND revision=?)
    AND (SELECT COUNT(*) FROM v10_shop_orders) < ?
    ON CONFLICT(request_id) DO NOTHING`).bind(data.requestId,hash,id,ref,created,total,JSON.stringify(data.customer),data.fulfillment.mode,JSON.stringify(lines),...mark,revision,MAX_ORDERS).run();
  if(Number(written.meta?.changes)===1)return receipt({order_id:id,reference:ref,total_cents:total},201);
  const duplicate=replay(await find(db,data.requestId),hash);
  if(duplicate)return duplicate;
  if(!await marker(env))return disabled();
  const count=await db.prepare('SELECT COUNT(*) AS n FROM v10_shop_orders').first();
  if(count?.n>=MAX_ORDERS)return rateError(3600);
  return changed();
}
const integerParam=(v,d,min,max)=>v===null?d:/^\d{1,5}$/.test(v)&&Number(v)>=min&&Number(v)<=max?Number(v):null;
function privateOrder(row) {
  return {orderId:row.order_id,reference:row.reference,createdAt:row.created_at,status:row.status,
    totalCents:row.total_cents,currency:'EUR',mode:'simulation',customer:JSON.parse(row.customer),
    fulfillment:{mode:row.fulfillment},lines:JSON.parse(row.lines)};
}
async function adminOrder(request,env,mark,h) {
  const user=await h.activeSession(request,env);
  if(!user)return error('AUTH_REQUIRED','Connexion requise.',401);
  if(user.role!=='administrateur'||user.mot_de_passe_a_modifier)return error('FORBIDDEN','Accès administrateur requis.',403);
  if(!mark)return disabled();
  const url=new URL(request.url),base='/api/admin/shop/orders',suffix=url.pathname.slice(base.length);
  const db=env.DB,session=[user.id,await h.tokenHash(h.tokenFrom(request)),h.nowSeconds()];
  const access=async()=>!!(await db.prepare('SELECT 1 AS ok WHERE '+h.administratorGuard+' AND '+MARKER).bind(...session,...mark).first());
  if(!await access())return error('FORBIDDEN','Accès administrateur requis.',403);
  const cols='order_id,reference,created_at,status,total_cents,customer,fulfillment,lines';
  if(request.method==='GET'&&suffix===''){
    const limit=integerParam(url.searchParams.get('limit'),25,1,50),offset=integerParam(url.searchParams.get('offset'),0,0,1000);
    if(limit===null||offset===null)return error('INVALID_REQUEST','Pagination invalide.',400);
    const rows=(await db.prepare(`SELECT ${cols} FROM v10_shop_orders WHERE ${h.administratorGuard} AND ${MARKER}
      ORDER BY created_at DESC,order_id DESC LIMIT ? OFFSET ?`).bind(...session,...mark,limit+1,offset).all()).results||[];
    return send({orders:rows.slice(0,limit).map(privateOrder),hasMore:rows.length>limit});
  }
  const match=/^\/([0-9a-f-]{36})(\/status)?$/.exec(suffix);
  if(!match||!UUID.test(match[1]))return error('NOT_FOUND','Route introuvable.',404);
  const id=match[1];
  if(request.method==='GET'&&!match[2]){
    const row=await db.prepare(`SELECT ${cols} FROM v10_shop_orders WHERE order_id=? AND ${h.administratorGuard} AND ${MARKER}`).bind(id,...session,...mark).first();
    return row?send({order:privateOrder(row)}):error('NOT_FOUND','Commande introuvable.',404);
  }
  if(request.method!=='POST'||!match[2])return error('INVALID_REQUEST','Méthode non autorisée.',405);
  if(request.headers.get('Origin')!==url.origin)return error('ORIGIN_FORBIDDEN','Origine refusée.',403);
  if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return error('UNSUPPORTED_MEDIA_TYPE','Format JSON requis.',415);
  let data;
  try{data=await h.readJson(request,1024);}catch(e){return e.message==='body_too_large'?error('BODY_TOO_LARGE','Demande trop volumineuse.',413):error('INVALID_REQUEST','Demande invalide.',400);}
  if(!exact(data,['expectedStatus','status'])||
    !(data.expectedStatus==='pending'&&['reviewed','cancelled'].includes(data.status)||data.expectedStatus==='reviewed'&&data.status==='cancelled'))
    return error('INVALID_REQUEST','Transition invalide.',400);
  const res=await db.prepare(`UPDATE v10_shop_orders SET status=? WHERE order_id=? AND status=?
    AND ${h.administratorGuard} AND ${MARKER}`).bind(data.status,id,data.expectedStatus,...session,...mark).run();
  if(Number(res.meta?.changes)!==1)return error('STATUS_CHANGED','État ou accès modifié. Actualisez.',409);
  return send({orderId:id,status:data.status});
}
export async function orderRoute(request,env,helpers){
  const path=new URL(request.url).pathname;
  try{
    if(path==='/api/shop/order-capabilities'){
      if(request.method!=='GET')return error('INVALID_REQUEST','Méthode non autorisée.',405);
      return send({enabled:!!await marker(env),mode:'simulation',currency:'EUR'});
    }
    const mark=await marker(env);
    if(path==='/api/shop/orders'){
      if(request.method!=='POST')return error('INVALID_REQUEST','Méthode non autorisée.',405);
      if(!mark)return disabled();
      return await publicOrder(request,env,mark,helpers);
    }
    if(path==='/api/admin/shop/orders'||path.startsWith('/api/admin/shop/orders/'))return await adminOrder(request,env,mark,helpers);
    return error('NOT_FOUND','Route introuvable.',404);
  }catch(e){
    // No names, emails, request bodies, IDs or SQL errors in logs.
    console.error('VENTE 360 : commandes indisponibles',e?.name||'Error');
    return unavailable();
  }
}
