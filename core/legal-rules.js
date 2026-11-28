const ENUMS = {
  buyerResidency: ['RU', 'nonRU'], sellerResidency: ['RU', 'nonRU'],
  goodsDirection: ['import_to_ru', 'other'], paymentType: ['advance', 'deferred'],
  mixedContract: ['yes', 'no'], goodsImported: ['yes', 'no']
};
const LABELS = {
  buyerResidency: 'Уточните валютное резидентство покупателя.', sellerResidency: 'Уточните валютное резидентство продавца.',
  goodsDirection: 'Уточните, ввозятся ли товары в Россию.', paymentType: 'Укажите характер конкретного платежа: аванс или расчёт при предоставленной отсрочке. Процент аванса по договору этого не устанавливает.',
  mixedContract: 'Уточните, относится ли договор к смешанным договорам, исключённым из этой проверки.', goodsImported: 'Подтвердите фактический ввоз оплачиваемых товаров в Россию и подготовьте подтверждающие документы.',
  amount: 'Укажите полную сумму обязательств по контракту.', currency: 'Укажите валюту суммы обязательств.',
  rubEquivalent: 'Укажите проверенный вами рублёвый эквивалент на предусмотренную нормой дату. Курс автоматически не определяется; дата и расчёт требуют отдельной проверки.'
};
const STATUS_LABELS = { applicable: 'Условно применимо', not_applicable: 'Условия этого правила не выполнены', unknown: 'Недостаточно данных', conflict: 'Противоречие в данных' };
const BASE_WARNING = 'Результат получен правилами по заявлениям пользователя. Текст договора не использовался для автоматического подтверждения этих заявлений. Полное соответствие законодательству не оценено.';

function known(value) { return typeof value === 'string' && value.trim() && value.trim() !== 'unknown' ? value.trim() : null; }
function unique(items) { return [...new Set(items)]; }

/** Exact fixed-point decimal; no binary floating point or guessed FX conversion. */
export function parseDecimal(value) {
  const raw = known(value);
  if (!raw || raw.length > 70) return null;
  const normalized = raw.replace(/[\u00a0\u202f]/g, ' ');
  if (!/^(?:\d{1,3}(?: \d{3})+|\d+)(?:[.,]\d{1,6})?$/.test(normalized)) return null;
  const [integer, fraction = ''] = normalized.replace(/ /g, '').replace(',', '.').split('.');
  if (integer.length > 30) return null;
  return { units: BigInt(integer + fraction), scale: fraction.length };
}
function compareDecimal(left, right) {
  const scale = Math.max(left.scale, right.scale);
  const l = left.units * 10n ** BigInt(scale - left.scale);
  const r = right.units * 10n ** BigInt(scale - right.scale);
  return l < r ? -1 : l > r ? 1 : 0;
}

function validateExpression(expression, depth = 0, counter = { value: 0 }) {
  if (!expression || typeof expression !== 'object' || Array.isArray(expression) || depth > 12 || ++counter.value > 120) throw new Error('Некорректное или чрезмерно сложное выражение правила.');
  const { op } = expression;
  if (op === 'eq') {
    if (!Object.hasOwn(ENUMS, expression.fact) || !ENUMS[expression.fact].includes(expression.value)) throw new Error('Правило содержит неподдерживаемое поле или значение.');
  } else if (op === 'all') {
    if (!Array.isArray(expression.items) || !expression.items.length || expression.items.length > 20) throw new Error('Правило all должно содержать ограниченный список условий.');
    for (const item of expression.items) validateExpression(item, depth + 1, counter);
  } else if (op === 'rule') {
    if (typeof expression.id !== 'string' || !expression.id) throw new Error('Не указан идентификатор зависимости правила.');
  } else if (op === 'rub_gte') {
    if (expression.amountFact !== 'amount' || expression.currencyFact !== 'currency' || expression.equivalentFact !== 'rubEquivalent' || !parseDecimal(expression.value)) throw new Error('Некорректное условие сравнения рублёвой суммы.');
  } else throw new Error(`Неподдерживаемый оператор правила: ${String(op)}.`);
}

