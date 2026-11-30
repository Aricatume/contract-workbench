import test from 'node:test';
import assert from 'node:assert/strict';
import {importDoclingDocument,parseDoclingResponse,validateDoclingDocument,validateDoclingArtifact,validateDoclingEvidence,createDoclingEvidenceValidator,DOCLING_LIMITS} from '../core/document-ingestion.js';

const parameters={sourceFileHash:'a'.repeat(64),filename:'synthetic-invoice.pdf',extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:{do_ocr:false,table_cell_matching:true}};
const ref=$ref=>({$ref});
const group=(self_ref,children=[],parent=null)=>({self_ref,parent:parent?ref(parent):null,children:children.map(ref),content_layer:'body',name:'group',label:'unspecified'});
const text=(i,value,parent='#/body',extra={})=>({self_ref:'#/texts/'+i,parent:ref(parent),children:[],content_layer:'body',label:'text',orig:value,text:value,prov:[],...extra});
const cell=(r,c,value,extra={})=>({bbox:null,row_span:1,col_span:1,start_row_offset_idx:r,end_row_offset_idx:r+1,start_col_offset_idx:c,end_col_offset_idx:c+1,text:value,column_header:false,row_header:false,row_section:false,fillable:false,...extra});
const fixture=()=>({schema_name:'DoclingDocument',version:'1.12.0',name:'Synthetic',origin:null,body:group('#/body',['#/texts/1','#/groups/0','#/tables/0']),furniture:group('#/furniture',[]),groups:[group('#/groups/0',['#/texts/0'],'#/body')],texts:[text(0,'商品 A\n  原样   100 USD  ','#/groups/0'),text(1,'INVOICE\r\n№ 1')],pictures:[],tables:[{self_ref:'#/tables/0',parent:ref('#/body'),children:[],content_layer:'body',label:'table',prov:[],captions:[],references:[],footnotes:[],image:null,data:{num_rows:3,num_cols:3,orientation:'rot_0',table_cells:[cell(0,0,'Goods',{col_span:2,end_col_offset_idx:2,column_header:true}),cell(0,2,'Amount',{column_header:true}),cell(1,0,'A'),cell(1,1,''),cell(1,2,'100'),cell(2,0,'B'),cell(2,2,'100')]}}],key_value_items:[],form_items:[],pages:{}});
const reject=async(raw,code)=>assert.rejects(importDoclingDocument(raw,parameters),e=>e.code===code);

test('body refs, nested group, native text and raw object survive in exact order without grid truth',async()=>{
  const raw=fixture(),before=JSON.stringify(raw),doc=await importDoclingDocument(raw,parameters);
  assert.equal(JSON.stringify(raw),before);assert.deepEqual(doc.sourceArtifacts[0].raw,raw);
  assert.deepEqual(doc.sourceBlocks.map(b=>b.sourcePart),['#/texts/1','#/texts/0','#/tables/0']);
  assert.equal(doc.sourceBlocks[0].text,'INVOICE\r\n№ 1');assert.equal(doc.sourceBlocks[1].text,'商品 A\n  原样   100 USD  ');
  assert.equal(doc.ingestion.coverage.registeredNodes,6);assert.equal(doc.ingestion.coverage.visitedNodes,6);assert.equal(doc.ingestion.coverage.sourceExtractionCompletenessEstablished,false);
  assert.equal(validateDoclingDocument(doc),doc);assert.equal(doc.sourceArtifacts[0].sourceFileHashVerification,'supplied_by_caller');
});

test('merged header, empty cell, holes and duplicate amounts have distinct stable native IDs',async()=>{
  const doc=await importDoclingDocument(fixture(),parameters),block=doc.sourceBlocks[2],t=block.table;
  assert.equal(t.cells.length,7);assert.equal(t.cells[0].column_header,true);assert.equal(t.cells[0].end_col_offset_idx,2);
  assert.equal(t.cells[3].text,'');assert.deepEqual(t.holes,[{row:2,startColumn:1,endColumn:2}]);
  const amounts=t.cells.filter(c=>c.text==='100');assert.equal(amounts.length,2);assert.notEqual(amounts[0].id,amounts[1].id);
  for(const s of block.sourceEvidence.textSpans){const native=t.cells.find(c=>c.id===s.ref);assert.equal(block.text.slice(s.start,s.end),native.text);assert.equal(s.nativeStart,0);assert.equal(s.nativeEnd,native.text.length);}
  assert.equal(block.sourceEvidence.textSpans.filter(s=>s.start===s.end).length,1);
  assert.equal(validateDoclingDocument(doc),doc);
});

