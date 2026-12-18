import {
  copyChart, copyConnector, copySlideLayout, copyTable,
  type Deck, type ElementInput, type Operation, type Slide,
} from '@suslide/document';
import { buildDuplicatedSlideSemantics } from './clipboard.ts';

/** Insert clipboard snapshots in order as one undoable batch. The source may have been cut. */
export function buildSlideCopyOperations(
  deck: Deck,
  sources: readonly Slide[],
  afterSlideId: string,
  uid: (prefix: string) => string,
): Extract<Operation, { type: 'addSlide' }>[] {
  if (!sources.length) return [];
  const anchor = deck.slides.findIndex(slide => slide.id === afterSlideId);
  if (anchor < 0) throw new Error('目标页面已变更，请重新选择粘贴位置');

  return sources.map((source, offset) => {
    // Allocate first: a connector can precede both of its endpoints in z-order.
    const idMap = new Map(source.elements.map(item => [item.id, uid('object')]));
    const elements = source.elements.map((item): ElementInput => {
      const { version, fieldVersions, table, chart, connector, ...content } = item;
      return {
        ...structuredClone(content),
        id: idMap.get(item.id)!,
        ...(table ? { table: copyTable(table, () => uid('table_part')) } : {}),
        ...(chart ? { chart: copyChart(chart, () => uid('series')) } : {}),
        ...(connector ? { connector: copyConnector(source, item, idMap) } : {}),
      };
    });
    const groups = source.groups?.map(group => ({
      id: uid('group'), name: group.name, objectIds: group.objectIds.map(id => idMap.get(id)!),
    }));
    const semantics = buildDuplicatedSlideSemantics({
      sourceSlide: source, idMap, targetDeck: deck, makeBlockId: () => uid('sem'),
    });
    // The document schema caps names at 100 UTF-16 code units.
    const name = source.name.slice(0, 97).replace(/[\uD800-\uDBFF]$/, '') + ' 副本';
    return {
      type: 'addSlide',
      index: anchor + offset + 1,
      slideId: uid('slide'),
      name,
      background: source.background,
      themeBackground: source.themeBackground,
      notes: source.notes,
      layout: copySlideLayout(source, idMap),
      elements, groups, semantics,
    };
  });
}
