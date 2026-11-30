import {validateRequestTerminology} from './terminology-request.js';
import { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, HeadingLevel, AlignmentType, Footer, PageNumber, BorderStyle } from 'docx';
import { readTableContent, renderTableContent } from './table-content.js';
import { validateTableTranslation } from './table-translation.js';
import { reviewedTranslations, translationReviewSummary, validateTranslationReview, translationArchiveDiagnostics } from './translation-review.js';
import {validateTranslationCheckpoint} from './translation-checkpoint.js';

const TASK_NAMES = { translate: 'Перевод', risks: 'Риски', suggest: 'Предложения правок', edit: 'Правки пользователя', compare: 'Сравнение договоров', merge: 'Переговорная редакция', compliance: 'Разбор по валютным нормам', codes: 'Подготовка кодов и документов' };
const contractReviewNotice = job => job.translationReview ? ['Перевод включает редакторские исправления; исходные ответы и история доступны в JSON-выгрузке.'] : [];

/** Export an explicitly prepared source revision without inventing a translation job. */
export async function exportSourceDocument(source,format='docx') {
  if(!source||typeof source.id!=='string'||!Array.isArray(source.clauses)||!source.clauses.length||source.clauses.length>600||source.clauses.some(c=>!c||typeof c.text!=='string')||source.clauses.reduce((n,c)=>n+c.text.length,0)>180000)throw new Error('Нужен непустой подготовленный договор.');
  if(!['docx','txt'].includes(format))throw new Error('Выберите DOCX или TXT договора.');
  const name=String(source.name||'Договор').replace(/\.(docx?|pdf|txt|md)$/i,'').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,180)||'Договор';
  const sections=source.clauses.map(clause=>({clause,table:cleanSourceTable(source,clause)}));
  if(format==='txt')return {filename:name+'.txt',contentType:'text/plain; charset=utf-8',buffer:Buffer.from(sections.map(s=>s.table?renderTableContent(s.table).text:s.clause.text).join('\n\n'))};
  const document=new Document({creator:'Contract Workbench',title:String(source.name||'Договор'),styles:{default:{document:{run:{font:{ascii:'Times New Roman',hAnsi:'Times New Roman',eastAsia:'Songti SC',cs:'Times New Roman'},size:22,color:'000000'},paragraph:{spacing:{after:140}}}}},sections:[{properties:{page:{size:{width:11906,height:16838},margin:{top:1000,right:1000,bottom:1000,left:1000}}},children:sections.flatMap(s=>s.table?tableContent(s.table):contractContent(s.clause.text,s.clause.kind)),footers:{default:new Footer({children:[new Paragraph({alignment:AlignmentType.CENTER,children:[new TextRun({children:[PageNumber.CURRENT]})]})]})}}]});
  return {filename:name+'.docx',contentType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',buffer:await Packer.toBuffer(document)};
}

function processingProvenance(job) {
  if (job.method === 'deterministic') return { mode: 'deterministic', provider: null, basis: 'job_method' };
  const provider = job.request?.settings?.provider || null;
  let localEndpoint = false;
  try { const url = new URL(job.request?.settings?.baseUrl); localEndpoint = ['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1'].includes(url.hostname) && !url.username && !url.password; } catch {}
  return { mode: ['ollama', 'openai'].includes(provider) && localEndpoint ? 'local' : provider === 'openrouter' ? 'cloud' : 'not_established', provider, basis: 'saved_request_settings' };
}

