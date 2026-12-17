#!/usr/bin/env node
// A process/protocol fixture. Real Codex acceptance uses check-tasks.py separately.
import { spawn } from 'node:child_process';
if(process.argv.includes('--help')){console.log('--ignore-user-config --ignore-rules --ephemeral --strict-config');process.exit(0)}
let mode='';for await(const chunk of process.stdin)mode+=chunk;
mode=mode.match(/\bFIXTURE_MODE=([a-z]+)\b/)?.[1]??mode;
const emit=value=>process.stdout.write(JSON.stringify(value)+'\n');
emit({type:'thread.started',thread_id:'fixture'});
if(mode==='hang'){
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});emit({type:'fixture.child',pid:child.pid});emit({type:'fixture.credential',token:process.env.SUSLIDE_TASK_TOKEN});setInterval(()=>{},1000);
}else if(mode==='auth'){process.stderr.write('401 unauthorized');process.exitCode=1;emit({type:'turn.failed'})}
else if(mode==='network'){process.stderr.write('failed to connect');process.exitCode=1;emit({type:'turn.failed'})}
else if(mode==='networkcatalog'){process.stderr.write('401 optional model catalog warning');process.exitCode=1;emit({type:'turn.failed',error:{message:'failed to connect to the configured model service'}})}
else if(mode==='timeout'){process.exitCode=124;emit({type:'turn.failed'})}
else if(mode==='unexpected'){emit({type:'item.started',item:{id:'x',type:'command_execution',command:'never executed'}});setInterval(()=>{},1000)}
else if(mode==='flood'){process.stdout.write('x'.repeat(3*1024*1024));setInterval(()=>{},1000)}
else{
  emit({type:'item.completed',item:{id:'warning',type:'error',message:'recoverable transport fallback'}});
  emit({type:'item.completed',item:{id:'read',type:'mcp_tool_call',server:'suslide_task',tool:'presentation_inspect',status:'completed'}});
  emit({type:'item.completed',item:{id:'message',type:'agent_message',text:JSON.stringify({database:Boolean(process.env.DATABASE_URL),editor:Boolean(process.env.SUSLIDE_EDITOR_TOKEN),taskCredential:process.env.SUSLIDE_TASK_TOKEN})}});
  emit({type:'turn.completed'});
}
