import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomInt} from 'node:crypto';
test('private journal: access, shared edits, photos, restart persistence',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'fp-test-')),port=randomInt(35000,45000),origin='http://127.0.0.1:'+port;
 let child;
 const start=async()=>{child=spawn(process.execPath,['server/index.mjs'],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',PUBLIC_ORIGIN:origin,DATA_DIR:dir,FOOTPRINTS_PASSWORD:'fake-test-password',FOOTPRINTS_SESSION_KEY:'test-key-only-not-for-production-123456789'}});await new Promise((resolve,reject)=>{child.stdout.on('data',d=>{if(d.toString().includes('listening'))resolve()});child.once('exit',c=>reject(Error('server exit '+c)));child.once('error',reject)});};
 const stop=async()=>{if(child&&child.exitCode===null){const p=new Promise(r=>child.once('exit',r));child.kill();await p}};
 const req=(path,options={})=>fetch(origin+path,options);
 const login=async(name,password)=>req('/api/access',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({name,password})});
 const write=(cookie,p)=>req('/api/journal',{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(p)});
 try{
 await start();assert.equal((await req('/')).status,200);assert.equal((await req('/api/journal')).status,401);
 assert.equal((await login('tester','wrong')).status,401);
 const a=await login('Alice','fake-test-password');assert.equal(a.status,200);const ca=a.headers.get('set-cookie').split(';')[0];
 const b=await login('Bob','fake-test-password');assert.equal(b.status,200);const cb=b.headers.get('set-cookie').split(';')[0];
 const saved=await write(ca,{action:'save',title:'Test trip',country:'China',city:'Hangzhou',date:'2026-12-26',lat:30.27,lon:120.15,kind:'trip',story:'Test'});
 assert.equal(saved.status,200);const {id}=await saved.json();
 const noPin=await write(ca,{action:'save',title:'Unpinned trip',country:'Switzerland',city:'Other city',date:'2026-12-25',lat:0,lon:0,has_location:0,kind:'trip'});
 assert.equal(noPin.status,200);const unpinned=(await noPin.json()).id;
 const list=await (await req('/api/journal',{headers:{cookie:cb}})).json();assert.equal(list.trips.find(x=>x.id===unpinned).has_location,0);assert.equal(list.trips.find(x=>x.id===id).has_location,1);
 const j=await req('/api/journal',{headers:{cookie:cb}});const data=await j.json();assert.equal(data.trips[0].id,id);
 assert.equal((await write(cb,{action:'message',tripId:id,body:'Hello',kind:'comment'})).status,200);
 const f=new FormData();f.set('tripId',id);f.set('file',new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=','base64')],{type:'image/png'}),'test.png');
 const p=await req('/api/journal',{method:'POST',headers:{origin,cookie:cb},body:f});assert.equal(p.status,200);const photo=(await p.json()).id;
 assert.equal((await req('/api/photo/'+photo)).status,401);assert.equal((await req('/api/photo/'+photo,{headers:{cookie:ca}})).status,200);
 await stop();await start();const after=await req('/api/journal',{headers:{cookie:ca}});const restored=await after.json();assert.equal(restored.trips[0].id,id);assert.equal(restored.messages.length,1);assert.equal(restored.photos.length,1);
 }finally{await stop();await rm(dir,{recursive:true,force:true})}
});
