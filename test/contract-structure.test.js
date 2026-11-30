import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareStructure,analyzeStructure,validateStructureAnalysis,materializeSourceDocument,buildPartitionSchema,LINK_SCHEMA} from '../core/contract-structure.js';

const settings={provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled'};
const source=blocks=>({id:'doc-1',name:'Synthetic.docx',sourceBlocks:blocks.map((b,i)=>typeof b==='string'?{id:'b'+i,kind:'paragraph',text:b}:b),clauses:[{id:'old',number:'§1',text:'Legacy segmentation is not the source.'}],warnings:[]});
const field=(anchor,kind='clause',language='und',uncertainty=[])=>({startAnchor:anchor,kind,language,uncertainty});
function uniquePrefix(text){let prefix='';for(const character of text){prefix+=character;if(text.indexOf(prefix,1)<0)return prefix;}return text;}
function partitionRow(segments,text='A'){return {units:segments.map((item,index)=>({...item,startAnchor:index===0&&item.startAnchor===null?uniquePrefix(text):item.startAnchor}))};}
function responder({partition,link,onCall}={}){let calls=0;return async(_settings,messages,options)=>{const data=JSON.parse(messages[1].content);calls++;await onCall?.(data,messages,options,calls);if(data.current){return JSON.stringify({partitions:Object.fromEntries(data.current.map(f=>[f.fragmentId,partitionRow(partition?.(f)||[field(null)],f.text)])),unresolved:[]});}return JSON.stringify(link?.(data)||{links:[],unresolved:[]});};}
const run=(document,completeFn=responder(),other={})=>analyzeStructure({document,settings,completeFn,...other});
const selection=(extras={})=>({confirmed:true,acceptedLinkIds:[],excludedSegmentIds:[],...extras});
const evidenceLink=(type,from,to,a,b)=>({type,from,to,reason:'Synthetic relation requiring operator review',evidence:[{segmentId:from,quote:a},{segmentId:to,quote:b}]});

test('one paragraph can map arbitrary languages, several clauses and unknown without number heuristics',async()=>{
 const doc=source(['1. Цена 100 RUB.\n1. Price 100 RUB.\n第一条 价格100卢布。\nAnnexe: reçu.']);
 const before=JSON.stringify(doc),analysis=await run(doc,responder({partition:()=>[field(null,'clause','ru'),field('1. Price','clause','en'),field('第一条','clause','zh'),field('Annexe:','attachment','fr')]}));
 assert.deepEqual(analysis.segments.map(s=>s.language),['ru','en','zh','fr']);assert.equal(analysis.segments.map(s=>s.text).join(''),doc.sourceBlocks[0].text);
 assert.equal(analysis.coverage.sourceComplete,true);assert.equal(analysis.coverage.semanticCompletenessEstablished,false);assert.equal(analysis.coverage.languageEquivalenceEstablished,false);
 assert.equal(JSON.stringify(doc),before);await validateStructureAnalysis(doc,JSON.parse(JSON.stringify(analysis)));
});

test('legacy fallback states layout limitation and native blocks remain authoritative',async()=>{
 const legacy={id:'old',name:'Old',clauses:[{id:'c1',text:'  Text\r\ninside.  ',number:'7'}]};const prepared=await prepareStructure(legacy);
 assert.equal(prepared.source.mode,'legacyClauses');assert.equal(prepared.source.units[0].text,legacy.clauses[0].text);assert.match(prepared.warnings[0],/прежнего импорта/);
 const native=await prepareStructure(source(['Native text']));assert.equal(native.source.units[0].text,'Native text');assert.equal(native.source.mode,'sourceBlocks');
 await assert.rejects(prepareStructure({...legacy,sourceBlocks:[]}),e=>e.code==='STRUCTURE_SOURCE');
});

test('long Unicode source is covered without truncation and every actual request fits 24KB',async()=>{
 const text=('😀合同条款与условие\n').repeat(1400),doc=source([text]),seen=[],progress=[];
 const analysis=await run(doc,responder({onCall:(data,messages,options)=>{assert.ok(Buffer.byteLength(JSON.stringify({messages,responseFormat:options.responseFormat}))<=24000);assert.deepEqual(options.responseFormat,data.current?buildPartitionSchema(data.current.map(f=>f.fragmentId)):LINK_SCHEMA);if(data.current)seen.push(...data.current.map(f=>f.text));}}),{onProgress:p=>progress.push(p)});
 assert.equal(seen.join(''),text);assert.equal(analysis.segments.map(s=>s.text).join(''),text);assert.ok(analysis.plan.partitionCalls>1);
 for(const segment of analysis.segments){assert.ok(!/^[\uDC00-\uDFFF]/.test(segment.text));assert.ok(!/[\uD800-\uDBFF]$/.test(segment.text));}
 assert.equal(progress[0].plan.reconciliationCalls,null);assert.equal(analysis.plan.totalCalls,analysis.plan.partitionCalls+analysis.plan.reconciliationCalls);await validateStructureAnalysis(doc,analysis);
});

test('dynamic required fragment keys reject missing, repeated-only and foreign source IDs',async()=>{
 for(const transform of [rows=>rows.slice(1),rows=>[rows[0],rows[0]],rows=>[rows[0],['F999',rows[1][1]]]]){
  const complete=async(_s,m)=>{const d=JSON.parse(m[1].content);return JSON.stringify({partitions:Object.fromEntries(transform(d.current.map(f=>[f.fragmentId,partitionRow([field(null)],f.text)]))),unresolved:[]});};
  await assert.rejects(run(source(['A','B']),complete),e=>e.code==='STRUCTURE_COVERAGE'&&e.partial.coverage.sourceComplete===false);
 }
});

test('dynamic schema binds every ID and first boundary; reversed object keys preserve source order',async()=>{
 const doc=source(['First text','Second text','Third text']),prepared=await prepareStructure(doc),schema=prepared.plan.batches[0].responseFormat;
 assert.deepEqual(schema.properties.partitions.required,['F1','F2','F3']);assert.deepEqual(Object.keys(schema.properties.partitions.properties),['F1','F2','F3']);assert.equal(schema.properties.partitions.additionalProperties,false);
 assert.deepEqual(schema.properties.partitions.properties.F1.required,['units']);assert.deepEqual(schema.properties.partitions.properties.F1.properties.units.items.required,['startAnchor','kind','language','uncertainty']);assert.equal(schema.properties.partitions.properties.F1.properties.units.minItems,1);
 assert.ok(!prepared.plan.batches[0].messages[0].content.includes('"F1"'));
 const analysis=await run(doc,async(_s,m)=>{const d=JSON.parse(m[1].content);return JSON.stringify(d.current?{partitions:Object.fromEntries([...d.current].reverse().map(f=>[f.fragmentId,partitionRow([field(null)],f.text)])),unresolved:[]}:{links:[],unresolved:[]});});
 assert.deepEqual(analysis.segments.map(s=>s.text),['First text','Second text','Third text']);await validateStructureAnalysis(doc,analysis);
});

test('duplicate raw JSON object keys including escaped source IDs cannot overwrite a partition',async()=>{
 const row=JSON.stringify(partitionRow([field(null)]));
 for(const repeated of ['F1','\\u0046\\u0031'])await assert.rejects(run(source(['A','B']),async()=>`{"partitions":{"F1":${row},"${repeated}":${row},"F2":${row}},"unresolved":[]}`),e=>e.code==='STRUCTURE_JSON_DUPLICATE');
});

test('invented, ambiguous, backward and surrogate-splitting anchors are rejected',async()=>{
 for(const [text,segments] of [['abc',[field(null),field('invented')]],['same same',[field(null),field('same')]],['first second third',[field(null),field('third'),field('second')]],['😀abc',[field(null),field('\uDE00abc')]],['abc',[field('bc')]],['abc',[field('a'),field('a')]]]){
  await assert.rejects(run(source([text]),responder({partition:()=>segments})),e=>['STRUCTURE_ANCHOR','STRUCTURE_SCHEMA'].includes(e.code));
 }
});

test('a neighbor current fragment or previous-context fragment can never supply an internal split anchor',async()=>{
 const doc=source(['Original first block.','Neighbor continuation text.']);
 await assert.rejects(run(doc,responder({partition:f=>f.fragmentId==='F1'?[field(null),field('Neighbor continuation text.')]:[field(null)]})),e=>e.code==='STRUCTURE_ANCHOR');
 const long=source(Array.from({length:40},(_,i)=>'Standalone source block '+i+'.'));
 let attempted=false;
 await assert.rejects(run(long,async(_s,m)=>{const data=JSON.parse(m[1].content);assert.ok(data.current);const first=data.current[0];const partitions=Object.fromEntries(data.current.map(f=>[f.fragmentId,partitionRow([field(null)],f.text)]));if(data.previousContext.length){attempted=true;partitions[first.fragmentId].units.push(field(data.previousContext[0].text));}return JSON.stringify({partitions,unresolved:[]});}),e=>e.code==='STRUCTURE_ANCHOR');
 assert.equal(attempted,true);
});

test('distinct provisions inside one unnumbered fragment are exact internal spans, independent of neighboring blocks',async()=>{
 const combined='WARRANTY: Goods remain covered for one year. RETURNS: Defective goods may be returned.';
 const doc=source(['CONTRACT',combined,'A separate continuation.']);
 const analysis=await run(doc,responder({partition:f=>f.text===combined?[field(null,'clause','en'),field('RETURNS:','clause','en')]:[field(null)]}));
 assert.equal(analysis.segments.length,4);assert.equal(analysis.segments[1].text+analysis.segments[2].text,combined);assert.equal(analysis.segments[3].text,'A separate continuation.');await validateStructureAnalysis(doc,analysis);
});

test('malformed output, invented fields and output prose are technical failures with partial source',async()=>{
 for(const raw of ['{bad','```json\n{}\n```',JSON.stringify({fragments:[],unresolved:[],newContract:'invented'})]){
  await assert.rejects(run(source(['Text']),async()=>raw),e=>e.code?.startsWith('STRUCTURE_')&&e.partial.source.documentId==='doc-1');
 }
});

test('non-local transport is rejected before any call',async()=>{
 let calls=0;await assert.rejects(analyzeStructure({document:source(['A']),settings:{provider:'openrouter',baseUrl:'https://openrouter.ai'},completeFn:async()=>{calls++;}}),e=>e.code==='STRUCTURE_SETTINGS');assert.equal(calls,0);
});

test('cancellation preserves validated partial segments and prevents another call',async()=>{
 const controller=new AbortController(),doc=source(['One source']),fn=responder();let calls=0;
 await assert.rejects(run(doc,async(...args)=>{calls++;return fn(...args);},{signal:controller.signal,onProgress:p=>{if(p.partial?.segments.length)controller.abort();}}),e=>e.name==='AbortError'&&e.partial.status==='cancelled'&&e.partial.segments.length===1);
 assert.equal(calls,1);let preCalls=0;await assert.rejects(run(doc,async()=>{preCalls++;},{signal:AbortSignal.abort()}));assert.equal(preCalls,0);
});

test('relations bind both endpoint exact unique excerpts and preserve hierarchy as draft',async()=>{
 const doc=source(['TERMS','Russian source.','English counterpart.']);
 const analysis=await run(doc,responder({partition:f=>[field(null,f.text==='TERMS'?'heading':'clause')],link:()=>({links:[evidenceLink('parent','S1','S2','TERMS','Russian'),evidenceLink('language_variant','S2','S3','Russian','English')],unresolved:[{message:'Equivalence is not established',segmentIds:['S2','S3']}]})}));
 assert.equal(analysis.links.length,2);assert.deepEqual(analysis.groups[0].segmentIds,['S2','S3']);await validateStructureAnalysis(doc,analysis);
 for(const bad of [evidenceLink('parent','S1','S999','TERMS','English'),evidenceLink('parent','S1','S2','TERMS','invented')]){
  await assert.rejects(run(doc,responder({link:()=>({links:[bad],unresolved:[]})})),e=>['STRUCTURE_LINK','STRUCTURE_EVIDENCE','STRUCTURE_ANCHOR'].includes(e.code));
 }
});

test('index excerpts never masquerade as complete source and unseen-middle quotes cannot become evidence',async()=>{
 const middle='UNSEEN_UNIQUE_MIDDLE',a='A'.repeat(250)+middle+'B'.repeat(250),doc=source([a,'Other']);
 await assert.rejects(run(doc,responder({link:data=>{assert.equal(data.records[0].middleOmitted,true);assert.ok(!JSON.stringify(data).includes(middle));return {links:[evidenceLink('parent','S1','S2',middle,'Other')],unresolved:[]};}})),e=>e.code==='STRUCTURE_EVIDENCE');
});

test('long index uses bounded linear windows with explicit unexamined distant relations',async()=>{
 const doc=source(Array.from({length:150},(_,i)=>`Unique ${i}. `+'a'.repeat(500))),indexIDs=[];let indexCalls=0;
 const analysis=await run(doc,responder({link:data=>{indexCalls++;indexIDs.push(...data.records.map(r=>r.id));assert.ok(data.carry.length<=2);return {links:[],unresolved:[]};}}));
 assert.equal(new Set(indexIDs).size,analysis.segments.length);assert.equal(indexIDs.length,analysis.segments.length);assert.ok(indexCalls>1&&indexCalls<10);assert.equal(analysis.coverage.indexScope,'windowed_compact_index');assert.match(analysis.unresolved.at(-1).message,/Дальние связи/);assert.ok(analysis.plan.totalCalls<30);await validateStructureAnalysis(doc,analysis);
});

test('cycles, multiple parents and backward continuation cannot be accepted as hierarchy',async()=>{
 const doc=source(['Alpha','Beta','Gamma']);
 for(const links of [[evidenceLink('parent','S1','S2','Alpha','Beta'),evidenceLink('parent','S2','S1','Beta','Alpha')],[evidenceLink('parent','S1','S3','Alpha','Gamma'),evidenceLink('parent','S2','S3','Beta','Gamma')],[evidenceLink('continuation','S2','S1','Beta','Alpha')]]){
  await assert.rejects(run(doc,responder({link:()=>({links,unresolved:[]})})),e=>e.code==='STRUCTURE_HIERARCHY');
 }
});

test('continuation rejects known incompatible roles instead of reclassifying title-to-body as parent',async()=>{
 for(const [left,right] of [['heading','clause'],['attachment','clause'],['clause','signature'],['signature','clause'],['table','clause']]){
  const doc=source(['First source','Second source']);
  await assert.rejects(run(doc,responder({partition:f=>[field(null,f.fragmentId==='F1'?left:right)],link:()=>({links:[evidenceLink('continuation','S1','S2','First','Second')],unresolved:[]})})),e=>e.code==='STRUCTURE_CONTINUATION_KIND'&&e.partial.links.every(link=>link.type!=='parent'));
 }
});

test('same-role or explicitly unknown continuation remains draft; supported heading parent remains distinct',async()=>{
 for(const [left,right] of [['clause','clause'],['signature','signature'],['heading','heading'],['clause','unknown'],['unknown','signature']]){
  const doc=source(['First source','Second source']);const analysis=await run(doc,responder({partition:f=>[field(null,f.fragmentId==='F1'?left:right)],link:()=>({links:[evidenceLink('continuation','S1','S2','First','Second')],unresolved:[]})}));assert.equal(analysis.links[0].type,'continuation');assert.equal(analysis.coverage.semanticCompletenessEstablished,false);await validateStructureAnalysis(doc,analysis);
 }
 const doc=source(['Section heading','Body provision']);const parent=await run(doc,responder({partition:f=>[field(null,f.fragmentId==='F1'?'heading':'clause')],link:(data)=>({links:[evidenceLink('parent',data.records[0].id,data.records[1].id,'Section','Body')],unresolved:[]})}));assert.equal(parent.links[0].type,'parent');
});

test('reconciliation instructions contain no concrete source-ID example that could be copied as a relation',async()=>{
 let sawIndex=false;await run(source(['One','Two']),responder({onCall:(data,messages)=>{if(data.records){sawIndex=true;assert.ok(!/\bS\d+\b/.test(messages[0].content));assert.match(messages[0].content,/SAME provision/);assert.match(messages[0].content,/NOT continuation/);}}}));assert.equal(sawIndex,true);
});

test('source/hash changes and modified derived spans fail after roundtrip',async()=>{
 const doc=source(['Original']),analysis=await run(doc),roundtrip=JSON.parse(JSON.stringify(analysis));await validateStructureAnalysis(doc,roundtrip);
 await assert.rejects(validateStructureAnalysis(source(['Changed']),analysis),e=>e.code==='STRUCTURE_BINDING');
 await assert.rejects(validateStructureAnalysis({...doc,id:'foreign'},analysis),e=>e.code==='STRUCTURE_BINDING');
 roundtrip.segments[0].text='Invented';await assert.rejects(validateStructureAnalysis(doc,roundtrip),e=>e.code==='STRUCTURE_BINDING');
});

test('recomputed unkeyed hash cannot hide forged derived coverage, uncertainty or plan',async()=>{
 const doc=source(['Unknown reference']),analysis=await run(doc,responder({link:()=>({links:[],unresolved:[{message:'Annex not available',segmentIds:['S1']}]})}));
 const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}':JSON.stringify(value);
 const rehash=async value=>{const {analysisSha256,...body}=value;value.analysisSha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(body))))].map(n=>n.toString(16).padStart(2,'0')).join('');};
 for(const change of [a=>a.unresolved=[],a=>a.coverage.partitionedCharacters=0,a=>a.coverage.indexScope='all_global_links_verified',a=>a.plan.totalCalls=0,a=>a.warnings=[]]){const forged=JSON.parse(JSON.stringify(analysis));change(forged);await rehash(forged);await assert.rejects(validateStructureAnalysis(doc,forged),e=>['STRUCTURE_BINDING','STRUCTURE_COVERAGE'].includes(e.code));}
});

