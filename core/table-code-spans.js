// Generation-only literal preservation, not a complete identifier detector.
// A separated single uppercase Unicode letter + digits is a candidate. This
// deliberately does not classify ordinary suffixes (1-й, 7-дневный, 20日),
// arbitrary Unicode words (including 100-ЛЕТНИЙ), multi-letter Unicode
// abbreviations, or semantic cell roles. No dictionaries live here. ASCII
// chunks retain the existing policy; these spans do not broaden that policy.
const candidatePattern = () => /(?<![\p{L}\p{M}\p{N}_\p{Cf}\-\u2010\u2011])[\p{L}\p{M}\p{N}]+(?:[-_\u2010\u2011][\p{L}\p{M}\p{N}]+)+(?![\p{L}\p{M}\p{N}_\p{Cf}\-\u2010\u2011])/gu;
const partPattern = /^(?:[A-Z0-9]+|\p{Nd}+|[\p{Lu}\p{Lt}]\p{M}*)$/u;
const adjoining = /[\p{L}\p{M}\p{N}_\p{Cf}\-\u2010\u2011]/u;

export function tableUnicodeCodeSpans(text) {
  return [...text.matchAll(candidatePattern())].filter(match => {
    const value = match[0];
    return /\p{Nd}/u.test(value) && /[\p{Lu}\p{Lt}]/u.test(value)
      && [...value].some(char => char.codePointAt(0) > 127 && /[\p{Lu}\p{Lt}]/u.test(char))
      && value.split(/[-_\u2010\u2011]/u).every(part => partPattern.test(part));
  }).map(match => ({start:match.index,end:match.index+match[0].length,value:match[0]}));
}

// Check the whole known literal, not a substring. An appended letter, combining
// mark, separator or invisible format character must not silently change it.
export function tableCodeLiteralCount(text, value) {
  if (typeof value !== 'string' || !value) throw new TypeError('A nonempty code literal is required.');
  let count = 0, from = 0;
  for (;;) {
    const at = text.indexOf(value, from);
    if (at < 0) return count;
    const end = at + value.length;
    const before = [...text.slice(Math.max(0, at - 2), at)].at(-1) || '';
    const after = [...text.slice(end, end + 2)][0] || '';
    if (!adjoining.test(before) && !adjoining.test(after)) count++;
    from = end;
  }
}
