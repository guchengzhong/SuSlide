import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Element } from '@xmldom/xmldom';
import arimoSubsets from '@fontsource/arimo/unicode.json' with { type: 'json' };
import notoSubsets from '@fontsource/noto-sans-sc/unicode.json' with { type: 'json' };
import metrics from '../../../packages/document/src/fontMetrics.json' with { type: 'json' };
import { fontDirectory } from './fonts.ts';

const noto = 'Noto Sans SC';
const arimo = 'Arimo';
const svgNamespace = 'http://www.w3.org/2000/svg';
const subsets = new Map<string, { prefix: string; italicFace: boolean }>();

// Fontsource lists the Unicode ranges of each shipped partition.
function indexFonts(name: 'arimo' | 'noto-sans-sc', ranges: Record<string, string>, bundled: string, widths: object) {
  const directory = fileURLToPath(new URL('./files/', import.meta.resolve(`@fontsource/${name}/package.json`)));
  const faces = new Map<number, string>();
  for (const [subset, coverage] of Object.entries(ranges)) {
    const face = name + '-' + subset.replace(/[\[\]]/g, '');
    subsets.set(face, { prefix: path.join(directory, face), italicFace: name === 'arimo' });
    for (const range of coverage.split(',')) {
      const [first, last] = range.slice(2).split('-').map(hex => Number.parseInt(hex, 16));
      for (let code = first; code <= (last ?? first); code++) faces.set(code, face);
    }
  }
  for (const code of Object.keys(widths)) faces.set(Number(code), bundled);
  return faces;
}

const arimoFaces = indexFonts('arimo', arimoSubsets, arimo, metrics['Arimo-Regular'].widths);
const notoFaces = indexFonts('noto-sans-sc', notoSubsets, noto, metrics['NotoSansSC-Regular'].widths);

function isArimo(family: string) {
  return /^(arimo|arial)$/i.test(family.split(',')[0].trim().replace(/^["']|["']$/g, ''));
}

function setTextFonts(element: Element, inheritedFamily: string) {
  const family = element.getAttribute('font-family') || inheritedFamily;
  const latin = isArimo(family);
  const children = Array.from(element.childNodes);
  for (const child of children) {
    if (child.nodeType === 1) {
      setTextFonts(child as Element, family);
      continue;
    }
    if (child.nodeType !== 3 && child.nodeType !== 4) continue;
    const runs: { face: string; text: string }[] = [];
    for (const char of child.nodeValue ?? '') {
      const code = char.codePointAt(0)!;
      const face = (latin ? arimoFaces.get(code) : undefined) ?? notoFaces.get(code) ?? arimoFaces.get(code) ?? noto;
      const last = runs.at(-1);
      if (last?.face === face) last.text += char;
      else runs.push({ face, text: char });
    }
    if (runs.length === 1 && children.length === 1) {
      element.setAttribute('font-family', runs[0].face);
    } else if (runs.length) {
      const doc = element.ownerDocument!;
      for (const run of runs) {
        const span = doc.createElementNS(svgNamespace, 'tspan');
        span.setAttribute('font-family', run.face);
        span.appendChild(doc.createTextNode(run.text));
        element.insertBefore(span, child);
      }
      element.removeChild(child);
    }
  }
}

// Work on the parsed SVG so image data stays on its original DOM node.
export function preparePdfFonts(root: Element): void {
  for (const text of Array.from(root.getElementsByTagName('text'))) {
    let parent = text.parentElement;
    while (parent && !parent.hasAttribute('font-family')) parent = parent.parentElement;
    setTextFonts(text, parent?.getAttribute('font-family') || noto);
  }
}

export function pdfFontCallback(family: string, bold: boolean, italic: boolean, options: { fauxItalic: boolean }): string {
  const subset = subsets.get(family);
  if (subset) {
    options.fauxItalic = italic && !subset.italicFace;
    // The WOFF subsets retain glyph outlines when PDFKit embeds them for PDFium.
    return subset.prefix + '-' + (bold ? 700 : 400) + '-' + (italic && subset.italicFace ? 'italic' : 'normal') + '.woff';
  }
  const latin = isArimo(family);
  options.fauxItalic = italic && !latin;
  return path.join(fontDirectory, (latin ? arimo : 'NotoSansSC') + '-' + (bold ? 'Bold' : 'Regular') + (italic && latin ? 'Italic' : '') + '.ttf');
}