test('applied and roundtripped revision preserves specific model unknowns, not just generic warnings',async()=>{
 const doc=source(['Uncertain appendix']),analysis=await run(doc,responder({partition:()=>[field(null,'unknown','und',['Could be an appendix; scope unknown'])],link:()=>({links:[],unresolved:[{message:'Referenced schedule is unavailable',segmentIds:['S1']}]})}));
 const revision=JSON.parse(JSON.stringify(await materializeSourceDocument({document:doc,analysis,selection:selection()})));
 assert.deepEqual(revision.provenance.structureReview.segments[0].uncertainty,['Could be an appendix; scope unknown']);assert.equal(revision.provenance.structureReview.unresolved[0].message,'Referenced schedule is unavailable');assert.equal(revision.provenance.structureReview.coverage.semanticCompletenessEstablished,false);
});

test('apply requires preview confirmation; preferred language alone drops nothing, including unknown',async()=>{
 const doc=source(['RU source.\nEnglish source.\n???']),before=JSON.stringify(doc),analysis=await run(doc,responder({partition:()=>[field(null,'clause','ru'),field('English','clause','en'),field('???','unknown','und',['unknown text'])]}));
 await assert.rejects(materializeSourceDocument({document:doc,analysis,selection:selection({confirmed:false})}),e=>e.code==='STRUCTURE_CONFIRMATION');
 const revision=await materializeSourceDocument({document:doc,analysis,selection:selection({preferredLanguage:'ru'})});assert.equal(revision.sourceBlocks.map(b=>b.text).join(''),doc.sourceBlocks[0].text);assert.ok(revision.text.includes('???'));assert.ok(revision.text.includes('English'));assert.equal(JSON.stringify(doc),before);
 const filtered=await materializeSourceDocument({document:doc,analysis,selection:selection({excludedSegmentIds:['S2']})});assert.ok(!filtered.text.includes('English'));assert.ok(filtered.text.includes('???'));assert.equal(filtered.provenance.excludedSegments[0].text,'English source.\n');
});

