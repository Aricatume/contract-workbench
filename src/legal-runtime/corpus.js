import { z } from 'zod';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}, 'Invalid calendar date');
const text = z.string().trim().min(1);
const reviewSchema = z.object({
  status: z.enum(['unreviewed', 'reviewed', 'withdrawn']),
  reviewedBy: text,
  reviewedAt: date,
  reviewDue: date,
}).strict();
export const atomSchema = z.object({
  id: text.max(160), title: text.max(500), jurisdiction: text.max(30),
  tasks: z.array(z.enum(['compliance', 'codes'])).min(1),
  provision: text.max(500), text: text.max(18000), revision: text.max(500),
  effectiveFrom: date, effectiveTo: date.nullable(),
  source: z.object({
    url: z.string().url().refine(value => new URL(value).protocol === 'https:'),
    title: text.max(500), publisher: text.max(200), retrievedAt: date,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
  review: reviewSchema,
  applicability: text.max(3000),
  requiredFacts: z.array(text.max(300)).min(1).max(50),
}).strict();
export const coverageSchema = z.object({
  jurisdiction: text.max(30), task: z.enum(['compliance', 'codes']),
  scope: text.max(3000), exclusions: z.array(text.max(500)).min(1),
  atomIds: z.array(text.max(160)).min(1).max(500), review: reviewSchema,
}).strict();
const expressionSchema = z.lazy(() => z.union([
  z.object({op:z.literal('eq'),fact:text.max(100),value:text.max(100)}).strict(),
  z.object({op:z.literal('all'),items:z.array(expressionSchema).min(1).max(20)}).strict(),
  z.object({op:z.literal('rule'),id:text.max(160)}).strict(),
  z.object({op:z.literal('rub_gte'),amountFact:z.literal('amount'),currencyFact:z.literal('currency'),equivalentFact:z.literal('rubEquivalent'),value:z.string().regex(/^\d+(?:\.\d{1,2})?$/)}).strict(),
]));
export const ruleSchema = z.object({
  id:text.max(160), task:z.enum(['compliance','codes']), title:text.max(500),
  atomIds:z.array(text.max(160)).min(1).max(20), when:expressionSchema,
  applicableText:text.max(3000),notApplicableText:text.max(3000),
  questions:z.array(z.object({fact:text.max(100),text:text.max(500)}).strict()).max(30),
  checklist:z.array(text.max(1000)).max(30),review:reviewSchema,
}).strict();
export const corpusSchema = z.object({
  protocol: z.literal('contract-legal/1'), corpusVersion: text.max(200),
  atoms: z.array(atomSchema).max(500), coverage: z.array(coverageSchema).max(100), rules:z.array(ruleSchema).max(100).default([]),
}).strict().superRefine((corpus, ctx) => {
  const ids = corpus.atoms.map(atom => atom.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({code:'custom', message:'Duplicate atom IDs'});
  const rules=new Map(corpus.rules.map(rule=>[rule.id,rule]));
  if(rules.size!==corpus.rules.length) ctx.addIssue({code:'custom',message:'Duplicate rule IDs'});
  function visit(expr,chain,depth=0) {
    if(depth>30) throw new Error('Rule expression too deep');
    if(expr.op==='all') expr.items.forEach(item=>visit(item,chain,depth+1));
    if(expr.op==='rule') {
      if(!rules.has(expr.id) || chain.includes(expr.id)) throw new Error('Missing or cyclic rule reference');
      visit(rules.get(expr.id).when,[...chain,expr.id],depth+1);
    }
  }
  try { corpus.rules.forEach(rule=>visit(rule.when,[rule.id])); }
  catch(error) {ctx.addIssue({code:'custom',message:error.message});}

});

export function today() {
  return new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Ho_Chi_Minh', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
}
function isReviewed(review, asOf) {
  return review.status === 'reviewed' && review.reviewedAt <= asOf && review.reviewDue >= asOf && review.reviewDue >= review.reviewedAt;
}
export function atomIsCurrent(atom, asOf) {
  date.parse(asOf);
  return isReviewed(atom.review, asOf) && atom.source.retrievedAt <= asOf &&
    atom.source.retrievedAt <= atom.review.reviewedAt && atom.effectiveFrom <= asOf &&
    (atom.effectiveTo === null || asOf < atom.effectiveTo);
}
export function evaluateCorpus(rawCorpus, {jurisdiction = 'RU', task = 'compliance', asOf = today()} = {}) {
  date.parse(asOf);
  const corpus = corpusSchema.parse(rawCorpus);
  const coverage = corpus.coverage.filter(item => item.jurisdiction === jurisdiction && item.task === task && isReviewed(item.review, asOf));
  const selectedIds = new Set(coverage.flatMap(item => item.atomIds));
  const atoms = corpus.atoms.filter(atom => selectedIds.has(atom.id));
  const rules=corpus.rules.filter(rule=>rule.task===task);
  const warnings = [];
  if(rules.some(rule=>!isReviewed(rule.review,asOf) || rule.atomIds.some(id=>!selectedIds.has(id)))) warnings.push('Правило не проверено или ссылается на норму вне покрытия.');
  if (!coverage.length) warnings.push(`Нет проверенного покрытия для ${jurisdiction}, задача «${task}», на ${asOf}.`);
  if (atoms.length !== selectedIds.size) warnings.push('Покрытие ссылается на отсутствующие нормы.');
  if (atoms.some(atom => !atomIsCurrent(atom, asOf))) warnings.push('Есть нормы без действующей проверки актуальности или вне периода действия.');
  if (atoms.some(atom => !atom.tasks.includes(task))) warnings.push('Есть нормы, не предназначенные для выбранной задачи.');
  // EAEU atoms may support a specifically reviewed RU coverage (e.g. goods codes).
  const allowedJurisdictions = jurisdiction === 'RU' ? ['RU', 'EAEU'] : [jurisdiction];
  if (atoms.some(atom => !allowedJurisdictions.includes(atom.jurisdiction))) warnings.push('Покрытие включает нормы другой юрисдикции.');
  if (!atoms.length) warnings.push('Корпус норм пуст. Ссылки на сайты не заменяют проверенную базу.');
  const ready = warnings.length === 0;
  return {
    protocol: corpus.protocol, corpusVersion: corpus.corpusVersion, jurisdiction, task, asOf,
    ready, atomCount: ready ? atoms.length : 0, atoms: ready ? atoms : [], coverage: ready ? coverage : [], rules:ready ? rules : [],
    warnings: ready ? [
      'Доступны проверенные нормы только в указанной области покрытия; это не заключение о соответствии договора.',
      ...(atoms.some(atom => atom.review.reviewedBy.startsWith('Codex:')) ? ['Тексты сверены ассистентом с официальными источниками на 28.11.2026; юридическая экспертиза человеком не проводилась.'] : []),
    ] : warnings,
  };
}

// Validate untrusted MCP payload independently. The provider's `ready` flag alone is insufficient.
export function validateContext(payload, requested) {
  if (!payload || payload.protocol !== 'contract-legal/1' || payload.jurisdiction !== requested.jurisdiction ||
      payload.task !== requested.task || payload.asOf !== requested.asOf) throw new Error('Legal MCP context mismatch');
  const context = evaluateCorpus({protocol: payload.protocol, corpusVersion: payload.corpusVersion, atoms: payload.atoms, coverage: payload.coverage, rules:payload.rules || []}, requested);
  if (!payload.ready) return {...context, ready:false, atomCount:0, atoms:[], coverage:[], rules:[], warnings: [...new Set([...context.warnings, ...(Array.isArray(payload.warnings) ? payload.warnings.filter(v => typeof v === 'string').slice(0,10) : [])])]};
  return context;
}
