import { createHash } from 'node:crypto';
import { z } from 'zod';
import { imageSize } from 'image-size';
import { DocumentError } from '@suslide/document';
import { assertDeck, type Access, type DB } from './auth.ts';
import { imageUploadSchema, uploadImageAsset } from './assets.ts';
import { pool } from './store.ts';

export const turnImagesSchema = z.array(imageUploadSchema).max(4);
type Input = z.infer<typeof turnImagesSchema>[number];
export function prepareTurnImages(images: Input[] = []) {
  let total=0;
  return images.map(image=>{
    const bytes=Buffer.from(image.data,'base64');
    total+=bytes.length;
    if(total>5*1024*1024 || bytes.toString('base64')!==image.data)
      throw new DocumentError(422,'IMAGE_LIMIT','每轮最多 4 张 PNG/JPEG，合计 5 MiB。');
    try{
      const {type,width,height}=imageSize(bytes);
      if (!width || !height || width*height>40_000_000 ||
          !(type==='jpg' && image.mime==='image/jpeg' || type==='png' && image.mime==='image/png'))
        throw new Error();
      return {mime:image.mime,bytes,digest:createHash('sha256').update(bytes).digest('hex')};
    }catch{throw new DocumentError(422,'INVALID_IMAGE','图片数据或尺寸无效，请粘贴 PNG 或 JPEG。');}
  });
}

// Images are owned by a turn. Task summaries, websocket events and local
// draft storage contain at most an image count, never the file or base64 data.
export async function saveTurnImages(db:DB, taskId:string, images:ReturnType<typeof prepareTurnImages>) {
  for(const [index,image] of images.entries()) {
    await db.query('INSERT INTO agent_turn_images(task_id,position,mime,bytes) VALUES($1,$2,$3,$4)',
      [taskId,index,image.mime,image.bytes]);
  }
}

export async function jobImages(db:DB, taskId:string) {
  const {rows}=await db.query<{mime:Input['mime'];bytes:Buffer;position:number}>(
    'SELECT position,mime,bytes FROM agent_turn_images WHERE task_id=$1 ORDER BY position',[taskId]);
  return rows.map(({position,mime,bytes})=>({
    name:'reference-'+(position+1)+(mime==='image/png'?'.png':'.jpg'),mime,data:bytes.toString('base64'),
  }));
}

export async function readTurnImage(deckId:string,taskId:string,position:number,access:Access,forWorker=false){
  if(forWorker ? access.agent?.taskId!==taskId : Boolean(access.agent))
    throw new DocumentError(403,'FORBIDDEN','无法读取此任务图片');
  await assertDeck(pool,deckId,access,'read');
  const {rows}=await pool.query<{mime:Input['mime'];bytes:Buffer}>(
    'SELECT i.mime,i.bytes FROM agent_turn_images i JOIN agent_tasks t ON t.id=i.task_id '+
    'JOIN agent_threads h ON h.id=t.thread_id AND h.deleted_at IS NULL '+
    'WHERE i.task_id=$1 AND i.position=$2 AND t.deck_id=$3 AND t.created_by=$4 AND ($5::text IS NULL OR t.agent_id=$5)',
    [taskId,position,deckId,access.user.id,forWorker?access.actor.id:null]);
  if(!rows.length)throw new DocumentError(404,'IMAGE_NOT_FOUND','当前轮次没有这张图片');
  return rows[0];
}

// Only an explicit tool call makes a private reference image a deck asset.
export async function importTurnImage(deckId:string,number:number,access:Access) {
  if (!access.agent?.taskId)throw new DocumentError(403,'TASK_REQUIRED','本工具只对当轮任务有效');
  const {mime,bytes}=await readTurnImage(deckId,access.agent.taskId,number-1,access,true);
  return uploadImageAsset({
    name:'reference-'+number+(mime==='image/png'?'.png':'.jpg'),mime,data:bytes.toString('base64'),
  },access,deckId);
}
