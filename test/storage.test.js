import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspaceStore} from '../src/storage.js';

const empty=()=>({version:1,documents:[],jobs:[],packets:[]});
function backend(initial) {
  let data=structuredClone(initial), writes=0, clears=0;
  return {
    async read(){return structuredClone(data);},
    async write(value,expected){const revision=data?.storageRevision??0;if(expected!==revision)throw Object.assign(Error('shared revision conflict'),{status:409});writes++;data={...structuredClone(value),storageRevision:revision+1};return data.storageRevision;},
    async clear(expected){const revision=data?.storageRevision??0;if(expected!==undefined&&expected!==revision)throw Object.assign(Error('shared clear conflict'),{status:409});clears++;data={...empty(),storageRevision:revision+1};return data.storageRevision;},
    snapshot:()=>structuredClone(data),counts:()=>({writes,clears})
  };
}
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const blocked=error=>error.code==='WORKSPACE_WRITE_BLOCKED';

test('initial and concurrent-before-load writes never reach the backing store',async()=>{
  const original={...empty(),documents:[{id:'retained',name:'Original',clauses:[{id:'c1',text:'Original text'}]}]},db=backend(original),gate=deferred();
  const store=createWorkspaceStore({...db,read:async()=>{await gate.promise;return db.read();}});
  await assert.rejects(store.saveWorkspace({documents:[],jobs:[]}),blocked);
  const loading=store.loadWorkspace();
  await assert.rejects(store.saveWorkspace({documents:[],jobs:[]}),blocked);
  assert.deepEqual(db.snapshot(),original);assert.equal(db.counts().writes,0);
  gate.resolve();assert.deepEqual(await loading,original);
  await store.saveWorkspace({documents:[{id:'new'}],jobs:[]});assert.equal(db.counts().writes,1);
});

test('unsupported/corrupt records survive failed load and later attempted saves unchanged',async()=>{
  for(const original of [null,false,0,'bad',[],{}, {version:2,documents:[{id:'precious'}],jobs:[]}, {version:1,documents:[],jobs:[null]}]){
    const db=backend(original),store=createWorkspaceStore(db);
    await assert.rejects(store.loadWorkspace(),/не распознан/);
    await assert.rejects(store.saveWorkspace({documents:[{id:'new-upload'}],jobs:[]}),blocked);
    assert.deepEqual(db.snapshot(),original);assert.equal(db.counts().writes,0);
  }
});

test('read failure does not become write permission when the backend later recovers',async()=>{
  const original={...empty(),documents:[{id:'keep'}]},db=backend(original);let failure=true;
  const store=createWorkspaceStore({...db,read:async()=>{if(failure)throw Error('controlled read failure');return db.read();}});
  await assert.rejects(store.loadWorkspace(),/controlled read failure/);failure=false;
  await assert.rejects(store.saveWorkspace({documents:[],jobs:[]}),blocked);assert.deepEqual(db.snapshot(),original);
  assert.deepEqual(await store.loadWorkspace(),original);
  await store.saveWorkspace({documents:[{id:'after-successful-reload'}],jobs:[]});assert.equal(db.counts().writes,1);
});

test('only successful explicit clear unlocks writes after failed load',async()=>{
  const original={version:99,documents:[{id:'old'}],jobs:[]},db=backend(original);let failClear=true;
  const store=createWorkspaceStore({...db,clear:async expected=>{if(failClear)throw Error('controlled clear failure');return db.clear(expected);}});
  await assert.rejects(store.loadWorkspace());await assert.rejects(store.clearWorkspace(),/clear failure/);
  await assert.rejects(store.saveWorkspace({documents:[],jobs:[]}),blocked);assert.deepEqual(db.snapshot(),original);
  failClear=false;await store.clearWorkspace();assert.deepEqual(db.snapshot(),{...empty(),storageRevision:1});
  await store.saveWorkspace({documents:[{id:'explicit-new-workspace'}],jobs:[]});assert.equal(db.snapshot().documents[0].id,'explicit-new-workspace');
});

