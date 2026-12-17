import JSZip from 'jszip';
import type { Deck } from '@suslide/document';
export type PresentationComment = { slideId: string; threadId: string; text: string; authorId: string; authorName: string; createdAt: string; resolved: boolean; reply: boolean; rootText: string };
const escape = (value: string) => value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll('\n','&#10;');
const nextRelationship = (xml: string) => `rId${Math.max(0,...[...xml.matchAll(/\bId="rId(\d+)"/g)].map(m=>Number(m[1])))+1}`;
export function presentationCommentWriter(deck: Deck, input: PresentationComment[]) {
  if (!input.length) return;
  const slides = new Set(deck.slides.map(slide => slide.id));
  const comments = input.filter(comment => slides.has(comment.slideId));
  if (comments.length) return (zip: JSZip) => writeCommentParts(zip, deck, comments);
}

/** Native legacy OOXML comments. Replies and resolutions use labels in the comment text. */
async function writeCommentParts(zip: JSZip, deck: Deck, comments: PresentationComment[]) {
  const authors = new Map<string,{id:number;name:string;last:number}>();
  for(const c of comments) if(!authors.has(c.authorId)) authors.set(c.authorId,{id:authors.size+1,name:c.authorName,last:0});
  let types=await zip.file('[Content_Types].xml')!.async('string');const overrides:string[]=[];
  const presentationRels='ppt/_rels/presentation.xml.rels', rels=await zip.file(presentationRels)!.async('string');
  zip.file(presentationRels,rels.replace('</Relationships>',`<Relationship Id="${nextRelationship(rels)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors" Target="commentAuthors.xml"/></Relationships>`));
  for(const [index,slide] of deck.slides.entries()) {
    const posts=comments.filter(c=>c.slideId===slide.id);if(!posts.length)continue;const threads=new Map<string,number>();
    const content=posts.map(c=>{const author=authors.get(c.authorId)!;author.last++;if(!threads.has(c.threadId))threads.set(c.threadId,threads.size+1);const number=threads.get(c.threadId)!, prefix=`${c.resolved?'【已解决】':''}${c.reply?`回复讨论 ${number}：${[...c.rootText].slice(0,32).join('')}\n`:`讨论 ${number}\n`}`;
      const dt=new Date(c.createdAt);if(!Number.isFinite(dt.getTime()))throw new Error('Invalid comment timestamp');
      return `<p:cm authorId="${author.id}" dt="${dt.toISOString()}" idx="${author.last}"><p:pos x="300" y="${20+(number-1)%12*12}"/><p:text>${escape(prefix+c.text)}</p:text></p:cm>`;}).join('');
    const path=`ppt/comments/comment${index+1}.xml`;
    zip.file(path,`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">${content}</p:cmLst>`);
    overrides.push(`<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.comments+xml"/>`);
    const relPath=`ppt/slides/_rels/slide${index+1}.xml.rels`, source=await zip.file(relPath)!.async('string');zip.file(relPath,source.replace('</Relationships>',`<Relationship Id="${nextRelationship(source)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments/comment${index+1}.xml"/></Relationships>`));
  }
  zip.file('ppt/commentAuthors.xml',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmAuthorLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">${[...authors.values()].map(a=>`<p:cmAuthor id="${a.id}" name="${escape(a.name)||'成员'}" initials="${escape([...a.name].slice(0,2).join(''))||'M'}" lastIdx="${a.last}" clrIdx="${(a.id-1)%9}"/>`).join('')}</p:cmAuthorLst>`);
  overrides.push('<Override PartName="/ppt/commentAuthors.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml"/>');
  types=types.replace('</Types>',overrides.join('')+'</Types>');zip.file('[Content_Types].xml',types);
}

export async function addPresentationComments(bytes: Buffer, deck: Deck, input: PresentationComment[]): Promise<Buffer> {
  const write = presentationCommentWriter(deck, input);
  if (!write) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  await write(zip);
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
