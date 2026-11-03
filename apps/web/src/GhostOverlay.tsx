import { useState, useMemo } from 'react';
import { Sparkles, Check, X, Eye, LoaderCircle, Bot, ChevronUp, ChevronDown, Trash2, RefreshCw } from 'lucide-react';
import { resolveGeometry, type Element, type Slide, type ObjectChange } from '@mappt/document';
import type { Proposal } from '../../api/src/store.ts';

export type GhostHighlightItem = {
  id: string;
  name: string;
  status: 'added' | 'changed' | 'removed';
  fields?: string[];
  geometry: { x: number; y: number; width: number; height: number; rotation: number };
};

type Props = {
  scale: number;
  slide: Slide;
  proposal: Proposal;
  inPreview: boolean;
  diffObjects: ObjectChange[];
  draftSlide?: Slide;
  processing: boolean;
  onApply: () => void;
  onReject: () => void;
  onTogglePreview: () => void;
};

export function GhostOverlay({
  scale,
  slide,
  proposal,
  inPreview,
  diffObjects,
  draftSlide,
  processing,
  onApply,
  onReject,
  onTogglePreview,
}: Props) {
  const [minimized, setMinimized] = useState(false);
  const [selectedHighlightId, setSelectedHighlightId] = useState<string | null>(null);

  // 计算差异元素的屏幕空间高亮几何
  const highlights: GhostHighlightItem[] = useMemo(() => {
    const list: GhostHighlightItem[] = [];
    for (const obj of diffObjects) {
      if (obj.status === 'added' && draftSlide) {
        const el = draftSlide.elements.find(e => e.id === obj.id);
        if (el) {
          const g = resolveGeometry(draftSlide, el);
          list.push({ id: obj.id, name: el.name || obj.name, status: 'added', geometry: g });
        }
      } else if (obj.status === 'changed') {
        const targetSlide = inPreview && draftSlide ? draftSlide : slide;
        const el = targetSlide.elements.find(e => e.id === obj.id) ?? slide.elements.find(e => e.id === obj.id);
        if (el) {
          const g = resolveGeometry(targetSlide, el);
          list.push({ id: obj.id, name: el.name || obj.name, status: 'changed', fields: obj.fields, geometry: g });
        }
      } else if (obj.status === 'removed') {
        const el = slide.elements.find(e => e.id === obj.id);
        if (el) {
          const g = resolveGeometry(slide, el);
          list.push({ id: obj.id, name: el.name || obj.name, status: 'removed', geometry: g });
        }
      }
    }
    return list;
  }, [diffObjects, slide, draftSlide, inPreview]);

  const addedCount = diffObjects.filter(o => o.status === 'added').length;
  const changedCount = diffObjects.filter(o => o.status === 'changed').length;
  const removedCount = diffObjects.filter(o => o.status === 'removed').length;

  return (
    <div className="ghost-overlay-container" aria-label="草稿幽灵态审阅层">
      {/* 1. 元素流光高亮选框与状态 Badge */}
      {highlights.map(item => {
        const g = item.geometry;
        const isSelected = selectedHighlightId === item.id;
        const style = {
          left: `${g.x * scale}px`,
          top: `${g.y * scale}px`,
          width: `${g.width * scale}px`,
          height: `${g.height * scale}px`,
          transform: g.rotation ? `rotate(${g.rotation}deg)` : undefined,
          transformOrigin: 'center center',
        };

        const label =
          item.status === 'added'
            ? '✨ 待审新增'
            : item.status === 'changed'
            ? '✨ 待审修改'
            : '🗑️ 待审删除';

        return (
          <div
            key={item.id}
            className={`ghost-element-highlight ${item.status} ${isSelected ? 'active' : ''}`}
            style={style}
            onClick={e => {
              e.stopPropagation();
              setSelectedHighlightId(item.id === selectedHighlightId ? null : item.id);
            }}
          >
            <div className="ghost-badge">
              {item.status === 'added' && <Sparkles size={11} />}
              {item.status === 'changed' && <RefreshCw size={11} />}
              {item.status === 'removed' && <Trash2 size={11} />}
              <span>{label}</span>
              <small className="ghost-badge-name">{item.name}</small>
            </div>
          </div>
        );
      })}

      {/* 2. 画布中央悬浮行内即时审阅胶囊 (Inline Review Capsule) */}
      <div className={`ghost-review-capsule ${minimized ? 'minimized' : ''}`}>
        <div className="capsule-header">
          <div className="capsule-icon-wrap" title={proposal.actor.name}>
            <Bot size={15} />
            <span className="sparkle-pulse" />
          </div>
          <div className="capsule-info">
            <div className="capsule-title-row">
              <span className="capsule-author">{proposal.actor.name}</span>
              <span className="capsule-divider">·</span>
              <span className="capsule-title" title={proposal.title}>{proposal.title}</span>
            </div>
            <div className="capsule-meta-row">
              <span className={`capsule-mode-tag ${inPreview ? 'preview' : 'ghost'}`}>
                {inPreview ? '全草稿预览' : '草稿幽灵态'}
              </span>
              <span className="capsule-stats">
                本页{' '}
                {[
                  addedCount ? `新增 ${addedCount}` : '',
                  changedCount ? `修改 ${changedCount}` : '',
                  removedCount ? `删除 ${removedCount}` : '',
                ]
                  .filter(Boolean)
                  .join(' / ') || '无本页变更'}
              </span>
            </div>
          </div>
        </div>

        {!minimized && (
          <div className="capsule-actions">
            <button
              className="capsule-btn apply"
              disabled={processing}
              onClick={onApply}
              title="采纳此提案并应用到正式文稿"
            >
              {processing ? <LoaderCircle size={13} className="spin" /> : <Check size={13} />}
              <span>采纳修改</span>
            </button>

            <button
              className="capsule-btn reject"
              disabled={processing}
              onClick={onReject}
              title="拒绝此提案"
            >
              <X size={13} />
              <span>拒绝</span>
            </button>

            <button
              className="capsule-btn toggle"
              disabled={processing}
              onClick={onTogglePreview}
              title={inPreview ? '退出预览，保留幽灵态' : '切换到全草稿真实渲染'}
            >
              <Eye size={13} />
              <span>{inPreview ? '切回幽灵' : '查看预览'}</span>
            </button>
          </div>
        )}

        <button
          className="capsule-minimize-btn"
          onClick={() => setMinimized(!minimized)}
          aria-label={minimized ? '展开审阅胶囊' : '折叠审阅胶囊'}
          title={minimized ? '展开' : '折叠'}
        >
          {minimized ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>
      </div>
    </div>
  );
}
