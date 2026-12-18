#!/usr/bin/env node
import { randomBytes, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { endpoint, serve } from './agent-link.mjs';
import { runDirectJoin } from './direct-session.mjs';

function parseCliArgs(argv = process.argv.slice(2)) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      deck: { type: 'string' }, name: { type: 'string' }, profile: { type: 'string' }, url: { type: 'string' },
      cli: { type: 'string' }, wait: { type: 'string' }, join: { type: 'string' }, resume: { type: 'boolean' },
      'bind-only': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
}

function detectCli() {
  if (process.env.SUSLIDE_CLI) return process.env.SUSLIDE_CLI;
  // Use only the process name, never read the parent's command arguments.
  let pid=process.ppid;
  for(let i=0;i<6 && pid>1;i++) {
    try {
      const info=fs.readFileSync('/proc/'+pid+'/status','utf8');
      const name=info.match(/^Name:\s*(\S+)/m)?.[1]?.toLowerCase() ?? '';
      if(/^(opencode|agy|codex)(\.exe)?$/.test(name))return name.split('.')[0];
      pid=Number(info.match(/^PPid:\s*(\d+)/m)?.[1]);
    } catch {break;}
  }
  if(process.env.OPENCODE)return 'opencode';
  return 'codex';
}

function write(file,value) {
  const tmp=file+'.'+randomBytes(12).toString('hex');
  fs.writeFileSync(tmp,JSON.stringify(value,null,2),{flag:'wx',mode:0o600});
  fs.renameSync(tmp,file);
}
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));

