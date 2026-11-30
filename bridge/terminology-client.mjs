import {fileURLToPath} from 'node:url';
import {isAbsolute} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {validateTerminologyCorpus} from '../core/terminology-corpus.js';
import {spawn} from 'node:child_process';
import {getDefaultEnvironment} from '@modelcontextprotocol/sdk/client/stdio.js';
import {serializeMessage,deserializeMessage} from '@modelcontextprotocol/sdk/shared/stdio.js';

export const TERMINOLOGY_MCP_LIMITS=Object.freeze({totalBytes:32_000_000,frameBytes:31_990_000,payloadBytes:31_980_000,timeoutMs:10_000});
const TOTAL_LIMIT=TERMINOLOGY_MCP_LIMITS.totalBytes,FRAME_LIMIT=TERMINOLOGY_MCP_LIMITS.frameBytes;
const serverFile=fileURLToPath(new URL('./terminology-mcp.mjs',import.meta.url));
const fault=(code,message)=>Object.assign(new Error(message),{code});
function waitForExit(promise,milliseconds){
  let timer;
  return Promise.race([promise.then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),milliseconds);})]).finally(()=>clearTimeout(timer));
}

// Fixed terminology server only. The caller supplies its startup dictionary root;
// HTTP requests cannot choose commands, tool names, paths or environment keys.
// No shell, inherited credentials, stderr capture, SDK-private field overrides,
// or client-selectable command/path. Bounds protect this parent's stdout reader,
// not all allocations or filesystem reads inside the owned child process.
class TerminologyStdioTransport {
  #params;#child;#started=false;#closing;#closed=false;#notified=false;
  #exit;#resolveExit;#exited=false;#fatalError;
  #parts=[];#frameBytes=0;#stdoutBytes=0;#peakFrameBytes=0;#messages=0;
  constructor(terminologyPath){
    this.#params={command:process.execPath,args:[serverFile],env:{...getDefaultEnvironment(),TERMINOLOGY_VAULT_PATH:terminologyPath},maxBufferSize:TOTAL_LIMIT};
  }
  get pid(){return this.#child?.pid??null;}
  get diagnostics(){return {stdoutBytes:this.#stdoutBytes,pendingFrameBytes:this.#frameBytes,peakFrameBytes:this.#peakFrameBytes,messages:this.#messages,maxTotalBytes:this.#params.maxBufferSize,maxFrameBytes:FRAME_LIMIT,closed:this.#closed,exitObserved:this.#exited,...(this.#fatalError?{fatalCode:this.#fatalError.code}:{} )};}
  #notifyClose(){if(!this.#notified){this.#notified=true;this.onclose?.();}}
  #fatal(error){
    if(this.#fatalError||this.#closed||this.#closing)return;
    this.#fatalError=error;this.#child?.stdout?.pause();
    try{this.onerror?.(error);}catch{/* Consumer reporting must not prevent cleanup. */}
    void this.close().catch(closeError=>{try{this.onerror?.(closeError);}catch{}});
  }
  #accept(chunk){
    if(this.#closed||this.#closing||this.#fatalError)return;
    // Enforce before concat, decoding or JSON parsing, including no-newline data.
    this.#stdoutBytes+=chunk.length;
    if(this.#stdoutBytes>this.#params.maxBufferSize){this.#fatal(fault('MCP_STDOUT_LIMIT','MCP stdout exceeds the total byte limit.'));return;}
    let offset=0;
    while(offset<chunk.length){
      const newline=chunk.indexOf(10,offset),end=newline<0?chunk.length:newline,segment=chunk.subarray(offset,end);
      if(this.#frameBytes+segment.length>FRAME_LIMIT){this.#fatal(fault('MCP_FRAME_LIMIT','MCP frame exceeds the byte limit.'));return;}
      if(segment.length){this.#parts.push(segment);this.#frameBytes+=segment.length;this.#peakFrameBytes=Math.max(this.#peakFrameBytes,this.#frameBytes);}
      if(newline<0)return;
      const bytes=Buffer.concat(this.#parts,this.#frameBytes);this.#parts=[];this.#frameBytes=0;
      let message;
      try{const line=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/\r$/,'');message=deserializeMessage(line);}
      catch{this.#fatal(fault('MCP_FRAME_INVALID','MCP emitted malformed JSON-RPC or invalid UTF-8.'));return;}
      this.#messages++;
      try{this.onmessage?.(message);}catch{this.#fatal(fault('MCP_MESSAGE_HANDLER','MCP message handler failed.'));return;}
      if(this.#closed||this.#closing||this.#fatalError)return;
      offset=newline+1;
    }
  }
  async start(){
    if(this.#started||this.#closed)throw new Error('Bridge transport already started or closed.');
    this.#started=true;
    this.#exit=new Promise(resolve=>{this.#resolveExit=resolve;});
    let child;
    try{child=spawn(this.#params.command,this.#params.args,{env:this.#params.env,stdio:['pipe','pipe','ignore'],shell:false,windowsHide:true});}
    catch{this.#exited=true;this.#resolveExit();this.#closed=true;this.#notifyClose();throw fault('MCP_SPAWN','Could not start the owned local MCP process.');}
    this.#child=child;
    child.on('close',()=>{
      this.#exited=true;this.#closed=true;this.#child=undefined;this.#parts=[];this.#frameBytes=0;this.#resolveExit();this.#notifyClose();
    });
    child.stdout.on('data',chunk=>this.#accept(chunk));
    child.stdout.on('end',()=>{if(this.#frameBytes&&!this.#closing)this.#fatal(fault('MCP_FRAME_EOF','MCP ended with an incomplete JSON-RPC frame.'));});
    child.stdout.on('error',()=>this.#fatal(fault('MCP_STDOUT_ERROR','Owned MCP stdout failed.')));
    child.stdin.on('error',()=>this.#fatal(fault('MCP_STDIN_ERROR','Owned MCP stdin failed.')));
    child.on('error',()=>this.#fatal(fault('MCP_PROCESS_ERROR','Owned MCP process failed.')));
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',()=>reject(fault('MCP_SPAWN','Could not start the owned local MCP process.')));});
  }
  async send(message){
    if(!this.#child||this.#closed||this.#closing||this.#fatalError)throw fault('MCP_CLOSED','MCP transport is not connected.');
    const payload=serializeMessage(message);
    if(Buffer.byteLength(payload)>FRAME_LIMIT+1)throw fault('MCP_SEND_LIMIT','Outgoing MCP frame exceeds the byte limit.');
    const stdin=this.#child.stdin;
    // write's callback settles when buffered bytes are flushed or fail; unlike
    // resolving immediately, it respects pipe backpressure and close failures.
    await new Promise((resolve,reject)=>{
      let settled=false;
      const finish=error=>{if(settled)return;settled=true;stdin.off('close',onClose);error?reject(fault('MCP_SEND_FAILED','MCP pipe closed before the message was sent.')):resolve();};
      const onClose=()=>finish(new Error('closed'));stdin.once('close',onClose);
      try{stdin.write(payload,'utf8',finish);}catch(error){finish(error);}
    });
  }
  close(){
    if(this.#closing)return this.#closing;
    if(this.#closed){this.#notifyClose();return Promise.resolve();}
    this.#closing=(async()=>{
      const child=this.#child;this.#parts=[];this.#frameBytes=0;
      if(!child){this.#closed=true;this.#notifyClose();return;}
      child.stdout.pause();child.stdin.destroy();
      if(!this.#exited){try{child.kill('SIGTERM');}catch{/* Exit may have raced. */}}
      if(!await waitForExit(this.#exit,500)){
        try{child.kill('SIGKILL');}catch{/* Exit may have raced. */}
        if(!await waitForExit(this.#exit,1000))throw fault('MCP_CLOSE_TIMEOUT','Owned MCP process did not confirm exit after SIGKILL.');
      }
    })();
    return this.#closing;
  }
}


/** Startup configuration only; no request-selected command, tool or fallback. */
export async function readMcpTerminology({terminologyPath,signal}={}){
  signal?.throwIfAborted();
  if(typeof terminologyPath!=='string'||!isAbsolute(terminologyPath)||terminologyPath.includes('\0'))throw fault('TERMINOLOGY_MCP_PATH','An explicit absolute dictionary path is required.');
  const client=new Client({name:'contract-terminology-bridge',version:'0.1.0'});
  const transport=new TerminologyStdioTransport(terminologyPath);
  const timeout=AbortSignal.timeout(TERMINOLOGY_MCP_LIMITS.timeoutMs),lifecycle=new AbortController();
  const abort=AbortSignal.any([timeout,lifecycle.signal,...(signal?[signal]:[])]);
  let onAbort;
  const interrupted=new Promise((_,reject)=>{
    onAbort=()=>reject(fault('TERMINOLOGY_MCP_ABORTED','Terminology MCP request interrupted.'));
    if(abort.aborted)onAbort();else abort.addEventListener('abort',onAbort,{once:true});
  });
  try{
    const operation=(async()=>{
      await client.connect(transport,{timeout:8000,signal:abort});abort.throwIfAborted();
      const response=await client.callTool({name:'terminology_snapshot',arguments:{}},undefined,{timeout:8000,signal:abort});
      abort.throwIfAborted();
      if(response.isError)throw fault('TERMINOLOGY_MCP_SOURCE','Terminology Markdown could not be read or validated.');
      const payload=response.structuredContent;
      if(!payload||Buffer.byteLength(JSON.stringify(payload))>TERMINOLOGY_MCP_LIMITS.payloadBytes)throw fault('TERMINOLOGY_MCP_PAYLOAD','Missing or oversized terminology snapshot.');
      const corpus=validateTerminologyCorpus(payload);
      abort.throwIfAborted();return corpus;
    })();
    return await Promise.race([operation,interrupted]);
  }finally{
    abort.removeEventListener('abort',onAbort);
    // Also clears SDK request timers if initialize failed/closed mid-request.
    lifecycle.abort();
    // Always await the owned child exit, including abort and invalid responses.
    try{await client.close();}catch{/* Transport close below confirms exit. */}
    await transport.close();
  }
}
