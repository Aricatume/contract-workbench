import test from 'node:test';import assert from 'node:assert/strict';import {buildExpertRequest} from '../src/handoff.js';
test('expert handoff is an unsent local draft and omits provider credentials',()=>{
 const job={id:'job',documents:[{id:'doc',name:'Synthetic',clauses:[{id:'c',text:'Pay 100 USD.'}]}],results:[{id:'r',output:'Draft'}],request:{settings:{provider:'openrouter',apiKey:'sentinel',model:'x:free'}}};
 const request=buildExpertRequest(job,{name:'Test',email:'example@example.com',note:'Review terms'});
 assert.equal(request.sent,false);assert.deepEqual(request.documents,job.documents);assert.equal(request.job.request.settings.apiKey,undefined);assert.equal(job.request.settings.apiKey,'sentinel');assert.equal(request.contact.name,'Test');
 assert.throws(()=>buildExpertRequest(null),/Выберите/);assert.throws(()=>buildExpertRequest(job,{note:'x'.repeat(4001)}),/Проверьте/);
});
