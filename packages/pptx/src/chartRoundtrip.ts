import type JSZip from 'jszip';
import type { JSZipObject } from 'jszip';
import { chartSeriesKind, chartSeriesMarkers, type Chart } from '@suslide/document';
import { referenceCount, loadPptx, ns, readXml, relationships, resolvePart, serializeXml } from './archive.ts';
import { readOfficeEntry, xmlChildren as children, xmlChild as child, xmlDescendant as descendant, xmlElements } from './officeXml.ts';

const chartNamespace = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const sheetNamespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
type CellUpdate = { sheet: string; address: string; value: string | number };
function columnNumber(name: string) { return [...name].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0); }
function columnName(value: number) { let name = ''; for (; value > 0; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + (value - 1) % 26) + name; return name; }
function range(formula: string, values: (string | number)[]): CellUpdate[] | null {
  const match = /^(?:'((?:[^']|'')+)'|([^'!]+))!\$?([A-Z]{1,3})\$?([1-9]\d*)(?::\$?([A-Z]{1,3})\$?([1-9]\d*))?$/.exec(formula.trim());
  if (!match) return null;
  const sheet = (match[1] ?? match[2]).replaceAll("''", "'"), x1 = columnNumber(match[3]), y1 = Number(match[4]), x2 = columnNumber(match[5] ?? match[3]), y2 = Number(match[6] ?? match[4]);
  if (/[\[\]]/.test(sheet) || x2 < x1 || y2 < y1 || x2 > 16384 || y2 > 1048576 || x1 !== x2 && y1 !== y2 || (x2 - x1 + 1) * (y2 - y1 + 1) !== values.length) return null;
  return values.map((value, i) => ({ sheet, address: columnName(x1 === x2 ? x1 : x1 + i) + (y1 === y2 ? y1 : y1 + i), value }));
}
function setFill(doc: Document, parent: Element, color: string | undefined) {
  for (const fill of xmlElements(parent).filter(n => ['solidFill', 'noFill', 'gradFill', 'pattFill', 'blipFill'].includes(n.localName))) parent.removeChild(fill);
  if (!color) return;
  const fill = doc.createElementNS(ns.a, 'a:solidFill'), rgb = doc.createElementNS(ns.a, 'a:srgbClr');
  rgb.setAttribute('val', color.slice(1)); fill.appendChild(rgb); parent.insertBefore(fill, parent.firstChild);
}
function usesColor(owner: Element | undefined, expected: string, palette: string[]) {
  const fill = child(owner, 'solidFill'), value = xmlElements(fill)[0]; if (!value) return false;
  if (xmlElements(value).some(e => e.localName !== 'alpha' || e.getAttribute('val') !== '100000')) return false;
  const scheme = /^accent([1-6])$/.exec(value.getAttribute('val') ?? '');
  const color = value.localName === 'srgbClr' ? '#' + value.getAttribute('val') : scheme ? palette[Number(scheme[1]) - 1] : undefined;
  return color?.toLowerCase() === expected.toLowerCase();
}

