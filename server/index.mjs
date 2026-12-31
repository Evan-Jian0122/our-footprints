import {createServer} from 'node:http';
import {searchChinaPlaces} from './china-places.mjs';
import {DatabaseSync} from 'node:sqlite';
import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,existsSync,unlinkSync,statSync} from 'node:fs';
import {resolve,join,extname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const dataDir=resolve(process.env.DATA_DIR||join(root,'data'));
const password=process.env.FOOTPRINTS_PASSWORD,secret=process.env.FOOTPRINTS_SESSION_KEY,origin=process.env.PUBLIC_ORIGIN;
if(!password||!secret||secret.length<32||!origin)throw Error('Configure FOOTPRINTS_PASSWORD, FOOTPRINTS_SESSION_KEY (32+ characters), PUBLIC_ORIGIN');
const publicOrigin=new URL(origin).origin;
const secure=publicOrigin.startsWith('https:');
if(!secure && !['localhost','127.0.0.1'].includes(new URL(publicOrigin).hostname))throw Error('HTTPS is required for public deployment');
mkdirSync(join(dataDir,'photos'),{recursive:true});
const db=new DatabaseSync(join(dataDir,'journal.sqlite'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS members(id TEXT PRIMARY KEY, name TEXT NOT NULL, seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS trips(id TEXT PRIMARY KEY,title TEXT NOT NULL,city TEXT NOT NULL,country TEXT NOT NULL,date TEXT NOT NULL,lat REAL NOT NULL,lon REAL NOT NULL,story TEXT NOT NULL,participants TEXT NOT NULL,kind TEXT NOT NULL,author TEXT NOT NULL,updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY,trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,name TEXT NOT NULL,author TEXT NOT NULL,created INTEGER NOT NULL,mime TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,kind TEXT NOT NULL,body TEXT NOT NULL,author TEXT NOT NULL,created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS login_attempts(id TEXT PRIMARY KEY,count INTEGER NOT NULL,expires INTEGER NOT NULL);
`);
// Non-destructive migration: retain all existing trips and photos; old 0/0 placeholders are unpinned.
if(!db.prepare("PRAGMA table_info(trips)").all().some(c=>c.name==="has_location")){
 db.exec("ALTER TABLE trips ADD COLUMN has_location INTEGER NOT NULL DEFAULT 1; UPDATE trips SET has_location=0 WHERE lat=0 AND lon=0;");
}
const sign=x=>createHmac('sha256',secret+'\0'+password).update(x).digest('base64url');
const same=(a,b)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)};
const cookie=secure?'__Host-footprints':'footprints';
const cookieAttr='; Path=/; HttpOnly; SameSite=Strict'+(secure?'; Secure':'');
const life=30*24*3600;
const session=name=>{const payload=Buffer.from(JSON.stringify({userId:sign('name:'+name.normalize('NFKC').toLowerCase()),displayName:name,expires:Math.floor(Date.now()/1000)+life})).toString('base64url');return cookie+'='+payload+'.'+sign('session:'+payload)+cookieAttr+'; Max-Age='+life};
function user(req){try{const token=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1);if(!token||token.length>2000)return null;const [p,s,...rest]=token.split('.');if(!p||!s||rest.length||!same(s,sign('session:'+p)))return null;const v=JSON.parse(Buffer.from(p,'base64url').toString());return v.expires>Date.now()/1000&&typeof v.userId==='string'&&typeof v.displayName==='string'?v:null}catch{return null}}
function json(res,status,value,headers={}){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers});res.end(JSON.stringify(value))}
const str=(x,max=2000)=>typeof x==='string'?x.trim().slice(0,max):'';
const photoPath=id=>join(dataDir,'photos',id);
const validId=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
const types={'image/jpeg':b=>b[0]===255&&b[1]===216,'image/png':b=>b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),'image/webp':b=>b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP','image/gif':b=>['GIF87a','GIF89a'].includes(b.subarray(0,6).toString())};
async function body(req,max){const arr=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>max){const e=Error('Request too large');e.status=413;throw e}arr.push(chunk)}return Buffer.concat(arr)}
function parseJson(b){try{return JSON.parse(b)}catch{const e=Error('Invalid JSON');e.status=400;throw e}}
// Authenticated, bounded city lookup; sends only a public place name and ISO country code.
const geoCache=new Map();let geoMinute=0,geoCount=0;
async function searchPlaces(url,res){
 const q=str(url.searchParams.get('q'),100),cc=(url.searchParams.get('country')||'').trim().toUpperCase(),lang=url.searchParams.get('lang')==='zh'?'zh':'en';
 if(q.length<2||!/^[A-Z]{2}$/.test(cc))return json(res,400,{error:'Choose a country and enter at least two characters'});
 const local=cc==='CN'?searchChinaPlaces(q,lang):[];
 if(local.length)return json(res,200,{results:local});
 const key=JSON.stringify([cc,lang,q.toLowerCase()]),cached=geoCache.get(key),now=Date.now();
 if(cached&&cached.expires>now)return json(res,200,{results:cached.results});
 const minute=Math.floor(now/60000);if(geoMinute!==minute){geoMinute=minute;geoCount=0}if(++geoCount>60)return json(res,429,{error:'Location search is busy'});
 const endpoint=new URL('https://geocoding-api.open-meteo.com/v1/search');
 endpoint.search=new URLSearchParams({name:q,countryCode:cc,language:lang,count:'12',format:'json'}).toString();
 try{
  const r=await fetch(endpoint,{signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});
  if(!r.ok)throw Error('Geo lookup failed');
  const body=await r.json();
  const results=(Array.isArray(body.results)?body.results:[]).filter(x=>x.country_code===cc&&typeof x.name==='string'&&Number.isFinite(x.latitude)&&Number.isFinite(x.longitude)&&Math.abs(x.latitude)<=90&&Math.abs(x.longitude)<=180).slice(0,12).map(x=>({id:String(x.id),name:x.name,region:[x.admin2,x.admin1].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join(' · '),lat:x.latitude,lon:x.longitude}));
  if(geoCache.size>=256)geoCache.delete(geoCache.keys().next().value);geoCache.set(key,{results,expires:now+3600000});
  return json(res,200,{results});
 }catch{return json(res,503,{error:'Location search temporarily unavailable'})}
}
const one=(q,...args)=>db.prepare(q).get(...args),all=(q,...args)=>db.prepare(q).all(...args),run=(q,...args)=>db.prepare(q).run(...args);

const server=createServer(async(req,res)=>{
 const url=new URL(req.url,publicOrigin),path=url.pathname;
 try{
 if(path.startsWith('/api/')){
  if(req.method==='POST'&&req.headers.origin!==publicOrigin)return json(res,403,{error:'Invalid origin'});
  if(path==='/api/access'&&req.method==='POST'){
   const p=parseJson(await body(req,16384));
   if(p.action==='logout')return json(res,200,{ok:true},{'Set-Cookie':cookie+'='+cookieAttr+'; Max-Age=0'});
   const name=str(p.name,50),pw=typeof p.password==='string'?p.password:'';
   if(!name||!pw||pw.length>128)return json(res,400,{error:'Enter a nickname and password'});
   const now=Date.now(),window=Math.floor(now/900000);
   // Trust no forwarded IP by default. Local reverse proxies can forward a trusted address only after explicit configuration.
   const ip=process.env.TRUST_PROXY==='1'?String(req.headers['x-real-ip']||req.socket.remoteAddress):req.socket.remoteAddress;
   const k=sign('attempts:'+ip+':'+window);
   const n=one('INSERT INTO login_attempts(id,count,expires) VALUES (?,1,?) ON CONFLICT(id) DO UPDATE SET count=count+1 RETURNING count',k,(window+1)*900000);
   if(n.count>12)return json(res,429,{error:'Too many attempts. Try again later.'});
   if(!same(sign('password:'+pw),sign('password:'+password)))return json(res,401,{error:'Incorrect password'});
   run('DELETE FROM login_attempts WHERE id=? OR expires<?',k,now);
   return json(res,200,{ok:true},{'Set-Cookie':session(name)});
  }
  const u=user(req);if(!u)return json(res,401,{error:'Sign in required'});
  if(path==='/api/geocode'&&req.method==='GET')return await searchPlaces(url,res);
  if(path==='/api/journal'&&req.method==='GET'){
   run('INSERT INTO members(id,name,seen) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,seen=excluded.seen',u.userId,u.displayName,Date.now());
   return json(res,200,{trips:all('SELECT * FROM trips ORDER BY date DESC,updated DESC'),photos:all('SELECT id,trip_id,name,author,created FROM photos ORDER BY created DESC'),messages:all('SELECT * FROM messages ORDER BY created ASC'),members:all('SELECT name,seen FROM members ORDER BY seen DESC'),user:{name:u.displayName}})
  }
  if(path.startsWith('/api/photo/')&&req.method==='GET'){
   const id=path.slice('/api/photo/'.length);if(!validId(id))return json(res,404,{error:'Not found'});const p=one('SELECT mime FROM photos WHERE id=?',id);if(!p||!existsSync(photoPath(id)))return json(res,404,{error:'Not found'});
   res.writeHead(200,{'Content-Type':p.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});return res.end(readFileSync(photoPath(id)));
  }
  if(path==='/api/journal'&&req.method==='POST'){
   if(req.headers['content-type']?.startsWith('multipart/form-data')){
    const buf=await body(req,16*1024*1024);const f=await new Request(publicOrigin,{method:'POST',headers:{'Content-Type':req.headers['content-type']},body:buf}).formData();
    const file=f.get('file'),id=str(f.get('tripId'),80);
    if(!(file instanceof File)||file.size>15*1024*1024||!types[file.type])return json(res,400,{error:'Use JPEG, PNG, WebP or GIF up to 15 MB.'});
    if(!one('SELECT id FROM trips WHERE id=?',id))return json(res,404,{error:'Trip not found'});
    const bytes=Buffer.from(await file.arrayBuffer());if(!types[file.type](bytes))return json(res,400,{error:'Invalid image file'});
    const pid=randomUUID();writeFileSync(photoPath(pid),bytes,{mode:0o600});try{run('INSERT INTO photos VALUES (?,?,?,?,?,?)',pid,id,file.name.slice(0,180),u.displayName,Date.now(),file.type)}catch(e){unlinkSync(photoPath(pid));throw e}
    return json(res,200,{id:pid});
   }
   const p=parseJson(await body(req,100000));const action=p.action;
   if(action==='save'){
    const title=str(p.title,100),country=str(p.country,100),city=str(p.city,100),date=str(p.date,30),lat=Number(p.lat),lon=Number(p.lon),kind=p.kind==='wish'?'wish':'trip',id=str(p.id,80)||randomUUID();
    if(!title||!country||!city||!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180||((kind==='trip'||date!=='')&&!/^\d{4}-\d{2}-\d{2}$/.test(date))||!validId(id))return json(res,400,{error:'Invalid location or date'});
    const hasLocation=p.has_location===-1?-1:p.has_location===0?0:p.has_location===1?1:(lat!==0||lon!==0?1:0);const old=one('SELECT updated FROM trips WHERE id=?',id),v=[title,city,country,date,hasLocation===1?lat:0,hasLocation===1?lon:0,hasLocation,str(p.story,20000),str(p.participants,500),kind,Date.now()];
    if(old){if(Number(p.updated)!==old.updated)return json(res,409,{error:'Another member edited this trip. Refresh first.'});run('UPDATE trips SET title=?,city=?,country=?,date=?,lat=?,lon=?,has_location=?,story=?,participants=?,kind=?,updated=? WHERE id=?',...v,id)}
    else run('INSERT INTO trips(title,city,country,date,lat,lon,has_location,story,participants,kind,updated,id,author) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',...v,id,u.displayName);
    return json(res,200,{id});
   }
   if(action==='message'){const id=str(p.tripId,80),msg=str(p.body,10000);if(!msg||!one('SELECT id FROM trips WHERE id=?',id))return json(res,400,{error:'Missing trip or message'});run('INSERT INTO messages VALUES (?,?,?,?,?,?)',randomUUID(),id,p.kind==='story'?'story':'comment',msg,u.displayName,Date.now());return json(res,200,{ok:true})}
   if(action==='deletePhoto'){const id=str(p.id,80);if(!validId(id))return json(res,400,{error:'Bad photo ID'});run('DELETE FROM photos WHERE id=?',id);if(existsSync(photoPath(id)))unlinkSync(photoPath(id));return json(res,200,{ok:true})}
   if(action==='delete'){const id=str(p.id,80);const photos=all('SELECT id FROM photos WHERE trip_id=?',id);run('DELETE FROM trips WHERE id=?',id);for(const p of photos)if(validId(p.id)&&existsSync(photoPath(p.id)))unlinkSync(photoPath(p.id));return json(res,200,{ok:true})}
   return json(res,400,{error:'Unknown action'});
  }
  return json(res,404,{error:'Not found'});
 }
 if(req.method!=='GET'&&req.method!=='HEAD')return json(res,405,{error:'Method not allowed'});
 const file=path==='/'?'index.html':path.slice(1);const allowed=['index.html','world.json','favicon.svg','assets/app.js','assets/app.css'];if(!allowed.includes(file))return json(res,404,{error:'Not found'});
 const dest=join(root,'dist',file);if(!existsSync(dest))return json(res,503,{error:'Build the website first'});
 const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml'}[extname(dest)]||'application/octet-stream';
 res.writeHead(200,{'Content-Type':mime,'Content-Length':statSync(dest).size,'Cache-Control':file==='index.html'?'no-store':'public, max-age=300','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});return res.end(req.method==='HEAD'?undefined:readFileSync(dest));
 }catch(e){if(!res.headersSent)json(res,e.status||500,{error:e.status?e.message:'Server could not process the request'});else res.end();console.error(e.message)}
});
server.listen(Number(process.env.PORT||3000),process.env.HOST||'0.0.0.0',()=>console.log('Our Footprints listening'));
