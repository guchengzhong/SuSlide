import { resolveEndpoint, type Anchor, type Element as DeckElement, type Slide } from '@suslide/document';
import { ns } from './archive.ts';
import { OfficeMatrix, xmlChild as child, xmlElements } from './officeXml.ts';

export function nativeConnectorSite(type: DeckElement['type'], anchor: Anchor): number {
  const sites: Record<Anchor, number> = type === 'ellipse' ? { top: 0, left: 2, bottom: 4, right: 6 }
    : type === 'triangle' ? { top: 0, left: 1, bottom: 3, right: 5 } : { top: 0, left: 1, bottom: 2, right: 3 };
  return sites[anchor];
}

/** Keep the original native connector identity when its endpoints or line style change. */
export function patchNativeConnector(node: Element, before: DeckElement, after: DeckElement, slide: Slide, parent: OfficeMatrix, nativeIds: Map<string, string>, physicalScale: number): boolean {
  if (node.localName !== 'cxnSp' || !before.connector || !after.connector) return false;
  const props = child(node, 'spPr'), transform = child(props, 'xfrm'), connections = child(child(node, 'nvCxnSpPr'), 'cNvCxnSpPr');
  if (!props || !transform || !connections) return false;
  if ([after.connector.start, after.connector.end].some(p => 'objectId' in p && (!nativeIds.has(p.objectId) || !slide.elements.some(e => e.id === p.objectId)))) return false;
  const ensure = (parent: Element, name: string, before: Element | null = null) => { const found = child(parent, name); if (found) return found; const result = node.ownerDocument.createElementNS(ns.a, 'a:' + name); parent.insertBefore(result, before); return result; };
  const inverse = parent.inverse(), startPoint = resolveEndpoint(slide, after.connector.start), endPoint = resolveEndpoint(slide, after.connector.end);
  const start = inverse.point(startPoint.x, startPoint.y), end = inverse.point(endPoint.x, endPoint.y);
  const offset = ensure(transform, 'off', child(transform, 'ext') ?? null), extent = ensure(transform, 'ext');
  offset.setAttribute('x', String(Math.round(Math.min(start.x, end.x) * 9525))); offset.setAttribute('y', String(Math.round(Math.min(start.y, end.y) * 9525)));
  extent.setAttribute('cx', String(Math.round(Math.abs(end.x - start.x) * 9525))); extent.setAttribute('cy', String(Math.round(Math.abs(end.y - start.y) * 9525)));
  transform.removeAttribute('rot');
  for (const [name, value] of [['flipH', start.x > end.x], ['flipV', start.y > end.y]] as const) { if (value) transform.setAttribute(name, '1'); else transform.removeAttribute(name); }
  for (const [which, tag] of [['start', 'stCxn'], ['end', 'endCxn']] as const) {
    const endpoint = after.connector[which], previous = before.connector[which], existing = child(connections, tag);
    if ('x' in endpoint) { if (existing) connections.removeChild(existing); continue; }
    const target = slide.elements.find(e => e.id === endpoint.objectId), nativeId = nativeIds.get(endpoint.objectId);
    if (!target || !nativeId) return false;
    const point = existing ?? ensure(connections, tag, (which === 'start' ? child(connections, 'endCxn') : undefined) ?? child(connections, 'extLst') ?? null), sameSite = 'objectId' in previous && previous.objectId === endpoint.objectId && previous.anchor === endpoint.anchor;
    point.setAttribute('id', nativeId);
    if (!sameSite || !existing) point.setAttribute('idx', String(nativeConnectorSite(target.type, endpoint.anchor)));
  }
  const old = before.style, next = after.style, line = ensure(props, 'ln', xmlElements(props).find(n => ['effectLst', 'effectDag', 'scene3d', 'sp3d', 'extLst'].includes(n.localName)) ?? null);
  if (old.stroke !== next.stroke || old.strokeWidth !== next.strokeWidth || old.strokeOpacity !== next.strokeOpacity || old.opacity !== next.opacity) {
    line.setAttribute('w', String(Math.round(next.strokeWidth * physicalScale * 9525)));
    for (const fill of xmlElements(line).filter(n => ['noFill', 'solidFill', 'gradFill', 'pattFill'].includes(n.localName))) line.removeChild(fill);
    const fill = node.ownerDocument.createElementNS(ns.a, 'a:solidFill'), rgb = ensure(fill, 'srgbClr'), alpha = ensure(rgb, 'alpha'); rgb.setAttribute('val', next.stroke.slice(1));
    alpha.setAttribute('val', String(Math.round((next.strokeWidth ? next.opacity * (next.strokeOpacity ?? 1) : 0) * 100000))); line.insertBefore(fill, line.firstChild);
  }
  for (const [flag, style, tag] of [['startArrow', 'startArrowStyle', 'headEnd'], ['endArrow', 'endArrowStyle', 'tailEnd']] as const) {
    if (Boolean(before.connector[flag]) === Boolean(after.connector[flag]) && before.connector[style] === after.connector[style]) continue;
    const arrow = ensure(line, tag, (flag === 'startArrow' ? child(line, 'tailEnd') : undefined) ?? child(line, 'extLst') ?? null); arrow.setAttribute('type', after.connector[flag] ? after.connector[style] === 'open' ? 'arrow' : 'triangle' : 'none');
    if (!arrow.hasAttribute('w')) arrow.setAttribute('w', 'med'); if (!arrow.hasAttribute('len')) arrow.setAttribute('len', 'med');
  }
  return true;
}
