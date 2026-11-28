import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory,IDBObjectStore} from 'fake-indexeddb';
import {createWorkspaceStore,createIndexedDbWorkspaceAdapter} from '../src/storage.js';
const empty=()=>({version:1,documents:[],jobs:[],packets:[]});
const make=()=>{
 const factory=new IDBFactory();
 const adapter=()=>createIndexedDbWorkspaceAdapter({indexedDB:factory,dbName:'isolated-workspace'});
 return {factory,adapter,store:()=>createWorkspaceStore(adapter()),async seed(value){
  const db=await new Promise((resolve,reject)=>{const request=factory.open('isolated-workspace');request.onupgradeneeded=()=>request.result.createObjectStore('workspace');request.onerror=()=>reject(request.error);request.onsuccess=()=>resolve(request.result);});
  try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspace','readwrite');tx.objectStore('workspace').put(value,'current');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}
 }};
};

test('production IDB CAS serializes concurrent transactions from two stores; only one legacy revision0 writer commits',async()=>{
 const db=make(),legacy={version:1,documents:[{id:'original'}],jobs:[],packets:[{id:'retained'}]};await db.seed(legacy);
 const a=db.store(),b=db.store();await Promise.all([a.loadWorkspace(),b.loadWorkspace()]);
 const results=await Promise.allSettled([a.saveWorkspace({documents:[{id:'A'}],jobs:[]}),b.saveWorkspace({documents:[{id:'B'}],jobs:[]})]);
 assert.equal(results.filter(result=>result.status==='fulfilled').length,1);const loser=results[0].status==='rejected'?a:b;
 assert.equal(results.find(result=>result.status==='rejected').reason.status,409);assert.equal(results.find(result=>result.status==='rejected').reason.code,'WORKSPACE_REVISION_CONFLICT');
 const durable=await db.adapter().read();assert.equal(durable.storageRevision,1);assert.deepEqual(durable.packets,legacy.packets);assert.ok(['A','B'].includes(durable.documents[0].id));
 await assert.rejects(loser.saveWorkspace(empty()),{status:409});assert.deepEqual(await db.adapter().read(),durable);
 const latest=await loser.loadWorkspace();await loser.saveWorkspace({documents:[...latest.documents,{id:'after reload'}],jobs:[]});assert.equal((await db.adapter().read()).storageRevision,2);
});

test('production clear commits a tombstone instead of deletion; stale clear/write cannot resurrect or erase newer data',async()=>{
 const db=make(),a=db.store(),b=db.store();await Promise.all([a.loadWorkspace(),b.loadWorkspace()]);
 await a.clearWorkspace();assert.deepEqual(await db.adapter().read(),{...empty(),storageRevision:1});
 await assert.rejects(b.saveWorkspace({documents:[{id:'resurrect'}],jobs:[],packets:[{id:'old-packet'}]}),{status:409});await assert.rejects(b.clearWorkspace(),{status:409});
 const c=db.store();const restored=await c.loadWorkspace();assert.deepEqual(restored.documents,[]);await c.saveWorkspace({documents:[{id:'new'}],jobs:[]});assert.equal((await db.adapter().read()).storageRevision,2);
 await assert.rejects(a.clearWorkspace(),{status:409});assert.equal((await db.adapter().read()).documents[0].id,'new');
});

test('aborting the production readwrite transaction after put preserves old project, packets and revision',async()=>{
 const db=make(),old={...empty(),documents:[{id:'keep'}],jobs:[{id:'review',status:'completed'}],packets:[{id:'keep-packet'}],storageRevision:4};await db.seed(old);
 const store=db.store();await store.loadWorkspace();const originalPut=IDBObjectStore.prototype.put;let aborted=false;
 IDBObjectStore.prototype.put=function(...args){const request=originalPut.apply(this,args);if(this.name==='workspace'&&!aborted){aborted=true;this.transaction.abort();}return request;};
 try{await assert.rejects(store.saveWorkspace({documents:[{id:'import'}],jobs:[],packets:[]}),{status:507});}finally{IDBObjectStore.prototype.put=originalPut;}
 assert.equal(aborted,true);assert.deepEqual(await db.adapter().read(),old);
 await store.saveWorkspace({documents:[{id:'retry'}],jobs:[],packets:[]});assert.equal((await db.adapter().read()).storageRevision,5);
});

test('explicit clear after corrupt-format load uses actual valid revision, while malformed revision is never reset',async()=>{
 const db=make();await db.seed({version:99,documents:[{id:'corrupt-shape'}],storageRevision:9});const store=db.store();await assert.rejects(store.loadWorkspace(),/не распознан/);await store.clearWorkspace();assert.deepEqual(await db.adapter().read(),{...empty(),storageRevision:10});await store.saveWorkspace(empty());assert.equal((await db.adapter().read()).storageRevision,11);
 for(const revision of [null,-1,1.5,'2',Number.MAX_SAFE_INTEGER+1]){
  const malformed={...empty(),documents:[{id:'leave-intact'}],storageRevision:revision};await db.seed(malformed);const isolated=db.store();await assert.rejects(isolated.loadWorkspace(),/версия/);await assert.rejects(isolated.clearWorkspace(),/версия/);assert.deepEqual(await db.adapter().read(),malformed);
 }
});


test('production adapter never permits an unconditional write when expected revision is omitted',async()=>{
 const db=make();await assert.rejects(db.adapter().write(empty()),/прочитанная версия/);assert.equal(await db.adapter().read(),undefined);
});


test('IDB v1 migration preserves legacy workspace and prevents pre-CAS clients opening version1 to overwrite it',async()=>{
 const db=make(),old={version:1,documents:[{id:'legacy-document'}],jobs:[{id:'legacy-job',status:'completed'}],packets:[{id:'legacy-packet'}]};await db.seed(old);
 const store=db.store();assert.deepEqual(await store.loadWorkspace(),old);assert.deepEqual(await db.adapter().read(),old);
 await assert.rejects(new Promise((resolve,reject)=>{const request=db.factory.open('isolated-workspace',1);request.onsuccess=()=>{request.result.close();resolve();};request.onerror=()=>reject(request.error);}),error=>error.name==='VersionError');
 assert.deepEqual(await db.adapter().read(),old);await store.saveWorkspace(old);assert.deepEqual(await db.adapter().read(),{...old,storageRevision:1});
});
