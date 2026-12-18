import { memo, useEffect, useMemo, useRef, useState } from 'react';
import Konva from 'konva';
import { hasTextBody, pathData, paintColor, transformGeometry } from '@suslide/document';
import { Stage, Layer, Rect, Text, Shape, Line, Circle, Transformer } from 'react-konva';
import { chartDrawing, tableLayout, tableBorderLines, logoElements, placeholderRole, placeholderLabels, footerElements, type Deck, attachedLine, anchorPoint, connectorForGeometry, resolveEndpoint, resolvedSlide, resolveGeometry, lineGeometry, type Connector, type Endpoint, expandSelection, geometryBounds, imageUsesCameraExif, imageOptions, layoutText, selectionBounds, snapTranslation, type Element, type Geometry, type Slide, type SnapGuide } from '@suslide/document';
import { assetImage } from './api.ts';
import { drawImageFrame } from './image.ts';
import { measureText, textFont, drawText } from './text.ts';

function shapeOutline(context: Konva.Context, type: Element['type'], w: number, h: number) {
  context.beginPath();
  if (type === 'ellipse') context.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (type === 'triangle') {
    context.moveTo(w / 2, 0); context.lineTo(w, h); context.lineTo(0, h); context.closePath();
  } else if (type === 'roundRect') context.roundRect(0, 0, w, h, Math.min(w, h) / 6);
  else context.rect(0, 0, w, h);
}
function drawElementText(context: Konva.Context, element: Element, overrideColor?: string) {
  const canvas = context._context;
  canvas.save();
  if (element.style.textOverflow !== 'visible') {
    canvas.beginPath(); canvas.rect(0, 0, element.geometry.width, element.geometry.height); canvas.clip();
  }
  canvas.textBaseline = 'alphabetic';
  for (const f of layoutText(element, measureText).fragments) {
    canvas.fillStyle = overrideColor ?? f.style.color;
    drawText(canvas, f.text, f.x, f.y, f.style);
    if (f.style.underline) {
      canvas.strokeStyle = canvas.fillStyle; canvas.lineWidth = Math.max(1, f.style.fontSizePt / 14);
      canvas.beginPath(); canvas.moveTo(f.x, f.y + 2); canvas.lineTo(f.x + f.width, f.y + 2); canvas.stroke();
    }
  }
  canvas.restore();
}

function styleSelectionAnchor(anchor: Konva.Rect) {
  anchor.hitStrokeWidth(8);
  if (!anchor.hasName('rotater')) return;
  // Transformer anchors use screen pixels, independently of the slide zoom.
  anchor.setAttrs({ width: 20, height: 20, offsetX: 10, offsetY: 10 });
  anchor.sceneFunc((context, shape) => {
    context.beginPath(); context.arc(10, 10, 10, 0, Math.PI * 2); context.fillShape(shape);
    context.setAttr('strokeStyle', shape.stroke()); context.setAttr('lineWidth', 1.4);
    context.setAttr('lineCap', 'round'); context.setAttr('lineJoin', 'round');
    context.beginPath(); context.arc(10, 10, 6, Math.PI / 4, Math.PI * 7 / 4);
    context.moveTo(14.25, 1.75); context.lineTo(14.25, 5.75); context.lineTo(10.25, 5.75); context.stroke();
  });
  anchor.hitFunc((context, shape) => {
    context.beginPath(); context.arc(10, 10, 10, 0, Math.PI * 2); context.fillStrokeShape(shape);
  });
}

