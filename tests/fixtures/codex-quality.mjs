#!/usr/bin/env node
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
if(process.argv.includes('--help')){console.log('--ignore-user-config --ignore-rules --ephemeral --strict-config');process.exit(0)}
let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
const emit=v=>console.log(JSON.stringify(v));
if(prompt.includes('FIXTURE_MODE=hang')){emit({type:'fixture.ready'});await new Promise(()=>setInterval(()=>{},1000))}
const deckId=prompt.match(/目标 deckId=([a-zA-Z0-9_]+)/)?.[1],reportId=prompt.match(/修复诊断 (quality_[a-z0-9]+)/)?.[1],contextId=prompt.match(/contextId=(context_[a-z0-9]+)/)?.[1];
const issueIds=JSON.parse(prompt.match(/选中问题：(\[.*?\])。用途/)?.[1]??'[]');
const option=process.argv.find(a=>a.startsWith('mcp_servers.suslide_task.url=')),url=JSON.parse(option.slice(option.indexOf('=')+1)),c=new Client({name:'quality-worker-fixture',version:'1.0'});
try{
  await c.connect(new StreamableHTTPClientTransport(new URL(url),{requestInit:{headers:{Authorization:'Bearer '+process.env.SUSLIDE_TASK_TOKEN}}}));
  async function tool(name,args){const r=await c.callTool({name,arguments:args});emit({type:'item.completed',item:{type:'mcp_tool_call',server:'suslide_task',tool:name}});const data=JSON.parse(r.content.find(c=>c.type==='text').text);if(r.isError)throw Error(data.message);return data}
  await tool('quality_report_get',{deckId,reportId});
  let state=await tool('draft_begin',{deckId,title:'Quality repair fixture',contextId,idempotencyKey:'begin_'+contextId});
  for(const [index,issueId] of issueIds.entries()){
    const plan=await tool('quality_repair_plan',{deckId,reportId,issueId,draftId:state.draftId});
    if(plan.ops.length)state=await tool('draft_update',{deckId,draftId:state.draftId,expectedVersion:state.version,idempotencyKey:'group_'+index,label:plan.issue.title,ops:plan.ops,readSet:plan.readSet});
  }
  const comparison=await tool('quality_compare',{deckId,reportId,draftId:state.draftId});
  await tool('draft_finish',{deckId,draftId:state.draftId,expectedVersion:state.version,idempotencyKey:'finish'});
  emit({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({resolved:comparison.resolved.length,contentPreserved:comparison.contentPreserved})}});emit({type:'turn.completed'});
}catch(e){emit({type:'turn.failed',error:{message:e.message}});process.exitCode=1}finally{await c.close()}