test('accepted adjacent continuation joins only exact source text and records inserted block boundary',async()=>{
 const doc=source(['Clause begins','and continues.','Other']),analysis=await run(doc,responder({link:()=>({links:[evidenceLink('continuation','S1','S2','Clause','and')],unresolved:[]})}));
 const revision=await materializeSourceDocument({document:doc,analysis,selection:selection({acceptedLinkIds:['L1']})});assert.equal(revision.clauses[0].text,'Clause begins\n\nand continues.');assert.equal(revision.clauses.length,2);assert.deepEqual(revision.provenance.joins,[{afterSegmentId:'S1',beforeSegmentId:'S2',separator:'\n\n'}]);
 const unchanged=await materializeSourceDocument({document:doc,analysis,selection:selection()});assert.equal(unchanged.clauses.length,3);
});

test('continuation cannot silently reorder retained intervening source',async()=>{
 const doc=source(['Start','Unrelated','End']),analysis=await run(doc,responder({link:()=>({links:[evidenceLink('continuation','S1','S3','Start','End')],unresolved:[]})}));
 await assert.rejects(materializeSourceDocument({document:doc,analysis,selection:selection({acceptedLinkIds:['L1']})}),e=>e.code==='STRUCTURE_CONTINUATION');
 const projected=await materializeSourceDocument({document:doc,analysis,selection:selection({acceptedLinkIds:['L1'],excludedSegmentIds:['S2']})});assert.equal(projected.clauses[0].text,'Start\n\nEnd');
});

