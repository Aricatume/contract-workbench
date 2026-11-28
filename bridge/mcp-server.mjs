#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readCorpus, evaluateCorpus, atomIsCurrent, today } from './corpus.mjs';
import { evaluateLegalRules } from '../core/legal-rules.js';

const server = new McpServer({name:'contract-legal-atoms', version:'0.1.0'});
const querySchema = {
  jurisdiction: z.string().min(1).max(30).default('RU'),
  task: z.enum(['compliance', 'codes']).default('compliance'),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(today),
};
const annotations = {readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false};
const respond = data => ({content:[{type:'text', text:JSON.stringify(data)}], structuredContent:data});
const guarded = handler => async args => {
  try { return respond(await handler(args)); }
  catch { return {isError:true, content:[{type:'text',text:'Правовой корпус не прочитан или не прошёл проверку структуры. Проверьте vault, отпечатки review и LEGAL_VAULT_PATH (либо явный LEGAL_CORPUS_PATH).'}]}; }
};
server.registerTool('legal_context', {
  description:'Return reviewed atomic legal sources and scoped coverage for a task and date. ready means source availability, never contract compliance.',
  inputSchema:querySchema, annotations,
}, guarded(async args => evaluateCorpus(await readCorpus(), args)));
server.registerTool('legal_status', {
  description:'Check reviewed corpus availability. Does not inspect a contract.', inputSchema:querySchema, annotations,
}, guarded(async args => {
  const {atoms, coverage, ...status} = evaluateCorpus(await readCorpus(), args);
  return {...status, scopes:coverage.map(item => ({scope:item.scope, exclusions:item.exclusions}))};
}));
server.registerTool('legal_search', {
  description:'Literal case-insensitive search inside eligible reviewed atoms. Does not guess rules or retrieve the internet.',
  inputSchema:{...querySchema, query:z.string().max(500).default(''), limit:z.number().int().min(1).max(50).default(20)}, annotations,
}, guarded(async args => {
  const context = evaluateCorpus(await readCorpus(), args);
  const query = args.query.trim().toLocaleLowerCase('ru');
  const matches = context.atoms.filter(atom => `${atom.title}\n${atom.provision}\n${atom.text}`.toLocaleLowerCase('ru').includes(query));
  return {...context, atoms:matches.slice(0,args.limit), matchedCount:matches.length, truncated:matches.length > args.limit};
}));
server.registerTool('legal_get', {
  description:'Read one reviewed atom by stable ID and date. Unreviewed, expired and missing atoms are never returned as current.',
  inputSchema:{id:z.string().min(1).max(160), asOf:querySchema.asOf}, annotations,
}, guarded(async ({id,asOf}) => {
  const corpus = await readCorpus();
  const atom = corpus.atoms.find(item => item.id === id);
  return atom && atomIsCurrent(atom,asOf) ? {found:true,atom} : {found:false,reason:'Норма отсутствует, не проверена или не действует на указанную дату.'};
}));
server.registerTool('legal_evaluate', {
  description:'Deterministically evaluate reviewed declarative rules against user-declared facts. No LLM, no contract extraction, no overall compliance conclusion.',
  inputSchema:{...querySchema,dealFacts:z.record(z.string().max(6000)).default({})}, annotations,
}, guarded(async args => evaluateLegalRules({legalContext:evaluateCorpus(await readCorpus(),args),dealFacts:args.dealFacts,task:args.task,jurisdiction:args.jurisdiction})));
await server.connect(new StdioServerTransport());
