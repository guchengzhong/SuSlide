import type { Deck, Dependency, Element, Operation, Slide } from './index.ts';
import { footerOptions, defaultFooter } from './footer.ts';
import { imageOptions } from './image.ts';
import { tableGeometry } from './table.ts';
import { resolveGeometry } from './connectors.ts';

function elementValue(element: Element) {
  const { version, fieldVersions, image, table, chart, ...value } = element;
  const options = imageOptions(element);
  const customImage = element.type === 'image' && (options.fit !== 'stretch' || options.crop.x !== 0 || options.crop.y !== 0 || options.crop.width !== 1 || options.crop.height !== 1);
  return { ...value, ...(chart ? { chart: { ...chart, series: chart.series.map(({ version, ...s }) => s) } } : {}), ...(table ? { table: { ...table, rows: table.rows.map(r => ({ ...r, cells: r.cells.map(({ version, fieldVersions, ...cell }) => ({ ...cell, style: cell.style ?? {} })) })) } } : {}), locked: Boolean(element.locked), hidden: Boolean(element.hidden), paragraphs: element.paragraphs ?? null, ...(customImage ? { image: options } : {}),
    style: { textOverflow: 'clip', shadow: null, fillOpacity: 1, strokeOpacity: 1, italic: false, underline: false, lineHeight: 1.2, valign: element.type === 'table' ? 'middle' : 'top', ...element.style } };
}
const groupValue = (group: NonNullable<Slide['groups']>[number]) => ({ id: group.id, name: group.name, objectIds: [...group.objectIds].sort() });
const groupsValue = (slide: Slide) => (slide.groups ?? []).map(groupValue).sort((a, b) => a.id.localeCompare(b.id));
function slideValue(slide: Slide) {
  return { id: slide.id, name: slide.name, background: slide.background, ...(slide.notes ? { notes: slide.notes } : {}), ...(slide.themeBackground !== undefined ? { themeBackground: slide.themeBackground } : {}), ...(slide.layout ? { layout: slide.layout } : {}), elements: slide.elements.map(elementValue), groups: groupsValue(slide) };
}

/** Content fingerprints exclude monotonically increasing revision counters. */
export function dependencyValue(deck: Deck, dependency: Pick<Dependency, 'targetId' | 'field'>): unknown {
  const { targetId, field } = dependency;
  if (targetId === deck.id) {
    if (field === 'all') return { id: deck.id, title: deck.title, pageSize: deck.pageSize, slides: deck.slides.map(slideValue), ...(deck.theme ? { theme: deck.theme } : {}), ...(deck.logo ? { logo: deck.logo } : {}), ...(JSON.stringify(footerOptions(deck)) !== JSON.stringify(defaultFooter) ? { footer: footerOptions(deck) } : {}) };
    if (field === 'logo') return deck.logo ?? null;
    if (field === 'theme') return deck.theme ?? null;
    if (field === 'footer') return footerOptions(deck);
    if (field === 'title') return deck.title;
    if (field === 'slides') return deck.slides.map(slide => slide.id);
  }
  for (const slide of deck.slides) {
    if (slide.id === targetId) {
      if (field === 'all') return slideValue(slide);
      if (field === 'background') return slide.themeBackground === undefined ? slide.background : { background: slide.background, themeBackground: slide.themeBackground };
      if (field === 'name') return slide.name;
      if (field === 'notes') return slide.notes ?? '';
      if (field === 'elements') return slide.elements.map(e => e.id);
      if (field === 'layout') return slide.layout ?? null;
      if (field === 'groups') return groupsValue(slide);
    }
    const group = slide.groups?.find(g => g.id === targetId);
    if (group && field === 'all') return groupValue(group);
    const element = slide.elements.find(e => e.id === targetId);
    if (!element) {
      for (const chart of slide.elements) { const s = chart.chart?.series.find(s => s.id === targetId); if (s && (field === 'all' || field === 'data')) { const { version, ...data } = s; return data; } }
      for (const table of slide.elements) for (const row of table.table?.rows ?? []) {
        const cell = row.cells.find(c => c.id === targetId); if (!cell) continue;
        if (field === 'text') return cell.text;
        if (field === 'style') return cell.style ?? {};
        if (field === 'all') return { id: cell.id, text: cell.text, style: cell.style ?? {} };
      }
      continue;
    }
    if (field === 'all') return elementValue(element);
    if (field === 'text') return { text: element.text, paragraphs: element.paragraphs ?? null };
    if (field === 'style') return elementValue(element).style;
    if (field === 'table' && element.table) return { columns: element.table.columns, rows: element.table.rows.map(r => ({ id: r.id, height: r.height, cells: r.cells.map(c => c.id) })), options: element.table.options };
    if (field === 'chart' && element.chart) return { categories: element.chart.categories, seriesIds: element.chart.series.map(s => s.id), options: element.chart.options };
    if (field === 'connector') return element.connector;
    if (field === 'geometry') return element.table ? { ...element.geometry, displayHeight: tableGeometry(element).height } : resolveGeometry(slide, element);
    if (field === 'state') return { locked: Boolean(element.locked), hidden: Boolean(element.hidden) };
    if (field === 'image') return { assetId: element.assetId ?? null, ...(element.emptyImage ? { emptyImage: true } : {}), ...imageOptions(element) };
  }
  return undefined;
}