test('a pending old successful read cannot unlock writes for a newer failed load',async()=>{
  const original={...empty(),documents:[{id:'keep'}]},db=backend(original),first=deferred(),second=deferred();let reads=0;
  const store=createWorkspaceStore({...db,read:()=>++reads===1?first.promise:second.promise});
  const old=store.loadWorkspace(),oldRejected=assert.rejects(old,error=>error.code==='WORKSPACE_LOAD_SUPERSEDED');
  await Promise.resolve();
  const newer=store.loadWorkspace(),newRejected=assert.rejects(newer,/newer read failed/);
  first.resolve(structuredClone(original));await oldRejected;
  await assert.rejects(store.saveWorkspace({documents:[],jobs:[]}),blocked);
  second.reject(Error('newer read failed'));await newRejected;
  await assert.rejects(store.saveWorkspace({documents:[],jobs:[]}),blocked);assert.deepEqual(db.snapshot(),original);assert.equal(db.counts().writes,0);
});

test('explicit clear cannot be undone by an older write still in flight',async()=>{
  const db=backend(empty()),gate=deferred();const store=createWorkspaceStore({...db,write:async(value,expected)=>{await gate.promise;return db.write(value,expected);}});
  await store.loadWorkspace();const writing=store.saveWorkspace({documents:[{id:'in-flight'}],jobs:[]});await Promise.resolve();
  const clearing=store.clearWorkspace();
  await assert.rejects(store.saveWorkspace({documents:[{id:'must-not-resurrect'}],jobs:[]}),blocked);
  gate.resolve();await writing;await clearing;assert.deepEqual(db.snapshot(),{...empty(),storageRevision:2});assert.deepEqual(db.counts(),{writes:1,clears:1});
});

test('successful empty load and restart preserve actual job snapshots/review history while stripping only credential keys on save',async()=>{
  const db=backend(undefined),store=createWorkspaceStore(db);assert.deepEqual(await store.loadWorkspace(),empty());
  const doc={id:'d1',name:'contract',clauses:[{id:'c1',number:'1',text:'Original'}]};
  const job={id:'j1',task:'translate',status:'completed',documents:[doc],request:{settings:{provider:'openrouter',model:'model:free',apiKey:'not-stored'}},results:[{id:'r1',documentId:'d1',clauseId:'c1',source:'Original',translations:[{language:'en',text:'Translation'}]}],translationReview:{version:1,overrides:[{resultId:'r1',language:'en',text:'Edited',sourceSha256:'source-hash'}],history:[{version:1,changes:[{text:'Edited'}]}]}};
  await store.saveWorkspace({documents:[doc],jobs:[job]});
  const restarted=createWorkspaceStore(db);await assert.rejects(restarted.saveWorkspace({documents:[],jobs:[]}),blocked);
  const restored=await restarted.loadWorkspace();assert.deepEqual(restored.documents,[doc]);assert.deepEqual(restored.jobs[0].results,job.results);assert.deepEqual(restored.jobs[0].translationReview,job.translationReview);
  assert.equal(restored.jobs[0].request.settings.apiKey,undefined);assert.equal(job.request.settings.apiKey,'not-stored');
});

test('interrupted normalization changes only the returned copy and does not write during load',async()=>{
  const original={...empty(),jobs:[{id:'running',status:'running',results:[{id:'partial',source:'Source'}],documents:[{id:'d'}]}]},db=backend(original),store=createWorkspaceStore(db);
  const restored=await store.loadWorkspace();assert.equal(restored.jobs[0].status,'interrupted');assert.deepEqual(restored.jobs[0].results,original.jobs[0].results);
  assert.deepEqual(db.snapshot(),original);assert.equal(db.counts().writes,0);
});

test('failed write keeps the prior snapshot and does not prevent a later retry after an authorized load',async()=>{
  const original={...empty(),documents:[{id:'keep'}]},db=backend(original);let failWrite=true;
  const store=createWorkspaceStore({...db,write:async(value,expected)=>{if(failWrite)throw Error('quota');return db.write(value,expected);}});
  await store.loadWorkspace();await assert.rejects(store.saveWorkspace({documents:[{id:'new'}],jobs:[]}),/quota/);assert.deepEqual(db.snapshot(),original);
  failWrite=false;await store.saveWorkspace({documents:[{id:'new'}],jobs:[]});assert.equal(db.snapshot().documents[0].id,'new');
});