function UploadedImage({ assetId, options, cameraExif = true, ...props }: any) {
  const [image, setImage] = useState<HTMLImageElement>();
  useEffect(() => {
    let active = true;
    setImage(undefined);
    void assetImage(assetId, cameraExif).then(value => { if (active) setImage(value); }).catch(() => {});
    return () => { active = false; };
  }, [assetId, cameraExif]);
  return <Shape {...props} fill="#000000" sceneFunc={context => {
    if (!image) return;
    drawImageFrame(context._context, image, options, props);
  }} hitFunc={(context, shape) => { context.beginPath(); context.rect(0, 0, props.width, props.height); context.fillStrokeShape(shape); }} />;
}
type CanvasProps = {
  slide: Slide;
  deck?: Deck;
  width: number;
  selectedIds?: string[];
  editingTextId?: string;
  agentTargetIds?: string[];
  agentCellId?: string;
  ghostElements?: Element[];
  readOnly?: boolean;
  showPlaceholders?: boolean;
  showGrid?: boolean;
  showGuides?: boolean;
  snap?: boolean;
  onSelect?: (ids: string[]) => void;
  onPaintFormat?: (ids: string[]) => void;
  onEditText?: (element: Element) => void;
  onEditTable?: (element: Element, cellId?: string) => void;
  onEditChart?: (element: Element) => void;
  onEditImage?: (element: Element) => void;
  onConnector?: (objectId: string, connector: Connector) => void;
  onGeometryStart?: () => void;
  onGeometry?: (changes: { id: string; geometry: Geometry }[]) => void;
  onContextMenu?: (point: { x: number; y: number }, ids: string[]) => void;
};
type Gesture = { kind: 'drag' | 'transform'; items: { id: string; geometry: Geometry }[]; desired?: Map<string, Geometry>; transform?: { id: string; matrix: Konva.Transform } };
type Marquee = { start: { x: number; y: number }; end: { x: number; y: number }; initial: string[] };
export function SlideCanvas({ slide: inputSlide, deck, width, selectedIds = [], editingTextId, agentTargetIds = [], agentCellId, ghostElements = [], readOnly = true, showPlaceholders = false, showGrid = false, showGuides = false, snap = true, onSelect, onPaintFormat, onEditText, onEditImage, onEditTable, onEditChart, onConnector, onGeometryStart, onGeometry, onContextMenu }: CanvasProps) {
  const paint = readOnly ? undefined : onPaintFormat;
  const [endpointDraft, setEndpointDraft] = useState<{ id: string; connector: Connector } | null>(null);
  const endpointDraftRef = useRef<typeof endpointDraft>(null);
  const slide = useMemo(()=>resolvedSlide(endpointDraft ? { ...inputSlide, elements: inputSlide.elements.map(e => e.id === endpointDraft.id ? { ...e, connector: endpointDraft.connector } : e) } : inputSlide),[inputSlide,endpointDraft]);
  const nodes = useRef(new Map<string, Konva.Node>());
  const stage = useRef<Konva.Stage>(null);
  const transformer = useRef<Konva.Transformer>(null);
  const outlines=useRef(new Map<string,Konva.Rect>());
  const gesture = useRef<Gesture | null>(null);
  // Keep a multi-selection intact until Konva distinguishes a click from a drag.
  const pendingSingle = useRef<string | null>(null);
  const marqueeRef = useRef<Marquee | null>(null);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const scale = width / 1280;
  const selectionKey = selectedIds.join(',');
  const selectionLocked = slide.elements.some(e => selectedIds.includes(e.id) && e.locked);
  const separate=selectedIds.length>1&&!slide.groups?.some(g=>g.objectIds.length===selectedIds.length&&g.objectIds.every(id=>selectedIds.includes(id)));
  const transformable=selectedIds.filter(id=>{const e=slide.elements.find(e=>e.id===id);return e&&!attachedLine(e)&&!(selectedIds.length===1&&e.type==='line')});
  const focused=transformable.at(-1);
  const lockedGroup = (id: string) => slide.groups?.some(g => g.objectIds.includes(id) && slide.elements.some(e => g.objectIds.includes(e.id) && e.locked));
  useEffect(() => {
    let stopped = false;
    const draw = () => { if (!stopped) stage.current?.draw(); };
    void document.fonts.ready.then(draw);
    document.fonts.addEventListener('loadingdone', draw);
    return () => { stopped = true; document.fonts.removeEventListener('loadingdone', draw); };
  }, []);
  useEffect(() => {
    if (gesture.current) return;
    // Reset imperative drag positions as well when a rejected edit reloads the same coordinates.
    for (const element of slide.elements) {
      const g = resolveGeometry(slide, element);
      resetOutline(element.id, g);
      const node = nodes.current.get(element.id);
      node?.setAttrs({ x: g.x + g.width / 2, y: g.y + g.height / 2, width: g.width, height: g.height,
        offsetX: g.width / 2, offsetY: g.height / 2,
        rotation: g.rotation, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 });
    }
    transformer.current?.nodes(readOnly || selectionLocked ? [] : (separate&&focused?[focused]:transformable).map(id => nodes.current.get(id)).filter((node): node is Konva.Node => Boolean(node)));
    transformer.current?.getLayer()?.batchDraw();
  }, [selectionKey, readOnly, inputSlide, endpointDraft]);
  function resetOutline(id: string, g: Geometry) {
    outlines.current.get(id)?.setAttrs({ x: g.x + g.width / 2, y: g.y + g.height / 2, width: g.width + 4 / scale, height: g.height + 4 / scale, offsetX: g.width / 2 + 2 / scale, offsetY: g.height / 2 + 2 / scale, rotation: g.rotation });
  }
  function pointer(event: MouseEvent) {
    const bounds = stage.current!.container().getBoundingClientRect();
    return { x: (event.clientX - bounds.left) / scale, y: (event.clientY - bounds.top) / scale };
  }
  useEffect(() => {
    if (!onSelect) return;
    const release = (event: MouseEvent) => {
      const current = marqueeRef.current;
      if (!current) return;
      const end = pointer(event);
      const left = Math.min(current.start.x, end.x), top = Math.min(current.start.y, end.y);
      const right = Math.max(current.start.x, end.x), bottom = Math.max(current.start.y, end.y);
      if (Math.max(right - left, bottom - top) * scale > 3) {
        let hits = slide.elements.filter(element => {
          const b = geometryBounds(element.geometry);
          return !element.hidden && b.x >= left && b.y >= top && b.x + b.width <= right && b.y + b.height <= bottom;
        }).map(element => element.id);
        for (const group of slide.groups ?? []) {
          const visible = group.objectIds.filter(id => !slide.elements.find(e => e.id === id)?.hidden);
          if (visible.length && visible.every(id => hits.includes(id))) hits = [...new Set([...hits, ...group.objectIds])];
          else hits = hits.filter(id => !group.objectIds.includes(id));
        }
        onSelect?.([...new Set([...current.initial, ...hits])]);
      }
      marqueeRef.current = null; setMarquee(null);
    };
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') { endpointDraftRef.current = null; setEndpointDraft(null); stage.current?.find('.connector-handle').forEach(node => node.stopDrag()); marqueeRef.current = null; setMarquee(null); cancelGesture(); } };
    window.addEventListener('mouseup', release); window.addEventListener('keydown', cancel);
    return () => { window.removeEventListener('mouseup', release); window.removeEventListener('keydown', cancel); };
  }, [inputSlide, onSelect, scale]);
  function choose(id: string, event: MouseEvent) {
    pendingSingle.current = null;
    if (event.button !== 0) return;
    const unit = expandSelection(slide, [id]);
    if (event.shiftKey || event.ctrlKey || event.metaKey) onSelect?.(unit.every(value => selectedIds.includes(value)) ? selectedIds.filter(value => !unit.includes(value)) : [...selectedIds, ...unit]);
    else if (!unit.every(value => selectedIds.includes(value))) onSelect?.(unit);
    else if (selectedIds.length > unit.length) pendingSingle.current = id;
  }
  function startGesture(kind: Gesture['kind'], lead?: string) {
    pendingSingle.current = null;
    if (readOnly || gesture.current) return;
    const ids = lead && !selectedIds.includes(lead) ? [lead] : selectedIds;
    if (slide.elements.some(e => ids.includes(e.id) && e.locked)) return;
    const handle=kind==='transform'?transformer.current?.nodes()[0]?.id():undefined;
    const reference = slide.elements.find(e=>e.id===handle)??slide.elements.find(e => ids.includes(e.id) && !attachedLine(e));
    gesture.current = { kind, items: slide.elements.filter(item => ids.includes(item.id)).map(item => ({ id: item.id, geometry: { ...item.geometry } })), transform: kind === 'transform' && reference ? { id: reference.id, matrix: nodes.current.get(reference.id)!.getTransform().copy() } : undefined };
    onGeometryStart?.();
  }
  function nodeGeometry(item: { id: string; geometry: Geometry }): Geometry {
    const node = nodes.current.get(item.id)!;
    const width = Math.max(4, item.geometry.width * node.scaleX()), height = Math.max(4, item.geometry.height * node.scaleY());
    return { x: node.x() - width / 2, y: node.y() - height / 2, width, height, rotation: node.rotation() };
  }
  function refreshConnections() {
    const current = gesture.current;
    if (!current) return;
    if (current.kind === 'transform' && current.transform) {
      const reference = nodes.current.get(current.transform.id)!;
      const delta = reference.getTransform().copy().multiply(current.transform.matrix.copy().invert());
      current.desired = new Map(slide.elements.filter(e => current.items.some(i => i.id === e.id) && attachedLine(e))
        .map(e => [e.id, lineGeometry(delta.point(resolveEndpoint(slide, e.connector!.start)), delta.point(resolveEndpoint(slide, e.connector!.end)))]));
      if (separate) {
        for (const item of current.items) {
          if (item.id === current.transform.id || attachedLine(slide.elements.find(e => e.id === item.id)!)) continue;
          const g = item.geometry, next = transformGeometry(g, delta.getMatrix());
          nodes.current.get(item.id)?.setAttrs({ x: next.x + next.width / 2, y: next.y + next.height / 2, rotation: next.rotation, scaleX: next.width / g.width, scaleY: next.height / g.height });
        }
      }
    }
    const live = { ...slide, elements: slide.elements.map(e => {
      const item = current.items.find(item => item.id === e.id);
      if (!item) return e;
      const next = current.desired?.get(e.id) ?? nodeGeometry(item);
      return e.type === 'line' ? { ...e, connector: connectorForGeometry(slide, e, next) } : { ...e, geometry: next };
    }) };
    for (const e of live.elements) if (attachedLine(e)) {
      const g = resolveGeometry(live, e);
      nodes.current.get(e.id)?.setAttrs({ x: g.x + g.width / 2, y: g.y + g.height / 2, width: g.width, height: 4, offsetX: g.width / 2, offsetY: 2, rotation: g.rotation, scaleX: 1, scaleY: 1 });
    }
    for (const e of live.elements) resetOutline(e.id, resolveGeometry(live, e));
  }
  function dragMove(id: string, event: Konva.KonvaEventObject<DragEvent>) {
    const current = gesture.current;
    const lead = current?.items.find(item => item.id === id);
    if (!current || !lead) return;
    const delta = { x: event.target.x() - lead.geometry.x - lead.geometry.width / 2, y: event.target.y() - lead.geometry.y - lead.geometry.height / 2 };
    const movement = snap && !event.evt.altKey ? snapTranslation(current.items, slide.elements.filter(e => !e.hidden), delta, 6 / scale) : { ...delta, guides: [] };
    current.desired = new Map(current.items.map(item => [item.id, { ...item.geometry, x: item.geometry.x + movement.x, y: item.geometry.y + movement.y }]));
    for (const item of current.items) nodes.current.get(item.id)?.position({ x: item.geometry.x + item.geometry.width / 2 + movement.x, y: item.geometry.y + item.geometry.height / 2 + movement.y });
    refreshConnections();
    setSnapGuides(movement.guides);
    transformer.current?.forceUpdate();
  }
  function finishGesture() {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null; setSnapGuides([]);
    const changes = current.items.flatMap(item => {
      const node = nodes.current.get(item.id);
      if (!node) return [];
      const g = item.geometry;
      const precise = (value: number) => Math.round(value * 1000) / 1000;
      const w = current.kind === 'transform' ? Math.max(4, precise(g.width * node.scaleX())) : g.width;
      const h = current.kind === 'transform' ? Math.max(4, precise(g.height * node.scaleY())) : g.height;
      const geometry = current.desired?.get(item.id) ?? { x: precise(node.x() - w / 2), y: precise(node.y() - h / 2), width: w, height: h, rotation: precise(node.rotation()) };
      node.scale({ x: 1, y: 1 }); node.size({ width: w, height: h });
      node.offset({ x: w / 2, y: h / 2 });
      return Object.keys(geometry).some(key => geometry[key as keyof Geometry] !== g[key as keyof Geometry]) ? [{ id: item.id, geometry }] : [];
    });
    if (changes.length) onGeometry?.(changes);
    transformer.current?.forceUpdate();
  }
  function cancelGesture() {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null;
    transformer.current?.stopTransform(); transformer.current?.stopDrag();
    for (const item of current.items) {
      const element = slide.elements.find(value => value.id === item.id);
      const g = element?.geometry ?? item.geometry;
      const node = nodes.current.get(item.id);
      node?.stopDrag();
      node?.setAttrs({ x: g.x + g.width / 2, y: g.y + g.height / 2, width: g.width, height: g.height,
        offsetX: g.width / 2, offsetY: g.height / 2,
        rotation: g.rotation, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 });
    }
    for (const e of slide.elements) if (e.type === 'line') { const g = resolveGeometry(slide, e); nodes.current.get(e.id)?.setAttrs({ x: g.x + g.width / 2, y: g.y + g.height / 2, width: g.width, height: 4, offsetX: g.width / 2, offsetY: 2, rotation: g.rotation, scaleX: 1, scaleY: 1 }); }
    for (const e of slide.elements) resetOutline(e.id, resolveGeometry(slide, e));
    setSnapGuides([]); transformer.current?.forceUpdate();
  }
  return <Stage ref={stage} style={paint ? {cursor: 'crosshair'} : undefined} width={width} height={720 * scale} scaleX={scale} scaleY={scale} listening={!readOnly||Boolean(onSelect)||Boolean(onContextMenu)}
    onMouseDown={event => {
      if (event.evt.button !== 0 || (event.target !== event.target.getStage() && event.target.name() !== 'slide-background')) return;
      const initial = event.evt.shiftKey || event.evt.ctrlKey || event.evt.metaKey ? selectedIds : [];
      onSelect?.(initial);
      if (readOnly || paint || !onSelect) return;
      const start = pointer(event.evt);
      marqueeRef.current = { start, end: start, initial }; setMarquee(marqueeRef.current);
    }}
    onMouseMove={event => { if (marqueeRef.current) { marqueeRef.current = { ...marqueeRef.current, end: pointer(event.evt) }; setMarquee(marqueeRef.current); } }}
    onContextMenu={event => {
      if (!onContextMenu) return;
      event.evt.preventDefault();
      const id = slide.elements.find(item => item.id === event.target.id())?.id;
      const ids = id ? selectedIds.includes(id) ? selectedIds : expandSelection(slide, [id]) : [];
      onSelect?.(ids); onContextMenu({ x: event.evt.clientX, y: event.evt.clientY }, ids);
    }}>
    <Layer>
      <Rect name="slide-background" width={1280} height={720} fill={slide.background} />
      {showGrid && Array.from({ length: 31 }, (_, index) => <Line key={`grid-x-${index}`} points={[(index + 1) * 40, 0, (index + 1) * 40, 720]} stroke="#C8D3E8" strokeWidth={0.5 / scale} opacity={0.6} listening={false} />)}
      {showGrid && Array.from({ length: 17 }, (_, index) => <Line key={`grid-y-${index}`} points={[0, (index + 1) * 40, 1280, (index + 1) * 40]} stroke="#C8D3E8" strokeWidth={0.5 / scale} opacity={0.6} listening={false} />)}
      {slide.elements.map(element => {
        const g = element.geometry, s = element.style;
        const shadowAngle=s.shadow?.rotateWithShape?g.rotation*Math.PI/180:0;
        const role = placeholderRole(slide, element.id);
        const prompt = role && !element.text && (!readOnly || showPlaceholders) ? `双击添加${placeholderLabels[role]}` : '';
        const props = {
          id: element.id, x: g.x + g.width / 2, y: g.y + g.height / 2,
          width: g.width, height: g.height, offsetX: g.width / 2, offsetY: g.height / 2,
          rotation: g.rotation, opacity: element.hidden || (element.type === 'text' && element.id === editingTextId) ? 0 : s.opacity, listening: !element.hidden,
          shadowColor:s.shadow?.color,shadowOpacity:s.shadow?.opacity,shadowBlur:s.shadow?.blur,shadowEnabled:Boolean(s.shadow),
          shadowOffsetX:s.shadow?s.shadow.x*Math.cos(shadowAngle)-s.shadow.y*Math.sin(shadowAngle):0,shadowOffsetY:s.shadow?s.shadow.x*Math.sin(shadowAngle)+s.shadow.y*Math.cos(shadowAngle):0,
          draggable: !paint && !attachedLine(element) && !readOnly && !element.hidden && !element.locked && !lockedGroup(element.id) && !(selectedIds.includes(element.id) && selectionLocked),
          onMouseDown: (event: Konva.KonvaEventObject<MouseEvent>) => { event.cancelBubble = true; if (!paint) choose(element.id, event.evt); },
          onClick: (event: Konva.KonvaEventObject<MouseEvent>) => {
            const clicked = pendingSingle.current;
            pendingSingle.current = null;
            const { button, shiftKey, ctrlKey, metaKey } = event.evt;
            if (paint && button === 0) {
              paint(expandSelection(slide, [element.id]));
              return;
            }
            if (clicked === element.id && button === 0 && !shiftKey && !ctrlKey && !metaKey) {
              onSelect?.(expandSelection(slide, [clicked]));
            }
          },
          onTap: () => (paint ?? onSelect)?.(expandSelection(slide, [element.id])),
          onDblClick: () => { if (!paint && !readOnly && !element.locked) { if (element.type === 'table') { const pos = nodes.current.get(element.id)?.getRelativePointerPosition(); const cell = pos && tableLayout(element).find(c => pos.x >= c.x && pos.y >= c.y && pos.x <= c.x + c.width && pos.y <= c.y + c.height); onEditTable?.(element, cell ? cell.cell.id : undefined); } if (element.type === 'chart') onEditChart?.(element); if (hasTextBody(element.type)) onEditText?.(element); if (element.type === 'image') onEditImage?.(element); } },
          onDragStart: () => startGesture('drag', element.id),
          onDragMove: (event: Konva.KonvaEventObject<DragEvent>) => dragMove(element.id, event),
          onDragEnd: finishGesture,
        };
        const ref = (node: Konva.Node | null) => { if (node) nodes.current.set(element.id, node); else nodes.current.delete(element.id); };
        if (element.type === 'text' && (element.paragraphs || s.textOverflow==='visible') && !prompt) return <Shape key={element.id} ref={ref} {...props} fill={s.color}
          sceneFunc={context => drawElementText(context, element)} hitFunc={(context, shape) => { context.beginPath(); context.rect(0, 0, g.width, g.height); context.fillStrokeShape(shape); }} />;
        if (element.type === 'text') return <Text key={element.id} ref={ref} {...props} text={prompt || element.text}
          fontFamily={s.fontFamily} fontSize={s.fontSizePt * 96 / 72} fontStyle={[s.bold ? 'bold' : '', s.italic ? 'italic' : ''].filter(Boolean).join(' ') || 'normal'} textDecoration={s.underline ? 'underline' : ''} fill={prompt ? '#8893A6' : s.color} align={s.align} verticalAlign={s.valign ?? 'top'} lineHeight={s.lineHeight ?? 1.2} wrap="word" />;
        if (element.type === 'chart') return <Shape key={element.id} ref={ref} {...props} fill={s.fill} sceneFunc={(context, shape) => {
          context.save(); context.beginPath(); context.rect(0, 0, shape.width(), shape.height()); context.clip();
          for (const p of chartDrawing({ ...element, geometry: { ...g, width: shape.width(), height: shape.height() } })) {
            if (p.kind === 'text') { context.save(); context.translate(p.x, p.y); if (p.rotation) context.rotate(p.rotation * Math.PI / 180); context.setAttr('font', textFont({ ...s, fontFamily: p.fontFamily ?? s.fontFamily, fontSizePt: p.size * .75, bold: Boolean(p.bold), italic: Boolean(p.italic), underline: Boolean(p.underline) })); context.setAttr('fillStyle', p.color); context.setAttr('textAlign', p.anchor === 'middle' ? 'center' : p.anchor === 'end' ? 'right' : 'left'); context.setAttr('textBaseline', 'alphabetic'); context.fillText(p.text, 0, 0); if (p.underline) { const width = context._context.measureText(p.text).width, x = p.anchor === 'middle' ? -width / 2 : p.anchor === 'end' ? -width : 0; context.setAttr('strokeStyle', p.color); context.setAttr('lineWidth', Math.max(1, p.size / 18)); context.beginPath(); context.moveTo(x, 2); context.lineTo(x + width, 2); context.stroke(); } context.restore(); }
            else if (p.kind === 'rect') { context.setAttr('fillStyle', p.fill); context.fillRect(p.x, p.y, p.width, p.height); }
            else if (p.kind === 'circle') { context.setAttr('fillStyle', p.fill); context.beginPath(); context.arc(p.x, p.y, p.radius, 0, Math.PI * 2, false); context.fill(); }
            else if (p.kind === 'path') { context.setAttr('fillStyle', p.fill); context._context.fill(new Path2D(p.d)); }
            else { context.setAttr('strokeStyle', p.color); context.setAttr('lineWidth', p.width); context.beginPath(); p.points.forEach((v, i) => { if (i % 2 === 0) { if (i === 0) context.moveTo(v, p.points[i + 1]); else context.lineTo(v, p.points[i + 1]); } }); context.stroke(); }
          }
          context.restore();
        }} hitFunc={(context, shape) => { context.beginPath(); context.rect(0, 0, shape.width(), shape.height()); context.fillStrokeShape(shape); }} />;
        if (element.type === 'table') return <Shape key={element.id} ref={ref} {...props} fill={s.fill} sceneFunc={(context, shape) => {
          const rendered = { ...element, geometry: { ...element.geometry, width: shape.width(), height: shape.height() } };
          const cells = tableLayout(rendered, measureText);
          for (const cell of cells) { context.setAttr('fillStyle', paintColor(cell.style.fill, cell.style.fillOpacity)); context.fillRect(cell.x, cell.y, cell.width, cell.height); }
          for (const border of tableBorderLines(cells)) { context.setAttr('strokeStyle', border.color); context.setAttr('lineWidth', border.width); context.beginPath(); context.moveTo(border.points[0], border.points[1]); context.lineTo(border.points[2], border.points[3]); context.stroke(); }
          for (const cell of cells) {
            const p = cell.padding;
            context.save(); context.beginPath(); context.rect(cell.x + p.left, cell.y + p.top, Math.max(0, cell.width - p.left - p.right), Math.max(0, cell.height - p.top - p.bottom)); context.clip();
            for (const fragment of cell.text.fragments) { context.setAttr('font', textFont(fragment.style)); context.setAttr('fillStyle', fragment.style.color); context.setAttr('textBaseline', 'alphabetic'); context.fillText(fragment.text, cell.x + p.left + fragment.x, cell.y + p.top + fragment.y); if (fragment.style.underline) { context.setAttr('strokeStyle', fragment.style.color); context.setAttr('lineWidth', Math.max(1, fragment.style.fontSizePt / 14)); context.beginPath(); context.moveTo(cell.x + p.left + fragment.x, cell.y + p.top + fragment.y + 2); context.lineTo(cell.x + p.left + fragment.x + fragment.width, cell.y + p.top + fragment.y + 2); context.stroke(); } }
            context.restore();
          }
        }} hitFunc={(context, shape) => { context.beginPath(); context.rect(0, 0, shape.width(), shape.height()); context.fillStrokeShape(shape); }} />;
        if (element.type === 'image' && !element.assetId) return <Shape key={element.id} ref={ref} {...props} opacity={element.hidden ? 0 : 1} fill="#8893A6" sceneFunc={(context, shape) => {
          if (readOnly && !showPlaceholders) return;
          const w = shape.width(), h = shape.height();
          context.save(); context.setAttr('strokeStyle', '#A9B2C2'); context.setAttr('lineWidth', 1 / scale); context.setLineDash([6 / scale, 5 / scale]); context.strokeRect(1, 1, w - 2, h - 2); context.setLineDash([]);
          context.setAttr('font', `${Math.min(24, Math.max(12, w / 18))}px Noto Sans SC`); context.setAttr('fillStyle', '#8893A6'); context.setAttr('textAlign', 'center'); context.fillText('双击添加图片', w / 2, h / 2 + 8); context.restore();
        }} hitFunc={(context, shape) => { context.beginPath(); context.rect(0, 0, shape.width(), shape.height()); context.fillStrokeShape(shape); }} />;
        if (element.type === 'image') return <UploadedImage key={element.id} assetId={element.assetId} cameraExif={imageUsesCameraExif(element, Boolean(deck?.pptxSource))} options={imageOptions(element)} {...props} ref={ref} />;
        if (element.type === 'line') return <Shape key={element.id} ref={ref} {...props} stroke={paintColor(s.stroke,s.strokeOpacity)} strokeWidth={s.strokeWidth} fill={paintColor(s.stroke,s.strokeOpacity)}
          sceneFunc={(context, shape) => {
            const w = shape.width(), h = shape.height(), size = Math.min(w / 3, Math.max(8, s.strokeWidth * 4));
            context.beginPath(); context.moveTo(0, h / 2); context.lineTo(w, h / 2); context.strokeShape(shape);
            if (element.connector?.endArrow && s.strokeWidth > 0) { context.beginPath(); context.moveTo(w - size, h / 2 - size / 2); context.lineTo(w, h / 2); context.lineTo(w - size, h / 2 + size / 2); if (element.connector.endArrowStyle === 'open') context.strokeShape(shape); else { context.closePath(); context.fillShape(shape); } }
            if (element.connector?.startArrow && s.strokeWidth > 0) { context.beginPath(); context.moveTo(size, h / 2 - size / 2); context.lineTo(0, h / 2); context.lineTo(size, h / 2 + size / 2); if (element.connector.startArrowStyle === 'open') context.strokeShape(shape); else { context.closePath(); context.fillShape(shape); } }
          }} hitFunc={(context, shape) => { context.beginPath(); context.rect(0, -5, shape.width(), Math.max(14, shape.height() + 10)); context.fillStrokeShape(shape); }} />;
        if (element.type === 'path') return <Shape key={element.id} ref={ref} {...props} fill={s.fill} stroke={s.stroke} strokeWidth={s.strokeWidth} sceneFunc={context => {
          const canvas=context._context;
          canvas.fillStyle=paintColor(s.fill,s.fillOpacity);canvas.strokeStyle=paintColor(s.stroke,s.strokeOpacity);canvas.lineWidth=s.strokeWidth;
          for(const path of element.path!){const outline=new Path2D(pathData(path.commands,g.width,g.height));if(path.fill)canvas.fill(outline);if(path.stroke&&s.strokeWidth>0)canvas.stroke(outline);}
        }} hitFunc={(context, shape) => { context.beginPath(); context.rect(0,0,g.width,g.height); context.fillStrokeShape(shape); }} />;
        return <Shape key={element.id} ref={ref} {...props} fill={paintColor(s.fill,s.fillOpacity)} stroke={paintColor(s.stroke,s.strokeOpacity)} strokeWidth={s.strokeWidth}
          sceneFunc={(context, shape) => {
            shapeOutline(context, element.type, shape.width(), shape.height());
            context.fillStrokeShape(shape);
            if (element.text && element.id !== editingTextId) drawElementText(context, element);
          }}
          hitFunc={(context, shape) => {
            shapeOutline(context, element.type === 'roundRect' ? 'rect' : element.type, shape.width(), shape.height());
            context.fillStrokeShape(shape);
          }} />;
      })}
      {ghostElements.map(element => {
        const g = element.geometry;
        const role = placeholderRole(slide, element.id);
        const prompt = role && !element.text ? `[草稿] ${placeholderLabels[role]}` : '';
        const props = {
          id: `ghost_${element.id}`, x: g.x + g.width / 2, y: g.y + g.height / 2,
          width: g.width, height: g.height, offsetX: g.width / 2, offsetY: g.height / 2,
          rotation: g.rotation, opacity: 0.65, listening: false,
        };
        if (element.type === 'image' && element.assetId) return <UploadedImage key={element.id} {...props}
          assetId={element.assetId} cameraExif={imageUsesCameraExif(element, Boolean(deck?.pptxSource))}
          options={imageOptions(element)} />;
        if (element.type === 'text') return <Text key={element.id} {...props} text={prompt || element.text}
          fontFamily={element.style.fontFamily} fontSize={element.style.fontSizePt * 96 / 72}
          fontStyle={[element.style.bold ? 'bold' : '', element.style.italic ? 'italic' : ''].filter(Boolean).join(' ') || 'normal'}
          fill="#8B5CF6" align={element.style.align} verticalAlign={element.style.valign ?? 'top'}
          lineHeight={element.style.lineHeight ?? 1.2} wrap="word" />;
        if (hasTextBody(element.type)) return <Shape key={element.id} {...props}
          fill="#8B5CF622" stroke="#8B5CF6" strokeWidth={1.5 / scale} dash={[6 / scale, 4 / scale]}
          sceneFunc={(context, shape) => {
            shapeOutline(context, element.type, shape.width(), shape.height()); context.fillStrokeShape(shape);
            if (element.text) drawElementText(context, element, '#8B5CF6');
          }} />;
        if (element.type === 'line') return <Shape key={element.id} {...props} stroke="#8B5CF6" strokeWidth={Math.max(2, element.style.strokeWidth)}
          dash={[6 / scale, 4 / scale]} sceneFunc={(context, shape) => {
            const w = shape.width(), h = shape.height();
            context.beginPath(); context.moveTo(0, h / 2); context.lineTo(w, h / 2); context.strokeShape(shape);
          }} />;
        return <Rect key={element.id} {...props} cornerRadius={element.type === 'roundRect' ? Math.min(g.width, g.height) / 6 : 0}
          fill="#8B5CF620" stroke="#8B5CF6" strokeWidth={1.5 / scale} dash={[6 / scale, 4 / scale]} />;
      })}
      {deck && footerElements(deck, slide).map(({ element: e }) => <Text key={e.id} x={e.geometry.x} y={e.geometry.y} width={e.geometry.width} height={e.geometry.height} text={e.text} fontFamily={e.style.fontFamily} fontSize={e.style.fontSizePt * 96 / 72} fill={e.style.color} align={e.style.align} verticalAlign="middle" listening={false} />)}
      {deck && logoElements(deck, slide).map(e => <UploadedImage key={e.id} assetId={e.assetId} options={imageOptions(e)} x={e.geometry.x} y={e.geometry.y} width={e.geometry.width} height={e.geometry.height} opacity={e.style.opacity} listening={false} />)}
      {showGuides && <><Line points={[640, 0, 640, 720]} stroke="#D28CAA" strokeWidth={1 / scale} dash={[6 / scale, 5 / scale]} listening={false} /><Line points={[0, 360, 1280, 360]} stroke="#D28CAA" strokeWidth={1 / scale} dash={[6 / scale, 5 / scale]} listening={false} /></>}
      {snapGuides.map(guide => <Line key={guide.axis} points={guide.axis === 'x' ? [guide.position, 0, guide.position, 720] : [0, guide.position, 1280, guide.position]}
        stroke="#C5532F" strokeWidth={1 / scale} dash={[4 / scale, 3 / scale]} listening={false} />)}
      {marquee && <Rect x={Math.min(marquee.start.x, marquee.end.x)} y={Math.min(marquee.start.y, marquee.end.y)} width={Math.abs(marquee.end.x - marquee.start.x)} height={Math.abs(marquee.end.y - marquee.start.y)}
        fill="#C5532F12" stroke="#C5532F" strokeWidth={1 / scale} listening={false} />}
      {agentTargetIds.length > 0 && (() => {
        const table = agentCellId && slide.elements.find(e => agentTargetIds.includes(e.id) && e.table);
        const cell = table && tableLayout(table).find(c => c.cell.id === agentCellId);
        const g = cell && table ? { x: table.geometry.x + cell.x, y: table.geometry.y + cell.y, width: cell.width, height: cell.height } : selectionBounds(slide.elements.filter(e => agentTargetIds.includes(e.id)));
        if (!g) return null;
        return <Rect x={g.x - 5} y={g.y - 5} width={g.width + 10} height={g.height + 10}
          stroke="#8B5CF6" strokeWidth={2 / scale} dash={[8 / scale, 5 / scale]} listening={false} />;
      })()}
      {separate&&slide.elements.filter(e=>selectedIds.includes(e.id)&&(e.id!==focused||readOnly||selectionLocked)).map(e=>{const g=resolveGeometry(slide,e);return <Rect key={'selected_'+e.id} name="selection-outline" ref={node=>{if(node)outlines.current.set(e.id,node);else outlines.current.delete(e.id)}} x={g.x+g.width/2} y={g.y+g.height/2} width={g.width+4/scale} height={g.height+4/scale} offsetX={g.width/2+2/scale} offsetY={g.height/2+2/scale} rotation={g.rotation} stroke="#737373" strokeWidth={1/scale} dash={[3/scale,2/scale]} listening={false}/>})}
      {!paint && !readOnly && selectedIds.length === 1 && (() => {
        const e = slide.elements.find(e => e.id === selectedIds[0]);
        if (!e?.connector || e.locked) return null;
        return (['start', 'end'] as const).map(which => {
          const point = resolveEndpoint(slide, e.connector![which]);
          return <Circle name="connector-handle" key={which} x={point.x} y={point.y} radius={4 / scale} stroke="#737373" strokeWidth={1 / scale} hitStrokeWidth={8 / scale} fill="#FFFFFF" draggable
            onMouseDown={event => { event.cancelBubble = true; }}
            onDragStart={() => { onGeometryStart?.(); endpointDraftRef.current = { id: e.id, connector: structuredClone(e.connector!) }; }}
            onDragMove={event => {
              let endpoint: Endpoint = { x: event.target.x(), y: event.target.y() }, distance = 18 / scale;
              for (const target of slide.elements) if (target.type !== 'line' && !target.hidden) for (const anchor of ['top', 'left', 'bottom', 'right'] as const) {
                const p = anchorPoint(target, anchor), d = Math.hypot(event.target.x() - p.x, event.target.y() - p.y);
                if (d < distance) { distance = d; endpoint = { objectId: target.id, anchor }; }
              }
              const draft = { id: e.id, connector: { ...endpointDraftRef.current!.connector, [which]: endpoint } };
              endpointDraftRef.current = draft; setEndpointDraft(draft);
            }} onDragEnd={() => { const draft = endpointDraftRef.current; if (draft) onConnector?.(e.id, draft.connector); endpointDraftRef.current = null; setEndpointDraft(null); }} />;
        });
      })()}
      {!readOnly&&<Transformer visible={!paint} listening={!paint} ref={transformer} rotateEnabled={!slide.elements.some(e => selectedIds.includes(e.id) && (e.type === 'table' || e.type === 'chart'))} keepRatio enabledAnchors={selectedIds.length > 1 ? ['top-left', 'top-right', 'bottom-left', 'bottom-right'] : ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right']}
        onTransformStart={() => startGesture('transform')} onTransform={() => { refreshConnections(); }} onTransformEnd={finishGesture}
        flipEnabled={false} borderStroke="#737373" borderStrokeWidth={1} borderDash={[3, 2]} anchorStroke="#737373" anchorStrokeWidth={1} anchorFill="#FFFFFF" anchorSize={8} anchorCornerRadius={4} padding={2}
        rotateAnchorOffset={24} rotateLineVisible={false} rotateAnchorCursor="grab" anchorStyleFunc={styleSelectionAnchor}
        boundBoxFunc={(oldBox, box) => Math.abs(box.width) < 8 || Math.abs(box.height) < 8 ? oldBox : box} />}
    </Layer>
  </Stage>;
}
export const SlideThumbnailPreview = memo(function SlideThumbnailPreview({ deck, slide, width }: { deck: Deck; slide: Slide; width: number; index: number; variant: string }) {
  return <SlideCanvas deck={deck} slide={slide} width={width}/>;
}, (a, b) => a.width === b.width && a.variant === b.variant && a.deck.id === b.deck.id && a.slide.id === b.slide.id && a.slide.version === b.slide.version
  && (['footer', 'logo', 'theme', 'slides'] as const).every(k => (a.deck.fieldVersions[k] ?? 1) === (b.deck.fieldVersions[k] ?? 1))
  && a.index === b.index);
