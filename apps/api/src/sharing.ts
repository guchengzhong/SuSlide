import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { DocumentError, idSchema, RenderCache, type Deck } from '@suslide/document';
import { assertDeck, type Access } from './auth.ts';
import { appendEvent, pool, transaction } from './store.ts';
let signingKey: Buffer;
export type ShareSummary = { id: string; versionId: string; revision: number; title: string; pageCount: number; createdBy: string; createdAt: string; expiresAt: string; revoked: boolean; active: boolean; allowDownload: boolean; token: string };
export const shareRequestSchema = z.object({ idempotencyKey:idSchema, versionId:idSchema, expiresInDays:z.number().int().min(1).max(30).default(7), allowDownload:z.boolean().default(true) });
export async function initializeSharing() {
  const file=path.resolve(import.meta.dirname,'../../../.local/share-key');fs.mkdirSync(path.dirname(file),{recursive:true});
  if(!fs.existsSync(file)){try{fs.writeFileSync(file,randomBytes(32),{mode:0o600,flag:'wx'})}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}}
  signingKey=fs.readFileSync(file);if(signingKey.length!==32)throw new Error('Invalid local share signing key');
  await pool.query(`CREATE TABLE IF NOT EXISTS presentation_shares(id text PRIMARY KEY,deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,version_id text NOT NULL REFERENCES deck_versions(id) ON DELETE CASCADE,created_by text NOT NULL REFERENCES users(id) ON DELETE CASCADE,created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,revoked boolean NOT NULL DEFAULT false,allow_download boolean NOT NULL,idempotency_key text NOT NULL,request_hash text NOT NULL,UNIQUE(deck_id,created_by,idempotency_key));CREATE INDEX IF NOT EXISTS presentation_shares_deck ON presentation_shares(deck_id,created_at DESC);`);
}
const signature=(id:string)=>createHmac('sha256',signingKey).update('mappt-share:'+id).digest('base64url');
const token=(id:string)=>`${id}.${signature(id)}`;
const columns=`s.*,v.revision,COALESCE(v.record->>'title',v.state->>'title') AS title,
  COALESCE((v.record->>'slideCount')::int,jsonb_array_length(v.state->'slides')) AS page_count,u.username,u.name,u.default_workspace_id`;
