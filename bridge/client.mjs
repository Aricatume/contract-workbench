import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {BoundedStdioClientTransport as StdioClientTransport} from './bounded-stdio.mjs';
import {validateContext} from './corpus.mjs';

const serverFile=fileURLToPath(new URL('./mcp-server.mjs',import.meta.url));

// The HTTP request never selects a command, tool, source path, or environment.
export async function readMcpContext(request,{vaultPath,signal}={}) {
  signal?.throwIfAborted();
  if(!vaultPath)throw new Error('An explicit vault path is required.');
  const client=new Client({name:'contract-legal-bridge',version:'0.1.0'});
  const transport=new StdioClientTransport({command:process.execPath,args:[serverFile],stderr:'ignore',maxBufferSize:4_000_000,env:{LEGAL_VAULT_PATH:vaultPath}});
  const timeout=AbortSignal.timeout(10_000);
  const abort=signal?AbortSignal.any([signal,timeout]):timeout;
  let onAbort;
  const interrupted=new Promise((_,reject)=>{
    onAbort=()=>reject(new Error('Legal MCP request interrupted.'));
    if(abort.aborted)onAbort();else abort.addEventListener('abort',onAbort,{once:true});
  });
  try {
    const operation=(async()=>{
      await client.connect(transport);
      abort.throwIfAborted();
      const response=await client.callTool({name:'legal_context',arguments:request},undefined,{timeout:8000,signal:abort});
      abort.throwIfAborted();
      if(response.isError)throw new Error('Legal MCP refused the source.');
      const payload=response.structuredContent??JSON.parse(response.content.find(item=>item.type==='text')?.text||'null');
      return validateContext(payload,request);
    })();
    return await Promise.race([operation,interrupted]);
  } finally {
    abort.removeEventListener('abort',onAbort);
    // SDK owns only the subprocess created above; it cannot close another MCP.
    try {await client.close();} catch {}
    try {await transport.close();} catch {}
  }
}
