import {importDoclingDocument} from '../../core/document-ingestion.js';
import {readTableContent,renderTableContent} from '../../core/table-content.js';
export const nativeCell=(text,r0,r1,c0,c1,flags={})=>({text,start_row_offset_idx:r0,end_row_offset_idx:r1,start_col_offset_idx:c0,end_col_offset_idx:c1,row_span:r1-r0,col_span:c1-c0,...flags});
export async function tableDocument(cells,{rows=3,cols=3,name='Synthetic table',orientation='rot_0'}={}){
 const ref=$ref=>({$ref}),group=(self_ref,children=[])=>({self_ref,parent:null,children:children.map(ref),name:'root',label:'unspecified',content_layer:'body'});
 return importDoclingDocument({schema_name:'DoclingDocument',version:'1.12.0',name,body:group('#/body',['#/tables/0']),furniture:group('#/furniture'),groups:[],texts:[],tables:[{self_ref:'#/tables/0',parent:ref('#/body'),children:[],label:'table',content_layer:'body',prov:[],data:{num_rows:rows,num_cols:cols,orientation,table_cells:cells}}],pages:{}},{sourceFileHash:'a'.repeat(64),filename:'synthetic.pdf',extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:{}});
}
export function tableJob(document,maps={en:{},zh:{}}){
 const c=document.clauses[0],snapshot=readTableContent(document,c);
 const translations=Object.entries(maps).map(([language,map])=>{
  const cells=snapshot.cells.map(cell=>({cellId:cell.id,sourceSha256:cell.sourceSha256,text:map[cell.sourceText]??cell.sourceText,method:map[cell.sourceText]!==undefined?'model':'preserved'}));
  return {language,text:renderTableContent(snapshot,Object.fromEntries(cells.map(c=>[c.cellId,c.text]))).text,tableTranslation:{protocol:'table-translation/1',sourceTableSha256:snapshot.sourceTableSha256,geometrySha256:snapshot.geometrySha256,cells,coverage:{sourceCells:cells.length,translatedCells:cells.filter(c=>c.method==='model').length,preservedCells:cells.filter(c=>c.method==='preserved').length,complete:true},diagnostics:{plannedCalls:cells.some(c=>c.method==='model')?1:0,completedCalls:cells.some(c=>c.method==='model')?1:0}}};
 });
 return {id:'controlled-table-job',task:'translate',status:'completed',createdAt:'2026-11-30T10:00:00.000Z',documents:[document],request:{task:'translate',documentIds:[document.id],targetLanguages:Object.keys(maps),settings:{provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled-no-model-call'}},results:[{id:'r1',documentId:document.id,clauseId:c.id,number:'1',source:c.text,translations}],warnings:[]};
}
export async function ordinaryJob(){return tableJob(await tableDocument([
 nativeCell('Товар',0,1,0,1,{column_header:true}),nativeCell('Количество',0,1,1,2,{column_header:true}),nativeCell('Цена',0,1,2,3,{column_header:true}),
 nativeCell('Клапан A',1,2,0,1),nativeCell('10',1,2,1,2),nativeCell('USD 125.00',1,2,2,3),
 nativeCell('Клапан B',2,3,0,1),nativeCell('',2,3,1,2),nativeCell('USD 125.00',2,3,2,3)
 ]),{en:{'Товар':'Goods','Количество':'Quantity','Цена':'Price','Клапан A':'Valve A','Клапан B':'Valve B'},zh:{'Товар':'货物','Количество':'数量','Цена':'价格','Клапан A':'阀门 A','Клапан B':'阀门 B'}});}
