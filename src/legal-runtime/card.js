import { parseDocument } from 'yaml';
import { atomSchema, coverageSchema, ruleSchema } from './corpus.js';
export function parseCard(raw) {
  const match = raw.replace(/\r\n/g,'\n').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error('Card needs YAML frontmatter');
  const document = parseDocument(match[1],{uniqueKeys:true});
  if (document.errors.length) throw new Error('Invalid card YAML');
  const metadata = document.toJS({maxAliasCount:0});
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('Invalid card metadata');
  const {kind,...payload} = metadata;
  if (kind==='norm') {
    const sections = [...match[2].matchAll(/<!-- norm:start -->\n([\s\S]*?)\n<!-- norm:end -->/g)];
    if (sections.length!==1 || 'text' in payload) throw new Error('Norm must have one canonical text section');
    return {kind,payload:atomSchema.parse({...payload,text:sections[0][1]})};
  }
  if (kind==='coverage') return {kind,payload:coverageSchema.parse(payload)};
  if (kind==='rule') return {kind,payload:ruleSchema.parse(payload)};
  throw new Error('Unknown executable vault card kind');
}