function metadata(job) {
  const processing = processingProvenance(job);
  const connection = { local: processing.provider === 'openai' ? 'Локальный OpenAI-совместимый API' : 'Локальное подключение к Ollama', cloud: 'Облачный OpenRouter', not_established: 'Не установлено' };
  const rows = [
    ['Задача', TASK_NAMES[job.task] || job.task],
    ['Идентификатор', job.id],
    ['Начат', job.createdAt || 'не установлено'],
    ['Статус', job.status],
    ['Способ обработки',job.method==='deterministic'?'Детерминированные правила по сведениям пользователя':'Модель; проверяемые расчёты выполняются кодом'],
    ...(job.method==='deterministic'?[]:[['Подключение модели (по сохранённым настройкам)', connection[processing.mode]], ['Провайдер', processing.provider || 'не установлено'], ['Модель', job.request?.settings?.model || 'не установлено']]),
    ['Роль', job.request?.partyRole === 'seller' ? 'Продавец' : 'Покупатель'],
    ['Документы', (job.documents || []).map(document => document.name).join('; ') || 'См. исходные пункты'],
    ['Фрагментов с результатом', String(job.results?.length || 0)]
  ];
  if(job.task==='translate'){
    const languages=job.request?.targetLanguages||[],total=(job.documents||[]).reduce((n,d)=>n+(d.clauses?.length||0),0);
    const complete=(job.results||[]).filter(r=>languages.length&&languages.every(language=>r.translations?.some(t=>t.language===language))).length;
    const pairs=(job.results||[]).reduce((n,r)=>n+(r.translations||[]).filter(t=>languages.includes(t.language)).length,0);
    rows.push(['Полностью переведено фрагментов',`${complete} из ${total}`],['Получено языковых версий',`${pairs} из ${total*languages.length}`]);
  }
  if(job.request?.instructions) rows.push(['Указания пользователя',job.request.instructions]);
  for(const line of translationReviewSummary(job)) rows.push(['Редакция перевода',line]);
  const labels={buyerResidency:'Резидентство покупателя',sellerResidency:'Резидентство продавца',sellerCountry:'Страна продавца',goodsDirection:'Движение товара',goodsImported:'Товар уже ввезён',amount:'Сумма',currency:'Валюта',rubEquivalent:'Эквивалент в рублях',advancePercent:'Аванс, %',contractDate:'Дата договора',deliveryDate:'Срок поставки',bank:'Банк',productDescription:'Описание товара',composition:'Состав',purpose:'Назначение',paymentType:'Характер платежа',mixedContract:'Смешанный договор'};
  for(const [key,value] of Object.entries(job.request?.dealFacts || {})) if(value && value!=='unknown' && labels[key]) rows.push([`${labels[key]} (со слов пользователя)`,value]);
  return rows;
}

function warningList(job) {
  return [...new Set([
    'Черновик для проверки человеком. Вывод модели не подтверждает точность перевода или соответствие законодательству.',
    ...(job.status !== 'completed' ? ['НЕПОЛНЫЙ РЕЗУЛЬТАТ: обработка не завершена. В выгрузке только полученные фрагменты.'] : []),
    ...(job.warnings || []),
    ...(job.documents || []).flatMap(document => document.warnings || []),
    ...translationArchiveDiagnostics(job).map(issue=>`Сохранённый перевод пункта ${issue.number} (${issue.language}) требует проверки ячеек: ${issue.message} Исходный ответ оставлен без изменений; чистовая выгрузка недоступна до исправления.`),
    ...(job.error ? [`Ошибка: ${job.error}`] : [])
  ])];
}

function citationText(citation) {
  const url = citation.url || citation.source?.url || '';
  return `${citation.id || ''} — ${citation.title || citation.source?.title || 'Источник'}${citation.provision ? `; ${citation.provision}` : ''}${citation.revision ? `; редакция ${citation.revision}` : ''}${url ? `\n${url}` : ''}`;
}

function markdown(job) {
  const lines = ['# Договор · рабочий черновик', '', ...metadata(job).map(([name, value]) => `- ${name}: ${value}`), '', '## Ограничения', '', ...warningList(job).map(warning => `- ${warning}`), ''];
  for (const result of job.results || []) {
    lines.push(`## Пункт ${result.number}`, '', '### Оригинал', '', result.source, '');
    const translations=reviewedTranslations(job,result);
    if(translations.length) for(const translation of translations) lines.push(`### ${translation.language.toUpperCase()}${translation.operatorEdited?' — операторская редакция':''}`, '', translation.text, '');
    else lines.push('### Черновик', '', result.output, '');
    if (result.warnings?.length) lines.push('### Требует внимания', '', ...result.warnings.map(warning => `- ${warning}`), '');
    if (result.citations?.length) lines.push('### Источники', '', ...result.citations.map(citationText), '');
  }
  return lines.join('\n');
}

const p = (text, options = {}) => new Paragraph({ ...options, children: [new TextRun({ text: String(text ?? ''), ...options.run })] });
const paragraphs = text => String(text || '').split('\n').map(line => p(line, { spacing: { after: 90 } }));
function cell(text, width, header = false) {
  return new TableCell({ width: { size: width, type: WidthType.PERCENTAGE }, shading: header ? { fill: 'E8EEF4' } : undefined, margins: { top: 120, bottom: 120, left: 120, right: 120 }, children: header ? [p(text, { run: { bold: true } })] : paragraphs(text) });
}