test('table projection is whole-block only, preserving native cell metadata and all source bytes',async()=>{
 const table={id:'t',kind:'table',text:'CELL RU\nCELL EN',table:{rows:[{cells:[{text:'CELL RU'},{text:'CELL EN'}]}]}};
 const doc=source([table,'Signature']),analysis=await run(doc,responder({partition:f=>f.text.startsWith('CELL')?[field(null,'table','ru'),field('CELL EN','table','en')]:[field(null,'signature')]}));
 await assert.rejects(materializeSourceDocument({document:doc,analysis,selection:selection({excludedSegmentIds:['S2']})}),e=>e.code==='STRUCTURE_TABLE_PARTIAL');
 const revision=await materializeSourceDocument({document:doc,analysis,selection:selection()});assert.equal(revision.clauses[0].text,table.text);assert.deepEqual(revision.clauses[0].table,table.table);
 assert.equal(revision.clauses[0].kind,'table');
 const noTable=await materializeSourceDocument({document:doc,analysis,selection:selection({excludedSegmentIds:['S1','S2']})});assert.equal(noTable.clauses.length,1);assert.equal(noTable.clauses[0].text,'Signature');
});

test('accepted language-variant relation can justify explicit exclusion without deleting unknown',async()=>{
 const doc=source(['RU source','EN source','unknown']),analysis=await run(doc,responder({link:()=>({links:[evidenceLink('language_variant','S1','S2','RU','EN')],unresolved:[]})}));
 const revision=await materializeSourceDocument({document:doc,analysis,selection:selection({acceptedLinkIds:['L1'],excludedSegmentIds:['S2'],preferredLanguage:'ru'})});
 assert.equal(revision.clauses.length,2);assert.ok(revision.text.includes('unknown'));assert.ok(!revision.text.includes('EN'));assert.equal(revision.provenance.acceptedLinks[0].id,'L1');
});

