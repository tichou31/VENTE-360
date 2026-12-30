// V0.8 test workspace: one shared company, versioned records in D1.
const MAX_BYTES = 1500000;
const FEATURE_KEYS = ['physical','digital','services','mixed','subscriptions','rentals','custom','gift','stock','sales','clients','suppliers'];
const COLLECTIONS = ['categories','suppliers','products','movements','clients','sales'];
const LIMITS = {categories:1000,suppliers:1000,products:3000,movements:500,clients:2000,sales:2000};
const bytes = x => new TextEncoder().encode(JSON.stringify(x)).byteLength;
class Invalid extends Error {}
function fail(message) { throw new Invalid(message); }
const object = value => value && typeof value === 'object' && !Array.isArray(value);
function str(value, max, required=false) {
  if(typeof value !== 'string'||value.length>max||(required&&!value.trim()))fail('Champ texte invalide ou trop long.');
  return value;
}
function id(value, empty=false) {
  if(empty&&value==='')return value;
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(value))fail('Identifiant invalide.');
  return value;
}
function number(value,max,integer=false) {
  if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>max||(integer&&!Number.isSafeInteger(value)))fail('Valeur numérique invalide.');
  return value;
}
function bool(value) { if(typeof value!=='boolean')fail('Configuration invalide.');return value; }
function enumValue(value,values) { if(!values.includes(value))fail('Valeur non autorisée.');return value; }
const vatValues=['20','10','5.5','0'];
function initial(){
  return {version:8,company:{name:'',email:'',city:'',vat:'20'},team:[],categories:[],families:[],
    features:Object.fromEntries(FEATURE_KEYS.map(k=>[k,['physical','stock','sales','clients','suppliers'].includes(k)])),
    checks:Array(7).fill(false),products:[],suppliers:[],movements:[],clients:[],sales:[]};
}
function rows(input,name,mapper) {
  if(!Array.isArray(input)||input.length>LIMITS[name])fail('Limite du module '+name+' dépassée.');
  const result=input.map(x=>{if(!object(x))fail('Données invalides.');return mapper(x);});
  if(new Set(result.map(x=>x.id)).size!==result.length)fail('Identifiant en double.');
  return result;
}
function unique(list,key,message){
  const values=list.map(x=>x[key].trim().toLowerCase());
  if(new Set(values).size!==values.length)fail(message);
}
function sanitize(input,current){
  if(!object(input)||!object(input.company)||!object(input.features))fail('Données commerciales invalides.');
  const s=initial(),c=input.company;
  s.company={name:str(c.name,100),email:str(c.email,120),city:str(c.city,100),vat:enumValue(c.vat,vatValues)};
  if(!Array.isArray(input.families)||input.families.length>30)fail('Familles invalides.');
  s.families=[...new Set(input.families.map(x=>str(x,100,true)))];
  s.features=Object.fromEntries(FEATURE_KEYS.map(k=>[k,bool(input.features[k])]));
  s.features.physical=true;
  if(!Array.isArray(input.checks)||input.checks.length!==7)fail('Assistant invalide.');
  s.checks=input.checks.map(bool);
  s.categories=rows(input.categories,'categories',x=>({id:id(x.id),name:str(x.name,80,true),parent:id(x.parent,true),family:str(x.family,100)}));
  const cats=new Map(s.categories.map(x=>[x.id,x]));
  for(const c of s.categories)if(c.parent&&(!cats.has(c.parent)||c.parent===c.id||cats.get(c.parent).parent))fail('Hiérarchie de catégories invalide.');
  s.suppliers=rows(input.suppliers,'suppliers',x=>({id:id(x.id),name:str(x.name,120,true),contact:str(x.contact,100),email:str(x.email,120),phone:str(x.phone,40),city:str(x.city,100),notes:str(x.notes,500),active:bool(x.active)}));
  unique(s.suppliers,'name','Nom de fournisseur en double.');
  const suppliers=new Set(s.suppliers.map(x=>x.id));
  s.products=rows(input.products,'products',x=>{
    const p={id:id(x.id),sku:str(x.sku,50,true),name:str(x.name,120,true),category:id(x.category,true),supplierId:id(x.supplierId,true),supplier:str(x.supplier,120),description:str(x.description,500),cost:number(x.cost,10000000),price:number(x.price,10000000),vat:number(x.vat,100),stock:number(x.stock,1000000,true),min:number(x.min,1000000,true),variants:str(x.variants,300),status:enumValue(x.status,['Brouillon','Actif','Inactif']),photo:str(x.photo,200000)};
    if(p.category&&!cats.has(p.category)||p.supplierId&&!suppliers.has(p.supplierId))fail('Catégorie ou fournisseur introuvable.');
    if(p.photo&&!/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(p.photo))fail('Format de photo non autorisé.');
    // Old V0.8 records and imports remain private unless an admin explicitly publishes.
    p.published=x.published===undefined?false:bool(x.published);
    p.cost=Math.round(p.cost*100)/100;p.price=Math.round(p.price*100)/100;
    return p;
  });
  unique(s.products,'sku','Référence produit en double.');
  s.movements=rows(input.movements,'movements',x=>{
    if(!Number.isSafeInteger(x.delta)||Math.abs(x.delta)>1000000)fail('Mouvement de stock invalide.');
    return {id:id(x.id),date:str(x.date,80,true),product:str(x.product,120,true),delta:x.delta};
  });
  s.clients=rows(input.clients,'clients',x=>({id:id(x.id),name:str(x.name,120,true),email:str(x.email,120),phone:str(x.phone,40),city:str(x.city,100),notes:str(x.notes,500)}));
  // Sales can only be appended by the dedicated server-side action.
  s.sales=current.sales;
  const clients=new Set(s.clients.map(x=>x.id));
  if(s.sales.some(x=>x.clientId&&!clients.has(x.clientId)))fail('Un client lié à une vente ne peut pas être supprimé.');
  if(bytes(s)>MAX_BYTES)fail('Limite de stockage de cette version de test (1,5 Mo) atteinte. Réduisez les photos ou le volume de données.');
  return s;
}
async function ensure(db){
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS v08_workspace (
      id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, commit_id TEXT NOT NULL, updated_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS v08_records (
      collection TEXT NOT NULL, record_id TEXT NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(collection,record_id)
    )`),
    db.prepare("INSERT OR IGNORE INTO v08_workspace(id,revision,commit_id,updated_at) VALUES (1,0,'','')")
  ]);
}
async function load(db){
  const r=await db.prepare(`SELECT w.revision,w.updated_at,r.collection,r.record_id,r.data FROM v08_workspace w
    LEFT JOIN v08_records r ON 1=1 WHERE w.id=1 ORDER BY r.collection,r.position,r.record_id`).all();
  if(!r.results?.length)throw Error('missing workspace');
  const state=initial();
  for(const row of r.results){
    if(row.collection==='config'){
      const c=JSON.parse(row.data);
      for(const k of ['company','families','features','checks'])state[k]=c[k];
    }else if(COLLECTIONS.includes(row.collection))state[row.collection].push(JSON.parse(row.data));
  }
  return {revision:r.results[0].revision,updated_at:r.results[0].updated_at,state};
}
function recordMap(state){
  const m=new Map();
  function add(collection,recordId,position,data){m.set(collection+':'+recordId,[collection,recordId,position,data]);}
  add('config','main',0,{company:state.company,families:state.families,features:state.features,checks:state.checks});
  for(const name of COLLECTIONS)state[name].forEach((value,i)=>add(name,value.id,i,value));
  return m;
}
function chunks(items){
  const groups=[];let group=[],size=2;
  for(const item of items){const n=bytes(item)+1;if(size+n>500000&&group.length){groups.push(group);group=[];size=2;}group.push(item);size+=n;}
  if(group.length)groups.push(group);return groups;
}
async function persist(db,old,next,guard,guardParams){
  const change=crypto.randomUUID(),date=new Date().toISOString();
  const before=recordMap(old.state),after=recordMap(next);
  const updated=[...after].filter(([key,value])=>JSON.stringify(before.get(key))!==JSON.stringify(value)||old.revision===0&&key==='config:main').map(([,value])=>value);
  const removed=[...before].filter(([key])=>!after.has(key)).map(([,value])=>value.slice(0,2));
  if(!updated.length&&!removed.length)return old;
  const statements=[db.prepare(`UPDATE v08_workspace SET revision=revision+1,commit_id=?,updated_at=?
    WHERE id=1 AND revision=? AND ${guard}`).bind(change,date,old.revision,...guardParams)];
  const owned="EXISTS (SELECT 1 FROM v08_workspace WHERE id=1 AND commit_id=?)";
  for(const group of chunks(removed))statements.push(db.prepare(`DELETE FROM v08_records WHERE ${owned}
    AND EXISTS (SELECT 1 FROM json_each(?) j WHERE json_extract(j.value,'$[0]')=collection AND json_extract(j.value,'$[1]')=record_id)`).bind(change,JSON.stringify(group)));
  for(const group of chunks(updated))statements.push(db.prepare(`INSERT INTO v08_records(collection,record_id,position,data)
    SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]')
    FROM json_each(?) WHERE ${owned}
    ON CONFLICT(collection,record_id) DO UPDATE SET position=excluded.position,data=excluded.data`).bind(JSON.stringify(group),change));
  const result=await db.batch(statements);
  if(result[0].meta.changes!==1)return null;
  return {revision:old.revision+1,updated_at:date,state:next};
}
function createSale(data,current){
  if(!current.features.sales)fail('Le module Ventes est désactivé.');
  if(current.sales.length>=LIMITS.sales)fail('Limite des ventes de cette version de test atteinte.');
  const clientId=id(data.clientId,true),client=clientId?current.clients.find(c=>c.id===clientId):null;
  if(clientId&&!client)fail('Client introuvable.');
  if(!Array.isArray(data.lines)||!data.lines.length||data.lines.length>50)fail('Ajoutez 1 à 50 lignes de vente.');
  const next=structuredClone(current),seen=new Set(),lines=[];
  const now=new Date().toISOString(),saleId=crypto.randomUUID();
  let total=0;
  for(const line of data.lines){
    if(!object(line))fail('Ligne de vente invalide.');
    const productId=id(line.productId),qty=number(line.qty,1000000,true);
    if(!qty||seen.has(productId))fail('Quantité invalide ou produit répété.');
    seen.add(productId);
    const p=next.products.find(x=>x.id===productId);
    if(!p||p.status!=='Actif'||p.stock<qty)fail('Produit indisponible ou stock insuffisant.');
    const cents=Math.round(p.price*100),subtotal=cents*qty;
    total+=subtotal;if(!Number.isSafeInteger(total))fail('Total de vente trop élevé.');
    lines.push({productId:p.id,sku:p.sku,name:p.name,qty,unitCents:cents,subtotalCents:subtotal});
    p.stock-=qty;
    next.movements.push({id:crypto.randomUUID(),date:now,product:p.name,delta:-qty});
  }
  next.movements=next.movements.slice(-500);
  next.sales.push({id:saleId,date:now,clientId,clientName:client?.name||'Client de passage',lines,totalCents:total});
  if(bytes(next)>MAX_BYTES)fail('Limite de stockage de cette version de test (1,5 Mo) atteinte.');
  return next;
}
export async function businessRoute(request,env,{json,readJson,activeSession,tokenFrom,tokenHash,administratorGuard,nowSeconds}){
  const path=new URL(request.url).pathname;
  const method=path==='/api/business'?'GET':'POST';
  if(!['/api/business','/api/business/save','/api/business/sale'].includes(path))return json({erreur:'Route introuvable.'},404);
  if(request.method!==method)return json({erreur:'Méthode non autorisée.'},405,{Allow:method});
  const user=await activeSession(request,env);
  if(!user)return json({erreur:'Connexion requise.'},401);
  if(user.role!=='administrateur'||user.mot_de_passe_a_modifier)return json({erreur:'Accès réservé à un administrateur.'},403);
  if(method==='POST'&&request.headers.get('Origin')!==new URL(request.url).origin)return json({erreur:'Origine refusée.'},403);
  await ensure(env.DB);
  const old=await load(env.DB);
  if(method==='GET')return json(old);
  if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return json({erreur:'Format JSON requis.'},415);
  let data;
  try{data=await readJson(request,MAX_BYTES+4096);}catch(error){return json({erreur:'Requête invalide ou trop volumineuse.'},error.message==='body_too_large'?413:400);}
  if(!Number.isSafeInteger(data.revision)||data.revision!==old.revision)return json({erreur:'Les données ont changé sur un autre appareil. Actualisez avant de réessayer.'},409);
  try{
    if(data.mode==='import'&&old.state.sales.length)fail('Une importation globale est bloquée après la première vente.');
    const next=path.endsWith('/sale')?createSale(data,old.state):sanitize(data.state,old.state);
    if(data.mode==='import')for(const product of next.products)product.published=false;
    const guard=[user.id,await tokenHash(tokenFrom(request)),nowSeconds()];
    const saved=await persist(env.DB,old,next,administratorGuard,guard);
    if(!saved)return json({erreur:'Les données ou votre autorisation ont changé. Actualisez avant de réessayer.'},409);
    return json(saved,path.endsWith('/sale')?201:200);
  }catch(error){if(error instanceof Invalid)return json({erreur:error.message},400);throw error;}
}
