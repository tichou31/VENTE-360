// Public storefront DTOs. Never return the private D1 product document.
// No authenticated sessions, D1 writes, checkout or payments in this API.
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const PHOTO = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const MAX_PHOTO_LENGTH = 200000;
const PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 48;
const MAX_OFFSET = 3000;
const unavailableTable = err => /no such table: (?:main\.)?v08_records/i.test(err?.message || "");
const published = "r.collection='products' AND json_extract(r.data,'$.published')=1 AND json_extract(r.data,'$.status')='Actif'";
const headers = {
  "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff",
  "Referrer-Policy":"no-referrer", "Cross-Origin-Resource-Policy":"same-origin"
};
function json(value,status=200,extra={}){
  return Response.json(value,{status,headers:{...headers,...extra}});
}
function intParam(value, fallback, min, max){
  if(value===null)return fallback;
  if(!/^\d{1,5}$/.test(value))return null;
  const n=Number(value);
  return Number.isSafeInteger(n)&&n>=min&&n<=max?n:null;
}
async function catalog(request,db){
  const u=new URL(request.url);
  const limit=intParam(u.searchParams.get("limit"),PAGE_SIZE,1,MAX_PAGE_SIZE);
  const offset=intParam(u.searchParams.get("offset"),0,0,MAX_OFFSET);
  if(limit===null||offset===null)return json({erreur:"Pagination invalide."},400);
  const q=(u.searchParams.get("q")||"").trim();
  const category=(u.searchParams.get("category")||"").trim();
  if(q.length>100||category.length>100)return json({erreur:"Filtre invalide."},400);
  let rows;
  try{
    // Select only the fields agreed for the storefront; exact stock never leaves SQL.
    const result=await db.prepare(`SELECT r.record_id AS id,
      json_extract(r.data,'$.name') AS name,
      json_extract(r.data,'$.description') AS description,
      CAST(ROUND(json_extract(r.data,'$.price') * 100) AS INTEGER) AS priceCents,
      COALESCE(json_extract(c.data,'$.name'),'') AS category,
      CASE WHEN json_extract(r.data,'$.stock') > 0 THEN 1 ELSE 0 END AS available,
      CASE WHEN length(COALESCE(json_extract(r.data,'$.photo'),'')) > 0 THEN 1 ELSE 0 END AS hasPhoto
      FROM v08_records r
      LEFT JOIN v08_records c ON c.collection='categories' AND c.record_id=json_extract(r.data,'$.category')
      WHERE ${published}
      AND (?='' OR instr(lower(COALESCE(json_extract(r.data,'$.name'),'')),lower(?))>0
                OR instr(lower(COALESCE(json_extract(r.data,'$.description'),'')),lower(?))>0)
      AND (?='' OR json_extract(c.data,'$.name')=?)
      ORDER BY r.position,r.record_id LIMIT ? OFFSET ?`).bind(q,q,q,category,category,limit+1,offset).all();
    rows=result.results||[];
  }catch(err){
    // No commercial workspace has been initialized yet: empty public catalogue, no schema writes.
    if(unavailableTable(err))return json({products:[],hasMore:false});
    throw err;
  }
  const products=rows.slice(0,limit).map(row=>({
    id:row.id,name:row.name,description:row.description||"",
    priceCents:row.priceCents,currency:"EUR",category:row.category||"",
    available:row.available===1,imageUrl:row.hasPhoto===1?"/api/shop/image/"+encodeURIComponent(row.id):null
  }));
  return json({products,hasMore:rows.length>limit});
}
async function image(request,db,id){
  if(!ID.test(id))return json({erreur:"Image introuvable."},404);
  let row;
  try{
    row=await db.prepare(`SELECT json_extract(r.data,'$.photo') AS photo
      FROM v08_records r WHERE ${published} AND r.record_id=? LIMIT 1`).bind(id).first();
  }catch(err){
    if(unavailableTable(err))return json({erreur:"Image introuvable."},404);
    throw err;
  }
  if(typeof row?.photo!=="string"||row.photo.length>MAX_PHOTO_LENGTH)return json({erreur:"Image introuvable."},404);
  const match=PHOTO.exec(row.photo);
  if(!match)return json({erreur:"Image introuvable."},404);
  let data;
  try{data=Uint8Array.from(atob(match[2]),ch=>ch.charCodeAt(0));}
  catch{return json({erreur:"Image introuvable."},404);}
  // Check file signature rather than trusting the stored media type.
  const [a,b,c,d,e,f,g,h,i,j,k,l]=data;
  const valid=match[1]==="image/jpeg"?a===0xff&&b===0xd8&&c===0xff:
    match[1]==="image/png"?a===0x89&&b===0x50&&c===0x4e&&d===0x47&&e===0x0d&&f===0x0a&&g===0x1a&&h===0x0a:
    a===0x52&&b===0x49&&c===0x46&&d===0x46&&i===0x57&&j===0x45&&k===0x42&&l===0x50;
  if(!valid)return json({erreur:"Image introuvable."},404);
  return new Response(data,{headers:{...headers,"Content-Type":match[1]}});
}
export async function shopApi(request,env){
  const path=new URL(request.url).pathname;
  if(request.method!=="GET")return json({erreur:"Méthode non autorisée."},405,{Allow:"GET"});
  if(!env.DB)return json({erreur:"Catalogue indisponible."},503);
  try{
    if(path==="/api/shop/catalog")return await catalog(request,env.DB);
    if(path.startsWith("/api/shop/image/"))return await image(request,env.DB,path.slice("/api/shop/image/".length));
    return json({erreur:"Route introuvable."},404);
  }catch(error){
    console.error("VENTE 360 Shop : lecture indisponible",error?.name||"Error");
    return json({erreur:"Catalogue temporairement indisponible."},503);
  }
}