test('source locators and auxiliary labels survive normal and multi-page continuation materialization',async()=>{
 const doc=source([{id:'h',kind:'paragraph',text:'Header',sourcePart:'word/header1.xml',auxiliaryLabel:'Header 1'},{id:'p',kind:'page',text:'Page one',sourcePage:1,readingOrder:'text-layer-unverified'},{id:'q',kind:'page',text:'Page two',sourcePage:2,readingOrder:'text-layer-unverified'}]);
 const analysis=await run(doc,responder({onCall:data=>{if(data.current){assert.equal(data.current[0].sourceKind,'paragraph');assert.equal(data.current[1].sourcePage,1);assert.equal(data.current[1].readingOrder,'text-layer-unverified');}},link:()=>({links:[evidenceLink('continuation','S2','S3','Page one','Page two')],unresolved:[]})}));
 const revision=await materializeSourceDocument({document:doc,analysis,selection:selection({acceptedLinkIds:['L1']})});assert.equal(revision.clauses[0].sourcePart,'word/header1.xml');assert.equal(revision.clauses[0].auxiliaryLabel,'Header 1');assert.deepEqual(revision.clauses[1].sourceLocations.map(l=>l.sourcePage),[1,2]);assert.equal(revision.clauses[1].sourcePage,undefined);
});

