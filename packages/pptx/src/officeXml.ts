import type { JSZipObject, JSZipStreamHelper } from 'jszip';
import { DocumentError } from '@suslide/document';

/** Bound inflated bytes while reading, including archives with forged size headers. */
export function readOfficeEntry(entry: JSZipObject, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    // JSZip 3.10.2 exposes this on ZipObject; its published typings omit the method.
    const stream = (entry as JSZipObject & { internalStream(type: 'uint8array'): JSZipStreamHelper<Uint8Array> }).internalStream('uint8array'), chunks: Uint8Array[] = [];
    let length = 0, failed = false;
    stream.on('data', chunk => {
      if (failed) return;
      length += chunk.byteLength;
      if (length > limit) { failed = true; stream.pause(); reject(new DocumentError(422, 'PPTX_PART_LIMIT', 'Office 文件部件解压后超出支持范围')); return; }
      chunks.push(chunk);
    }).on('error', error => { failed = true; reject(error); }).on('end', () => {
      if (failed) return;
      const result = new Uint8Array(length); let offset = 0;
      for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
      resolve(result);
    }).resume();
  });
}

/** DOM subset shared by browser XML and the server's XML parser. */
export const xmlElements = (node: Node | null | undefined): Element[] => Array.from(node?.childNodes ?? []).filter((n): n is Element => n.nodeType === 1);
export const xmlChildren = (node: Node | null | undefined, name: string) => xmlElements(node).filter(e => e.localName === name);
export const xmlChild = (node: Node | null | undefined, name: string) => xmlChildren(node, name)[0];
export const xmlDescendant = (node: Element | Document | null | undefined, name: string) => node ? Array.from(node.getElementsByTagNameNS('*', name))[0] : undefined;

/** DrawingML's affine group coordinates; independent of a browser canvas. */
export class OfficeMatrix {
  constructor(public a = 1, public b = 0, public c = 0, public d = 1, public e = 0, public f = 0) {}
  multiply(m: OfficeMatrix) { return new OfficeMatrix(this.a*m.a+this.c*m.b, this.b*m.a+this.d*m.b, this.a*m.c+this.c*m.d, this.b*m.c+this.d*m.d, this.a*m.e+this.c*m.f+this.e, this.b*m.e+this.d*m.f+this.f); }
  translate(x: number, y: number) { return this.multiply(new OfficeMatrix(1,0,0,1,x,y)); }
  scale(x: number, y = x) { return this.multiply(new OfficeMatrix(x,0,0,y)); }
  rotate(degrees: number) { const a=degrees*Math.PI/180,c=Math.cos(a),s=Math.sin(a);return this.multiply(new OfficeMatrix(c,s,-s,c)); }
  point(x: number, y: number) { return {x:this.a*x+this.c*y+this.e,y:this.b*x+this.d*y+this.f}; }
  inverse() { const det=this.a*this.d-this.b*this.c;if(!Number.isFinite(det)||Math.abs(det)<1e-12)throw new Error('Invalid Office transform');return new OfficeMatrix(this.d/det,-this.b/det,-this.c/det,this.a/det,(this.c*this.f-this.d*this.e)/det,(this.b*this.e-this.a*this.f)/det); }
  values() { return [this.a,this.b,this.c,this.d,this.e,this.f]; }
}