function contractSections(job) {
  if(job.status!=='completed' || job.task!=='translate' || job.documents?.length!==1) throw new Error('Текст договора доступен после завершённого перевода одного документа. Для правок сначала соберите выбранную редакцию.');
  const source=job.documents[0], byClause=new Map(job.results.map(r=>[r.clauseId,r]));
  if(byClause.size!==source.clauses.length || job.results.length!==source.clauses.length) throw new Error('Не все пункты договора обработаны.');
  const expected=job.request?.targetLanguages || [];
  return source.clauses.map(c=>{
    const r=byClause.get(c.id);
    if(!r || r.source!==c.text || !expected.length || r.translations?.length!==expected.length || expected.some(lang=>r.translations.filter(t=>t.language===lang&&typeof t.text==='string'&&(t.tableTranslation||t.text.trim())).length!==1)) throw new Error('Переводы не покрывают все пункты и языки.');
    if(r.documentId!==source.id)throw new Error('Результат относится к другому исходному документу.');
    const table=cleanSourceTable(source,c),translations=reviewedTranslations(job,r);
    if(table)for(const translation of translations){
      if(!translation.tableTranslation){
        if(table.source.kind!=='legacy-docx-table')throw new Error('Для чистого договора нужен перевод по ячейкам этой таблицы. Повторите перевод таблицы; исходный отчёт доступен отдельно.');
      }else validateTableTranslation(source,c,translation,{allowOperator:true,request:job.request});
    }
    return {source:table?renderTableContent(table).text:c.text,translations,kind:c.kind,table};
  });
}

// Historical marker-only documents keep their literal fallback; current metadata
// and all native-table lineage must replay against the source before clean export.
function cleanSourceTable(document,clause) {
  if(!clause.table&&!document.sourceArtifacts&&!clause.sourceEvidence&&!clause.sourceLineage)return null;
  try{return readTableContent(document,clause);}catch(error){
    if(error.code==='TABLE_CONTENT_UNAVAILABLE')throw Object.assign(new Error('Таблица изменена без карты ячеек. Чистый договор недоступен: вернитесь к исходной таблице и внесите правки по ячейкам либо повторно импортируйте исправленный файл. Отчёт можно скачать отдельно.'),{code:error.code});
    throw error;
  }
}
const tableTexts=translation=>translation?Object.fromEntries(translation.tableTranslation.cells.map(c=>[c.cellId,c.text])):undefined;
function tableContent(snapshot,translation) {
  const view=renderTableContent(snapshot,tableTexts(translation));
  // No inferred vertical spans, page joins, rotation or filled unknown holes.
  const canGrid=!snapshot.holes.length&&snapshot.pagePieces.length<=1&&['rot_0','unknown'].includes(snapshot.orientation)&&!snapshot.cells.some(c=>c.verticalMerge)&&snapshot.numCols<=10;
  if(!canGrid){
    // Generated coordinates belong with the following cell value. Use the
    // renderer's exact spans, so source text that looks like a label is untouched.
    const labels=new Set(view.generatedSpans.filter(span=>span.kind==='cell_label').map(span=>span.start));
    let offset=0;
    return view.text.split('\n').map(line=>{const keepNext=labels.has(offset);offset+=line.length+1;return p(line,{spacing:{after:90},...(keepNext?{keepNext:true}:{})});});
  }
  const border={style:BorderStyle.SINGLE,size:4,color:'D9D9D9'};
  const cellsById=new Map(snapshot.cells.map(c=>[c.id,c]));
  let headerPrefix=true;
  const rows=view.rows.map(row=>{
    const starts=row.slots.filter(s=>s.kind==='cell');
    const header=headerPrefix&&row.slots.every(slot=>{
      const source=cellsById.get(slot.cellId);
      return source?.header.column===true&&source.rowStart===row.row&&source.rowEnd===row.row+1;
    });
    headerPrefix=header;
    return new TableRow({tableHeader:header||undefined,children:starts.map(slot=>new TableCell({
      columnSpan:slot.columnSpan>1?slot.columnSpan:undefined,rowSpan:slot.rowSpan>1?slot.rowSpan:undefined,width:{size:100*slot.columnSpan/snapshot.numCols,type:WidthType.PERCENTAGE},
      shading:slot.header.column===true?{fill:'E8EEF4'}:undefined,margins:{top:100,bottom:100,left:100,right:100},
      children:paragraphs(slot.text)
    }))});
  });
  return [new Table({width:{size:100,type:WidthType.PERCENTAGE},columnWidths:Array(snapshot.numCols).fill(Math.floor(10106/snapshot.numCols)),borders:{top:border,bottom:border,left:border,right:border,insideHorizontal:border,insideVertical:border},rows})];
}