test('source limits and metadata overflow fail before inference; native batch cardinality is bounded',async()=>{
 await assert.rejects(prepareStructure(source(['x'.repeat(180001)])),e=>e.code==='STRUCTURE_SOURCE');
 await assert.rejects(prepareStructure(source(Array.from({length:6001},()=>''))),e=>e.code==='STRUCTURE_SOURCE');
 let calls=0;await assert.rejects(run(source([{id:'huge',kind:'paragraph',text:'x',auxiliaryLabel:'x'.repeat(24000)}]),async()=>{calls++;}),e=>e.code==='STRUCTURE_BUDGET');assert.equal(calls,0);
 const prepared=await prepareStructure(source(Array.from({length:77},(_,i)=>'Paragraph '+i)));assert.ok(prepared.plan.partitionCalls>=Math.ceil(77/24));assert.equal(prepared.plan.batches.flatMap(b=>b.fragmentIds).length,77);assert.ok(prepared.plan.batches.every(b=>b.fragmentIds.length<=24&&b.inputBytes<=24000));
 const actual=await run(source(Array.from({length:77},(_,i)=>'Paragraph '+i)));assert.equal(actual.plan.partitionCalls,prepared.plan.partitionCalls);
});

test('materialization refuses excess downstream clauses rather than dropping segments',async()=>{
 const doc=source(Array.from({length:601},(_,i)=>'Block '+i)),analysis=await run(doc);
 await assert.rejects(materializeSourceDocument({document:doc,analysis,selection:selection()}),e=>e.code==='STRUCTURE_OUTPUT_LIMIT');
 assert.equal(analysis.segments.length,601);
});

