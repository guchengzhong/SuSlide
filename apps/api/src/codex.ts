import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'smol-toml';

export const taskTools = ['design_start','presentation_plan','slide_create','vector_create','diagram_create','chart_create','table_create','slide_layout','slide_repair','presentation_review','design_plan','design_workflow_get','reference_layout_analyze','slide_block_plan','block_update','block_preview','block_get','semantic_inspect','semantic_search','semantic_block_get','semantic_update','slide_render','slide_render_region','slides_contact_sheet','slide_compare','slide_variant_create','slide_variant_compare','slide_variant_select','slide_redesign','slide_design_review','presentation_visual_review','presentation_diagnose','quality_report_get','quality_repair_plan','quality_compare','draft_begin','draft_get','draft_update','draft_finish','draft_stop','skill_list','skill_get','task_context','selection_plan','presentation_inspect','object_get','slide_preview','table_cells_get','chart_data_get','slide_notes_get','comments_list','comments_get','presentation_versions','version_inspect','version_compare','task_image_import','image_upload','proposal_validate','proposal_create','proposal_status'];
export const taskBudgetMinutes = [5, 12, 20] as const;
export const extendedTaskBudgetMinutes = [5, 12, 20, 30, 60, 120] as const;
export type TaskBudgetMinutes = (typeof extendedTaskBudgetMinutes)[number];
export const designModes = ['quick', 'fine', 'studio'] as const;
export const designModeBudgets = {
  quick: [5, 12, 20] as const,
  fine: [12, 20, 30, 60] as const,
  studio: [30, 60, 120] as const,
};
export const taskTimeoutMs = 300_000;
const allowedTimeoutBudgets = new Set<number>(extendedTaskBudgetMinutes);
export function resolveTaskTimeoutMs(budgetMinutes?: number): number {
  return budgetMinutes !== undefined && allowedTimeoutBudgets.has(budgetMinutes)
    ? budgetMinutes * 60_000
    : taskTimeoutMs;
}
export type RunnerSettings = { binary: string; authDirectory: string; model: string; options: [string,string|number|boolean][]; providerEnvKey?: string; proxy?: string };
export type RunnerResult = { exitCode: number; completed: boolean; summary: string; reason?: 'CODEX_FAILED'|'CODEX_AUTH'|'CODEX_NETWORK'|'CODEX_TIMEOUT'|'UNEXPECTED_TOOL'|'OUTPUT_LIMIT'; terminalCalls: number };
export type ManagedRun = { pid?: number; workDirectory: string; done: Promise<RunnerResult>; stop: () => void };
const logsRoot = path.resolve(import.meta.dirname,'../../../.local/codex-tasks');
let checkedBinary: string | null = null;
export function readRunnerSettings(): RunnerSettings {
  const binary=(process.env.SUSLIDE_CODEX_BIN ?? process.env.MAPPT_CODEX_BIN)||'codex',authDirectory=(process.env.SUSLIDE_CODEX_PROFILE_DIR ?? process.env.MAPPT_CODEX_PROFILE_DIR)||process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
  if(!fs.existsSync(path.join(authDirectory,'auth.json')))throw new Error('CODEX_AUTH');
  const file=path.join(authDirectory,'config.toml'),config=fs.existsSync(file)?parse(fs.readFileSync(file,'utf8')):{};
  const options:RunnerSettings['options']=[];
  for(const key of ['model','model_provider','service_tier','model_reasoning_effort','model_context_window','model_auto_compact_token_limit']){const value=config[key];if(['string','number','boolean'].includes(typeof value))options.push([key,value as string|number|boolean])}
  const provider=String(config.model_provider??'openai'),providers=config.model_providers as Record<string,Record<string,unknown>>|undefined,settings=providers?.[provider];
  if(!/^[a-zA-Z0-9_-]+$/.test(provider))throw new Error('CODEX_CONFIG');
  if(settings){
    if(settings.http_headers||settings.experimental_bearer_token||settings.query_params)throw new Error('CODEX_CONFIG');
    if(settings.base_url){const url=new URL(String(settings.base_url));if(url.username||url.password||url.search)throw new Error('CODEX_CONFIG')}
    for(const key of ['name','base_url','wire_api','requires_openai_auth','env_key','request_max_retries','stream_max_retries','stream_idle_timeout_ms','supports_websockets']){const value=settings[key];if(['string','number','boolean'].includes(typeof value))options.push([`model_providers.${provider}.${key}`,value as string|number|boolean])}
  }
  if(checkedBinary!==binary){const help=execFileSync(binary,['exec','--help'],{encoding:'utf8',timeout:5000,maxBuffer:128000});for(const flag of ['--ignore-user-config','--ignore-rules','--ephemeral','--strict-config'])if(!help.includes(flag))throw new Error('CODEX_VERSION');execFileSync('timeout',['--version'],{timeout:5000,stdio:'ignore'});checkedBinary=binary}
  const providerEnvKey=typeof settings?.env_key==='string'?settings.env_key:undefined;
  if(providerEnvKey&&!process.env[providerEnvKey])throw new Error('CODEX_AUTH');
  return {binary,authDirectory,model:String(config.model??'Codex 默认模型'),options,providerEnvKey,proxy:(process.env.SUSLIDE_CODEX_PROXY ?? process.env.MAPPT_CODEX_PROXY)};
}
export function runnerInfo(){try{readRunnerSettings();return {available:true,message:'可启动本机 Codex',timeoutSeconds:taskTimeoutMs/1000,budgetMinutes:[...taskBudgetMinutes],designModes:[...designModes],designBudgets:{quick:[...designModeBudgets.quick],fine:[...designModeBudgets.fine],studio:[...designModeBudgets.studio]}}}catch(e){const code=e instanceof Error?e.message:'';return {available:false,message:code==='CODEX_AUTH'?'本机 Codex 尚未完成登录。':code==='CODEX_CONFIG'?'本机 Codex 模型服务配置暂不受支持。':'本机 Codex 不可用，请检查安装及版本。',timeoutSeconds:taskTimeoutMs/1000,budgetMinutes:[...taskBudgetMinutes],designModes:[...designModes],designBudgets:{quick:[...designModeBudgets.quick],fine:[...designModeBudgets.fine],studio:[...designModeBudgets.studio]}}}}
/** CLI values are passed as argv and the task as stdin; credentials never enter argv. */
export function codexArguments(settings:RunnerSettings,workDirectory:string,timeoutMs:number){
  const args=['--signal=TERM','--kill-after=3s',`${timeoutMs/1000}s`,settings.binary,'exec','--ignore-user-config','--ignore-rules','--strict-config','--ephemeral','--skip-git-repo-check','-s','read-only','-C',workDirectory,'--json'];
  const option=(key:string,value:unknown)=>args.push('-c',`${key}=${JSON.stringify(value)}`);
  for(const [key,value] of settings.options)option(key,value);
  option('approval_policy','never');option('project_doc_max_bytes',0);option('web_search','disabled');
  for(const key of ['shell_tool','view_image','multi_agent','apps','plugins','hooks','memories','image_generation','in_app_browser','skill_search','sleep_tool','goals'])option('features.'+key,false);
  option('features.skip_host_skill_discovery',true);
  for(const [key,value] of Object.entries({url:`http://127.0.0.1:${process.env.API_PORT??3001}/mcp`,bearer_token_env_var:'SUSLIDE_TASK_TOKEN',required:true,enabled_tools:taskTools,startup_timeout_sec:20,tool_timeout_sec:timeoutMs>taskTimeoutMs?120:60}))option('mcp_servers.suslide_task.'+key,value);
  args.push('-');return args;
}
function childEnvironment(settings:RunnerSettings,token:string){
  const env:NodeJS.ProcessEnv={};for(const key of ['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','TMPDIR','SSL_CERT_FILE','SSL_CERT_DIR','LD_LIBRARY_PATH'])if(process.env[key])env[key]=process.env[key];
  env.CODEX_HOME=settings.authDirectory;env.SUSLIDE_TASK_TOKEN=token;env.NO_PROXY=env.no_proxy=`${process.env.NO_PROXY??''},localhost,127.0.0.1`;
  for(const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy'])if(settings.proxy||process.env[key])env[key]=settings.proxy??process.env[key];
  if(settings.providerEnvKey)env[settings.providerEnvKey]=process.env[settings.providerEnvKey];return env;
}
function signalGroup(child:ChildProcess,signal:NodeJS.Signals){if(!child.pid||child.exitCode!==null||child.signalCode!==null)return;try{process.kill(-child.pid,signal)}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e}}
export const defaultMaxOutputBytes = 8 * 1024 * 1024;
export const visualMaxOutputBytes = 64 * 1024 * 1024;
export const defaultMaxLineBytes = 2 * 1024 * 1024;
export const visualMaxLineBytes = 8 * 1024 * 1024;