function validateRules(rules, atoms) {
  if (!Array.isArray(rules) || !rules.length || rules.length > 30) throw new Error('Нет проверенного набора детерминированных правил для этой задачи.');
  const byId = new Map();
  const atomIds = new Set(atoms.map(atom => atom.id));
  for (const rule of rules) {
    if (!rule || typeof rule.id !== 'string' || !rule.id || byId.has(rule.id) || typeof rule.title !== 'string' || !['compliance', 'codes'].includes(rule.task) || !Array.isArray(rule.atomIds) || !rule.atomIds.length || rule.atomIds.some(id => !atomIds.has(id)) || typeof rule.applicableText !== 'string' || typeof rule.notApplicableText !== 'string') throw new Error('Правило отсутствует в проверенной базе или не связано с доступными нормами.');
    if (!Array.isArray(rule.questions) || rule.questions.some(question => !question || typeof question.fact !== 'string' || typeof question.text !== 'string') || !Array.isArray(rule.checklist) || rule.checklist.some(item => typeof item !== 'string')) throw new Error('Некорректные вопросы или список документов правила.');
    validateExpression(rule.when);
    byId.set(rule.id, rule);
  }
  return byId;
}

function evaluation(value, { missing = [], details = [] } = {}) { return { value, missing, details }; }