test('computed grid is archived but never consulted to select values',async()=>{
  const raw=fixture();raw.tables[0].data.grid=[[{text:'WRONG LAST-WINS VIEW'}]];
  const doc=await importDoclingDocument(raw,parameters);assert.ok(!doc.text.includes('WRONG LAST-WINS VIEW'));assert.deepEqual(doc.sourceArtifacts[0].raw.tables[0].data.grid,raw.tables[0].data.grid);
  assert.equal(doc.sourceBlocks[2].table.cells[4].text,'100');
});

test('page bbox/coordinate origin and multi-page native provenance remain exact',async()=>{
  const raw=fixture();raw.pages={'1':{page_no:1,size:{width:600,height:800},image:null},'2':{page_no:2,size:{width:600,height:800},image:null}};
  raw.texts[1].prov=[{page_no:1,bbox:{l:10,t:780,r:300,b:750,coord_origin:'BOTTOMLEFT'},charspan:[0,4]},{page_no:2,bbox:{l:10,t:10,r:300,b:40,coord_origin:'TOPLEFT'},charspan:[4,12]}];
  const doc=await importDoclingDocument(raw,parameters);assert.equal(doc.sourceBlocks[0].sourcePage,undefined);assert.deepEqual(doc.sourceBlocks[0].sourceEvidence.nativeProvenance,raw.texts[1].prov);
  const bad=structuredClone(raw);bad.texts[1].prov[0].page_no=3;await reject(bad,'DOCLING_BOUNDS');
  const overflow=structuredClone(raw);overflow.texts[1].prov[0].bbox.r=601;await reject(overflow,'DOCLING_BOUNDS');
});

test('furniture is separately accounted after body, no page-coordinate reorder',async()=>{
  const raw=fixture();raw.furniture.children=[ref('#/texts/2')];raw.texts.push(text(2,'Footer','#/furniture',{content_layer:'furniture',label:'page_footer'}));
  const doc=await importDoclingDocument(raw,parameters);assert.equal(doc.sourceBlocks.at(-1).text,'Footer');assert.deepEqual(doc.sourceBlocks.at(-1).sourceEvidence.bodyPath,['furniture','children',0]);
  assert.equal(doc.ingestion.coverage.readingOrder,'body_depth_first_then_furniture_depth_first');
});

test('orig difference is preserved and disclosed; no cleanup or inferred normalization',async()=>{
  const raw=fixture();raw.texts[1].orig='INVOICE  \r\n№ 1';const doc=await importDoclingDocument(raw,parameters);
  assert.equal(doc.sourceBlocks[0].text,raw.texts[1].text);assert.equal(doc.sourceArtifacts[0].raw.texts[1].orig,raw.texts[1].orig);assert.deepEqual(doc.ingestion.normalizedTextRefs,['#/texts/1']);assert.ok(doc.warnings.some(w=>w.includes('orig')));
});

test('list marker and text each keep native offsets, generated join is explicit',async()=>{
  const raw=fixture();raw.texts[1]={...raw.texts[1],label:'list_item',marker:'7.',enumerated:true,text:'Pay 10',orig:'Pay 10'};
  const doc=await importDoclingDocument(raw,parameters),b=doc.sourceBlocks[0];assert.equal(b.text,'7. Pay 10');assert.deepEqual(b.sourceEvidence.textSpans.map(s=>[s.textField,b.text.slice(s.start,s.end)]),[['marker','7.'],['text','Pay 10']]);assert.equal(b.sourceEvidence.generatedSpans[0].end-b.sourceEvidence.generatedSpans[0].start,1);
});

test('cycles, duplicate reading-order refs, dangling refs and orphan native nodes fail',async()=>{
  const cycle=fixture();cycle.groups[0].children.push(ref('#/body'));await reject(cycle,'DOCLING_CYCLE');
  const duplicate=fixture();duplicate.body.children.push(ref('#/texts/1'));await reject(duplicate,'DOCLING_DUPLICATE');
  const dangling=fixture();dangling.body.children.push(ref('#/texts/99'));await reject(dangling,'DOCLING_REF');
  const orphan=fixture();orphan.texts.push(text(2,'Lost condition'));await reject(orphan,'DOCLING_COVERAGE');
  const parent=fixture();parent.texts[0].parent=ref('#/body');await reject(parent,'DOCLING_REF');
  const self=fixture();self.texts[0].self_ref='#/texts/1';await reject(self,'DOCLING_REF');
});

test('table overlap and bad bounds/span mismatches fail instead of last-wins/clamping',async()=>{
  const overlap=fixture();overlap.tables[0].data.table_cells.push(cell(0,1,'999'));await reject(overlap,'DOCLING_OVERLAP');
  for(const change of [c=>c.start_row_offset_idx=-1,c=>c.end_col_offset_idx=4,c=>c.row_span=2,c=>c.end_row_offset_idx=c.start_row_offset_idx]){const raw=fixture();change(raw.tables[0].data.table_cells[2]);await reject(raw,'DOCLING_BOUNDS');}
});