test('spacing, empty native blocks, headers and attachment markers have explicit source coverage',async()=>{
 const doc=source([{id:'p1',kind:'paragraph',text:'Header'},{id:'space',kind:'spacing',text:'\n\n  '},{id:'empty',kind:'paragraph',text:''},{id:'p2',kind:'paragraph',text:'ANNEX — signature',sourcePage:2}]);
 const analysis=await run(doc);assert.equal(analysis.coverage.sourceCharacters,doc.sourceBlocks.reduce((n,b)=>n+b.text.length,0));assert.equal(analysis.segments.map(s=>s.text).join(''),'Header\n\n  ANNEX — signature');await validateStructureAnalysis(doc,analysis);
});

test('uniform explicit starts preserve native whitespace, empty blocks, repeated punctuation and CJK/emoji',async()=>{
 const texts=['\n','\n\n','  ','\t \r\n','','... ... Meaning.','  😀条款。第二句。'];
 const doc=source(texts.map((text,i)=>({id:'native-'+i,kind:text.trim()?'paragraph':'spacing',text}))),analysis=await run(doc);
 assert.equal(analysis.segments.map(s=>s.text).join(''),texts.join(''));assert.equal(analysis.coverage.sourceUnits,texts.length);assert.equal(analysis.coverage.sourceCharacters,texts.join('').length);await validateStructureAnalysis(doc,analysis);
 const records=analysis.calls.filter(c=>c.phase==='partition').flatMap(c=>Object.values(c.response.partitions));
 assert.deepEqual(records.slice(0,3).map(row=>row.units[0].startAnchor),texts.slice(0,3));assert.equal(records[3].units[0].startAnchor,'\t');assert.ok(records.at(-1).units[0].startAnchor.startsWith('  '));
 await assert.rejects(run(source(['  Alpha']),responder({partition:()=>[field('Alpha')]})),error=>error.validation.reason==='first_anchor_not_zero'&&error.validation.resolvedOffset===2&&error.partial.plan.actualCalls===2);
});

test('one visible partition correction preserves rejected raw/error and replays both request identities',async()=>{
 const doc=source(['FIRST. SECOND.']),before=JSON.stringify(doc),bad=JSON.stringify({partitions:{F1:{units:[field('FIRST'),field('FIRST')]}},unresolved:[]}),events=[];
 const valid=JSON.stringify({partitions:{F1:{units:[field('FIRST'),field('SECOND')]}},unresolved:[]});let count=0,firstMessages;
 const analysis=await run(doc,async(_s,messages,options)=>{
  count++;assert.ok(Buffer.byteLength(JSON.stringify({messages,responseFormat:options.responseFormat}))<=24000);
  if(count===1){firstMessages=structuredClone(messages);return bad;}
  if(count===2){assert.deepEqual(messages.slice(0,2),firstMessages);assert.equal(messages[2].role,'assistant');assert.equal(messages[2].content,bad);const correction=JSON.parse(messages[3].content);assert.equal(correction.validatorError.code,'STRUCTURE_ANCHOR');assert.equal(correction.validatorError.validation.fragmentId,'F1');assert.equal(correction.validatorError.validation.unitIndex,1);assert.equal(correction.validatorError.validation.resolvedOffset,0);return valid;}
  return JSON.stringify({links:[],unresolved:[]});
 },{onProgress:event=>events.push(event)});
 assert.equal(count,3);assert.equal(analysis.calls[0].attempts.length,2);assert.equal(analysis.calls[0].attempts[0].rawResponse,bad);assert.equal(analysis.calls[0].attempts[1].validationError,null);assert.equal(analysis.plan.repairCalls,1);assert.equal(analysis.plan.totalCalls,3);assert.equal(analysis.plan.maxTotalCalls,3);assert.ok(events.some(e=>e.repair?.attempt===2));assert.equal(JSON.stringify(doc),before);await validateStructureAnalysis(doc,JSON.parse(JSON.stringify(analysis)));
 assert.equal(analysis.segments.map(s=>s.text).join(''),doc.sourceBlocks[0].text);
});

