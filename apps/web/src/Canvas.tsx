import { useEffect, useRef, useState } from 'react';
import Konva from 'konva';
import { Stage, Layer, Rect, Ellipse, Text, Line, Image as KonvaImage, Transformer } from 'react-konva';
import type { Element, Geometry, Slide } from '@mappt/document';
import { assetImage } from './api.ts';

const cache = new Map<string, Promise<HTMLImageElement>>();
function UploadedImage({ assetId, ...props }: any) {
  const [image, setImage] = useState<HTMLImageElement>();
  useEffect(() => {
    let active = true;
    if (!cache.has(assetId)) cache.set(assetId, assetImage(assetId));
    cache.get(assetId)!.then(value => { if (active) setImage(value); }).catch(() => { cache.delete(assetId); });
    return () => { active = false; };
  }, [assetId]);
  return <KonvaImage image={image} {...props} />;
}
type CanvasProps = {
  slide: Slide;
  width: number;
  selectedId?: string | null;
  agentTargetId?: string | null;
  readOnly?: boolean;
  showGrid?: boolean;
  showGuides?: boolean;
  onSelect?: (id: string | null) => void;
  onEditText?: (element: Element) => void;
  onGeometryStart?: (id: string) => void;
  onGeometry?: (id: string, geometry: Geometry) => void;
};
export function SlideCanvas({ slide, width, selectedId, agentTargetId, readOnly = true, showGrid = false, showGuides = false, onSelect, onEditText, onGeometryStart, onGeometry }: CanvasProps) {
  const nodes = useRef(new Map<string, Konva.Node>());
  const transformer = useRef<Konva.Transformer>(null);
  const scale = width / 1280;
  useEffect(() => {
    const node = selectedId ? nodes.current.get(selectedId) : null;
    transformer.current?.nodes(node && !readOnly ? [node] : []);
    transformer.current?.getLayer()?.batchDraw();
  }, [selectedId, readOnly, slide]);
  return <Stage width={width} height={720 * scale} scaleX={scale} scaleY={scale}
    onMouseDown={event => { if (event.target === event.target.getStage() || event.target.name() === 'slide-background') onSelect?.(null); }}>
    <Layer>
      <Rect name="slide-background" width={1280} height={720} fill={slide.background} />
      {showGrid && Array.from({ length: 31 }, (_, index) => <Line key={`grid-x-${index}`} points={[(index + 1) * 40, 0, (index + 1) * 40, 720]} stroke="#C8D3E8" strokeWidth={0.5 / scale} opacity={0.6} listening={false} />)}
      {showGrid && Array.from({ length: 17 }, (_, index) => <Line key={`grid-y-${index}`} points={[0, (index + 1) * 40, 1280, (index + 1) * 40]} stroke="#C8D3E8" strokeWidth={0.5 / scale} opacity={0.6} listening={false} />)}
      {slide.elements.map(element => {
        const g = element.geometry, s = element.style;
        const props = {
          id: element.id, x: g.x + g.width / 2, y: g.y + g.height / 2,
          width: g.width, height: g.height, offsetX: g.width / 2, offsetY: g.height / 2,
          rotation: g.rotation, opacity: s.opacity, draggable: !readOnly,
          onMouseDown: (event: Konva.KonvaEventObject<MouseEvent>) => { event.cancelBubble = true; onSelect?.(element.id); },
          onTap: () => onSelect?.(element.id),
          onDblClick: () => { if (!readOnly && element.type === 'text') onEditText?.(element); },
          onDragStart: () => { onSelect?.(element.id); onGeometryStart?.(element.id); },
          onTransformStart: () => onGeometryStart?.(element.id),
          onDragEnd: (event: Konva.KonvaEventObject<DragEvent>) => {
            onGeometry?.(element.id, { ...g, x: Math.round(event.target.x() - g.width / 2), y: Math.round(event.target.y() - g.height / 2) });
          },
          onTransformEnd: (event: Konva.KonvaEventObject<Event>) => {
            const node = event.target;
            const w = Math.max(4, Math.round(g.width * node.scaleX()));
            const h = Math.max(4, Math.round(g.height * node.scaleY()));
            node.scaleX(1); node.scaleY(1); node.offsetX(element.type === 'ellipse' ? 0 : w / 2); node.offsetY(element.type === 'ellipse' ? 0 : h / 2);
            onGeometry?.(element.id, { x: Math.round(node.x() - w / 2), y: Math.round(node.y() - h / 2), width: w, height: h, rotation: Math.round(node.rotation()) });
          },
        };
        const ref = (node: Konva.Node | null) => { if (node) nodes.current.set(element.id, node); else nodes.current.delete(element.id); };
        if (element.type === 'text') return <Text key={element.id} ref={ref} {...props} text={element.text}
          fontFamily={s.fontFamily} fontSize={s.fontSizePt * 96 / 72} fontStyle={[s.bold ? 'bold' : '', s.italic ? 'italic' : ''].filter(Boolean).join(' ') || 'normal'} textDecoration={s.underline ? 'underline' : ''} fill={s.color} align={s.align} lineHeight={s.lineHeight ?? 1.2} wrap="word" />;
        if (element.type === 'image') return <UploadedImage key={element.id} assetId={element.assetId} {...props} ref={ref} />;
        if (element.type === 'ellipse') return <Ellipse key={element.id} ref={ref} {...props} radiusX={g.width / 2} radiusY={g.height / 2}
          offsetX={0} offsetY={0} fill={s.fill} stroke={s.stroke} strokeWidth={s.strokeWidth} />;
        return <Rect key={element.id} ref={ref} {...props} fill={s.fill} stroke={s.stroke} strokeWidth={s.strokeWidth} />;
      })}
      {showGuides && <><Line points={[640, 0, 640, 720]} stroke="#D28CAA" strokeWidth={1 / scale} dash={[6 / scale, 5 / scale]} listening={false} /><Line points={[0, 360, 1280, 360]} stroke="#D28CAA" strokeWidth={1 / scale} dash={[6 / scale, 5 / scale]} listening={false} /></>}
      {agentTargetId && (() => {
        const element = slide.elements.find(e => e.id === agentTargetId);
        if (!element) return null;
        const g = element.geometry;
        return <Rect x={g.x - 5} y={g.y - 5} width={g.width + 10} height={g.height + 10}
          stroke="#8B5CF6" strokeWidth={2 / scale} dash={[8 / scale, 5 / scale]} listening={false} />;
      })()}
      <Transformer ref={transformer} rotateEnabled enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right', 'middle-left', 'middle-right']}
        flipEnabled={false} borderStroke="#C5532F" anchorStroke="#C5532F" anchorFill="#FFFFFF" anchorSize={7} padding={2}
        boundBoxFunc={(oldBox, box) => Math.abs(box.width) < 8 || Math.abs(box.height) < 8 ? oldBox : box} />
    </Layer>
  </Stage>;
}
