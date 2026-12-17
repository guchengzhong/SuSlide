import type JSZip from 'jszip';
import { ns, readXml, serializeXml } from './archive.ts';
import { xmlChild as child, xmlDescendant as descendant, xmlElements } from './officeXml.ts';

const paragraphText = (p: Element) => Array.from(p.getElementsByTagNameNS(ns.a, '*'))
  .filter(n => n.localName === 't' || n.localName === 'br')
  .map(n => n.localName === 'br' ? '\n' : n.textContent ?? '').join('');

// The editor represents both kinds of break as LF. Carry over the native break
// kind on surviving lines, and use paragraph breaks for newly added lines.
function editedParagraphs(source: string[], text: string): string[] {
  const old = source.flatMap(p => p.split('\n').map((line, i) => ({ line, soft: i > 0 })));
  const lines = text.split(/\r\n|[\r\n]/);
  let prefix = 0, suffix = 0;
  const common = Math.min(old.length, lines.length);
  while (prefix < common && old[prefix].line === lines[prefix]) prefix++;
  while (suffix < common - prefix && old[old.length - 1 - suffix].line === lines[lines.length - 1 - suffix]) suffix++;

  const paragraphs = [lines[0]];
  for (let i = 1; i < lines.length; i++) {
    let original: number | undefined;
    if (old.length === lines.length) original = i;
    else if (i >= lines.length - suffix) original = old.length - (lines.length - i);
    else if (i <= prefix && i < old.length - suffix) original = i;
    if (original !== undefined && old[original]?.soft) paragraphs[paragraphs.length - 1] += '\n' + lines[i];
    else paragraphs.push(lines[i]);
  }
  return paragraphs;
}

function replaceParagraphText(p: Element, text: string, reuseRuns: boolean) {
  if (reuseRuns && paragraphText(p) === text) return;
  const doc = p.ownerDocument;
  const runs = xmlElements(p).filter(n => n.namespaceURI === ns.a && ['r','br','fld'].includes(n.localName));
  const tokens = runs.map(r => r.localName === 'br' ? '\n' : child(r,'t')?.textContent ?? '');
  let first = 0, last = runs.length, from = 0, to = text.length;
  // An empty text cache can still display a live field in Office.
  if (reuseRuns && text.length) {
    while (first < last && text.startsWith(tokens[first],from)) from += tokens[first++].length;
    while (last > first && to-from >= tokens[last-1].length && text.endsWith(tokens[last-1],to)) to -= tokens[--last].length;
  }
  const props = child(runs[first] ?? runs[first-1], 'rPr');
  for (const old of runs.slice(first,last)) p.removeChild(old);
  if (from === to && (first || last < runs.length)) return;
  const before = runs[last] ?? child(p, 'endParaRPr') ?? null;
  for (const [i, line] of text.slice(from,to).split('\n').entries()) {
    if (i) p.insertBefore(doc.createElementNS(ns.a, 'a:br'), before);
    const run = doc.createElementNS(ns.a, 'a:r');
    if (props) {
      const copied = props.cloneNode(true) as Element;
      // A link on deleted text must not be transferred to newly typed text.
      for (const link of xmlElements(copied).filter(n => n.localName === 'hlinkClick' || n.localName === 'hlinkMouseOver')) copied.removeChild(link);
      run.appendChild(copied);
    }
    const value = doc.createElementNS(ns.a, 'a:t');
    value.textContent = line;
    run.appendChild(value);
    p.insertBefore(run, before);
  }
}

/** Rewrite only the speaker text in the original notes page; the page also holds printable artwork. */
export async function patchNotesBody(zip: JSZip, part: string, text: string) {
  const doc = await readXml(zip, part);
  const boxes = Array.from(doc.getElementsByTagNameNS(ns.p,'sp')).filter(s => descendant(s,'ph')?.getAttribute('type') === 'body');
  if (boxes.length !== 1) return false;
  const body = child(boxes[0],'txBody');
  if (!body) return false;
  const old = xmlElements(body).filter(p => p.namespaceURI === ns.a && p.localName === 'p');
  const oldText = old.map(paragraphText);
  const paragraphs = editedParagraphs(oldText, text);
  let start = 0, end = 0;
  const common = text.length ? Math.min(old.length, paragraphs.length) : 0;
  while (start < common && oldText[start] === paragraphs[start]) start++;
  while (end < common-start && oldText[old.length-1-end] === paragraphs[paragraphs.length-1-end]) end++;
  const before = old[old.length-end] ?? null;
  const changed = old.slice(start,old.length-end);
  for (const [i,value] of paragraphs.slice(start,paragraphs.length-end).entries()) {
    const template = changed[Math.min(i,changed.length-1)] ?? old[start-1] ?? before;
    const p = template ? template.cloneNode(true) as Element : doc.createElementNS(ns.a, 'a:p');
    replaceParagraphText(p,value,text.length > 0 && i < changed.length);
    body.insertBefore(p,before);
  }
  for (const p of changed) body.removeChild(p);
  zip.file(part,serializeXml(doc));
  return true;
}
