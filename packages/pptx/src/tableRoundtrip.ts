import type { Element as DeckElement, Table } from '@suslide/document';
import { ns, serializeXml } from './archive.ts';
import { containsOfficeMath, isAlternateContent } from './officeMath.ts';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant, xmlElements } from './officeXml.ts';

const transientRunAttrs = new Set(['lang', 'altLang', 'dirty', 'err', 'smtClean', 'noProof']);

export function onlyTableCellTextChanged(
  before: DeckElement,
  after: DeckElement,
  same: (a: unknown, b: unknown) => boolean,
): boolean {
  if (before.type !== 'table' || after.type !== 'table' || !before.table || !after.table) return false;
  if (!same({ ...before, table: after.table }, after)) return false;
  if (!same(before.table.options, after.table.options) || !same(before.table.columns, after.table.columns)) return false;
  if (before.table.rows.length !== after.table.rows.length) return false;
  let sawTextDiff = false;
  for (let r = 0; r < before.table.rows.length; r++) {
    const oldRow = before.table.rows[r], newRow = after.table.rows[r];
    if (oldRow.id !== newRow.id || Math.abs(oldRow.height - newRow.height) > 1e-6 || oldRow.cells.length !== newRow.cells.length) {
      return false;
    }
    for (let c = 0; c < oldRow.cells.length; c++) {
      const oldCell = oldRow.cells[c], newCell = newRow.cells[c];
      if (oldCell.id !== newCell.id || !same(oldCell.style, newCell.style)) return false;
      if (oldCell.text !== newCell.text) sawTextDiff = true;
    }
  }
  return sawTextDiff;
}

function visualRunSignature(rPr: globalThis.Element | undefined): string {
  if (!rPr) return '';
  const attrs = Array.from(rPr.attributes)
    .filter(a => !transientRunAttrs.has(a.localName) && !transientRunAttrs.has(a.name))
    .map(a => `${a.name}=${a.value}`)
    .sort()
    .join(';');
  const kids = xmlElements(rPr).map(e => serializeXml(e)).join('');
  return `${attrs}|${kids}`;
}

function cloneAsRunProps(doc: Document, source: globalThis.Element | undefined, targetTag: 'rPr' | 'endParaRPr'): globalThis.Element | undefined {
  if (!source) return undefined;
  if (source.namespaceURI === ns.a && source.localName === targetTag) {
    return source.cloneNode(true) as globalThis.Element;
  }
  const copy = doc.createElementNS(ns.a, `a:${targetTag}`);
  for (const attr of Array.from(source.attributes)) {
    copy.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
  }
  for (const member of xmlElements(source)) {
    copy.appendChild(doc.importNode(member, true));
  }
  return copy;
}

function extractPlainCellText(paragraphs: globalThis.Element[]): string {
  return paragraphs
    .map(p => {
      let line = '';
      for (const item of xmlElements(p)) {
        if (item.localName === 'br') line += '\n';
        else if (item.localName === 'r') line += child(item, 't')?.textContent ?? '';
      }
      return line.replace(/\r\n?|\v/g, '\n');
    })
    .join('\n');
}

/**
 * Patch changed cell plain texts in-place on <a:tbl>, preserving object IDs, slide animations,
 * borders/fills/grid, and untouched cells. Rejects merges, formulas, links, fields, and mixed rich runs.
 */
