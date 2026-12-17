import { applyBatch, dependenciesFor, geometryBounds, layoutText, layoutWarnings, makeElement, newDeck, type Deck, type Element, type Operation } from '@suslide/document';

export const publicRuleIds = ['text-fit', 'page-bounds'] as const;
export type PublicRuleId = typeof publicRuleIds[number];
export const publicRules: Record<PublicRuleId, { version: string; summary: string; condition: string }> = {
  'text-fit': { version: '1.0.0', summary: '普通文本框发生纵向溢出且下方有足够留白时，优先按实际文字高度增高图框，保留文字与字号，再检查预览。', condition: '普通、未锁定、未组合、未旋转文本框；新增空间不覆盖其他可见对象。' },
  'page-bounds': { version: '1.0.0', summary: '确认对象出界属于排版错误时，优先平移回页面内，保留尺寸、文字和样式；用户明确要求出血时保留。', condition: '普通未锁定、未组合、未旋转对象；尺寸可容纳于页面，移动后不新增遮挡。' },
};
const overlap = (a: Pick<Element['geometry'], 'x' | 'y' | 'width' | 'height'>, b: Pick<Element['geometry'], 'x' | 'y' | 'width' | 'height'>) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
function safeGeometry(deck: Deck, slideId: string, element: Element, geometry: Element['geometry']) {
  if (geometry.x < 0 || geometry.y < 0 || geometry.x + geometry.width > 1280 || geometry.y + geometry.height > 720) return false;
  return !deck.slides.find(s => s.id === slideId)!.elements.some(e => e.id !== element.id && !e.hidden && overlap(geometry, geometryBounds(e.geometry)) && !overlap(element.geometry, geometryBounds(e.geometry)));
}
/** Executable counterpart of a public recipe, used only on independent evaluation fixtures. */
export function ruleOperations(rule: PublicRuleId, deck: Deck): Operation[] {
  const ops: Operation[] = [];
  for (const slide of deck.slides) for (const e of slide.elements) {
    if (e.locked || e.hidden || e.geometry.rotation || e.connector || e.table || e.chart || slide.groups?.some(g => g.objectIds.includes(e.id))) continue;
    const g = e.geometry, next = { ...g };
    if (rule === 'text-fit') {
      if (e.type !== 'text') continue;
      const layout = layoutText(e);
      if (!layout.overflow || layout.height <= g.height) continue;
      next.height = Math.ceil(layout.height);
    } else {
      if (g.width > 1280 || g.height > 720) continue;
      next.x = Math.max(0, Math.min(1280 - g.width, g.x)); next.y = Math.max(0, Math.min(720 - g.height, g.y));
    }
    if (JSON.stringify(g) === JSON.stringify(next) || !safeGeometry(deck, slide.id, e, next)) continue;
    ops.push({ type: 'setGeometry', slideId: slide.id, objectId: e.id, geometry: next });
  }
  return ops;
}
export type RuleEvaluation = { suite: string; ruleVersion: string; passed: boolean; cases: number; improved: number; regressions: number; beforeWarnings: number; afterWarnings: number; contentPreserved: boolean; evaluatedAt: string };
export function evaluateRule(rule: PublicRuleId, plan = ruleOperations): RuleEvaluation {
  let beforeWarnings = 0, afterWarnings = 0, improved = 0, regressions = 0, contentPreserved = true;
  // Synthetic held-out documents: no user text, geometry, names or assets are accepted here.
  const cases = Array.from({ length: 8 }, (_, i) => {
    const d = newDeck(`evaluation_${i}`, 'Independent layout fixture', `slide_${i}`), id = `element_${i}`;
    const element = makeElement({ id, type: 'text', text: i % 2 ? 'Independent\nlayout\nfixture' : '独立测试\n保留内容\n逐项检查', geometry: { x: rule === 'page-bounds' && i < 4 ? (i % 2 ? 1190 : -40) : 80, y: 80, width: 260, height: rule === 'text-fit' && i < 4 ? 25 : 180, rotation: 0 } });
    const ops: Operation[] = [{ type: 'addElement', slideId: d.slides[0].id, element }];
    if (i === 4) { element.locked = true; element.geometry.x = -20; }
    if (i === 5) { element.geometry.height = 25; ops.push({ type: 'addElement', slideId: d.slides[0].id, element: makeElement({ id: `obstacle_${i}`, type: 'rect', geometry: { x: 80, y: 110, width: 260, height: 150, rotation: 0 } }) }); }
    return applyBatch(d, { idempotencyKey: `seed_${i}`, readSet: dependenciesFor(d, ops), ops }).deck;
  });
  for (const d of cases) {
    const before = layoutWarnings(d).length;
    try {
      const ops = plan(rule, d), next = ops.length ? applyBatch(d, { idempotencyKey: 'evaluate', ops, readSet: dependenciesFor(d, ops) }).deck : d;
      const after = layoutWarnings(next).length; beforeWarnings += before; afterWarnings += after;
      if (after < before) improved++; if (after > before) regressions++;
      const content = (deck: Deck) => deck.slides.map(s => s.elements.map(({ geometry: _geometry, version: _version, fieldVersions: _fields, ...e }) => e));
      if (JSON.stringify(content(d)) !== JSON.stringify(content(next))) contentPreserved = false;
      for (const s of d.slides) for (const e of s.elements) {
        const n = next.slides.find(v => v.id === s.id)?.elements.find(v => v.id === e.id);
        if (n && !safeGeometry(d, s.id, e, n.geometry) && JSON.stringify(e.geometry) !== JSON.stringify(n.geometry)) regressions++;
      }
    } catch { regressions++; }
  }
  return { suite: 'layout-heldout-v1', ruleVersion: publicRules[rule].version, passed: improved >= 4 && !regressions && contentPreserved && afterWarnings < beforeWarnings, cases: cases.length, improved, regressions, beforeWarnings, afterWarnings, contentPreserved, evaluatedAt: new Date().toISOString() };
}