function contractContent(text,kind) {
  if(kind!=='table') {
    // Preserve paired signature fields as columns, rather than relying on runs
    // of spaces whose width changes across languages and fonts.
    const lines=String(text).split('\n');
    const pairs=lines.map(line=>line.match(/^(_{3,}\/.*?\/)[ \u00a0\t]{4,}(_{3,}\/.*?\/)\s*$/u));
    if(pairs.length&&pairs.every(Boolean)){
      const border={style:BorderStyle.SINGLE,size:4,color:'D9D9D9'};
      return [new Table({width:{size:100,type:WidthType.PERCENTAGE},borders:{top:border,bottom:border,left:border,right:border,insideHorizontal:border,insideVertical:border},rows:pairs.map(pair=>new TableRow({cantSplit:true,children:[cell(pair[1],50),cell(pair[2],50)]}))})];
    }
    return paragraphs(text);
  }
  // Parse only a complete 1..N grid. Skipped/reordered columns (e.g. gridBefore),
  // unconsumed text or merged-cell markers retain their literal row/cell labels.
  const lines=String(text).split('\n'), opening=lines[0]?.match(/^\[Таблица (\d+)\]$/);
  if(!opening || lines.at(-1)!==`[/Таблица ${opening[1]}]`) return paragraphs(text);
  const rows=[];let row=null, current=null;
  for(const line of lines.slice(1,-1)) {
    if(/^\[Строка \d+\]$/.test(line)) {if(row)return paragraphs(text);row=[];current=null;}
    else if(/^\[Столбец \d+\]$/.test(line)) {if(!row||line!==`[Столбец ${row.length+1}]`)return paragraphs(text);current=[];row.push(current);}
    else if(line==='[/Строка]') {if(!row||!row.length)return paragraphs(text);rows.push(row.map(cell=>cell.join('\n')));row=null;current=null;}
    else {if(!current || /^\[(?:\/?Таблица|\/?Строка|Столбец)(?: |\])/.test(line))return paragraphs(text);current.push(line);}
  }
  if(row || !rows.length || rows.some(row=>row.length!==rows[0].length)) return paragraphs(text);
  const border={style:BorderStyle.SINGLE,size:4,color:'D9D9D9'};
  return [new Table({width:{size:100,type:WidthType.PERCENTAGE},borders:{top:border,bottom:border,left:border,right:border,insideHorizontal:border,insideVertical:border},rows:rows.map((row,i)=>new TableRow({tableHeader:i===0,children:row.map(value=>cell(value,100/row.length,i===0))}))})];
}

function contractMarkdown(job,sections){
  return ['# Рабочая редакция договора','','Черновик перевода для проверки и согласования сторонами. Преимущество языковой версии определяется самим договором, не порядком текстов.', ...contractReviewNotice(job), '', ...sections.flatMap(s=>['Оригинал',s.source,...s.translations.flatMap(t=>[t.language.toUpperCase(),t.text]),''])].join('\n\n');
}

