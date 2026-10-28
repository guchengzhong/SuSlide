import { useEffect, useRef, useState } from 'react';
import Konva from 'konva';
import { Stage, Layer, Rect, Ellipse, Text, Shape, Line, Transformer } from 'react-konva';
import { expandSelection, geometryBounds, imageLayout, imageOptions, layoutText, selectionBounds, snapTranslation, type Element, type Geometry, type Slide, type SnapGuide } from '@mappt/document';
import { assetImage } from './api.ts';
import { measureText, textFont } from './text.ts';

function UploadedImage({ assetId, options, ...props }: any) {
  const [image, setImage] = useState<HTMLImageElement>();
  useEffect(() => {
    let active = true;
    setImage(undefined);
    void assetImage(assetId).then(value => { if (active) setImage(value); }).catch(() => {});
    return () => { active = false; };
  }, [assetId]);
  return <Shape {...props} fill="#000000" sceneFunc={context => {
    if (!image) return;
    const { source: s, destination: d } = imageLayout(options, props, { width: image.naturalWidth, height: image.naturalHeight });
    context.drawImage(image, s.x, s.y, s.width, s.height, d.x, d.y, d.width, d.height);
  }} hitFunc={(context, shape) => { context.beginPath(); context.rect(0, 0, props.width, props.height); context.fillStrokeShape(shape); }} />;
}
type CanvasProps = {
  slide: Slide;
  width: number;
  selectedIds?: string[];
  agentTargetIds?: string[];
  readOnly?: boolean;
  showGrid?: boolean;
  showGuides?: boolean;
  snap?: boolean;
  onSelect?: (ids: string[]) => void;
  onEditText?: (element: Element) => void;
  onEditImage?: (element: Element) => void;
  onGeometryStart?: () => void;
  onGeometry?: (changes: { id: string; geometry: Geometry }[]) => void;
  onContextMenu?: (point: { x: number; y: number }, ids: string[]) => void;
};
type Gesture = { kind: 'drag' | 'transform'; items: { id: string; geometry: Geometry }[] };
type Marquee = { start: { x: number; y: number }; end: { x: number; y: number }; initial: string[] };
export function SlideCanvas({ slide, width, selectedIds = [], agentTargetIds = [], readOnly = true, showGrid = false, showGuides = false, snap = true, onSelect, onEditText, onEditImage, onGeometryStart, onGeometry, onContextMenu }: CanvasProps) {
  const nodes = useRef(new Map<string, Konva.Node>());
  const stage = useRef<Konva.Stage>(null);
  const transformer = useRef<Konva.Transformer>(null);
  const gesture = useRef<Gesture | null>(null);
  const marqueeRef = useRef<Marquee | null>(null);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const scale = width / 1280;
  const selectionKey = selectedIds.join(',');
  const selectionLocked = slide.elements.some(e => selectedIds.includes(e.id) && e.locked);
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
      const g = element.geometry;
      const node = nodes.current.get(element.id);
      node?.setAttrs({ x: g.x + g.width / 2, y: g.y + g.height / 2, width: g.width, height: g.height,
        offsetX: element.type === 'ellipse' ? 0 : g.width / 2, offsetY: element.type === 'ellipse' ? 0 : g.height / 2,
        rotation: g.rotation, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 });
    }
    transformer.current?.nodes(readOnly || selectionLocked ? [] : selectedIds.map(id => nodes.current.get(id)).filter((node): node is Konva.Node => Boolean(node)));
    transformer.current?.getLayer()?.batchDraw();
  }, [selectionKey, readOnly, slide]);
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
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') { marqueeRef.current = null; setMarquee(null); cancelGesture(); } };
    window.addEventListener('mouseup', release); window.addEventListener('keydown', cancel);
    return () => { window.removeEventListener('mouseup', release); window.removeEventListener('keydown', cancel); };
  }, [slide, onSelect, scale]);
  function choose(id: string, event: MouseEvent) {
    if (event.button !== 0) return;
    const unit = expandSelection(slide, [id]);
    if (event.shiftKey || event.ctrlKey || event.metaKey) onSelect?.(unit.every(value => selectedIds.includes(value)) ? selectedIds.filter(value => !unit.includes(value)) : [...selectedIds, ...unit]);
    else if (!unit.every(value => selectedIds.includes(value))) onSelect?.(unit);
  }
  function startGesture(kind: Gesture['kind'], lead?: string) {
    if (readOnly || gesture.current) return;
    const ids = lead && !selectedIds.includes(lead) ? [lead] : selectedIds;
    if (slide.elements.some(e => ids.includes(e.id) && e.locked)) return;
    gesture.current = { kind, items: slide.elements.filter(item => ids.includes(item.id)).map(item => ({ id: item.id, geometry: { ...item.geometry } })) };
    onGeometryStart?.();
  }
  function dragMove(id: string, event: Konva.KonvaEventObject<DragEvent>) {
    const current = gesture.current;
    const lead = current?.items.find(item => item.id === id);
    if (!current || !lead) return;
    const delta = { x: event.target.x() - lead.geometry.x - lead.geometry.width / 2, y: event.target.y() - lead.geometry.y - lead.geometry.height / 2 };
    const movement = snap && !event.evt.altKey ? snapTranslation(current.items, slide.elements.filter(e => !e.hidden), delta, 6 / scale) : { ...delta, guides: [] };
    for (const item of current.items) nodes.current.get(item.id)?.position({ x: item.geometry.x + item.geometry.width / 2 + movement.x, y: item.geometry.y + item.geometry.height / 2 + movement.y });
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
      const geometry = { x: precise(node.x() - w / 2), y: precise(node.y() - h / 2), width: w, height: h, rotation: precise(node.rotation()) };
      node.scale({ x: 1, y: 1 }); node.size({ width: w, height: h });
      const ellipse = slide.elements.find(element => element.id === item.id)?.type === 'ellipse';
      node.offset({ x: ellipse ? 0 : w / 2, y: ellipse ? 0 : h / 2 });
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
        offsetX: element?.type === 'ellipse' ? 0 : g.width / 2, offsetY: element?.type === 'ellipse' ? 0 : g.height / 2,
        rotation: g.rotation, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 });
    }
    setSnapGuides([]); transformer.current?.forceUpdate();
  }
  return <Stage ref={stage} width={width} height={720 * scale} scaleX={scale} scaleY={scale}
    onMouseDown={event => {
      if (event.evt.button !== 0 || (event.target !== event.target.getStage() && event.target.name() !== 'slide-background')) return;
      const initial = event.evt.shiftKey || event.evt.ctrlKey || event.evt.metaKey ? selectedIds : [];
      onSelect?.(initial);
      if (readOnly || !onSelect) return;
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
        const props = {
          id: element.id, x: g.x + g.width / 2, y: g.y + g.height / 2,
          width: g.width, height: g.height, offsetX: g.width / 2, offsetY: g.height / 2,
          rotation: g.rotation, opacity: element.hidden ? 0 : s.opacity, listening: !element.hidden,
          draggable: !readOnly && !element.hidden && !element.locked && !lockedGroup(element.id) && !(selectedIds.includes(element.id) && selectionLocked),
          onMouseDown: (event: Konva.KonvaEventObject<MouseEvent>) => { event.cancelBubble = true; choose(element.id, event.evt); },
          onTap: () => onSelect?.(expandSelection(slide, [element.id])),
          onDblClick: () => { if (!readOnly && !element.locked) { if (element.type === 'text') onEditText?.(element); if (element.type === 'image') onEditImage?.(element); } },
          onDragStart: () => startGesture('drag', element.id),
          onDragMove: (event: Konva.KonvaEventObject<DragEvent>) => dragMove(element.id, event),
          onDragEnd: finishGesture,
        };
        const ref = (node: Konva.Node | null) => { if (node) nodes.current.set(element.id, node); else nodes.current.delete(element.id); };
        if (element.type === 'text' && element.paragraphs) return <Shape key={element.id} ref={ref} {...props} fill={s.color}
          sceneFunc={context => {
            context.save(); context.beginPath(); context.rect(0, 0, g.width, g.height); context.clip();
            for (const fragment of layoutText(element, measureText).fragments) {
              context.setAttr('font', textFont(fragment.style)); context.setAttr('fillStyle', fragment.style.color); context.setAttr('textBaseline', 'alphabetic');
              context.fillText(fragment.text, fragment.x, fragment.y);
              if (fragment.style.underline) {
                context.setAttr('strokeStyle', fragment.style.color); context.setAttr('lineWidth', Math.max(1, fragment.style.fontSizePt / 14));
                context.beginPath(); context.moveTo(fragment.x, fragment.y + 2); context.lineTo(fragment.x + fragment.width, fragment.y + 2); context.stroke();
              }
            }
            context.restore();
          }} hitFunc={(context, shape) => { context.beginPath(); context.rect(0, 0, g.width, g.height); context.fillStrokeShape(shape); }} />;
        if (element.type === 'text') return <Text key={element.id} ref={ref} {...props} text={element.text}
          fontFamily={s.fontFamily} fontSize={s.fontSizePt * 96 / 72} fontStyle={[s.bold ? 'bold' : '', s.italic ? 'italic' : ''].filter(Boolean).join(' ') || 'normal'} textDecoration={s.underline ? 'underline' : ''} fill={s.color} align={s.align} verticalAlign={s.valign ?? 'top'} lineHeight={s.lineHeight ?? 1.2} wrap="word" />;
        if (element.type === 'image') return <UploadedImage key={element.id} assetId={element.assetId} options={imageOptions(element)} {...props} ref={ref} />;
        if (element.type === 'ellipse') return <Ellipse key={element.id} ref={ref} {...props} radiusX={g.width / 2} radiusY={g.height / 2}
          offsetX={0} offsetY={0} fill={s.fill} stroke={s.stroke} strokeWidth={s.strokeWidth} />;
        return <Rect key={element.id} ref={ref} {...props} fill={s.fill} stroke={s.stroke} strokeWidth={s.strokeWidth} />;
      })}
      {showGuides && <><Line points={[640, 0, 640, 720]} stroke="#D28CAA" strokeWidth={1 / scale} dash={[6 / scale, 5 / scale]} listening={false} /><Line points={[0, 360, 1280, 360]} stroke="#D28CAA" strokeWidth={1 / scale} dash={[6 / scale, 5 / scale]} listening={false} /></>}
      {snapGuides.map(guide => <Line key={guide.axis} points={guide.axis === 'x' ? [guide.position, 0, guide.position, 720] : [0, guide.position, 1280, guide.position]}
        stroke="#C5532F" strokeWidth={1 / scale} dash={[4 / scale, 3 / scale]} listening={false} />)}
      {marquee && <Rect x={Math.min(marquee.start.x, marquee.end.x)} y={Math.min(marquee.start.y, marquee.end.y)} width={Math.abs(marquee.end.x - marquee.start.x)} height={Math.abs(marquee.end.y - marquee.start.y)}
        fill="#C5532F12" stroke="#C5532F" strokeWidth={1 / scale} listening={false} />}
      {agentTargetIds.length > 0 && (() => {
        const g = selectionBounds(slide.elements.filter(e => agentTargetIds.includes(e.id)));
        if (!g) return null;
        return <Rect x={g.x - 5} y={g.y - 5} width={g.width + 10} height={g.height + 10}
          stroke="#8B5CF6" strokeWidth={2 / scale} dash={[8 / scale, 5 / scale]} listening={false} />;
      })()}
      <Transformer ref={transformer} rotateEnabled keepRatio enabledAnchors={selectedIds.length > 1 ? ['top-left', 'top-right', 'bottom-left', 'bottom-right'] : ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'middle-left', 'middle-right']}
        onTransformStart={() => startGesture('transform')} onTransformEnd={finishGesture}
        flipEnabled={false} borderStroke="#C5532F" anchorStroke="#C5532F" anchorFill="#FFFFFF" anchorSize={7} padding={2}
        boundBoxFunc={(oldBox, box) => Math.abs(box.width) < 8 || Math.abs(box.height) < 8 ? oldBox : box} />
    </Layer>
  </Stage>;
}