/** Change chart caches and their workbook cells without replacing the animated drawing object. */
export async function patchNativeChartData(zip: JSZip, slidePart: string, frame: Element, before: Chart, after: Chart, referenceTargets: WeakMap<JSZipObject,string[]>): Promise<boolean> {
  if (before.series.length !== after.series.length || before.series.some((s, i) => s.id !== after.series[i].id || chartSeriesKind(before, i) !== chartSeriesKind(after, i) || chartSeriesMarkers(before, i) !== chartSeriesMarkers(after, i))) return false;
  const reference = descendant(frame, 'chart')?.getAttributeNS(ns.r, 'id'), relation = (await relationships(zip, slidePart)).find(r => r.id === reference && !r.external && r.type.endsWith('/chart'));
  if (!relation || Array.from(frame.ownerDocument.getElementsByTagNameNS(chartNamespace, 'chart')).filter(n => n.getAttributeNS(ns.r, 'id') === reference).length !== 1) return false;
  const part = resolvePart(slidePart, relation.target);
  if (await referenceCount(zip, part, referenceTargets) !== 1) return false;
  const doc = await readXml(zip, part), plot = descendant(doc, 'plotArea'), types = xmlElements(plot).filter(n => n.localName.endsWith('Chart')), series = types.flatMap(t => children(t, 'ser'));
  if (series.length !== after.series.length || types.some(t => !['barChart', 'lineChart', 'pieChart'].includes(t.localName)) || (before.options.kind === 'combo' ? types.length !== 2 : types.length !== 1)) return false;
  const updates: CellUpdate[] = [], protectedCells = new Set<string>(), expectedValues = new Map<string, string | number>();
  const key = (cell: CellUpdate) => cell.sheet + '!' + cell.address;
  for (const [index, s] of series.entries()) {
    const cat = child(s, 'cat'), formula = descendant(cat, 'f')?.textContent;
    if (formula) {
      const cells = range(formula, after.categories); if (!cells) return false;
      cells.forEach(c => protectedCells.add(key(c)));
    }
    const valueFormula = descendant(child(s, 'val'), 'f')?.textContent;
    if (valueFormula) {
      const cells = range(valueFormula, after.series[index].values); if (!cells) return false;
      for (const cell of cells) {
        const previous = expectedValues.get(key(cell));
        if (previous !== undefined && previous !== cell.value) return false;
        expectedValues.set(key(cell), cell.value);
      }
    }
  }
  function updateCache(owner: Element | undefined, oldValues: (string | number)[], values: (string | number)[]) {
    const cache = descendant(owner, 'numCache') ?? descendant(owner, 'strCache') ?? descendant(owner, 'multiLvlStrCache') ?? descendant(owner, 'numLit') ?? descendant(owner, 'strLit');
    if (!cache) return false;
    const pointContainer = cache.localName === 'multiLvlStrCache' ? child(cache, 'lvl') : cache;
    if (!pointContainer) return false;
    const points = children(pointContainer, 'pt'), indices = points.map(p => Number(p.getAttribute('idx')));
    if (points.length !== values.length || new Set(indices).size !== values.length || indices.some(i => !Number.isInteger(i) || i < 0 || i >= values.length)) return false;
    const formula = descendant(owner, 'f')?.textContent;
    if (formula) {
      const cells = range(formula, values);
      if (!cells) return false;
      const changed = cells.filter((c, index) => c.value !== oldValues[index]);
      if (changed.some(c => protectedCells.has(key(c)) || owner?.localName === 'tx' && expectedValues.has(key(c)))) return false;
      updates.push(...changed);
    }
    for (const point of points) {
      const value = child(point,'v'), index = Number(point.getAttribute('idx'));
      if (!value) return false;
      if (values[index] !== oldValues[index]) value.textContent = String(values[index]);
    }
    return true;
  }
  for (const [i, s] of series.entries()) {
    const old = before.series[i], next = after.series[i], kind = chartSeriesKind(after, i);
    if (old.values.some((value, index) => value !== next.values[index]) && !updateCache(child(s, 'val'), old.values, next.values)) return false;
    if (old.name !== next.name) {
      const title = child(s, 'tx'), literal = child(title, 'v');
      if (literal) literal.textContent = next.name;
      else if (!updateCache(title, [old.name], [next.name])) return false;
    }
    if (old.color !== next.color && kind !== 'pie') {
      let props = child(s, 'spPr'); if (!props) { props = doc.createElementNS(chartNamespace, 'c:spPr'); s.insertBefore(props, child(s, 'invertIfNegative') ?? child(s, 'marker') ?? child(s, 'explosion') ?? child(s, 'dPt') ?? child(s, 'dLbls') ?? child(s, 'cat') ?? child(s, 'val') ?? null); }
      if (kind === 'line') {
        const marker = child(child(s, 'marker'), 'spPr'), previous = old.color ?? before.options.colors[i % before.options.colors.length], color = next.color ?? after.options.colors[i % after.options.colors.length];
        for (const owner of [props, marker, child(marker, 'ln')]) if (owner && usesColor(owner, previous, before.options.colors)) setFill(doc, owner, color);
        let line = child(props, 'ln'); if (!line) { line = doc.createElementNS(ns.a, 'a:ln'); props.insertBefore(line, child(props, 'effectLst') ?? child(props, 'effectDag') ?? null); } props = line;
      }
      setFill(doc, props, next.color ?? after.options.colors[i % after.options.colors.length]);
    }
    for (let point = 0; point < after.categories.length; point++) {
      if (old.pointColors?.[point] === next.pointColors?.[point]) continue;
      const color = next.pointColors?.[point] ?? undefined;
      let entry = children(s, 'dPt').find(p => child(p, 'idx')?.getAttribute('val') === String(point));
      if (!entry && color) {
        entry = doc.createElementNS(chartNamespace, 'c:dPt'); const index = doc.createElementNS(chartNamespace, 'c:idx'); index.setAttribute('val', String(point)); entry.appendChild(index);
        s.insertBefore(entry, child(s, 'dLbls') ?? child(s, 'cat') ?? child(s, 'val') ?? null);
      }
      if (!entry) continue;
      let marker = child(entry, 'marker'), props = child(entry, 'spPr') ?? child(marker, 'spPr');
      if (!props && color) {
        if (kind === 'line' && !marker) { marker = doc.createElementNS(chartNamespace, 'c:marker'); entry.insertBefore(marker, child(entry, 'bubble3D') ?? child(entry, 'explosion') ?? child(entry, 'extLst') ?? null); }
        props = doc.createElementNS(chartNamespace, 'c:spPr'); (marker ?? entry).appendChild(props);
      }
      if (props) { setFill(doc, props, color); if (!xmlElements(props).length) props.parentNode!.removeChild(props); }
      if (marker && !xmlElements(marker).length) entry.removeChild(marker);
      if (xmlElements(entry).every(n => n.localName === 'idx')) s.removeChild(entry);
    }
    if (kind !== 'pie' && old.pointColors?.some(Boolean) && !next.pointColors?.some(Boolean)) {
      const group = s.parentNode as Element | null;
      if (group && children(group, 'ser').length === 1) {
        const vary = child(group, 'varyColors');
        if (vary && ['1', 'true'].includes(vary.getAttribute('val') ?? '')) vary.setAttribute('val', '0');
      }
    }
  }
  let workbookPart: string | undefined, workbookBytes: Uint8Array | undefined;
  if (updates.length) {
    const extNode = descendant(doc, 'externalData');
    const chartRels = await relationships(zip, part);
    const hasWorkbookLink = Boolean(extNode) || chartRels.some(r => r.type.endsWith('/package') || r.type.endsWith('/oleObject') || (r.external && !r.type.endsWith('/hyperlink')));
    if (hasWorkbookLink) {
      const extId = extNode?.getAttributeNS(ns.r, 'id'), workbookRelation = chartRels.find(r => r.id === extId && !r.external && r.type.endsWith('/package'));
      if (!workbookRelation) return false;
      workbookPart = resolvePart(part, workbookRelation.target);
      if (!workbookPart.endsWith('.xlsx') || await referenceCount(zip, workbookPart, referenceTargets) !== 1) return false;
      const book = await loadPptx(await readOfficeEntry(zip.file(workbookPart)!, 25 * 1024 * 1024)), root = (await relationships(book, '')).find(r => !r.external && r.type.endsWith('/officeDocument'));
      if (!root) return false;
      const bookPart = resolvePart('', root.target), workbook = await readXml(book, bookPart), rels = await relationships(book, bookPart), sheets = new Map<string, { part: string; doc: Document }>(), written = new Map<string, string | number>();
      for (const update of updates) {
        const address = key(update), previous = written.get(address);
        if (previous !== undefined && previous !== update.value) return false;
        written.set(address, update.value);
        let sheet = sheets.get(update.sheet);
        if (!sheet) {
          const entry = children(descendant(workbook, 'sheets'), 'sheet').find(n => n.getAttribute('name') === update.sheet), rel = rels.find(r => r.id === entry?.getAttributeNS(ns.r, 'id') && !r.external && r.type.endsWith('/worksheet'));
          if (!rel) return false;
          const part = resolvePart(bookPart, rel.target); sheet = { part, doc: await readXml(book, part) }; sheets.set(update.sheet, sheet);
        }
        const cell = Array.from(sheet.doc.getElementsByTagNameNS(sheetNamespace, 'c')).find(n => n.getAttribute('r') === update.address);
        // Formula-backed or missing cells need a fuller workbook editor; do not replace them silently.
        if (!cell || child(cell, 'f')) return false;
        for (const old of xmlElements(cell).filter(n => ['v', 'is'].includes(n.localName))) cell.removeChild(old);
        if (typeof update.value === 'number') { cell.removeAttribute('t'); const v = sheet.doc.createElementNS(sheetNamespace, 'v'); v.textContent = String(update.value); cell.appendChild(v); }
        else { cell.setAttribute('t', 'inlineStr'); const str = sheet.doc.createElementNS(sheetNamespace, 'is'), text = sheet.doc.createElementNS(sheetNamespace, 't'); text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve'); text.textContent = update.value; str.appendChild(text); cell.appendChild(str); }
      }
      for (const sheet of sheets.values()) book.file(sheet.part, serializeXml(sheet.doc));
      workbookBytes = await book.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    }
  }
  if (workbookPart && workbookBytes) zip.file(workbookPart, workbookBytes);
  zip.file(part, serializeXml(doc));
  return true;
}
