import { useEffect, useMemo, useRef, useState } from 'react';
import type { Deck, ElementInput, GroupInput, NativeIllustrationMeta, Slide } from '@suslide/document';
import {
  buildDesignResourceClipboardPayload,
  compileResourceThumbnailModel,
  DESIGN_RESOURCE_CATEGORY_LABELS,
  DESIGN_RESOURCE_CATEGORY_TABS,
  DESIGN_RESOURCE_KIND_TABS,
  filterDesignResources,
  resolveDefaultResourceColors,
  RESOURCE_COLOR_PRESETS,
  type DesignResourceCategoryFilter,
  type DesignResourceKindFilter,
} from './designResourceModel.ts';
import './DesignResourceDialog.css';

type InsertPayload = {
  elements: ElementInput[];
  groups: GroupInput[];
};

type Props = {
  deck: Deck;
  slide: Slide;
  onClose: () => void;
  onInsert: (payload: InsertPayload, meta: NativeIllustrationMeta) => Promise<boolean>;
};

function hexToRgba(hex: string, alpha: number): string {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : '000000';
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

function NativeIllustrationThumb({
  meta,
  deck,
  slide,
  color,
  accent,
}: {
  meta: NativeIllustrationMeta;
  deck: Deck;
  slide: Slide;
  color: string;
  accent: string;
}) {
  const model = useMemo(
    () =>
      compileResourceThumbnailModel(
        meta,
        deck,
        slide,
        { color, accent },
        meta.kind === 'diagram' ? 276 : 68,
      ),
    [meta, deck, slide, color, accent],
  );

  return (
    <div className="dr-thumb-frame" aria-hidden="true">
      <div
        className="dr-thumb-stage"
        style={{
          aspectRatio: `${model.aspectWidth} / ${model.aspectHeight}`,
          background: model.background,
        }}
      >
        {model.primitives.map(prim => {
          if (prim.kind === 'line') {
            return (
              <div
                key={prim.id}
                className="dr-thumb-line"
                style={{
                  left: `${prim.leftPct}%`,
                  top: `${prim.topPct}%`,
                  width: `${prim.lengthPct}%`,
                  height: `${prim.strokeWidthPx}px`,
                  background: prim.stroke,
                  color: prim.stroke,
                  opacity: prim.opacity,
                  transform: `translateY(-50%) rotate(${prim.angleDeg}deg)`,
                }}
              >
                {prim.startArrow && <i className="dr-thumb-arrow-start" />}
                {prim.endArrow && <i className="dr-thumb-arrow-end" />}
              </div>
            );
          }

          const justifyContent =
            prim.align === 'left' ? 'flex-start' : prim.align === 'right' ? 'flex-end' : 'center';
          const alignItems =
            prim.valign === 'top' ? 'flex-start' : prim.valign === 'bottom' ? 'flex-end' : 'center';

          return (
            <div
              key={prim.id}
              className="dr-thumb-box"
              style={{
                left: `${prim.leftPct}%`,
                top: `${prim.topPct}%`,
                width: `${prim.widthPct}%`,
                height: `${prim.heightPct}%`,
                borderRadius: prim.borderRadiusPx,
                backgroundColor: prim.fillOpacity > 0 ? hexToRgba(prim.fill, prim.fillOpacity) : 'transparent',
                border:
                  prim.strokeWidthPx > 0 && prim.strokeOpacity > 0
                    ? `${prim.strokeWidthPx}px solid ${hexToRgba(prim.stroke, prim.strokeOpacity)}`
                    : 'none',
                opacity: prim.opacity,
                transform: prim.rotation ? `rotate(${prim.rotation}deg)` : undefined,
                color: prim.textColor,
                fontSize: `${prim.fontSizePx}px`,
                fontWeight: prim.bold ? 600 : 400,
                textAlign: prim.align,
                justifyContent,
                alignItems,
              }}
            >
              {prim.text}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function DesignResourceDialog({ deck, slide, onClose, onInsert }: Props) {
  const defaultColors = useMemo(() => resolveDefaultResourceColors(deck), [deck]);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<DesignResourceKindFilter>('all');
  const [category, setCategory] = useState<DesignResourceCategoryFilter>('all');
  const [color, setColor] = useState(defaultColors.color);
  const [accent, setAccent] = useState(defaultColors.accent);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  const filtered = useMemo(
    () => filterDesignResources({ query, kind, category }),
    [query, kind, category],
  );
  const diagrams = useMemo(() => filtered.filter(item => item.kind === 'diagram'), [filtered]);
  const icons = useMemo(() => filtered.filter(item => item.kind === 'icon'), [filtered]);

  async function handleSelect(meta: NativeIllustrationMeta) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyId(meta.id);
    setError('');
    try {
      const payload = buildDesignResourceClipboardPayload(meta, deck, slide, { color, accent });
      const ok = await onInsert({ elements: payload.elements, groups: payload.groups }, meta);
      if (ok) {
        onClose();
      } else {
        setError('当前处于只读或文稿已变更，请重试插入。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '设计资源生成失败，请重试。');
    } finally {
      busyRef.current = false;
      setBusyId(null);
    }
  }

  const isThemeColorActive =
    color.toUpperCase() === defaultColors.color.toUpperCase() &&
    accent.toUpperCase() === defaultColors.accent.toUpperCase();

  return (
    <div
      className="image-crop-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !busyRef.current) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="image-crop-dialog design-resource-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="design-resource-title"
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape' && !busyRef.current) {
            event.preventDefault();
            onClose();
            return;
          }
          if (event.key === 'Tab' && dialogRef.current) {
            const fields = Array.from(
              dialogRef.current.querySelectorAll<HTMLElement>(
                'button:not(:disabled),input:not(:disabled),select:not(:disabled)',
              ),
            );
            if (!fields.length) return;
            const index = fields.indexOf(document.activeElement as HTMLElement);
            if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === fields.length - 1)) {
              event.preventDefault();
              fields[event.shiftKey ? fields.length - 1 : 0]?.focus();
            }
          }
        }}
      >
        <header className="image-crop-header">
          <span>
            <span className="dr-header-mark" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
            <strong id="design-resource-title">素材库 · 图标与科研图示</strong>
          </span>
          <button
            type="button"
            className="dr-close-btn"
            aria-label="关闭设计资源"
            disabled={Boolean(busyId)}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="dr-toolbar">
          <div className="dr-toolbar-top">
            <div className="dr-search-wrap">
              <input
                ref={searchInputRef}
                type="search"
                className="dr-search-input"
                aria-label="搜索设计资源"
                placeholder="搜索芯片、缓存层次、五级流水线、Transformer、实验对照…"
                value={query}
                maxLength={80}
                onChange={event => setQuery(event.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="dr-search-clear"
                  aria-label="清空搜索"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                >
                  ×
                </button>
              )}
            </div>

            <div className="dr-kind-tabs" role="group" aria-label="资源类型">
              {DESIGN_RESOURCE_KIND_TABS.map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  className="dr-kind-tab"
                  aria-pressed={kind === tab.id}
                  onClick={() => setKind(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="dr-toolbar-bottom">
            <div className="dr-category-pills" role="group" aria-label="资源学科分类">
              {DESIGN_RESOURCE_CATEGORY_TABS.map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  className="dr-category-pill"
                  aria-pressed={category === tab.id}
                  onClick={() => setCategory(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="dr-palette-bar" aria-label="配色方案">
              <button
                type="button"
                className="dr-palette-preset"
                aria-pressed={isThemeColorActive}
                onClick={() => {
                  setColor(defaultColors.color);
                  setAccent(defaultColors.accent);
                }}
              >
                <span className="dr-swatch-pair" aria-hidden="true">
                  <i className="dr-swatch-dot" style={{ background: defaultColors.color }} />
                  <i className="dr-swatch-dot" style={{ background: defaultColors.accent }} />
                </span>
                跟随主题
              </button>
              {RESOURCE_COLOR_PRESETS.map(preset => {
                const active =
                  color.toUpperCase() === preset.color.toUpperCase() &&
                  accent.toUpperCase() === preset.accent.toUpperCase();
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className="dr-palette-preset"
                    aria-pressed={active}
                    onClick={() => {
                      setColor(preset.color);
                      setAccent(preset.accent);
                    }}
                  >
                    <span className="dr-swatch-pair" aria-hidden="true">
                      <i className="dr-swatch-dot" style={{ background: preset.color }} />
                      <i className="dr-swatch-dot" style={{ background: preset.accent }} />
                    </span>
                    {preset.label}
                  </button>
                );
              })}
              <label className="dr-color-picker">
                <span>主色</span>
                <input
                  type="color"
                  aria-label="资源主色"
                  value={color}
                  onChange={event => setColor(event.target.value.toUpperCase())}
                />
              </label>
              <label className="dr-color-picker">
                <span>辅色</span>
                <input
                  type="color"
                  aria-label="资源辅色"
                  value={accent}
                  onChange={event => setAccent(event.target.value.toUpperCase())}
                />
              </label>
            </div>
          </div>
        </div>

        <div className="dr-body">
          {filtered.length === 0 && (
            <div className="dr-empty">
              未找到与“{query.trim()}”匹配的设计资源，请尝试搜索“芯片”“缓存”“流水线”“注意力”或切换分类。
            </div>
          )}

          {diagrams.length > 0 && (
            <section className="dr-section" aria-label="科研图示列表">
              <div className="dr-section-head">
                <h3>科研图示（{diagrams.length}）</h3>
                <span>带锚点连接线与中文标注，插入后可双击改字或取消组合编辑</span>
              </div>
              <div className="dr-diagram-grid">
                {diagrams.map(meta => (
                  <button
                    key={meta.id}
                    type="button"
                    className="dr-card dr-card-diagram"
                    data-resource-id={meta.id}
                    aria-label={`插入科研图示：${meta.name}`}
                    disabled={Boolean(busyId)}
                    onClick={() => void handleSelect(meta)}
                  >
                    <NativeIllustrationThumb
                      meta={meta}
                      deck={deck}
                      slide={slide}
                      color={color}
                      accent={accent}
                    />
                    <div className="dr-card-meta">
                      <div className="dr-card-title-row">
                        <span className="dr-card-title">{meta.name}</span>
                        <span className="dr-card-badge">
                          {DESIGN_RESOURCE_CATEGORY_LABELS[meta.category]}
                        </span>
                      </div>
                      <p className="dr-card-summary">{meta.summary}</p>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {icons.length > 0 && (
            <section className="dr-section" aria-label="原生图标列表">
              <div className="dr-section-head">
                <h3>原生图标（{icons.length}）</h3>
                <span>纯原生几何对象组合，统一笔触与主辅色，可自由缩放解组</span>
              </div>
              <div className="dr-icon-grid">
                {icons.map(meta => (
                  <button
                    key={meta.id}
                    type="button"
                    className="dr-card dr-card-icon"
                    data-resource-id={meta.id}
                    aria-label={`插入图标：${meta.name}`}
                    disabled={Boolean(busyId)}
                    onClick={() => void handleSelect(meta)}
                  >
                    <NativeIllustrationThumb
                      meta={meta}
                      deck={deck}
                      slide={slide}
                      color={color}
                      accent={accent}
                    />
                    <div className="dr-card-meta">
                      <div className="dr-card-title-row">
                        <span className="dr-card-title">{meta.name}</span>
                        <span className="dr-card-badge">
                          {DESIGN_RESOURCE_CATEGORY_LABELS[meta.category]}
                        </span>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>

        {error && (
          <div className="image-crop-error" role="alert">
            {error}
          </div>
        )}

        <footer className="image-crop-footer">
          <span>点选即以原生组合插入当前页，支持 Ctrl+Z 一次撤销、Ctrl+Shift+G 取消组合单独编辑。</span>
          <button type="button" disabled={Boolean(busyId)} onClick={onClose}>
            关闭
          </button>
        </footer>
      </div>
    </div>
  );
}
