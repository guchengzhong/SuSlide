import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { readRunnerSettings, taskTools } from '../apps/api/src/codex.ts';
import { runAcp } from './acp-runner.mjs';

export function endpoint(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) {
    throw new Error('请使用本机 HTTP 或可信的 HTTPS 服务根地址');
  }
  return url.origin;
}

// Each process gets a temporary, unguessable URL. Only this process owns the
// per-turn MCP credential. The long-lived inbox key never enters any child.
export async function openTurnBridge(origin, token, signal) {
  const route = '/mcp/' + randomBytes(24).toString('hex');
  const ready = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    const reject = status => { res.writeHead(status); res.end(); };
    if (req.url !== route || req.headers.origin || req.headers.host !== server.address()?.address + ':' + server.address()?.port)
      return reject(403);
    if (req.method !== 'POST') return reject(405);
    let size = 0;
    const parts = [];
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) return reject(413);
        parts.push(chunk);
      }
      const body = Buffer.concat(parts);
      const msg = JSON.parse(body.toString());
      if (Array.isArray(msg) || !['initialize', 'notifications/initialized', 'notifications/cancelled', 'ping',
          'tools/list', 'tools/call'].includes(msg?.method)) return reject(403);
      if (msg.method === 'tools/call' && !taskTools.includes(msg.params?.name)) return reject(403);
      const reply = await fetch(origin + '/mcp', {
        method: 'POST', redirect: 'error', signal,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body,
      });
      const bytes = await reply.arrayBuffer();
      if (msg.method === 'tools/list' && reply.ok) {
        const out = JSON.parse(Buffer.from(bytes).toString());
        if (out.result?.tools) out.result.tools = out.result.tools.filter(t => taskTools.includes(t.name));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out), () => { if (out.result?.tools?.length) ready.resolve(); });
      } else {
        res.writeHead(reply.status, { 'Content-Type': reply.headers.get('content-type') ?? 'application/json' });
        res.end(Buffer.from(bytes));
      }
    } catch { if (!res.headersSent) reject(502); else res.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    mcpReady: ready.promise,
    url: 'http://127.0.0.1:' + server.address().port + route,
    close() { server.close(); server.closeAllConnections(); },
  };
}

function cliEnv() {
  const env = {};
  for (const key of ['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','TMPDIR','TEMP','SystemRoot','APPDATA','LOCALAPPDATA',
      'XDG_CONFIG_HOME','XDG_DATA_HOME','SSL_CERT_FILE','SSL_CERT_DIR','NODE_EXTRA_CA_CERTS','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.no_proxy = env.NO_PROXY = 'localhost,127.0.0.1,::1';
  return env;
}

export async function runCodex({ cwd, env, mcpUrl, prompt, images, signal, onProgress, settings }) {
  const args = ['exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check',
    '--sandbox', 'read-only', '-C', cwd, '--json'];
  const option = (name, value) => args.push('-c', name + '=' + JSON.stringify(value));
  for (const [key,value] of settings.options) option(key,value);
  option('approval_policy','never');
  option('web_search',process.env.SUSLIDE_LINK_SEARCH === 'off' ? 'disabled' : 'live');
  option('project_doc_max_bytes',0);
  for (const key of ['shell_tool','apps','plugins','hooks','memories','image_generation','in_app_browser'])
    option('features.' + key,false);
  option('features.skip_host_skill_discovery',true);
  option('mcp_servers.suslide_task.url',mcpUrl);
  option('mcp_servers.suslide_task.required',true);
  option('mcp_servers.suslide_task.tool_timeout_sec',120);
  for (const [i,image] of images.entries()) {
    const file = path.join(cwd, 'input-' + (i+1) + (image.mime === 'image/jpeg' ? '.jpg' : '.png'));
    await writeFile(file,Buffer.from(image.data,'base64'),{mode:0o600});
    args.push('--image',file);
  }
  args.push('-');
  signal.throwIfAborted();
  env.CODEX_HOME = settings.authDirectory;
  if (settings.proxy) env.HTTP_PROXY = env.HTTPS_PROXY = env.ALL_PROXY = settings.proxy;
  if (settings.providerEnvKey) env[settings.providerEnvKey] = process.env[settings.providerEnvKey];
  const child = spawn(settings.binary, args, {cwd,env,detached: process.platform !== 'win32',stdio:['pipe','pipe','pipe']});
  const result = new Promise((resolve,reject) => {
    let done=false, failed=false, summary='', buffer='', total=0, killer;
    function kill(sig) {
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid,sig); else child.kill(sig); } catch { /* already exited */ }
    }
    function abort() {
      kill('SIGTERM');
      killer ??= setTimeout(() => kill('SIGKILL'),1500);
    }
    const consume = line => {
      let data;
      try { data=JSON.parse(line); } catch { return; }
      if (data.type === 'turn.completed') done=true;
      if (data.type === 'turn.failed') failed=true;
      if (data.type === 'item.started' && data.item?.type === 'mcp_tool_call') onProgress('正在操作文稿');
      if (data.item?.type === 'web_search') onProgress('正在查询公开资料');
      if (data.type === 'item.completed' && data.item?.type === 'agent_message') summary=String(data.item.text ?? '').slice(0,4000);
    };
    signal.addEventListener('abort', abort, {once:true});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk => {
      total+=Buffer.byteLength(chunk);
      if (total>128*1024*1024) { failed=true;abort();return; }
      const lines=(buffer+chunk).split('\n');
      buffer=lines.pop();
      lines.forEach(consume);
    });
    child.stdin.on('error',()=>{});
    child.stderr.resume();
    child.once('error',()=>reject(new Error('Codex CLI 启动失败，请检查安装路径')));
    child.once('close',code => {
      clearTimeout(killer);
      signal.removeEventListener('abort',abort);
      if(buffer)consume(buffer);
      if(signal.aborted || failed || code!==0 || !done) reject(new Error('Codex 未完成本轮，请检查本机登录、网络和模型配置'));
      else resolve(summary || '本轮执行结束，请检查操作记录与提案。');
    });
    child.stdin.end(prompt);
  });
  return result;
}

