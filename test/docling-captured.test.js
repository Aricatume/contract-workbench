import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {importDoclingDocument,validateDoclingDocument} from '../core/document-ingestion.js';
const root=new URL('./fixtures/ingestion/docling-1.40.0/',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('manifest.json',root),'utf8'));

for(const entry of manifest.entries)test('captured local Docling response: '+entry.id,async()=>{
  const raw=await readFile(new URL(entry.file,root),'utf8');
  assert.equal(createHash('sha256').update(raw).digest('hex'),entry.responseSha256);
  const doc=await importDoclingDocument(raw,{sourceFileHash:entry.request.sha256,filename:entry.request.filename,extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:entry.request.options});
  assert.equal(validateDoclingDocument(doc),doc);
  assert.equal(doc.sourceArtifacts[0].wire.text,raw);
  assert.equal(doc.sourceArtifacts[0].sourceFileSha256,entry.request.sha256);
  assert.equal(doc.ingestion.coverage.sourceExtractionCompletenessEstablished,false);
  const actual=doc.sourceBlocks.filter(b=>b.table).flatMap(b=>b.table.cells);
  const original=doc.sourceArtifacts[0].raw.tables.flatMap(t=>t.data.table_cells);
  assert.equal(actual.length,original.length);
  assert.deepEqual(actual.map(({id,nativeIndex,...native})=>native),original);
  if(entry.id==='01-ordinary-invoice'){
    assert.equal(actual.length,24);
    assert.equal(doc.sourceArtifacts[0].wire.numericNormalizations[0].decimalLexeme,'5961687630482744305');
    assert.equal(doc.sourceArtifacts[0].raw.origin.binary_hash,'52bc2b5044c3a3f1');
  }
});