test('rich cells, pictures, form collections and unknown schema content explicitly fail',async()=>{
  const rich=fixture();rich.tables[0].data.table_cells[0].ref=ref('#/groups/0');await reject(rich,'DOCLING_UNSUPPORTED');
  for(const name of ['pictures','form_items','field_regions','tracks']){const raw=fixture();raw[name]=[{self_ref:'#/'+name+'/0'}];await reject(raw,'DOCLING_UNSUPPORTED');}
  const unknown=fixture();unknown.future_content=['Lost provision'];await reject(unknown,'DOCLING_SCHEMA');
  const nested=fixture();nested.texts[1].children=[ref('#/texts/0')];await reject(nested,'DOCLING_UNSUPPORTED');
  const external=fixture();external.body.children=[ref('https://example.invalid/doc')];await reject(external,'DOCLING_REF');
});

test('versions, strict JSON keys and non-JSON/cyclic raw cannot be accepted',async()=>{
  const version=fixture();version.version='1.13.0';await reject(version,'DOCLING_VERSION');
  await assert.rejects(importDoclingDocument(fixture(),{...parameters,extractorVersion:'latest'}),e=>e.code==='DOCLING_VERSION');
  await reject('{"schema_name":"DoclingDocument","schema_\\u006eame":"DoclingDocument"}','DOCLING_JSON');
  const raw=fixture();raw.loop=raw;await reject(raw,'DOCLING_CYCLE');
  const invalid=fixture();invalid.options=undefined;await reject(invalid,'DOCLING_JSON');
  const unsafe=fixture();unsafe.origin={binary_hash:18446744073709551615};await reject(unsafe,'DOCLING_JSON');
  const nullCell=fixture();nullCell.tables[0].data.table_cells[0]=null;await reject(nullCell,'DOCLING_SCHEMA');
});

test('empty selected checkbox is not lost as an empty paragraph',async()=>{
  const raw=fixture();raw.texts[1]={...raw.texts[1],label:'checkbox_selected',text:'',orig:''};const doc=await importDoclingDocument(raw,parameters);
  assert.equal(doc.clauses[0].text,'[checkbox_selected]\n');assert.equal(doc.sourceBlocks[0].sourceEvidence.textSpans[0].textField,'label');assert.equal(validateDoclingDocument(doc),doc);
});

test('raw, text, page, clause and native item limits reject without truncation',async()=>{
  await reject(' '.repeat(DOCLING_LIMITS.rawBytes+1),'DOCLING_LIMIT');
  const raw=fixture();raw.texts[1].text='x'.repeat(180001);await reject(raw,'DOCLING_LIMIT');
  const page=fixture();page.pages={'151':{page_no:151,size:{width:1,height:1}}};await reject(page,'DOCLING_BOUNDS');
  const clauses=fixture();clauses.groups=[];clauses.tables=[];clauses.texts=Array.from({length:601},(_,i)=>text(i,'x'));clauses.body.children=clauses.texts.map(t=>ref(t.self_ref));await reject(clauses,'DOCLING_LIMIT');
  const slots=fixture();slots.tables[0].data.num_rows=200001;await reject(slots,'DOCLING_LIMIT');
});

test('replay rejects tampered raw, cell geometry, provenance, coverage and generated labels',async()=>{
  const doc=await importDoclingDocument(fixture(),parameters);
  for(const mutation of [d=>d.sourceArtifacts[0].raw.texts[0].text+='!',d=>d.sourceArtifacts[0].options.do_ocr=true,d=>d.sourceBlocks[2].table.cells[4].start_row_offset_idx=2,d=>d.sourceBlocks[0].sourceEvidence.nodeRef='#/texts/0',d=>d.ingestion.coverage.allNativeNodesAccounted=false,d=>d.clauses[2].text+='100',d=>d.sourceBlocks[2].sourceEvidence.generatedSpans[0].end=0]){const bad=structuredClone(doc);mutation(bad);assert.throws(()=>validateDoclingDocument(bad),e=>e.code==='DOCLING_BINDING');}
});

test('canonical raw hash ignores JSON whitespace; artifact also binds exact wire and file identity',async()=>{
  const raw=fixture(),a=await importDoclingDocument(raw,parameters),b=await importDoclingDocument(JSON.stringify(raw,null,2),parameters),c=await importDoclingDocument(raw,{...parameters,sourceFileHash:'b'.repeat(64)});
  assert.equal(a.sourceArtifacts[0].rawSha256,b.sourceArtifacts[0].rawSha256);assert.notEqual(a.sourceArtifacts[0].id,b.sourceArtifacts[0].id);assert.notEqual(a.sourceArtifacts[0].id,c.sourceArtifacts[0].id);
});