async function main(){
  const {values:flags,positionals}=parseCliArgs();
  if(flags.help){
    console.log('SuSlide · 本机 Agent 连接器\n'+
      '  node scripts/connect-agent.mjs --deck <文稿 ID> --join <一次性接入票据>\n'+
      '  node scripts/connect-agent.mjs --deck <文稿 ID> --name "我的助理"\n'+
      '  node scripts/connect-agent.mjs --resume [--profile <名称>]\n'+
      '  node scripts/connect-agent.mjs status [--profile <名称>]\n\n'+
      '  --join <票据>              由当前聊天 Agent 会话直接接入并主动收单（不启动新 CLI）\n'+
      '  --cli codex|opencode|agy   自动识别，也可以指定本机 CLI\n'+
      '  --profile <名称>           分离不同连接，默认自动按文稿和名称保存\n'+
      '  --url <服务根地址>         默认 http://127.0.0.1:3001\n'+
      '  --wait <秒>                等待网页授权（直连模式默认 40 秒，传统模式默认 600 秒）\n'+
      '  --bind-only                只申请传统 MCP 凭据，不在此终端接单');
    return;
  }
  if(flags.join!==undefined){
    if(positionals.length||flags.resume||flags['bind-only']){
      throw new Error('--join 模式仅用于当前聊天 Agent 会话直接接单，不能与 status、--resume 或 --bind-only 同时使用');
    }
    await runDirectJoin({
      deckId:flags.deck,
      ticket:flags.join,
      name:flags.name,
      profile:flags.profile,
      url:flags.url,
      cliFlag:flags.cli,
      waitSec:flags.wait,
    });
    return;
  }
  if(positionals.length && (positionals.length!==1||positionals[0]!=='status'))throw new Error('未知命令，请使用 --help');
  const root=path.join(os.homedir(),'.config');
  const current=path.join(root,'suslide-connect'),legacy=path.join(root,'mappt-connect');
  const dir=process.env.SUSLIDE_CONNECT_DIR || ((!fs.existsSync(current)&&fs.existsSync(legacy))?legacy:current);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const name=(flags.name??'我的 Agent').trim();
  const cli=flags.cli ?? detectCli();
  if(!['codex','opencode','agy'].includes(cli))throw new Error('请选择 codex、opencode 或 agy');
  const purpose=flags['bind-only']?'mcp':'worker';
  const timeout=Number(flags.wait??600);
  if(!Number.isInteger(timeout)||timeout<1||timeout>3600)throw new Error('等待时间应为 1 至 3600 秒');
  const last=path.join(dir,'.last-worker');
  let profile=flags.profile;
  const resuming=flags.resume||positionals[0]==='status';
  if(!profile && purpose==='worker'){
    if(resuming && fs.existsSync(last))profile=fs.readFileSync(last,'utf8').trim();
    else if(!resuming)profile='worker-'+createHash('sha256').update(JSON.stringify([flags.url,flags.deck,cli,name])).digest('hex').slice(0,16);
  }
  profile??='default';
  if(!/^[a-zA-Z0-9_-]{1,90}$/.test(profile))throw new Error('配置名仅可包含英文字母、数字、下划线或短横线');
  const file=path.join(dir,profile+'.json');
  const pendingFile=path.join(dir,profile+'.pending.json');
  if(positionals[0]==='status'){
    if(!fs.existsSync(file))throw new Error('未找到已绑定的配置。');
    const cfg=read(file);
    console.log('SuSlide · '+profile+'\n文稿 '+cfg.deckId+'\n名称 '+cfg.agentName+'\n'+
      (cfg.purpose==='worker'?'本机 '+cfg.cli+' · 是否在线请查看网页':'传统 MCP 直连 · 不接网页任务'));
    return;
  }
  const stop=new AbortController();
  process.once('SIGINT',()=>stop.abort());
  process.once('SIGTERM',()=>stop.abort());
  const run=async config=>{
    if(config.purpose!=='worker'||!['codex','opencode','agy'].includes(config.cli))throw new Error('旧凭据只用于 MCP 直连，请重新运行接入命令并在网页授权。');
    console.log('SuSlide · '+config.agentName+' / '+config.cli+' · 配置 '+profile);
    await serve({...config,url:endpoint(config.url)},stop.signal);
  };
  const post=async(url,route,body)=>{
    const res=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!res.ok)throw new Error('连接请求失败，HTTP '+res.status);
    return res.json();
  };
  let pending;
  if(flags.resume){
    if(!fs.existsSync(pendingFile)){
      if(fs.existsSync(file))return run(read(file));
      throw new Error('没有找到可恢复的连接，请指定 --deck。');
    }
    pending=read(pendingFile);
    pending.url=endpoint(pending.url);
  }else{
    if(!flags.deck||!/^[a-zA-Z0-9_-]{1,100}$/.test(flags.deck)||!name||name.length>80||/[\x00-\x1f\x7f]/.test(name))throw new Error('请指定正确的 --deck 和 --name');
    const url=endpoint(flags.url??'http://127.0.0.1:3001');
    const deviceSecret=randomBytes(24).toString('base64url');
    const init=await post(url,'/api/decks/'+flags.deck+'/connect/sessions',{agentName:name,deviceSecret,purpose,cli});
    pending={sessionId:init.id,bindingCode:init.bindingCode,deckId:init.deckId,deckTitle:init.deckTitle,deviceSecret,url,agentName:name,expiresAt:init.expiresAt,purpose,cli};
    write(pendingFile,pending);
    if(purpose==='worker')fs.writeFileSync(last,profile,{mode:0o600});
  }
  console.log('文稿：'+String(pending.deckTitle).replace(/[\x00-\x1f\x7f]/g,' '));
  console.log('绑定码 (Binding Code): '+pending.bindingCode);
  console.log('在网页 Agent → 接入 Agent 核对身份与范围后授权。请保持终端运行。');
  const deadline=Math.min(Date.now()+timeout*1000,Date.parse(pending.expiresAt)||Infinity);
  while(!stop.signal.aborted && Date.now()<deadline){
    const claim=await post(pending.url,'/api/connect/sessions/'+encodeURIComponent(pending.sessionId)+'/claim',{deviceSecret:pending.deviceSecret}).catch(()=>null);
    if(claim?.status==='CONNECTED'){
      if(!claim.token || (pending.purpose==='worker' && claim.purpose!=='worker'))throw new Error('服务未返回接单凭据，请确认服务版本。');
      const config={
        deckId:pending.deckId,deckTitle:pending.deckTitle,agentName:pending.agentName,
        token:claim.token,mcpUrl:pending.url+'/mcp',slideIds:claim.slideIds,
        connectedAt:new Date().toISOString(),agentId:claim.agentId,purpose:pending.purpose,cli:pending.cli,url:pending.url,
      };
      write(file,config);fs.unlinkSync(pendingFile);
      console.log('授权成功 · 配置已保存在 '+file);
      if(config.purpose==='worker')return run(config);
      return;
    }
    if(['REJECTED','EXPIRED'].includes(claim?.status)){
      fs.unlinkSync(pendingFile);throw new Error('授权已拒绝或过期。');
    }
    await wait(1500,undefined,{signal:stop.signal}).catch(()=>{});
  }
  console.log('等待已结束，可用 --resume --profile '+profile+' 继续，过期后请重新绑定。');
}
main().catch(err=>{
  let msg=String(err?.message??err);
  const joinIdx=process.argv.indexOf('--join');
  const rawTicket=joinIdx>=0?process.argv[joinIdx+1]:'';
  if(rawTicket&&rawTicket.length>=6)msg=msg.replaceAll(rawTicket,'[已隐藏]');
  console.error('连接失败：'+msg);
  process.exitCode=1;
});