export function operationAffectsDependency(deck: Deck, op: Operation, dependency: Dependency): boolean {
  const { targetId, field } = dependency;
  const slide = deck.slides.find(s => s.id === targetId || s.elements.some(e => e.id === targetId || e.chart?.series.some(s => s.id === targetId) || e.table?.rows.some(r => r.cells.some(c => c.id === targetId))) || s.groups?.some(g => g.id === targetId));
  const element = slide?.elements.find(e => e.id === targetId);
  if (element?.connector && (field === 'all' || field === 'geometry')) {
    if (op.type === 'setConnector' && op.objectId === targetId) return true;
    for (const endpoint of [element.connector.start, element.connector.end]) if ('objectId' in endpoint && operationAffectsDependency(deck, op, { targetId: endpoint.objectId, field: 'geometry', version: 1 })) return true;
  }
  if (field === 'all' && targetId === deck.id) return true;
  if (op.type === 'applyLayout') return Boolean(slide && slide.id === op.slideId) && ['all', 'layout', 'geometry', 'style', 'elements'].includes(field);
  if (op.type === 'setTheme') return (field === 'theme' && targetId === deck.id) || (op.applyToContent !== false && Boolean(slide) && (['style', 'table', 'chart', 'background', 'all'].includes(field) || field === 'geometry' && Boolean(element?.table)));
  if (op.type === 'setChartSeries' && op.seriesId === targetId) return field === 'all' || field === 'data';
  if (op.type === 'setChartData' && slide?.elements.find(e => e.id === op.objectId)?.chart?.series.some(s => s.id === targetId)) return true;
  if ((op.type === 'deleteElement' || op.type === 'addElement') && slide?.elements.find(e => e.id === ('objectId' in op ? op.objectId : op.element.id))?.chart?.series.some(s => s.id === targetId)) return true;
  if (op.type === 'setTableCells') { const cell = op.cells.find(c => c.cellId === targetId); if (cell) return field === 'all' || field === 'text' && cell.text !== undefined || field === 'style' && cell.style !== undefined; }
  if (op.type === 'setTableCell' && op.cellId === targetId) return field === 'all' || field === 'text' && op.text !== undefined || field === 'style' && op.style !== undefined;
  if (op.type === 'deleteTableRow' || op.type === 'deleteTableColumn' || op.type === 'insertTableRow' || op.type === 'insertTableColumn') {
    const element = slide?.elements.find(e => e.id === op.objectId), t = element?.table;
    if (field === 'table' && targetId === op.objectId) return true;
    if (targetId !== op.objectId) {
      if (op.type === 'insertTableRow' && op.row.cells.some(c => c.id === targetId) || op.type === 'insertTableColumn' && op.cells.some(c => c.id === targetId)) return true;
      if (op.type === 'deleteTableRow' && t?.rows.find(r => r.id === op.rowId)?.cells.some(c => c.id === targetId) || op.type === 'deleteTableColumn' && t?.rows.some(r => r.cells[t.columns.findIndex(c => c.id === op.columnId)]?.id === targetId)) return true;
    }
  }
  if ((op.type === 'deleteElement' || op.type === 'addElement') && slide?.elements.find(e => e.id === ('objectId' in op ? op.objectId : op.element.id))?.table?.rows.some(r => r.cells.some(c => c.id === targetId))) return true;
  if (op.type === 'addSlide' || op.type === 'deleteSlide') return (field === 'slides' && targetId === deck.id) || slide?.id === op.slideId;
  if (field === 'slides') return targetId === deck.id && op.type === 'reorderSlides';
  if (field === 'logo') return targetId === deck.id && op.type === 'setLogo';
  if (field === 'footer') return targetId === deck.id && op.type === 'setFooter';
  if (field === 'title') return targetId === deck.id && op.type === 'renameDeck';
  if (field === 'all') {
    if ('slideId' in op && op.slideId === targetId) return true;
    if ('objectId' in op && op.objectId === targetId) return true;
    if ('groupId' in op && op.groupId === targetId) return true;
    return op.type === 'addElement' && op.element.id === targetId;
  }
  if (!('slideId' in op)) return false;
  if (field === 'elements') return op.slideId === targetId && ['addElement', 'deleteElement', 'reorderElements', 'groupElements'].includes(op.type);
  if (field === 'layout') return op.slideId === targetId && op.type === 'setLayout';
  if (field === 'groups') return op.slideId === targetId && ['groupElements', 'ungroupElements'].includes(op.type);
  if (field === 'name') return op.slideId === targetId && op.type === 'renameSlide';
  if (field === 'notes') return op.slideId === targetId && op.type === 'setNotes';
  if (field === 'background') return op.slideId === targetId && op.type === 'setBackground';
  if (op.type === 'addElement' && op.element.id === targetId) return true;
  if (!('objectId' in op) || op.objectId !== targetId) return false;
  if (op.type === 'deleteElement') return true;
  if (field === 'chart') return op.type === 'setChartData' || op.type === 'setChartOptions';
  if (field === 'geometry' && slide?.elements.find(e => e.id === targetId)?.table && ['setTableCell', 'setTableCells', 'setTableOptions', 'setTableGrid', 'insertTableRow', 'deleteTableRow', 'insertTableColumn', 'deleteTableColumn', 'setStyle'].includes(op.type)) return true;
  return field === 'text' ? op.type === 'setText' || op.type === 'setRichText'
    : field === 'table' ? ['setTableOptions', 'setTableGrid', 'insertTableRow', 'deleteTableRow', 'insertTableColumn', 'deleteTableColumn'].includes(op.type) : field === 'connector' ? op.type === 'setConnector' : field === 'geometry' ? op.type === 'setGeometry' : field === 'style' ? op.type === 'setStyle' : field === 'image' ? op.type === 'setImage' : field === 'state' && op.type === 'setObjectState';
}