export function startCodex(
  id: string,
  prompt: string,
  token: string,
  settings: RunnerSettings,
  timeoutMs = taskTimeoutMs,
  options: { visualOutputBudget?: boolean; maxOutputBytes?: number; maxLineBytes?: number } = {},
): ManagedRun {
  const isVisualOrLong = Boolean(options.visualOutputBudget || timeoutMs > 20 * 60_000);
  const maxOutputBytes = options.maxOutputBytes ?? (isVisualOrLong ? visualMaxOutputBytes : defaultMaxOutputBytes);
  const maxLineBytes = options.maxLineBytes ?? (isVisualOrLong ? visualMaxLineBytes : defaultMaxLineBytes);
  const directory=path.join(logsRoot,id);fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const workDirectory=fs.mkdtempSync(path.join(os.tmpdir(),`suslide-task-${id}-`)),stdout=fs.openSync(path.join(directory,'stdout.jsonl'),'w',0o600),stderr=fs.openSync(path.join(directory,'stderr.log'),'w',0o600);
  const started=Date.now(),child=spawn('timeout',codexArguments(settings,workDirectory,timeoutMs),{cwd:workDirectory,env:childEnvironment(settings,token),stdio:['pipe','pipe','pipe'],detached:true});
  if(child.pid)fs.writeFileSync(path.join(directory,'process.json'),JSON.stringify({pid:child.pid,workDirectory}),{mode:0o600});
  let force:ReturnType<typeof setTimeout>|undefined,summary='',completed=false,failed=false,failureText='',unexpected=false,overflow=false,terminalCalls=0,pending='',errors='',outputBytes=0,errorBytes=0;
  const stop=()=>{signalGroup(child,'SIGTERM');if(!force)force=setTimeout(()=>signalGroup(child,'SIGKILL'),3000);force.unref()};
  function consume(line:string){try{const event=JSON.parse(line),item=event.item;if(event.type==='turn.completed')completed=true;if(event.type==='turn.failed'){failed=true;if(typeof event.error?.message==='string')failureText=event.error.message.slice(-8000)}if(item&&['command_execution','file_change','web_search'].includes(item.type)){terminalCalls+=item.type==='command_execution'?1:0;unexpected=true;stop()}if(item?.type==='mcp_tool_call'&&(item.server!=='suslide_task'||!taskTools.includes(item.tool))){unexpected=true;stop()}if(event.type==='item.completed'&&item?.type==='agent_message'&&typeof item.text==='string')summary=item.text.replaceAll(token,'[hidden]').slice(0,3000)}catch{}}
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',(chunk:string)=>{outputBytes+=Buffer.byteLength(chunk);if(outputBytes>maxOutputBytes){overflow=true;stop();return}fs.writeSync(stdout,chunk);pending+=chunk;if(pending.length>maxLineBytes){overflow=true;stop();pending='';return}const lines=pending.split('\n');pending=lines.pop()!;for(const line of lines)consume(line)});
  child.stderr.on('data',(chunk:string)=>{errorBytes+=Buffer.byteLength(chunk);if(errorBytes<=1024*1024){fs.writeSync(stderr,chunk);errors=(errors+chunk).slice(-32768)}});
  child.stdin.on('error',()=>{});child.stdin.end(prompt);
  const done=new Promise<RunnerResult>(resolve=>{
    let spawnError=false;child.on('error',()=>{spawnError=true});
    child.on('close',code=>{if(force)clearTimeout(force);if(pending)consume(pending);try{fs.closeSync(stdout);fs.closeSync(stderr);fs.rmSync(workDirectory,{recursive:true,force:true})}catch{}
      const exitCode=code??1,timeout=exitCode===124||exitCode===137&&Date.now()-started>=timeoutMs;
      const problem=failureText||errors,reason:RunnerResult['reason']=unexpected?'UNEXPECTED_TOOL':overflow?'OUTPUT_LIMIT':timeout?'CODEX_TIMEOUT':exitCode!==0||failed||!completed||spawnError?/401|unauthorized|authentication|invalid.api.key/i.test(problem)?'CODEX_AUTH':/connect|network|timed out|resolve host/i.test(problem)?'CODEX_NETWORK':'CODEX_FAILED':undefined;
      resolve({exitCode,completed:!reason&&completed,summary,reason,terminalCalls});
    });
  });
  return {pid:child.pid,workDirectory,done,stop};
}
/** Recover only a process whose PID and private, unique working directory still match. */
export function stopOrphan(id:string){
  const file=path.join(logsRoot,id,'process.json');if(!fs.existsSync(file))return;
  try{const {pid,workDirectory}=JSON.parse(fs.readFileSync(file,'utf8'));if(!Number.isInteger(pid)||!String(workDirectory).startsWith(path.join(os.tmpdir(),`suslide-task-${id}-`)))return;
    const cwd=fs.readlinkSync(`/proc/${pid}/cwd`),args=fs.readFileSync(`/proc/${pid}/cmdline`,'utf8').split('\0');if(cwd===workDirectory&&args.includes(workDirectory)&&args.includes('--json')){process.kill(-pid,'SIGTERM');setTimeout(()=>{try{if(fs.readlinkSync(`/proc/${pid}/cwd`)===workDirectory)process.kill(-pid,'SIGKILL')}catch{}try{fs.rmSync(workDirectory,{recursive:true,force:true})}catch{}},3000).unref()}
  }catch{}
}