test('packet history survives restart, legacy saves and explicit project replacement',async()=>{
  const original={...empty(),packets:[{id:'packet-one',version:1,source:{documentId:'d1'},history:[{version:1,sha256:'proof'}]}]},db=backend(original),store=createWorkspaceStore(db);
  assert.deepEqual((await store.loadWorkspace()).packets,original.packets);
  await store.saveWorkspace({documents:[{id:'new-document'}],jobs:[]});assert.deepEqual(db.snapshot().packets,original.packets);
  const replacement=[{id:'packet-two',history:[]}];await store.saveWorkspace({documents:[],jobs:[],packets:replacement});
  assert.deepEqual((await createWorkspaceStore(db).loadWorkspace()).packets,replacement);
  await store.clearWorkspace();await store.saveWorkspace({documents:[],jobs:[]});assert.deepEqual(db.snapshot().packets,[]);
});

test('old browser workspace without packet field opens, but malformed packet field never authorizes overwrite',async()=>{
  const legacy=createWorkspaceStore(backend({version:1,documents:[],jobs:[]}));assert.deepEqual((await legacy.loadWorkspace()).packets,[]);
  const db=backend({version:1,documents:[],jobs:[],packets:{id:'not-array'}}),store=createWorkspaceStore(db);
  await assert.rejects(store.loadWorkspace(),/не распознан/);await assert.rejects(store.saveWorkspace(empty()),blocked);assert.equal(db.counts().writes,0);
});


test('two independent workspace stores reject a stale overwrite and allow an explicit reload to continue',async()=>{
 const db=backend(empty()),a=createWorkspaceStore(db),b=createWorkspaceStore(db);await Promise.all([a.loadWorkspace(),b.loadWorkspace()]);
 const result=await Promise.allSettled([a.saveWorkspace({documents:[{id:'A'}],jobs:[],packets:[{id:'pA'}]}),b.saveWorkspace({documents:[{id:'B'}],jobs:[],packets:[{id:'pB'}]})]);
 assert.equal(result[0].status,'fulfilled');assert.equal(result[1].reason.status,409);assert.deepEqual(db.snapshot(),{...empty(),documents:[{id:'A'}],packets:[{id:'pA'}],storageRevision:1});
 await assert.rejects(b.saveWorkspace({documents:[{id:'B retry'}],jobs:[]}),{status:409});assert.equal(db.counts().writes,1);
 const newest=await b.loadWorkspace();assert.equal(newest.documents[0].id,'A');await b.saveWorkspace({documents:[...newest.documents,{id:'B after reload'}],jobs:[]});assert.equal(db.snapshot().storageRevision,2);assert.deepEqual(db.snapshot().packets,[{id:'pA'}]);
});

test('clear leaves a monotonic tombstone: older tabs cannot resurrect documents/jobs/packets or erase unseen new data',async()=>{
 const db=backend({...empty(),documents:[{id:'old'}],jobs:[{id:'j'}],packets:[{id:'p'}]}),a=createWorkspaceStore(db),b=createWorkspaceStore(db);await Promise.all([a.loadWorkspace(),b.loadWorkspace()]);
 await a.clearWorkspace();assert.deepEqual(db.snapshot(),{...empty(),storageRevision:1});
 await assert.rejects(b.saveWorkspace({documents:[{id:'resurrect'}],jobs:[{id:'j'}],packets:[{id:'p'}]}),{status:409});
 await assert.rejects(b.clearWorkspace(),{status:409});assert.equal(db.snapshot().storageRevision,1);
 await a.saveWorkspace({documents:[{id:'new'}],jobs:[]});assert.equal(db.snapshot().storageRevision,2);await assert.rejects(b.saveWorkspace(empty()),{status:409});assert.equal(db.snapshot().documents[0].id,'new');
});

test('atomic failed project replacement leaves the previous snapshot and revision unchanged',async()=>{
 const original={...empty(),documents:[{id:'retained'}],packets:[{id:'retained-packet'}],storageRevision:7},db=backend(original);
 const store=createWorkspaceStore({...db,write:async()=>{throw Object.assign(Error('quota during project import'),{status:507});}});await store.loadWorkspace();
 await assert.rejects(store.saveWorkspace({documents:[{id:'import'}],jobs:[],packets:[]}),{status:507});assert.deepEqual(db.snapshot(),original);
});