export async function executeTurn(config, job, signal, onProgress) {
  const images=job.images ?? [];
  if (!Array.isArray(images) || images.length>4 || images.some(x=>!['image/png','image/jpeg'].includes(x?.mime) || !x.data))
    throw new Error('本轮图片无效');
  const bridge=await openTurnBridge(config.url,job.token,signal);
  const cwd=await mkdtemp(path.join(os.tmpdir(),'suslide-turn-'));
  const env=cliEnv();
  try {
    const opts={cli:config.cli,env,cwd,signal,mcpUrl:bridge.url,mcpReady:bridge.mcpReady,prompt:job.prompt,images,onProgress,toolNames:taskTools};
    const answer=config.cli==='codex'
      ? await runCodex({...opts,settings:readRunnerSettings()})
      : await runAcp({...opts,binary:config.cli});
    return String(answer).replaceAll(bridge.url,'[本轮连接]').replaceAll(job.token,'[已隐藏]').slice(0,4000);
  } finally {
    bridge.close();
    await rm(cwd,{recursive:true,force:true});
  }
}

// No retry of a claimed job. Lost heartbeats cancel its process and expire its
// lease. Retrying the same completion is safe; starting a second run is not.
export async function serve(config, signal, execute=executeTurn) {
  const instanceId=randomUUID();
  const send=async(action,info={})=>{
    const r=await fetch(config.url+'/api/agent-link',{
      method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+config.token,'Content-Type':'application/json'},
      body:JSON.stringify({action,instanceId,deckId:config.deckId,...info}),
      signal:AbortSignal.timeout(9000),
    });
    if(!r.ok)throw Object.assign(new Error('接单服务响应 '+r.status),{status:r.status});
    return r.json();
  };
  const pause=ms=>wait(ms,undefined,{signal}).catch(()=>{});
  let delay=1200,connected=false;
  try {
    while(!signal.aborted){
      let response;
      try {
        response=await send('poll');
        if(!connected)console.log('已上线，等待网页任务。保持本窗口运行，按 Ctrl+C 断开。');
        connected=true;delay=1200;
      } catch(err) {
        if([401,403,404,409,422].includes(err.status))throw new Error('连接已撤销、被占用或不受支持，请检查网页中的 Agent 连接。');
        if(connected || delay===1200)console.warn('暂时无法接单，正在重连…');
        connected=false;await pause(delay);delay=Math.min(delay*2,10000);continue;
      }
      const {job}=response;
      if(!job){await pause(1400);continue;}
      if(!job.taskId || !job.leaseId || !job.token || !job.prompt)throw new Error('任务缺少必要的授权信息');
      const ref={taskId:job.taskId,leaseId:job.leaseId};
      const control=new AbortController();
      const budget=Math.max(1,Math.min(120,Number(job.budgetMinutes)||5));
      const timeout=AbortSignal.timeout(budget*60000);
      const runSignal=AbortSignal.any([control.signal,signal,timeout]);
      let sending=false, progressText='本机 CLI 正在处理';
      const beat=async()=>{
        if(sending || runSignal.aborted)return;
        sending=true;
        try {
          const state=await send('heartbeat',{...ref,progressText});
          if(state.stop)control.abort();
        } catch {control.abort();}
        finally {sending=false;}
      };
      const timer=setInterval(beat,4000);
      let summary, message;
      console.log('收到任务 '+job.taskId+'，启动 '+config.cli+'。');
      try {
        summary=await execute(config,job,runSignal,text=>{progressText=String(text).slice(0,120);});
      } catch(err) {
        message=timeout.aborted?'本轮已超时。':
          err.code==='ACP_PERMISSION_REJECTED'?'本轮请求了终端或未经授权的工具，已拒绝执行。':'本机 CLI 未能完成，请检查连接、登录和图片输入。';
        if(!runSignal.aborted)console.error(String(err.message).replaceAll(config.token,'[已隐藏]').replaceAll(job.token,'[已隐藏]').slice(0,200));
      } finally {clearInterval(timer);}
      if(signal.aborted || control.signal.aborted)continue;
      const result=message?{...ref,message}:{...ref,summary};
      for(let i=0;i<3;i++){
        try {await send(message?'fail':'complete',result);break;}
        catch(err) {if(err.status && err.status<500)break;await pause(1200);}
      }
    }
  } finally {if(connected)await send('disconnect').catch(()=>{});}
}