test('second invalid partition is terminal, with no third attempt or silent zero-anchor deletion',async()=>{
 const doc=source(['Original text']),raw=JSON.stringify({partitions:{F1:{units:[field('Original'),field('Original')]}},unresolved:[]});let calls=0;
 await assert.rejects(run(doc,async()=>{calls++;return raw;}),error=>{assert.equal(error.code,'STRUCTURE_ANCHOR');assert.equal(error.partial.plan.actualCalls,2);assert.equal(error.partial.plan.repairCalls,1);assert.equal(error.partial.segments.length,0);assert.equal(error.partial.calls[0].attempts.length,2);assert.equal(error.partial.calls[0].attempts[0].rawResponse,raw);assert.equal(error.partial.calls[0].attempts[1].rawResponse,raw);return true;});assert.equal(calls,2);
});

test('oversized correction refuses before a second inference and retains full rejected final content',async()=>{
 const raw=JSON.stringify({partitions:{F1:{units:[field('Not in original')]}},unresolved:Array.from({length:20},()=> 'u'.repeat(1200))});let calls=0;
 await assert.rejects(run(source(['Alpha']),async()=>{calls++;return raw;}),error=>{assert.equal(error.code,'STRUCTURE_REPAIR_BUDGET');assert.ok(error.validation.inputBytes>24000);assert.equal(error.partial.calls[0].attempts[0].rawResponse,raw);assert.equal(error.partial.calls[0].repairNotRun.code,'STRUCTURE_REPAIR_BUDGET');assert.equal(error.partial.plan.repairCalls,0);return true;});assert.equal(calls,1);
});

test('transport timeout/truncation, cancellation, and invalid link results never trigger partition correction',async()=>{
 for(const code of ['LLM_TIMEOUT','LLM_LENGTH','HTTP_ERROR']){let calls=0;await assert.rejects(run(source(['A']),async()=>{calls++;throw Object.assign(Error('Controlled transport failure'),{code});}),error=>error.code===code&&error.partial.calls[0].attempts[0].transportError.code===code);assert.equal(calls,1);}
 const controller=new AbortController();let cancelledCalls=0;
 await assert.rejects(run(source(['Alpha']),async()=>{cancelledCalls++;return JSON.stringify({partitions:{F1:{units:[field('absent')]}},unresolved:[]});},{signal:controller.signal,onProgress:e=>{if(e.repair)controller.abort();}}),error=>error.name==='AbortError'&&error.partial.plan.actualCalls===1&&error.partial.plan.repairCalls===0);assert.equal(cancelledCalls,1);
 let linkCalls=0;const good=responder();await assert.rejects(run(source(['Alpha']),async(...args)=>{linkCalls++;return linkCalls===1?good(...args):'{bad link JSON';}),error=>error.code==='STRUCTURE_JSON');assert.equal(linkCalls,2);
});

test('repair replay rejects altered original errors, valid-first extra attempts, changed request hashes and counts after rehash',async()=>{
 let calls=0;const valid=responder(),analysis=await run(source(['Alpha']),async(...args)=>{calls++;return calls===1?'{bad JSON':valid(...args);});assert.equal(analysis.plan.repairCalls,1);
 const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}':JSON.stringify(value);
 const rehash=async value=>{const {analysisSha256,...body}=value;value.analysisSha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(body))))].map(n=>n.toString(16).padStart(2,'0')).join('');};
 for(const change of [a=>a.calls[0].attempts[0].validationError.message='Invented error',a=>a.calls[0].attempts[0].rawResponse=a.calls[0].attempts[1].rawResponse,a=>a.calls[0].attempts[1].inputSha256='0'.repeat(64),a=>a.calls[0].attempts.push({...a.calls[0].attempts[1],attempt:3}),a=>a.plan.repairCalls=0]){const forged=structuredClone(analysis);change(forged);await rehash(forged);await assert.rejects(validateStructureAnalysis(source(['Alpha']),forged),error=>error.code==='STRUCTURE_BINDING');}
});

test('local-only core refuses explicit cloud aliases before transport and preflight exposes worst-case calls',async()=>{
 for(const model of ['qwen:cloud','', '   ']){let calls=0;await assert.rejects(analyzeStructure({document:source(['A']),settings:{...settings,model},completeFn:async()=>{calls++;}}),error=>error.code==='STRUCTURE_SETTINGS');assert.equal(calls,0);}
 const prepared=await prepareStructure(source(Array.from({length:70},(_,i)=>'Block '+i)));assert.equal(prepared.plan.maxPartitionCalls,2*prepared.plan.partitionCalls);assert.equal(prepared.plan.reconciliationCalls,null);
 const analysis=await run(source(['A']));assert.equal(analysis.plan.totalCalls,2);assert.equal(analysis.plan.maxTotalCalls,3);assert.equal(analysis.plan.repairCalls,0);
});
