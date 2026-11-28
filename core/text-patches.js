/** Apply only validated, disjoint exact quotes from this original clause. */
export function applyEditProposal(source, proposal) {
  if (!proposal || typeof proposal !== 'object' || !Array.isArray(proposal.changes) || !Array.isArray(proposal.missingFacts) || proposal.changes.length > 30 || proposal.missingFacts.length > 30 || proposal.missingFacts.some(item => typeof item !== 'string' || item.length > 2000)) {
    throw new Error('Модель вернула некорректную структуру правок. Изменения не применены.');
  }
  const changes = proposal.changes.map(change => {
    if (!change || typeof change.before !== 'string' || !change.before.trim() || typeof change.after !== 'string' || typeof change.reason !== 'string' || !change.reason.trim() || change.after.length > 12000 || change.reason.length > 2000) throw new Error('Правка должна содержать точную непустую цитату, замену и объяснение. Изменения не применены.');
    const start = source.indexOf(change.before);
    if (start < 0) throw new Error('Цитата для правки отсутствует в текущем пункте. Изменения из другого пункта не применены.');
    if (source.indexOf(change.before, start + 1) >= 0) throw new Error('Цитата для правки встречается в текущем пункте несколько раз. Нужна однозначная цитата.');
    if (change.before === change.after) throw new Error('Модель заявила правку без изменения текста. Результат не принят.');
    return { before: change.before, after: change.after, reason: change.reason, start, end: start + change.before.length };
  }).sort((left, right) => left.start - right.start);
  for (let index = 1; index < changes.length; index += 1) {
    if (changes[index].start < changes[index - 1].end) throw new Error('Предложенные правки пересекаются. Неоднозначные изменения не применены.');
  }
  let text = '';
  let cursor = 0;
  for (const change of changes) {
    text += source.slice(cursor, change.start) + change.after;
    cursor = change.end;
  }
  text += source.slice(cursor);
  if (text.length > 20000) throw new Error('Предложенная редакция пункта слишком велика. Изменения не применены.');
  return { text, changes, missingFacts: [...proposal.missingFacts] };
}