test('actual Serve result shape preserves uint64 lexeme and whole wire without Number-to-hex rounding',async()=>{
  const raw=fixture();raw.origin={mimetype:'application/pdf',binary_hash:'REPLACE_EXACT_UINT64',filename:'synthetic.pdf',uri:null};
  const wire=JSON.stringify({document:{filename:'synthetic.pdf',json_content:raw},status:'success',errors:[],processing_time:1.5,timings:{},confidence:{}}).replace('"REPLACE_EXACT_UINT64"','5961687630482744305');
  const parsed=parseDoclingResponse(wire),expected=BigInt('5961687630482744305').toString(16);
  assert.notEqual(BigInt(Number('5961687630482744305')).toString(16),expected);
  assert.equal(parsed.document.origin.binary_hash,expected);assert.equal(parsed.wire.text,wire);assert.equal(parsed.wire.numericNormalizations[0].decimalLexeme,'5961687630482744305');
  const doc=await importDoclingDocument(parsed,parameters);assert.equal(doc.sourceArtifacts[0].wire.text,wire);assert.equal(doc.sourceArtifacts[0].raw.origin.binary_hash,expected);assert.equal(validateDoclingDocument(doc),doc);
  const changed=structuredClone(parsed);changed.document.texts[0].text='FORGED';await reject(changed,'DOCLING_BINDING');
  const other=wire.replace('"processing_time":1.5','"processing_time":9007199254740993');await reject(other,'DOCLING_JSON');
  await reject(wire.replace('5961687630482744305','18446744073709551616'),'DOCLING_JSON');
  for(const fractional of ['9007199254740991.1','9007199254740990.9','1e3','-0'])await reject(wire.replace('5961687630482744305',fractional),'DOCLING_JSON');
  await reject(wire.replace('"status":"success"','"status":"partial_success"'),'DOCLING_RESPONSE');
  const directWire=JSON.stringify(raw).replace('"REPLACE_EXACT_UINT64"','5961687630482744305');assert.equal(parseDoclingResponse(directWire).wire.documentPath,'');assert.equal((await importDoclingDocument(directWire,parameters)).sourceArtifacts[0].raw.origin.binary_hash,expected);
  const malformed=fixture();malformed.origin={mimetype:'application/pdf',filename:'x.pdf',binary_hash:'not-hex'};await reject(malformed,'DOCLING_SCHEMA');
});

test('artifact and native evidence can be validated separately without authenticating derived content',async()=>{
  const doc=await importDoclingDocument(fixture(),parameters),a=doc.sourceArtifacts[0],b=doc.sourceBlocks[2];assert.equal(validateDoclingArtifact(a),a);assert.equal(validateDoclingEvidence(b.sourceEvidence,a,{text:b.text,table:b.table}),b.sourceEvidence);
  assert.throws(()=>validateDoclingEvidence(b.sourceEvidence,a,{text:b.text+'changed'}),e=>e.code==='DOCLING_BINDING');
  const wrong=structuredClone(b.sourceEvidence);wrong.textSpans[4].ref=wrong.textSpans[6].ref;assert.throws(()=>validateDoclingEvidence(wrong,a),e=>e.code==='DOCLING_BINDING');
  const check=createDoclingEvidenceValidator(doc.sourceArtifacts);for(const block of doc.sourceBlocks)assert.equal(check(block.sourceEvidence,{text:block.text,table:block.table}),block.sourceEvidence);
  assert.throws(()=>createDoclingEvidenceValidator([a,a]),e=>e.code==='DOCLING_BINDING');
});

test('unusual text whitespace, emoji and marker-like cell contents are literal native spans',async()=>{
  const raw=fixture();raw.texts[1].text=' 😀\t\r\n  ';raw.texts[1].orig=raw.texts[1].text;raw.tables[0].data.table_cells[2].text='[Cell 999]\n100\u00a0000';
  const doc=await importDoclingDocument(raw,parameters);assert.equal(doc.sourceBlocks[0].text,raw.texts[1].text);assert.equal(doc.sourceBlocks[0].sourceEvidence.offsetUnit,'utf16_code_units');
  const block=doc.sourceBlocks[2],span=block.sourceEvidence.textSpans[2];assert.equal(block.text.slice(span.start,span.end),'[Cell 999]\n100\u00a0000');assert.equal(validateDoclingDocument(doc),doc);
});