export function evaluateLegalRules({ legalContext, dealFacts = {}, task = 'compliance', jurisdiction = 'RU' }) {
  if (!legalContext?.ready || jurisdiction !== 'RU' || !['compliance', 'codes'].includes(task)) throw new Error('Для выбранной задачи нет проверенной области применения правовых правил.');
  const atoms = legalContext.atoms || [];
  const atomById = new Map(atoms.map(atom => [atom.id, atom]));
  const allRules = validateRules(legalContext.rules, atoms);
  const selected = [...allRules.values()].filter(rule => rule.task === task);
  if (!selected.length) throw new Error('Нет проверенных правил для выбранной задачи.');
  const cache = new Map();
  const evaluating = new Set();
  const evaluateRule = id => {
    if (cache.has(id)) return cache.get(id);
    const rule = allRules.get(id);
    if (!rule || evaluating.has(id)) throw new Error('Правило содержит недоступную или циклическую зависимость.');
    evaluating.add(id);
    const value = evaluateExpression(rule.when);
    evaluating.delete(id);
    cache.set(id, value);
    return value;
  };
  const evaluateExpression = expression => {
    if (expression.op === 'eq') {
      const value = known(dealFacts[expression.fact]);
      if (!value || !ENUMS[expression.fact].includes(value)) return evaluation('unknown', { missing: [expression.fact] });
      return evaluation(value === expression.value ? 'true' : 'false');
    }
    if (expression.op === 'rule') return evaluateRule(expression.id);
    if (expression.op === 'all') {
      const items = expression.items.map(evaluateExpression);
      const value = items.some(item => item.value === 'conflict') ? 'conflict' : items.some(item => item.value === 'false') ? 'false' : items.some(item => item.value === 'unknown') ? 'unknown' : 'true';
      return evaluation(value, { missing: unique(items.flatMap(item => item.missing)), details: unique(items.flatMap(item => item.details)) });
    }
    const amount = parseDecimal(dealFacts.amount);
    const currency = known(dealFacts.currency)?.toUpperCase();
    const equivalent = parseDecimal(dealFacts.rubEquivalent);
    const threshold = parseDecimal(expression.value);
    if (currency === 'RUB' || currency === 'RUR') {
      if (!amount) return evaluation('unknown', { missing: ['amount'] });
      if (known(dealFacts.rubEquivalent) && !equivalent) return evaluation('unknown', { missing: ['rubEquivalent'] });
      if (equivalent && compareDecimal(amount, equivalent) !== 0) return evaluation('conflict', { details: ['Сумма в рублях и указанный рублёвый эквивалент различаются. Противоречие не разрешено автоматически.'] });
      return evaluation(compareDecimal(amount, threshold) >= 0 ? 'true' : 'false', { details: [`Сравнена заявленная сумма ${dealFacts.amount} ${currency} с порогом ${expression.value} RUB без округления.`] });
    }
    if (!currency) return evaluation('unknown', { missing: ['currency', ...(equivalent ? [] : ['rubEquivalent'])] });
    if (!/^[A-Z]{3}$/.test(currency) || !amount) return evaluation('unknown', { missing: [!amount ? 'amount' : 'currency'] });
    if (!equivalent) return evaluation('unknown', { missing: ['rubEquivalent'], details: ['Пересчёт иностранной валюты не выполнен: курс и соответствующая норма о дате расчёта не подменяются текущим курсом.'] });
    return evaluation(compareDecimal(equivalent, threshold) >= 0 ? 'true' : 'false', { details: [`Сравнен заявленный пользователем эквивалент ${dealFacts.rubEquivalent} RUB с порогом ${expression.value} RUB. Сам пересчёт, курс и его дата автоматически не подтверждены.`] });
  };
  const results = selected.map(rule => {
    const evaluated = evaluateRule(rule.id);
    const status = { true: 'applicable', false: 'not_applicable', unknown: 'unknown', conflict: 'conflict' }[evaluated.value];
    const sourceIds = [...rule.atomIds];
    const questionDefinitions = new Map(rule.questions.map(question => [question.fact, question.text]));
    const questionFor = fact => ({ fact, text: questionDefinitions.get(fact) || LABELS[fact] || `Уточните сведения: ${fact}.` });
    const questions = status === 'not_applicable' ? [] : unique([...evaluated.missing, ...rule.questions.filter(question => !known(dealFacts[question.fact])).map(question => question.fact)])
      .filter(fact => !(fact === 'rubEquivalent' && !known(dealFacts.rubEquivalent) && ['RUB', 'RUR'].includes(known(dealFacts.currency)?.toUpperCase()) && parseDecimal(dealFacts.amount)))
      .map(questionFor);
    return {
      ruleId: rule.id, title: rule.title, status,
      explanation: status === 'applicable' ? rule.applicableText : status === 'not_applicable' ? rule.notApplicableText : status === 'conflict' ? 'Заявленные сведения противоречат друг другу; применимость правила не установлена.' : 'Для проверки условий правила не хватает сведений. Отсутствующие факты не предполагаются.',
      sourceIds, citations: sourceIds.map(id => { const atom = atomById.get(id); return { id, title: atom.title, provision: atom.provision, url: atom.source?.url, quote: atom.text, source: atom.source, revision: atom.revision }; }),
      questions, checklist: status === 'not_applicable' ? [] : [...rule.checklist], details: evaluated.details
    };
  });
  const coverage = Array.isArray(legalContext.coverage) ? legalContext.coverage : [legalContext.coverage].filter(Boolean);
  return {
    protocol: 'legal-rules-v1', task, jurisdiction, asOf: legalContext.asOf, conditional: true, overallCompliance: 'not_assessed',
    results, questions: [...new Map(results.flatMap(result => result.questions).map(question => [question.fact, question])).values()],
    scope: unique(coverage.map(item => item.scope).filter(Boolean)), exclusions: unique(coverage.flatMap(item => item.exclusions || [])),
    warnings: [BASE_WARNING, ...(legalContext.warnings || []), 'Применимость ограничена описанной областью правил и актуальностью проверенного снимка норм. Исключённые случаи и сроки отдельной проверки не охвачены.']
  };
}

export function renderLegalReport(report) {
  const lines = ['Условный результат проверки правил по данным пользователя', '', BASE_WARNING, '', 'Область проверки:', ...report.scope, '', 'Не проверяется:', ...report.exclusions, ''];
  for (const [index, result] of report.results.entries()) {
    lines.push(`${index + 1}. ${result.title}`, `Статус: ${STATUS_LABELS[result.status]}.`, result.explanation, ...result.details);
    if (result.questions.length) lines.push('Нужно уточнить:', ...result.questions.map(question => `• ${question.text}`));
    if (result.checklist.length) lines.push(result.status === 'applicable' ? 'Подготовить и согласовать с банком:' : 'Если применимость подтвердится, подготовить и согласовать с банком:', ...result.checklist.map(item => `• ${item}`));
    lines.push('Основания: ' + result.citations.map(citation => citation.provision || citation.id).join('; '), '');
  }
  return lines.join('\n');
}
