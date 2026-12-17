// Usage: node --env-file=<isolated-env> --import tsx scripts/soak-proposal-history.mjs --api <url> --deck <fixture-id> --pid <api-pid> --out <private-directory> [--minutes 45] [--interval 30]
// Optional SUSLIDE_SOAK_OWNER_COOKIE can select a non-default workspace owner.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import WebSocket from 'ws';
import { dependenciesFor } from '@suslide/document';

const { values: v } = parseArgs({ options: {
  ...Object.fromEntries(['api', 'deck', 'pid', 'out', 'minutes', 'interval'].map(key => [key, { type: 'string' }])),
  report: { type: 'boolean' },
} });
if (!v.out) throw Error('Supply --out to identify the run directory.');
const stateFile = path.join(v.out, 'state.json'), logFile = path.join(v.out, 'rounds.jsonl');
function report() {
  const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
  const readLines = file => existsSync(file)
    ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    : [];
  const rounds = [...new Map(readLines(logFile).map(round => [round.n, round])).values()];
  const errors = readLines(path.join(v.out, 'errors.jsonl'));
  const samples = rounds.flatMap(round => round.samples);
  const startedAt = saved.startedAt, lastAt = rounds.at(-1)?.at ?? startedAt;
  const activeMs = lastAt - startedAt - (saved.pausedMs ?? 0);
  const latency = {};
  for (const label of new Set(samples.map(s => s.label))) {
    const values = samples.filter(s => s.label === label).map(s => s.ms).sort((a, b) => a - b);
    const quantile = q => values[Math.ceil(values.length * q) - 1];
    latency[label] = { count: values.length, p50Ms: quantile(0.5), p95Ms: quantile(0.95) };
  }
  const final = rounds.at(-1);
  const summary = {
    startedAt: new Date(startedAt).toISOString(), lastAt: new Date(lastAt).toISOString(), activeMs,
    rounds: rounds.length, writes: latency.write?.count ?? 0, httpRequests: samples.length,
    requestsPerMinute: activeMs > 0 ? Math.round(samples.length * 600000 / activeMs) / 10 : 0,
    errors: errors.length, expectedDenials: samples.filter(s => s.status === 403).length,
    reconnects: rounds.filter(r => r.reconnect).length, previews: latency.preview?.count ?? 0,
    minRevision: saved.baseRevision, maxRevision: final?.revision ?? saved.baseRevision,
    rssBytes: { initial: saved.resources.rss, peak: Math.max(saved.resources.rss, ...rounds.map(r => r.rss)), final: final?.rss },
    databaseBytes: { initial: saved.resources.dbBytes, final: final?.dbBytes, growth: final ? final.dbBytes - saved.resources.dbBytes : 0 },
    latency,
  };
  return summary;
}
if (v.report) {
  console.log(JSON.stringify(report(), null, 2));
  process.exit(0);
}
if (!v.api || !v.deck || !v.pid || !v.out) throw Error('Supply --api, --deck, --pid and --out.');
const duration = Number(v.minutes ?? 45) * 60000, interval = Number(v.interval ?? 30) * 1000;
assert.ok(Number.isFinite(duration) && duration > 0 && Number.isFinite(interval) && interval > 0);
mkdirSync(v.out, { recursive: true, mode: 0o700 });
const db = new pg.Pool({connectionString:process.env.DATABASE_URL, max:1});
const owner = process.env.SUSLIDE_SOAK_OWNER_COOKIE ? { Cookie: process.env.SUSLIDE_SOAK_OWNER_COOKIE } : { Authorization: 'Bearer ' + process.env.SUSLIDE_EDITOR_TOKEN };
const prefix = '/api/decks/'+encodeURIComponent(v.deck);
const samples = [];
let state, socket;
function save() {
  writeFileSync(stateFile+'.tmp', JSON.stringify(state), {mode:0o600});
  renameSync(stateFile+'.tmp',stateFile);
}
async function request(label, route, auth, options = {}) {
  const { body, expected=200, raw=false } = options;
  const start = performance.now();
  const response = await fetch(new URL(route,v.api), {method:body===undefined?'GET':'POST',
    headers:{Origin:'http://localhost:5173',...auth,...(body===undefined?{}:{'Content-Type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const bytes = Buffer.from(await response.arrayBuffer());
  samples.push({label,status:response.status,ms:Math.round((performance.now()-start)*10)/10,bytes:bytes.length});
  assert.equal(response.status,expected,label+' '+bytes.subarray(0,110).toString());
  if (raw) return bytes;
  return { data:JSON.parse(bytes), cookie:response.headers.get('set-cookie')?.split(';')[0] };
}
async function account() {
  const id=randomUUID().replaceAll('-','');
  const result=await request('register','/api/auth/register',{}, {body:{username:'soak_'+id.slice(0,12),password:id,name:'Soak user'}});
  return {Cookie:result.cookie};
}
async function connect() {
  const url=new URL('/api/events/ws',v.api);
  url.protocol=url.protocol==='https:'?'wss:':'ws:';
  const ws=new WebSocket(url,{headers:{Origin:'http://localhost:5173',...state.peer}});
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{ws.terminate();reject(Error('WS auth/presence timeout'));},10000);
    ws.once('error',e=>{clearTimeout(timer);reject(e);});
    ws.once('open',()=>ws.send(JSON.stringify({kind:'authenticate'})));
    ws.on('message',function onMessage(data){
      const item=JSON.parse(data);
      if(item.kind==='connected')ws.send(JSON.stringify({kind:'presence',deckId:v.deck}));
      if(item.kind==='presence.changed' && item.deckId===v.deck){clearTimeout(timer);ws.off('message',onMessage);resolve();}
    });
  });
  return ws;
}
async function resources() {
  const rss=Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync('/proc/'+v.pid+'/status','utf8'))?.[1])*1024;
  const {rows}=await db.query('SELECT pg_database_size(current_database())::text AS bytes');
  assert.ok(rss>0);return {rss,dbBytes:Number(rows[0].bytes)};
}
async function prepare() {
  // Size and revision measurements must come from the same fixture as the HTTP writes.
  const { rowCount } = await db.query('SELECT 1 FROM decks WHERE id=$1', [v.deck]);
  assert.equal(rowCount, 1, 'The fixture must exist in the supplied isolated database');
  if (existsSync(stateFile)) {
    state = JSON.parse(readFileSync(stateFile));
    assert.equal(state.deckId, v.deck); assert.equal(state.api, v.api);
    const gap = Date.now() - (state.lastAt ?? state.startedAt);
    if (gap > state.interval * 2) {
      state.pausedMs = (state.pausedMs ?? 0) + gap - state.interval;
      save();
    }
    return;
  }
  const {data:access}=await request('access',prefix+'/access',owner);
  const peer=await account(), outsider=await account();
  const {data:invite}=await request('invite','/api/workspaces/'+access.workspaceId+'/invites',owner,{body:{role:'editor'}});
  await request('accept','/api/invites/accept',peer,{body:{token:invite.token}});
  const {data:deck}=await request('deck',prefix,owner);
  assert.ok(deck.slides.length>=2 && deck.slides[1].elements[0]?.type==='text');
  state={deckId:v.deck,api:v.api,peer,outsider,baseRevision:deck.revision,round:0,id:randomUUID(),startedAt:Date.now(),duration,interval,resources:await resources()};
  save();
}
async function runRound() {
  const n=state.round, check=n%5===0, reconnect=n%4===0;
  if(!socket&&!reconnect)socket=await connect();
  if(reconnect && socket){socket.terminate();socket=null;}
  const aKey='notes_'+state.id+'_'+n,bKey='text_'+state.id+'_'+n;
  if(!state.batch){
    const {data:d}=await request('deck',prefix,owner);assert.equal(d.revision,state.baseRevision+2*n);
    const ops=[{type:'setNotes',slideId:d.slides[0].id,notes:aKey},{type:'setText',slideId:d.slides[1].id,objectId:d.slides[1].elements[0].id,text:bKey}];
    state.batch=ops.map((op,i)=>({idempotencyKey:i===0?aKey:bKey,readSet:dependenciesFor(d,[op]),ops:[op]}));save();
  }
  const [a,b]=await Promise.all([owner,state.peer].map((auth,i)=>request('write',prefix+'/operations',auth,{body:state.batch[i]})));
  const duplicate=await request('idempotentRetry',prefix+'/operations',state.peer,{body:state.batch[1]});
  assert.ok(duplicate.data.duplicate);assert.equal(duplicate.data.operation.id,b.data.operation.id);
  if(reconnect)socket=await connect();
  const [{data:latest},{data:list},{data:history}]=await Promise.all([
    request('verifyDeck',prefix,state.peer),request('versions',prefix+'/versions?limit=8',state.peer),
    request('proposalList',prefix+'/proposals?view=summary',state.peer)]);
  assert.equal(latest.revision,state.baseRevision+2*(n+1));
  assert.equal(latest.slides[0].notes,aKey);assert.equal(latest.slides[1].elements[0].text,bKey);
  assert.equal(list.versions[0].revision,latest.revision);
  list.versions.slice(1).forEach((item,i)=>assert.equal(item.revision,list.versions[i].revision-1));
  assert.equal(history.proposals.length,100);const target=history.proposals[2+n%98];
  const {data:proposal}=await request('historyDetail','/api/proposals/'+target.id,state.peer);
  assert.equal(proposal.status,target.status);assert.equal(proposal.draft.slides.length,latest.slides.length);
  if(reconnect){
    const {data}=await request('reconnectEvents',prefix+'/events?view=activity',state.peer);
    const ids=new Set(data.events.map(event=>event.data.operationId));
    assert.ok(ids.has(a.data.operation.id)&&ids.has(b.data.operation.id));
  }
  if(check){
    await request('denyOtherDeck',prefix,state.outsider,{expected:403});
    await request('denyOtherDraft','/api/proposals/'+target.id,state.outsider,{expected:403});
    const preview=await request('preview',prefix+'/slides/'+proposal.draft.slides[1].id+'/preview?proposalId='+target.id,state.peer,{raw:true});
    assert.equal(preview.subarray(1,4).toString(),'PNG');assert.ok(preview.length>1000);
  }
  const metrics=await resources();
  const now=Date.now();
  appendFileSync(logFile, JSON.stringify({n,at:now,revision:latest.revision,reconnect,check,...metrics,samples:samples.splice(0)})+'\n');
  state.round++;delete state.batch;state.lastAt=now;save();
}
try {
  await prepare();
  while (!state.lastAt || state.lastAt-state.startedAt-(state.pausedMs ?? 0)<state.duration){
    const next=state.startedAt+(state.pausedMs ?? 0)+state.round*state.interval;
    if(next>Date.now())await delay(next-Date.now());
    await runRound();
  }
  console.log(JSON.stringify(report(), null, 2));
} catch(error){
  appendFileSync(path.join(v.out,'errors.jsonl'),JSON.stringify({at:Date.now(),round:state?.round,message:String(error),samples})+'\n');
  throw error;
} finally {socket?.terminate();await db.end();}