export function patchNativeTableText(node: globalThis.Element, before: Table, after: Table): boolean {
  if (node.localName !== 'graphicFrame') return false;
  const tbl = descendant(node, 'tbl');
  if (!tbl) return false;
  const xmlRows = children(tbl, 'tr');
  const xmlCols = children(child(tbl, 'tblGrid'), 'gridCol');
  if (xmlRows.length !== after.rows.length || xmlCols.length !== after.columns.length) return false;

  for (const xmlRow of xmlRows) {
    const xmlCells = children(xmlRow, 'tc');
    if (xmlCells.length !== xmlCols.length) return false;
    for (const tc of xmlCells) {
      if (
        Number(tc.getAttribute('gridSpan') ?? '1') !== 1 ||
        Number(tc.getAttribute('rowSpan') ?? '1') !== 1 ||
        ['1', 'true'].includes(tc.getAttribute('hMerge') ?? '') ||
        ['1', 'true'].includes(tc.getAttribute('vMerge') ?? '')
      ) {
        return false;
      }
    }
  }

  const doc = node.ownerDocument;
  const mutations: (() => void)[] = [];

  for (let r = 0; r < after.rows.length; r++) {
    const xmlCells = children(xmlRows[r], 'tc');
    for (let c = 0; c < after.columns.length; c++) {
      const oldCell = before.rows[r].cells[c], nextCell = after.rows[r].cells[c];
      if (oldCell.text === nextCell.text) continue;

      const tc = xmlCells[c];
      const body = child(tc, 'txBody');
      if (!body) return false;
      if (
        containsOfficeMath(tc) ||
        isAlternateContent(tc) ||
        tc.getElementsByTagNameNS('*', 'AlternateContent').length > 0 ||
        descendant(tc, 'hlinkClick') ||
        descendant(tc, 'hlinkMouseOver')
      ) {
        return false;
      }

      const ps = children(body, 'p');
      if (!ps.length) return false;
      let firstPPrSig: string | undefined;
      const allRuns: globalThis.Element[] = [];
      const nonEmptyRuns: globalThis.Element[] = [];

      for (const [pIdx, p] of ps.entries()) {
        const pp = child(p, 'pPr');
        if (pp && xmlElements(pp).some(e => ['buChar', 'buAutoNum', 'buBlip'].includes(e.localName))) {
          return false;
        }
        const pPrSig = pp ? serializeXml(pp) : '';
        if (pIdx === 0) firstPPrSig = pPrSig;
        else if (pPrSig !== firstPPrSig) return false;

        for (const el of xmlElements(p)) {
          if (el.namespaceURI !== ns.a || !['pPr', 'r', 'br', 'endParaRPr'].includes(el.localName)) {
            return false;
          }
          if (el.localName === 'r') {
            allRuns.push(el);
            if ((child(el, 't')?.textContent ?? '').length > 0) nonEmptyRuns.push(el);
          }
        }
      }

      if (extractPlainCellText(ps) !== oldCell.text) return false;

      if (nonEmptyRuns.length > 1) {
        const expectedSig = visualRunSignature(child(nonEmptyRuns[0], 'rPr'));
        for (let i = 1; i < nonEmptyRuns.length; i++) {
          if (visualRunSignature(child(nonEmptyRuns[i], 'rPr')) !== expectedSig) return false;
        }
      }

      const templatePPr = child(ps[0], 'pPr');
      const templateRPrSource = child(nonEmptyRuns[0] ?? allRuns[0], 'rPr') ?? child(ps[0], 'endParaRPr');
      const templateEndRPrSource = child(ps[0], 'endParaRPr') ?? templateRPrSource;
      const nextLines = nextCell.text.replace(/\r\n?|\v/g, '\n').split('\n');

      mutations.push(() => {
        const anchorBefore = ps[0];
        for (const line of nextLines) {
          const pNode = doc.createElementNS(ns.a, 'a:p');
          if (templatePPr) pNode.appendChild(templatePPr.cloneNode(true));
          if (line.length > 0) {
            const rNode = doc.createElementNS(ns.a, 'a:r');
            const rPr = cloneAsRunProps(doc, templateRPrSource, 'rPr');
            if (rPr) rNode.appendChild(rPr);
            const tNode = doc.createElementNS(ns.a, 'a:t');
            if (/^\s|\s$|\s{2}/u.test(line)) {
              tNode.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
            }
            tNode.textContent = line;
            rNode.appendChild(tNode);
            pNode.appendChild(rNode);
            if (child(ps[0], 'endParaRPr')) {
              pNode.appendChild(child(ps[0], 'endParaRPr')!.cloneNode(true));
            }
          } else {
            const endPr = cloneAsRunProps(doc, templateEndRPrSource, 'endParaRPr');
            if (endPr) pNode.appendChild(endPr);
          }
          body.insertBefore(pNode, anchorBefore);
        }
        for (const oldP of ps) body.removeChild(oldP);
      });
    }
  }

  if (!mutations.length) return false;
  for (const run of mutations) run();
  return true;
}
