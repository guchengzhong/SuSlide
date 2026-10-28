import type { Deck, Dependency, Element, Operation, Slide } from './index.ts';
import { footerOptions, defaultFooter } from './footer.ts';
import { imageOptions } from './image.ts';

function elementValue(element: Element) {
  const { version, fieldVersions, image, ...value } = element;
  const options = imageOptions(element);
  const customImage = element.type === 'image' && (options.fit !== 'stretch' || options.crop.x !== 0 || options.crop.y !== 0 || options.crop.width !== 1 || options.crop.height !== 1);
  return { ...value, locked: Boolean(element.locked), hidden: Boolean(element.hidden), paragraphs: element.paragraphs ?? null, ...(customImage ? { image: options } : {}),
    style: { italic: false, underline: false, lineHeight: 1.2, valign: 'top', ...element.style } };
}
const groupValue = (group: NonNullable<Slide['groups']>[number]) => ({ id: group.id, name: group.name, objectIds: [...group.objectIds].sort() });
const groupsValue = (slide: Slide) => (slide.groups ?? []).map(groupValue).sort((a, b) => a.id.localeCompare(b.id));
function slideValue(slide: Slide) {
  return { id: slide.id, name: slide.name, background: slide.background, ...(slide.themeBackground !== undefined ? { themeBackground: slide.themeBackground } : {}), ...(slide.layout ? { layout: slide.layout } : {}), elements: slide.elements.map(elementValue), groups: groupsValue(slide) };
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
      if (field === 'elements') return slide.elements.map(e => e.id);
      if (field === 'layout') return slide.layout ?? null;
      if (field === 'groups') return groupsValue(slide);
    }
    const group = slide.groups?.find(g => g.id === targetId);
    if (group && field === 'all') return groupValue(group);
    const element = slide.elements.find(e => e.id === targetId);
    if (!element) continue;
    if (field === 'all') return elementValue(element);
    if (field === 'text') return { text: element.text, paragraphs: element.paragraphs ?? null };
    if (field === 'style') return elementValue(element).style;
    if (field === 'connector') return element.connector;
    if (field === 'geometry') return element.geometry;
    if (field === 'state') return { locked: Boolean(element.locked), hidden: Boolean(element.hidden) };
    if (field === 'image') return { assetId: element.assetId ?? null, ...(element.emptyImage ? { emptyImage: true } : {}), ...imageOptions(element) };
  }
  return undefined;
}

export function operationAffectsDependency(deck: Deck, op: Operation, dependency: Dependency): boolean {
  const { targetId, field } = dependency;
  const slide = deck.slides.find(s => s.id === targetId || s.elements.some(e => e.id === targetId) || s.groups?.some(g => g.id === targetId));
  if (field === 'all' && targetId === deck.id) return true;
  if (op.type === 'applyLayout') return Boolean(slide && slide.id === op.slideId) && ['all', 'layout', 'geometry', 'style', 'elements'].includes(field);
  if (op.type === 'setTheme') return (field === 'theme' && targetId === deck.id) || (op.applyToContent !== false && Boolean(slide) && ['style', 'background', 'all'].includes(field));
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
  if (field === 'background') return op.slideId === targetId && op.type === 'setBackground';
  if (op.type === 'addElement' && op.element.id === targetId) return true;
  if (!('objectId' in op) || op.objectId !== targetId) return false;
  if (op.type === 'deleteElement') return true;
  return field === 'text' ? op.type === 'setText' || op.type === 'setRichText'
    : field === 'connector' ? op.type === 'setConnector' : field === 'geometry' ? op.type === 'setGeometry' : field === 'style' ? op.type === 'setStyle' : field === 'image' ? op.type === 'setImage' : field === 'state' && op.type === 'setObjectState';
}