export async function exportJob(job, format = 'docx', layout = 'review') {
  validateRequestTerminology(job?.request||{});
  if (!job?.id || !Array.isArray(job.results)) throw new Error('Не найден результат для выгрузки.');
  validateTranslationReview(job);
  validateTranslationCheckpoint(job);
  if(!['review','contract'].includes(layout)) throw new Error('Неизвестный вид выгрузки.');
  const sections=layout==='contract'?contractSections(job):null;
  const filename = `${layout==='contract'?'contract-text':'contract-report'}-${String(job.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60)}.${format}`;
  if (format === 'json') {
    const { request, ...safeJob } = job;
    const safeRequest = request ? { ...request, settings: { provider: request.settings?.provider, model: request.settings?.model, baseUrl: request.settings?.baseUrl } } : undefined;
    return { buffer: Buffer.from(JSON.stringify({ ...safeJob, request: safeRequest, processingProvenance: processingProvenance(job), exportWarnings: warningList(job), exportedAt: new Date().toISOString() }, null, 2)), contentType: 'application/json; charset=utf-8', filename };
  }
  if (format === 'md') return { buffer: Buffer.from(sections?contractMarkdown(job,sections):markdown(job)), contentType: 'text/markdown; charset=utf-8', filename };
  if (format !== 'docx') throw new Error('Поддерживаются DOCX, JSON и Markdown.');
  const children = [p('Договор · рабочий черновик', { heading: HeadingLevel.TITLE }), ...metadata(job).map(([name, value]) => p(`${name}: ${value}`)), p('Перед использованием', { heading: HeadingLevel.HEADING_1 }), ...warningList(job).map(warning => p(warning, { spacing: { after: 100 } }))];
  for (const result of job.results) {
    children.push(p(`Пункт ${result.number}`, { heading: HeadingLevel.HEADING_1 }));
    const translations = reviewedTranslations(job,result);
    const sourceDocument=job.documents?.find(d=>d.id===result.documentId),sourceClause=sourceDocument?.clauses.find(c=>c.id===result.clauseId);
    let table=null;
    if(sourceClause&&sourceClause.text===result.source){try{table=cleanSourceTable(sourceDocument,sourceClause);}catch{ /* Raw report remains available for a source that has lost its current table view. */ }}
    if(table&&translations.length&&translations.every(t=>t.tableTranslation)) {
      children.push(p('Оригинал',{heading:HeadingLevel.HEADING_2}),...tableContent(table));
      for(const translation of translations)children.push(p(translation.language.toUpperCase()+(translation.operatorEdited?' — операторская редакция':''),{heading:HeadingLevel.HEADING_2}),...tableContent(table,translation));
    } else if (translations.length) {
      const count = translations.length + 1;
      const width = 100 / count;
      children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [
        new TableRow({ tableHeader: true, children: [cell('Оригинал', width, true), ...translations.map(translation => cell(translation.language.toUpperCase()+(translation.operatorEdited?' — операторская редакция':''), width, true))] }),
        new TableRow({ children: [cell(result.source, width), ...translations.map(translation => cell(translation.text, width))] })
      ] }));
    } else {
      children.push(p('Оригинал', { heading: HeadingLevel.HEADING_2 }), ...paragraphs(result.source), p('Предложенный результат', { heading: HeadingLevel.HEADING_2 }), ...paragraphs(result.output));
    }
    for (const warning of result.warnings || []) children.push(p(`Требует внимания: ${warning}`, { run: { color: '9B4A09' } }));
    for (const citation of result.citations || []) children.push(...paragraphs(`Источник: ${citationText(citation)}`));
  }
  if(sections) {
    children.splice(0,children.length,p('Рабочая редакция договора',{heading:HeadingLevel.TITLE}),p('Черновик перевода для проверки и согласования сторонами. Порядок языков не устанавливает преимущество одной из версий.',{spacing:{after:240}}),...contractReviewNotice(job).map(text=>p(text)));
    for(const section of sections){
      children.push(p('Исходная редакция',{run:{bold:true},keepNext:true}),...(section.table?tableContent(section.table):contractContent(section.source,section.kind)));
      for(const translation of section.translations)children.push(p(translation.language==='en'?'English':translation.language==='zh'?'中文':translation.language.toUpperCase(),{run:{bold:true},keepNext:true}),...(section.table&&translation.tableTranslation?tableContent(section.table,translation):contractContent(translation.text,section.kind)));
      children.push(p('',{spacing:{after:120}}));
    }
  }
  const document = new Document({
    creator: 'Contract Workbench', title: 'Договор — рабочий черновик', description: job.translationReview?'Оригинал и операторская редакция перевода; не юридическая сертификация':'Оригинал и черновик модели для проверки человеком',
    styles: { default: { document: { run: { font: {ascii:'Times New Roman',hAnsi:'Times New Roman',eastAsia:'Songti SC',cs:'Times New Roman'}, size: 22, color:'000000' }, paragraph: { spacing: { after: 140 } } } }, paragraphStyles: [
      {id:'Title',name:'Title',basedOn:'Normal',next:'Normal',run:{color:'000000',size:28,bold:true},paragraph:{keepNext:true,spacing:{after:220}}},
      {id:'Heading1',name:'Heading 1',basedOn:'Normal',next:'Normal',run:{color:'000000',size:26,bold:true}},
      {id:'Heading2',name:'Heading 2',basedOn:'Normal',next:'Normal',run:{color:'000000',size:23,bold:true}}
    ] },
    sections: [{ properties: { page: { size:{width:11906,height:16838}, margin: { top: 1000, right: 900, bottom: 1000, left: 900 } } }, children, footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun('Рабочий черновик · '), new TextRun({ children: [PageNumber.CURRENT] })] })] }) } }]
  });
  return { buffer: await Packer.toBuffer(document), contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename };
}
