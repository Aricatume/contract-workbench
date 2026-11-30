import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import JSZip from 'jszip';
import {importDoclingDocument} from '../core/document-ingestion.js';
import {parseFile} from '../src/documents.js';
import {deriveRevision} from '../core/revisions.js';
import {readTableContent,validateTableContent,renderTableContent} from '../core/table-content.js';

const sha=s=>createHash('sha256').update(s).digest('hex');
const dir=new URL('./fixtures/ingestion/docling-1.40.0/',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('manifest.json',dir),'utf8'));
async function captured(id){const e=manifest.entries.find(e=>e.id===id);return importDoclingDocument(await readFile(new URL(e.file,dir),'utf8'),{sourceFileHash:e.request.sha256,filename:e.request.filename,extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:e.request.options});}
const ref=$ref=>({$ref});
async function native(cells,{rows=2,cols=3,prov=[],orientation='rot_0'}={}){
  const group=(self_ref,children=[])=>({self_ref,parent:null,children:children.map(ref),name:'root',label:'unspecified',content_layer:'body'});
  return importDoclingDocument({schema_name:'DoclingDocument',version:'1.12.0',name:'Synthetic',body:group('#/body',['#/tables/0']),furniture:group('#/furniture'),groups:[],texts:[],tables:[{self_ref:'#/tables/0',parent:ref('#/body'),children:[],label:'table',content_layer:'body',prov,data:{num_rows:rows,num_cols:cols,orientation,table_cells:cells}}],pages:Object.fromEntries(prov.map(p=>[String(p.page_no),{page_no:p.page_no,size:{width:600,height:800}}]))},{sourceFileHash:'a'.repeat(64),filename:'synthetic.pdf',extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:{}});
}
const cell=(text,r0,r1,c0,c1,flags={})=>({text,start_row_offset_idx:r0,end_row_offset_idx:r1,start_col_offset_idx:c0,end_col_offset_idx:c1,row_span:r1-r0,col_span:c1-c0,...flags});
const p=t=>`<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
async function docxTable(rows,extra=''){
  const zip=new JSZip();zip.file('word/document.xml',`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${extra}<w:tbl>${rows}</w:tbl></w:body></w:document>`);return parseFile(new File([await zip.generateAsync({type:'uint8array'})],'Synthetic.docx'));
}
function edits(d,changed){return deriveRevision({id:'job',task:'edit',status:'completed',documents:[d],results:d.clauses.map((c,i)=>({id:'r'+i,documentId:d.id,clauseId:c.id,source:c.text,proposedText:changed??c.text,changes:[],missingFacts:[]}))},d.clauses.map((_,i)=>'r'+i));}

for(const entry of manifest.entries)test('actual captured table cells preserved: '+entry.id,async()=>{
  const doc=await captured(entry.id),before=JSON.stringify(doc);
  for(const clause of doc.clauses.filter(c=>c.table)){
    const view=readTableContent(doc,clause);assert.equal(validateTableContent(doc,view),view);assert.deepEqual(view.cells.map(c=>c.sourceText),clause.table.cells.map(c=>c.text));
    assert.deepEqual(view.cells.map(c=>c.id),clause.table.cells.map(c=>c.id));assert.ok(view.cells.every(c=>c.sourceSha256===sha(c.sourceText)));
    const r=renderTableContent(view);for(const s of r.textSpans){const c=view.cells.find(c=>c.id===s.cellId);assert.equal(r.text.slice(s.start,s.end),c.sourceText);}
    assert.equal(r.textSpans.length,view.cells.length);assert.ok(!r.text.includes('[Docling table'));assert.ok(!r.text.includes('[Cell '));assert.ok(Object.isFrozen(view)&&Object.isFrozen(view.cells[0]));
  }assert.equal(JSON.stringify(doc),before);
});

test('03 holes stay unknown: seven missed vertical spans are not guessed from adjacent content',async()=>{
  const doc=await captured('03-merged-multiline-blank'),view=readTableContent(doc,doc.clauses.find(c=>c.table));
  assert.equal(view.cells.length,26);assert.equal(view.holes.reduce((n,h)=>n+h.endColumn-h.startColumn,0),8);assert.ok(view.cells.every(c=>c.rowEnd-c.rowStart===1));
  const r=renderTableContent(view);assert.equal(r.mode,'cell-list');assert.equal(r.rows.flatMap(r=>r.slots).filter(s=>s.kind==='unknown').length,8);assert.ok(r.text.includes('содержимое не установлено'));
  assert.equal(view.cells.find(c=>c.sourceText.startsWith('Continuation:')).rowStart,3);assert.equal(view.cells.find(c=>c.sourceText==='10').rowEnd,3);
  assert.ok(view.diagnostics.some(d=>d.code==='UNKNOWN_TABLE_POSITIONS'));assert.ok(!view.cells.some(c=>c.sourceText===''));
});

test('merged geometry, exact multiline, repeated amounts and explicit empty cells remain distinct',async()=>{
  const doc=await native([cell('Header\nsecond line',0,1,0,3,{column_header:true}),cell('125.00',1,2,0,1),cell('125.00',1,2,1,2),cell('',1,2,2,3)]),view=readTableContent(doc,'clause-1');
  assert.equal(view.holes.length,0);assert.equal(view.cells[3].contentState,'empty');assert.notEqual(view.cells[1].id,view.cells[2].id);assert.equal(view.cells[1].sourceSha256,view.cells[2].sourceSha256);
  const r=renderTableContent(view);assert.equal(r.rows[0].slots[0].columnSpan,3);assert.equal(r.rows[0].slots[1].kind,'covered');assert.equal(r.textSpans.length,4);assert.equal(r.textSpans[3].start,r.textSpans[3].end);assert.ok(r.text.includes('Header\nsecond line'));
});

test('complete text maps change only content, preserve geometry and retain exact output span mappings',async()=>{
  const d=await captured('01-ordinary-invoice'),v=readTableContent(d,d.clauses.find(c=>c.table)),before=JSON.stringify(v);
  const map=Object.fromEntries(v.cells.map(c=>[c.id,c.id===v.cells[1].id?'Товар\nОписание':c.sourceText]));const r=renderTableContent(v,map);
  assert.equal(r.geometrySha256,v.geometrySha256);assert.equal(r.mode,'cell-list');for(const span of r.textSpans)assert.equal(r.text.slice(span.start,span.end),map[span.cellId]);assert.equal(JSON.stringify(v),before);
  for(const bad of [{}, {...map,unknown:'x'}, {...map,[v.cells[0].id]:5}, Object.create(map)])assert.throws(()=>renderTableContent(v,bad));
  const missing={...map};delete missing[v.cells[0].id];assert.throws(()=>renderTableContent(v,missing));
});

test('native artifact, source clause, geometry and source snapshot tampering fail closed',async()=>{
  const d=await captured('01-ordinary-invoice'),c=d.clauses.find(c=>c.table),v=readTableContent(d,c);
  for(const mutate of [x=>x.cells[0].sourceText='Forged',x=>x.cells.reverse(),x=>x.holes.push({row:0,startColumn:0,endColumn:1}),x=>x.source.documentId='other',x=>x.geometrySha256='0'.repeat(64)]){const bad=structuredClone(v);mutate(bad);assert.throws(()=>validateTableContent(d,bad));assert.throws(()=>renderTableContent(bad));}
  const fakeClause={...c,text:c.text+'x'};assert.throws(()=>readTableContent(d,fakeClause));
  for(const mutate of [x=>x.sourceArtifacts[0].raw.tables[0].data.table_cells[0].text='x',x=>x.clauses.find(c=>c.table).table.cells[1].start_col_offset_idx=0,x=>delete x.sourceArtifacts]){const bad=structuredClone(d);mutate(bad);assert.throws(()=>readTableContent(bad,c.id));}
  const wrong=structuredClone(d);wrong.id='other';assert.throws(()=>validateTableContent(wrong,v));
});

test('legacy DOCX preserves exact multiline, merged and blank cells without guessing first-row header',async()=>{
  const rows='<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>'+p('Общий заголовок')+'</w:tc></w:tr><w:tr><w:tc>'+p('Harbor Ltd')+p('Account 123')+'</w:tc><w:tc>'+p('')+'</w:tc></w:tr>';
  const d=await docxTable(rows),before=JSON.stringify(d),v=readTableContent(d,d.clauses[0]);
  assert.deepEqual(v.cells.map(c=>c.id),['/rows/0/cells/0','/rows/1/cells/0','/rows/1/cells/1']);assert.equal(v.cells[1].sourceText,'Harbor Ltd\nAccount 123');assert.equal(v.cells[2].contentState,'empty');assert.equal(v.cells[0].header.column,null);assert.equal(v.source.artifactManifestSha256,null);
  for(const c of v.cells)assert.equal(d.clauses[0].text.slice(c.source.clauseTextStart,c.source.clauseTextEnd),c.sourceText);
  assert.equal(renderTableContent(v).rows[0].slots[1].kind,'covered');assert.equal(JSON.stringify(d),before);
});

test('legacy gridBefore and restart/continue are preserved, not converted to inferred row spans',async()=>{
  const rows='<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr>'+p('Value')+'</w:tc></w:tr><w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:tc><w:tcPr><w:vMerge/></w:tcPr>'+p('')+'</w:tc></w:tr>';
  const d=await docxTable(rows),v=readTableContent(d,d.clauses[0]);assert.deepEqual(v.cells.map(c=>c.verticalMerge),['restart','continue']);assert.ok(v.cells.every(c=>c.rowEnd-c.rowStart===1));assert.deepEqual(v.holes,[{row:0,startColumn:0,endColumn:1},{row:1,startColumn:0,endColumn:1}]);assert.ok(v.diagnostics.some(d=>d.code==='LEGACY_VERTICAL_MERGE_UNRESOLVED'));
});

test('legacy table mismatched text, overlapping cells, bounds, duplicate IDs and cyclic metadata reject',async()=>{
  const d=await docxTable('<w:tr><w:tc>'+p('100')+'</w:tc><w:tc>'+p('100')+'</w:tc></w:tr>');
  for(const mutate of [c=>c.table.rows[0].cells[1].text='999',c=>c.table.rows[0].cells[1].column=1,c=>c.table.rows[0].cells[0].rowSpan=2,c=>c.table.rows[0].cells[0].column=0,c=>c.table.rows[0].cells[0].bogus='ignored',c=>c.table.rows[0].cells[0].loop=c.table]){const bad=structuredClone(d);mutate(bad.clauses[0]);assert.throws(()=>readTableContent(bad,bad.clauses[0]),e=>['TABLE_CONTENT_BINDING','TABLE_CONTENT_UNAVAILABLE'].includes(e.code));}
  const duplicate=structuredClone(d);duplicate.clauses.push(structuredClone(duplicate.clauses[0]));assert.throws(()=>readTableContent(duplicate,duplicate.clauses[0]));
});

test('unchanged native table survives a derived document; edited table with lost geometry is unavailable',async()=>{
  const d=await native([cell('Source',0,1,0,1)],{rows:1,cols:1}),unchanged=edits(d),v=readTableContent(unchanged,unchanged.clauses[0]);assert.equal(v.cells[0].sourceText,'Source');
  const changed=edits(d,d.clauses[0].text.replace('Source','Revised'));assert.equal(changed.clauses[0].table,undefined);assert.throws(()=>readTableContent(changed,changed.clauses[0]),e=>e.code==='TABLE_CONTENT_UNAVAILABLE');
  assert.equal(readTableContent({id:'plain',clauses:[{id:'c',kind:'paragraph',text:'Ordinary text'}]},'c'),null);
});

test('rotated and multiple native page pieces retain provenance without assigning cell pages',async()=>{
  // Actual fixture04 has multiple tables/page pieces; keep each table separate.
  const actual=await captured('04-two-page-continued-row'),tables=actual.clauses.filter(c=>c.table);assert.equal(tables.length,2);assert.notEqual(readTableContent(actual,tables[0]).sourceTableSha256,readTableContent(actual,tables[1]).sourceTableSha256);
  const d=await native([cell('x',0,1,0,1)],{rows:1,cols:1,orientation:'rot_90'}),v=readTableContent(d,'clause-1');assert.equal(v.orientation,'rot_90');assert.equal(renderTableContent(v).mode,'cell-list');assert.equal(v.cells[0].source.page,undefined);
});

test('oversized mapped text rejects without mutation or truncation',async()=>{
  const d=await native([cell('x',0,1,0,1)],{rows:1,cols:1}),v=readTableContent(d,'clause-1');assert.throws(()=>renderTableContent(v,{[v.cells[0].id]:'x'.repeat(180001)}),e=>e.code==='TABLE_CONTENT_LIMIT');assert.equal(v.cells[0].sourceText,'x');
});

test('geometry hash excludes content, artifact identity and native text charspan',async()=>{
  const bbox={l:10,t:20,r:100,b:200,coord_origin:'TOPLEFT'};
  const a=await native([cell('a',0,1,0,1)],{rows:1,cols:1,prov:[{page_no:1,bbox,charspan:[0,1]}]}),b=await native([cell('Longer text',0,1,0,1)],{rows:1,cols:1,prov:[{page_no:1,bbox,charspan:[0,11]}]});
  const av=readTableContent(a,'clause-1'),bv=readTableContent(b,'clause-1');assert.equal(av.geometrySha256,bv.geometrySha256);assert.notEqual(av.sourceTableSha256,bv.sourceTableSha256);assert.notEqual(av.cells[0].sourceSha256,bv.cells[0].sourceSha256);
});

test('one native table with multiple page pieces and vertical merge keeps both scopes without logical joining',async()=>{
  const bbox={l:10,t:20,r:100,b:200,coord_origin:'TOPLEFT'},prov=[{page_no:1,bbox,charspan:[0,0]},{page_no:2,bbox,charspan:[0,0]}];
  const d=await native([cell('Shared',0,2,0,1),cell('First',0,1,1,2),cell('Second',1,2,1,2)],{rows:2,cols:2,prov});
  const v=readTableContent(d,'clause-1'),r=renderTableContent(v);assert.deepEqual(v.pagePieces,prov);assert.equal(v.cells.length,3);assert.equal(v.cells[0].rowEnd,2);assert.equal(r.rows[1].slots[0].kind,'covered');assert.equal(r.textSpans.length,3);assert.equal(v.holes.length,0);assert.ok(v.cells.every(c=>c.source.page_no===undefined));assert.ok(v.diagnostics.some(x=>x.code==='MULTIPLE_PAGE_PIECES'));
});

test('empty mapped text is not falsely attributed to an originally nonempty extracted cell',async()=>{
  const d=await native([cell('Original',0,1,0,1)],{rows:1,cols:2}),v=readTableContent(d,'clause-1'),r=renderTableContent(v,{[v.cells[0].id]:''});
  assert.ok(r.text.includes('[пустой текст после редакции]'));assert.ok(!r.text.includes('[пусто в извлечённой ячейке]'));assert.equal(r.textSpans[0].kind,'mapped_text');assert.equal(r.textSpans[0].start,r.textSpans[0].end);
});
