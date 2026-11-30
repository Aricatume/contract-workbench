#!/usr/bin/env node
import {isAbsolute} from 'node:path';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {readTerminologyCorpus} from './terminology-reader.mjs';

// Captured once at startup. A tool request cannot change the root or command.
const terminologyPath=process.env.TERMINOLOGY_VAULT_PATH;
if(typeof terminologyPath!=='string'||!isAbsolute(terminologyPath)||terminologyPath.includes('\0')){
  process.stderr.write('TERMINOLOGY_VAULT_PATH must be an explicit absolute dictionary path.\n');
  process.exitCode=1;
}else{
  const server=new McpServer({name:'contract-editable-terminology',version:'0.1.0'});
  server.registerTool('terminology_snapshot',{
    description:'Read the currently saved Markdown term/reference cards from the startup-configured dictionary. Includes drafts and raw provenance. No selection, writes, legal authority or semantic approval.',
    inputSchema:z.object({}).strict(),
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}
  },async()=>{
    try{
      const corpus=await readTerminologyCorpus(terminologyPath);
      // Reserve space for JSON-RPC framing/initialization under the client's
      // 32,000,000-byte total cap. Never duplicate raw cards in text content.
      if(Buffer.byteLength(JSON.stringify(corpus))>31_980_000)throw new Error('payload limit');
      return {content:[{type:'text',text:JSON.stringify({cards:corpus.cards.length,corpusSha256:corpus.corpusSha256,automaticApplication:false})}],structuredContent:corpus};
    }catch{
      return {isError:true,content:[{type:'text',text:'Terminology Markdown could not be read, exceeds limits or failed validation. No partial snapshot was returned.'}]};
    }
  });
  await server.connect(new StdioServerTransport());
}