const joins='FROM presentation_shares s JOIN deck_versions v ON v.id=s.version_id JOIN users u ON u.id=s.created_by';
function active(row:any){return !row.revoked&&row.expires_at.getTime()>Date.now()}
async function publisherAllowed(row:any){try{await assertDeck(pool,row.deck_id,{user:{id:row.created_by,username:row.username,name:row.name,defaultWorkspaceId:row.default_workspace_id},actor:{id:row.created_by,name:row.name,role:'editor'}},'edit');return true}catch(e){if(e instanceof DocumentError&&[403,404].includes(e.status))return false;throw e}}
async function summary(row:any):Promise<ShareSummary>{return {id:row.id,versionId:row.version_id,revision:row.revision,title:row.title,pageCount:row.page_count,createdBy:row.created_by,createdAt:row.created_at.toISOString(),expiresAt:row.expires_at.toISOString(),revoked:row.revoked,active:active(row)&&await publisherAllowed(row),allowDownload:row.allow_download,token:token(row.id)}}
export async function listShares(deckId:string,access:Access){await assertDeck(pool,deckId,access,'edit');const {rows}=await pool.query(`SELECT ${columns} ${joins} WHERE s.deck_id=$1 ORDER BY s.created_at DESC`,[deckId]);return {shares:await Promise.all(rows.map(summary))}}
export async function createShare(deckId:string,value:unknown,access:Access){
  const input=shareRequestSchema.parse(value),hash=createHash('sha256').update(JSON.stringify({versionId:input.versionId,expiresInDays:input.expiresInDays,allowDownload:input.allowDownload})).digest('hex');
  if(access.agent)throw new DocumentError(403,'FORBIDDEN','分享由用户在网页创建');
  const id=await transaction(async db=>{
    await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE',[deckId]);await assertDeck(db,deckId,access,'edit',true);
    const previous=(await db.query('SELECT id,request_hash FROM presentation_shares WHERE deck_id=$1 AND created_by=$2 AND idempotency_key=$3',[deckId,access.user.id,input.idempotencyKey])).rows[0];
    if(previous){if(previous.request_hash!==hash)throw new DocumentError(409,'IDEMPOTENCY_MISMATCH','同一分享请求编号携带了不同设置');return previous.id as string}
    const version=(await db.query('SELECT revision FROM deck_versions WHERE id=$1 AND deck_id=$2',[input.versionId,deckId])).rows[0];if(!version)throw new DocumentError(404,'VERSION_NOT_FOUND','找不到这份文稿的指定版本');
    if((await db.query('SELECT count(*)::integer AS n FROM presentation_shares WHERE deck_id=$1',[deckId])).rows[0].n>=100)throw new DocumentError(422,'SHARE_LIMIT','每份文稿最多创建 100 条分享链接');
    const id='share_'+randomBytes(12).toString('hex'),expires=new Date(Date.now()+input.expiresInDays*86400000);
    await db.query('INSERT INTO presentation_shares(id,deck_id,version_id,created_by,expires_at,allow_download,idempotency_key,request_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,deckId,input.versionId,access.user.id,expires,input.allowDownload,input.idempotencyKey,hash]);
    await appendEvent(db,deckId,'share.created',access.actor,{shareId:id,versionId:input.versionId,revision:version.revision,expiresAt:expires.toISOString()});return id;
  });
  return summary((await pool.query(`SELECT ${columns} ${joins} WHERE s.id=$1`,[id])).rows[0]);
}
export async function revokeShare(deckId:string,id:string,access:Access){
  await transaction(async db=>{await db.query('SELECT id FROM decks WHERE id=$1 FOR UPDATE',[deckId]);await assertDeck(db,deckId,access,'edit',true);const r=await db.query('UPDATE presentation_shares SET revoked=true WHERE id=$1 AND deck_id=$2 AND NOT revoked RETURNING id',[id,deckId]);if(r.rows[0])await appendEvent(db,deckId,'share.revoked',access.actor,{shareId:id})});return {ok:true};
}
type ShareOutline = { title: string; pages: { id: string; name: string }[] };
const outlines = new RenderCache<ShareOutline>(2 * 1024 * 1024, value => Buffer.byteLength(JSON.stringify(value)));
async function shareOutline(versionId: string): Promise<ShareOutline> {
  const cached = outlines.get(versionId);
  if (cached) return cached;
  const { rows } = await pool.query<ShareOutline>(`SELECT COALESCE(record->>'title',state->>'title') AS title,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',slide->>'id','name',slide->>'name') ORDER BY seq)
       FROM jsonb_array_elements(state->'slides') WITH ORDINALITY AS p(slide,seq)), '[]'::jsonb) AS pages
    FROM deck_versions WHERE id=$1`, [versionId]);
  if (!rows[0]) throw new DocumentError(410,'SHARE_INACTIVE','分享已到期、撤销或失效');
  outlines.set(versionId, rows[0]);
  return rows[0];
}
export async function publicShare(value:string){
  if(!/^share_[a-f0-9]{24}\.[A-Za-z0-9_-]{43}$/.test(value))throw new DocumentError(404,'SHARE_NOT_FOUND','找不到这条分享链接');
  const [id,provided]=value.split('.'),expected=signature(id);if(!timingSafeEqual(Buffer.from(provided),Buffer.from(expected)))throw new DocumentError(404,'SHARE_NOT_FOUND','找不到这条分享链接');
  const row=(await pool.query(`SELECT s.*,v.revision,u.username,u.name,u.default_workspace_id ${joins} WHERE s.id=$1`,[id])).rows[0];if(!row)throw new DocumentError(404,'SHARE_NOT_FOUND','找不到这条分享链接');
  if(!active(row)||!await publisherAllowed(row))throw new DocumentError(410,'SHARE_INACTIVE','分享已到期、撤销或失效');
  const versionId: string = row.version_id, revision: number = row.revision, allowDownload: boolean = row.allow_download;
  const { title, pages } = await shareOutline(versionId);
  const source = { id: row.deck_id as string, title, revision, async loadDeck(): Promise<Deck> {
    const { rows } = await pool.query<{ state: Deck }>('SELECT state FROM deck_versions WHERE id=$1 AND deck_id=$2', [versionId,row.deck_id]);
    if (!rows[0]) throw new DocumentError(410,'SHARE_INACTIVE','分享已到期、撤销或失效');
    return rows[0].state;
  } };
  return { source, pages, versionId, allowDownload, info: { title, revision, createdAt:row.created_at.toISOString(),
    expiresAt:row.expires_at.toISOString(), allowDownload, slides:pages.map((s,index)=>({index,name:s.name})) } };
}
