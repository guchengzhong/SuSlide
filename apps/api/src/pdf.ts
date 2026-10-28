import { PDFDocument } from 'pdf-lib';
import type { Deck } from '@mappt/document';
import { renderSlidePng } from './preview.ts';
/** Fixed visual delivery: native editable content remains available in PPTX. */
export async function exportPdf(deck: Deck): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(deck.title); pdf.setCreator('Mappt'); pdf.setSubject(`Saved presentation revision ${deck.revision}`);
  for (const slide of deck.slides) {
    const image = await pdf.embedPng(await renderSlidePng(deck,slide,1920));
    pdf.addPage([960,540]).drawImage(image,{x:0,y:0,width:960,height:540});
  }
  return Buffer.from(await pdf.save());
}
