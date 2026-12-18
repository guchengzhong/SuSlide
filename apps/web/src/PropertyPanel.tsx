import { AlignCenter, AlignLeft, AlignRight, Bold, Italic, Underline, Eye, EyeOff, Group, Image, Layers, Lock, LockOpen, MousePointer2, Sparkles, Square, Type } from 'lucide-react';
import { hasTextBody, layoutLabels, placeholderLabels, placeholderRole, anchorLabels, attachedLine, geometryOperation, resolveEndpoint, type Anchor, type Connector, imageFitLabels, imageOptions, layoutText, selectionUnits, type ChartOptions, type Deck, type Element, type ImagePatch, type ObjectState, type Operation, type Slide } from '@suslide/document';
import { ColorInput, CommitField, IconButton } from './ui.tsx';
import type { EditDraftStore } from './editDrafts.ts';
import { measureText } from './text.ts';
import { buildBatchStyleOps, deriveFormatSelection } from './formatBrush.tsx';
import './formatBrush.css';
import type { RibbonAction } from './Ribbon.tsx';

type Props = { deck: Deck; slide: Slide; element?: Element; selectedIds: string[]; readOnly: boolean; readOnlyLabel?: string;
  drafts?: EditDraftStore; hasPendingOp?: (match: (op: Operation) => boolean) => boolean; onStorageFull?: () => void;
  submit: (ops: Operation[], base?: Deck, idempotencyKey?: string) => void; onSelect: (id: string, additive?: boolean) => void; onEditText: (element: Element) => void;
  onEditImage: (element: Element) => void; onImage: (image: ImagePatch) => void; onAction: (action: RibbonAction) => void;
  onState: (ids: string[], state: ObjectState) => void;
  onScopeToAgentTask?: (mode: 'current' | 'objects') => void };
export function PropertyPanel({ deck, slide, element, selectedIds, readOnly, readOnlyLabel, drafts, hasPendingOp, onStorageFull, submit, onSelect, onEditText, onEditImage, onImage, onAction, onState, onScopeToAgentTask }: Props) {
  const role = element ? placeholderRole(slide, element.id) : undefined;
  const multiple = selectedIds.length > 1;
  const group = slide.groups?.find(g => g.objectIds.length === selectedIds.length && g.objectIds.every(id => selectedIds.includes(id)));
  const fieldReadOnly = readOnly || Boolean(element?.locked);
  const selectionLocked = slide.elements.some(e => selectedIds.includes(e.id) && e.locked);
  const textLayout = element && hasTextBody(element.type) ? layoutText(element, measureText) : undefined;
  const picture = element?.type === 'image' ? imageOptions(element) : undefined;
  function controls(ids: string[], name: string) {
    const members = slide.elements.filter(e => ids.includes(e.id));
    const locked = members.some(e => e.locked), hidden = members.every(e => e.hidden), controlsDisabled = readOnly;
    return <div className="layer-controls"><IconButton label={`${locked ? '解锁' : '锁定'}${name}`} disabled={controlsDisabled} active={locked} onClick={() => onState(ids, { locked: !locked })}>{locked ? <Lock size={13} /> : <LockOpen size={13} />}</IconButton><IconButton label={`${hidden ? '显示' : '隐藏'}${name}`} disabled={controlsDisabled || locked} active={hidden} onClick={() => onState(ids, { hidden: !hidden })}>{hidden ? <EyeOff size={13} /> : <Eye size={13} />}</IconButton></div>;
  }
  const geometry = (field: string, value: string, base: Deck, key?: string) => {
    if (element) submit([geometryOperation(base.slides.find(s => s.id === slide.id)!, element, { [field]: Number(value) })], base, key);
  };
  const style = (patch: Partial<Element['style']>, base = deck, key?: string) => {
    if (!element) return;
    const ops: Operation[] = [{ type: 'setStyle', slideId: slide.id, objectId: element.id, style: patch }];
    const chart = base.slides.find(s => s.id === slide.id)?.elements.find(e => e.id === element.id)?.chart;
    if (chart) {
      const options: Partial<ChartOptions> = {};
      if (patch.fontSizePt !== undefined) for (const key of ['categoryFontSizePt', 'valueFontSizePt', 'dataLabelFontSizePt'] as const) if (chart.options[key] !== undefined) options[key] = patch.fontSizePt;
      if (patch.color) for (const key of ['categoryColor', 'valueColor'] as const) if (chart.options[key] !== undefined) options[key] = patch.color;
      for (const key of ['categoryTitleStyle', 'valueTitleStyle'] as const) {
        const before = chart.options[key]; if (!before) continue;
        const next = { ...before };
        if (patch.fontSizePt !== undefined && before.fontSizePt !== undefined) next.fontSizePt = Math.min(144, patch.fontSizePt * 1.2);
        if (patch.fontFamily && before.fontFamily) next.fontFamily = patch.fontFamily;
        if (patch.color && before.color) next.color = patch.color;
        if (JSON.stringify(next) !== JSON.stringify(before)) options[key] = next;
      }
      if (Object.keys(options).length) ops.push({ type: 'setChartOptions', slideId: slide.id, objectId: element.id, options });
    }
    submit(ops, base, key);
  };
  return <div className="property-panel"><div className="property-fields">
    {readOnly && <div className="notice purple">{readOnlyLabel ?? '正在查看 Agent 草稿，返回正式稿后可编辑。'}</div>}
    {!readOnly && selectionLocked && <div className="notice locked-notice">所选对象含有锁定内容，批量设置会跳过这些对象。</div>}
    <section className="panel-section">
      <div className="section-title"><span>{group ? group.name : multiple ? `已选择 ${selectedIds.length} 个对象` : element ? element.name : '页面设置'}</span><span className="tiny-label">{group ? `组合 · ${selectedIds.length} 个对象` : multiple ? '多选' : element ? role ? `${placeholderLabels[role]}占位符` : ({ text: '文本', rect: '矩形', roundRect: '圆角矩形', triangle: '三角形', ellipse: '椭圆', image: '图片', line: '直线 / 连接线', table: '表格', chart: '图表', path: '矢量图形' })[element.type] : '16:9'}</span></div>
      {onScopeToAgentTask && <button type="button" className="text-action scope-jump-btn" data-testid="property-to-task-scope" onClick={() => onScopeToAgentTask(selectedIds.length > 0 ? 'objects' : 'current')}><Sparkles size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />{selectedIds.length > 0 ? `将所选 ${selectedIds.length} 个对象设为 Agent 任务范围` : '将当前页设为 Agent 任务范围'}</button>}
      {multiple && <BatchFormatFields key={slide.id + ':' + selectedIds.join(',')} deck={deck} slide={slide}
        selectedIds={selectedIds} readOnly={readOnly} submit={submit} />}
      {multiple && <div className="multi-selection-help">{selectionLocked ? <p>点击下方的锁图标或“排列”中的“解锁对象”恢复编辑。复制会创建可独立编辑的副本。</p> : <><p>拖动任一选中对象可整体移动，也可一起缩放、旋转、复制或删除。</p>{group ? <p>双击组内文字可编辑内容。按 Ctrl＋Shift＋G 取消组合。</p> : <p>在“排列”中对齐与等距分布。按住 Shift 点击可增减选择。</p>}<p>方向键移动 1 px，Shift＋方向键移动 10 px。</p></>}</div>}
      {!element && !multiple && <>
        <label className="field-label">页面名称</label>
        <CommitField label="页面名称" value={slide.name} deck={deck} disabled={fieldReadOnly}
          drafts={drafts} draftTarget={`slide:${slide.id}:name`} hasPending={hasPendingOp?.(op => op.type === 'renameSlide' && op.slideId === slide.id)} onStorageFull={onStorageFull}
          buildOperations={name => name.length >= 1 && name.length <= 100 ? [{ type: 'renameSlide', slideId: slide.id, name }] : null}
          onCommit={(name, base, key) => submit([{ type: 'renameSlide', slideId: slide.id, name }], base, key)} />
        <label className="field-label">背景颜色</label>
        <div className="color-field"><ColorInput key={slide.id} aria-label="页面背景颜色" value={slide.background} disabled={fieldReadOnly}
          onChange={event => submit([{ type: 'setBackground', slideId: slide.id, background: event.target.value }])} /><span>{slide.background.toUpperCase()}</span></div>
        <label className="field-label">版式</label><div className="page-layout-controls"><span>{slide.layout ? layoutLabels[slide.layout.type] : '自由排版'}</span><button disabled={readOnly} onClick={() => onAction('editLayout')}>更改版式</button><button disabled={readOnly || !slide.layout} onClick={() => onAction('resetLayout')}>重置</button></div>
        <div className="selection-help"><MousePointer2 size={24} /><p>选择对象以调整属性</p><span>双击画布中的文字即可编辑</span></div>
      </>}
      {element && <>
        <div className="property-grid">
          {(['x', 'y', 'width', 'height'] as const).map((field, i) => <label key={field} className="number-field"><span>{['X', 'Y', '宽', '高'][i]}</span>
            <CommitField key={`${slide.id}:${element.id}:${field}`} label={`对象${field}`} type="number" value={Math.round(element.geometry[field])} deck={deck} hasPending={hasPendingOp?.(op => op.type === 'setGeometry' && op.slideId === slide.id && op.objectId === element.id && field in op.geometry)} disabled={fieldReadOnly || attachedLine(element) || (element.type === 'line' && field === 'height')}
              onCommit={(value, base, key) => geometry(field, value, base, key)} />
          </label>)}
        </div>
        <label className="field-label">旋转角度</label>
        <CommitField key={`${slide.id}:${element.id}`} label="旋转角度" type="number" value={element.geometry.rotation} deck={deck} hasPending={hasPendingOp?.(op => op.type === 'setGeometry' && op.slideId === slide.id && op.objectId === element.id && op.geometry.rotation !== undefined)} disabled={fieldReadOnly || attachedLine(element) || element.type === 'table' || element.type === 'chart'} onCommit={(value, base, key) => geometry('rotation', value, base, key)} />
      </>}
    </section>
    {role && element && <section className="panel-section"><div className="section-title">{placeholderLabels[role]}占位符</div><p className="rich-text-help">{role === 'data' ? '重置版式可恢复数据区域位置和尺寸，保留表格/图表数据与样式。' : element.type === 'image' ? '重置版式可恢复图框位置和尺寸，保留原图与裁剪。' : '切换版式时按此角色排版，重置版式可恢复位置和字号。'}转为普通对象后可自由组合。</p><button className="text-action" disabled={fieldReadOnly} onClick={() => onAction('detachPlaceholder')}>{role === 'data' ? element.type === 'chart' ? '转为普通图表' : '转为普通表格' : element.type === 'image' ? element.assetId ? '转为普通图片' : '转为普通图框' : '转为普通文本框'}</button></section>}
    {element?.chart && <section className="panel-section"><div className="section-title">图表 · {element.chart.categories.length} 个分类 × {element.chart.series.length} 个系列</div><button className="text-action" disabled={fieldReadOnly} onClick={() => onAction('editChart')}>编辑图表数据与样式</button><label className="field-label">字体</label><select className="field-input" aria-label="图表字体" value={element.style.fontFamily} disabled={fieldReadOnly} onChange={event => style({ fontFamily: event.target.value })}><option value="Noto Sans CJK SC">Noto 简体中文</option><option value="Arial">Arial</option>{!['Noto Sans CJK SC', 'Arial'].includes(element.style.fontFamily) && <option value={element.style.fontFamily}>{element.style.fontFamily}</option>}</select><label className="field-label">字号（pt）</label><CommitField key={`${slide.id}:${element.id}`} label="图表字号" type="number" min={6} max={36} deck={deck} value={element.style.fontSizePt} disabled={fieldReadOnly} onCommit={(value, base) => style({ fontSizePt: Number(value) }, base)} /><div className="table-colors"><label>文字<ColorInput aria-label="图表文字颜色" value={element.style.color} disabled={fieldReadOnly} onChange={event => style({ color: event.target.value })} /></label><label>背景<ColorInput aria-label="图表背景颜色" value={element.style.fill} disabled={fieldReadOnly} onChange={event => style({ fill: event.target.value, fillOpacity: 1 })} /></label></div><p className="rich-text-help">原生图表导出后仍可编辑类型、系列与数据。旋转和透明度暂不提供。</p></section>}
    {element?.table && <section className="panel-section"><div className="section-title">表格 · {element.table.rows.length} 行 × {element.table.columns.length} 列</div><button className="text-action" disabled={fieldReadOnly} onClick={() => onAction('editTable')}>编辑表格数据与样式</button><label className="field-label">默认字体</label><select className="field-input" aria-label="表格默认字体" value={element.style.fontFamily} disabled={fieldReadOnly} onChange={event => style({ fontFamily: event.target.value })}><option value="Noto Sans CJK SC">Noto 简体中文</option><option value="Arial">Arial</option>{!['Noto Sans CJK SC', 'Arial'].includes(element.style.fontFamily) && <option value={element.style.fontFamily}>{element.style.fontFamily}</option>}</select><label className="field-label">默认字号（pt）</label><CommitField key={`${slide.id}:${element.id}`} label="表格默认字号" deck={deck} type="number" min={6} max={144} value={element.style.fontSizePt} disabled={fieldReadOnly} onCommit={(value, base) => style({ fontSizePt: Number(value) }, base)} /><div className="table-colors"><label>默认文字<ColorInput key={element.id} aria-label="表格默认文字颜色" value={element.style.color} disabled={fieldReadOnly} onChange={event => style({ color: event.target.value })} /></label><label>默认填充<ColorInput key={element.id} aria-label="表格默认填充颜色" value={element.style.fill} disabled={fieldReadOnly} onChange={event => style({ fill: event.target.value, fillOpacity: 1 })} /></label></div><p className="rich-text-help">显式设置过样式的单元格保留自身格式。双击画布表格可编辑对应格子。</p></section>}
    {element?.connector && <section className="panel-section connector-panel"><div className="section-title">连接与箭头</div>
      <p className="rich-text-help">拖动线两端的圆点，可吸附到对象边缘。连接后随目标移动。</p>
      {(['start', 'end'] as const).map(which => {
        const c = element.connector!, endpoint = c[which], point = resolveEndpoint(slide, endpoint), label = which === 'start' ? '起点' : '终点';
        const change = (connector: Connector, base = deck) => submit([{ type: 'setConnector', slideId: slide.id, objectId: element.id, connector }], base);
        return <div key={which}><label className="field-label">{label}目标</label><select className="field-input" aria-label={`${label}目标`} disabled={fieldReadOnly} value={'objectId' in endpoint ? endpoint.objectId : ''} onChange={event => change({ ...c, [which]: event.target.value ? { objectId: event.target.value, anchor: which === 'start' ? 'right' : 'left' } : point })}><option value="">自由端点</option>{slide.elements.filter(e => e.type !== 'line').map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
          {'objectId' in endpoint ? <><label className="field-label">{label}连接点</label><select className="field-input" aria-label={`${label}连接点`} disabled={fieldReadOnly} value={endpoint.anchor} onChange={event => change({ ...c, [which]: { ...endpoint, anchor: event.target.value as Anchor } })}>{Object.entries(anchorLabels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></>
          : <div className="property-grid">{(['x', 'y'] as const).map(axis => <label key={axis} className="number-field"><span>{axis.toUpperCase()}</span><CommitField key={`${slide.id}:${element.id}:${which}:${axis}`} label={`${label}${axis}`} type="number" value={Math.round(point[axis] * 100) / 100} deck={deck} disabled={fieldReadOnly} onCommit={(value, base) => change({ ...c, [which]: { ...point, [axis]: Number(value) } }, base)} /></label>)}</div>}
        </div>;
      })}
      <label className="field-label">起点箭头</label><select className="field-input" aria-label="起点箭头" disabled={fieldReadOnly} value={element.connector.startArrow ? element.connector.startArrowStyle === 'open' ? 'open' : 'true' : 'false'} onChange={event => submit([{ type: 'setConnector', slideId: slide.id, objectId: element.id, connector: { ...element.connector!, startArrow: event.target.value !== 'false', startArrowStyle: event.target.value === 'open' ? 'open' : undefined } }])}><option value="false">无</option><option value="true">三角箭头</option><option value="open">开放箭头</option></select>
      <label className="field-label">终点箭头</label><select className="field-input" aria-label="终点箭头" disabled={fieldReadOnly} value={element.connector.endArrow ? element.connector.endArrowStyle === 'open' ? 'open' : 'true' : 'false'} onChange={event => submit([{ type: 'setConnector', slideId: slide.id, objectId: element.id, connector: { ...element.connector!, endArrow: event.target.value !== 'false', endArrowStyle: event.target.value === 'open' ? 'open' : undefined } }])}><option value="false">无</option><option value="true">三角箭头</option><option value="open">开放箭头</option></select>
    </section>}
    {element && hasTextBody(element.type) && <section className="panel-section">
      <div className="section-title">文字</div>
      <div className="font-row"><select aria-label="字体" disabled={fieldReadOnly} value={element!.style.fontFamily} onChange={event => style({ fontFamily: event.target.value })}>
        <option value="Noto Sans CJK SC">Noto 简体中文</option><option value="Arial">Arial</option>{!['Arial', 'Noto Sans CJK SC'].includes(element!.style.fontFamily) && <option value={element!.style.fontFamily}>{element!.style.fontFamily}</option>}
      </select><label className="font-size"><CommitField key={`${slide.id}:${element!.id}`} label="字号" type="number" value={element!.style.fontSizePt} deck={deck} hasPending={hasPendingOp?.(op => op.type === 'setStyle' && op.slideId === slide.id && op.objectId === element!.id && op.style.fontSizePt !== undefined)} disabled={fieldReadOnly} onCommit={(value, base, key) => style({ fontSizePt: Number(value) }, base, key)} /><span>pt</span></label></div>
      <div className="text-style-row"><IconButton label="粗体" active={element!.style.bold} disabled={fieldReadOnly} onClick={() => style({ bold: !element!.style.bold })}><Bold size={16} /></IconButton>
        <div className="button-divider" />
        {(['left', 'center', 'right'] as const).map((align, index) => {
          const Icon = [AlignLeft, AlignCenter, AlignRight][index];
          return <IconButton key={align} label={['左对齐', '居中对齐', '右对齐'][index]} active={element!.style.align === align} disabled={fieldReadOnly} onClick={() => style({ align })}><Icon size={16} /></IconButton>;
        })}
        <ColorInput key={element!.id} aria-label="文字颜色" className="compact-color" value={element!.style.color} disabled={fieldReadOnly} onChange={event => style({ color: event.target.value })} />
      </div>
      <label className="field-label">内容</label>
      <CommitField label="文字内容" multiline value={element!.text} deck={deck} disabled={fieldReadOnly} readOnly={Boolean(element!.paragraphs)}
        drafts={drafts} draftTarget={`object:${slide.id}:${element!.id}:text`} hasPending={hasPendingOp?.(op => (op.type === 'setText' || op.type === 'setRichText') && op.slideId === slide.id && op.objectId === element!.id)} onStorageFull={onStorageFull}
        buildOperations={text => text.length <= 10000 ? [{ type: 'setText', slideId: slide.id, objectId: element!.id, text }] : null}
        onCommit={(text, base, key) => submit([{ type: 'setText', slideId: slide.id, objectId: element!.id, text }], base, key)} />
      {element!.paragraphs && <p className="rich-text-help">包含局部格式，请在画布中选中文字编辑。</p>}
      <label className="field-label"><input type="checkbox" aria-label="显示超出文本框的文字" checked={element!.style.textOverflow==='visible'} disabled={fieldReadOnly} onChange={event=>style({textOverflow:event.target.checked?'visible':'clip'})}/> 显示超出文本框的文字</label>
      {textLayout?.overflow && <div className="text-overflow-warning" role="status"><span>文字超出文本框，请调整大小、字号或行距。</span>{textLayout.height > element!.geometry.height && textLayout.height <= 1440 && <button disabled={fieldReadOnly} onClick={() => submit([{ type: 'setGeometry', slideId: slide.id, objectId: element!.id, geometry: { height: Math.max(4, Math.ceil(textLayout.height)) } }])}>适应文字高度</button>}</div>}
      <button className="text-action" disabled={fieldReadOnly} onClick={() => onEditText(element!)}>在画布中编辑</button>
    </section>}
    {element?.type === 'image' && picture && <section className="panel-section image-panel"><div className="section-title">图片</div>{element.officeFallback && <p className="rich-text-help" role="status">Office 对象预览：{element.officeFallback}。{deck.pptxSource?'源文件结构已保留；移动可保真导出，其他修改会在导出时说明兼容限制。':'可移动、缩放和替换图片。'}</p>}
      <label className="field-label">图框显示方式</label><select className="field-input" aria-label="图片显示方式" value={picture.fit} disabled={fieldReadOnly} onChange={event => onImage({ fit: event.target.value as typeof picture.fit })}>{(['contain', 'cover', 'stretch'] as const).map(fit => <option key={fit} value={fit}>{imageFitLabels[fit]}</option>)}</select>
      <div className="image-panel-actions"><button disabled={fieldReadOnly || !element.assetId} onClick={() => onEditImage(element)}>裁剪图片</button><button disabled={fieldReadOnly} onClick={() => onAction('replaceImage')}>{element.assetId ? '替换图片' : '添加图片'}</button></div>
      <button className="text-action" disabled={fieldReadOnly || !element.assetId} onClick={() => onAction('resetImage')}>恢复完整原图</button><p className="rich-text-help">{element.assetId ? '保留图框与原图，可重新调整裁剪。' : '双击图框或点击添加图片，保留图框位置与尺寸。'}</p>{element.assetId && <button className="text-action" disabled={fieldReadOnly} onClick={() => onAction('clearImage')}>清空图框</button>}
    </section>}
    {element && element.type !== 'text' && element.type !== 'chart' && <section className="panel-section">
      <div className="section-title">外观</div>
      {element.type !== 'image' && element.type !== 'table' && <>
        {element.type !== 'line' && <><label className="field-label"><input type="checkbox" aria-label="无填充" checked={element.style.fillOpacity===0} disabled={fieldReadOnly} onChange={event=>style({fillOpacity:event.target.checked?0:1})}/> 无填充</label><label className="field-label">填充颜色</label><div className="color-field"><ColorInput key={element.id} aria-label="填充颜色" value={element.style.fill} disabled={fieldReadOnly} onChange={event => style({ fill: event.target.value, fillOpacity: 1 })} /><span>{element.style.fill.toUpperCase()}</span></div></>}
        <label className="field-label">描边</label><div className="stroke-row"><ColorInput key={element.id} aria-label="描边颜色" value={element.style.stroke} disabled={fieldReadOnly} onChange={event => style({ stroke: event.target.value })} /><CommitField label="描边宽度" type="number" value={element.style.strokeWidth} deck={deck} disabled={fieldReadOnly} onCommit={(value, base) => style({ strokeWidth: Number(value) }, base)} /></div>
      </>}
      {element.type!=='image'&&element.type!=='table'&&<label className="field-label"><input type="checkbox" aria-label="阴影" checked={Boolean(element.style.shadow)} disabled={fieldReadOnly} onChange={event=>style({shadow:event.target.checked?{color:'#000000',opacity:.3,blur:6,x:3,y:3,rotateWithShape:false}:null})}/> 阴影</label>}<label className="field-label">不透明度</label><CommitField label="不透明度" type="number" min={0} max={100} value={Math.round(element.style.opacity * 100)} deck={deck} disabled={fieldReadOnly} onCommit={(value, base) => style({ opacity: Number(value) / 100 }, base)} />
    </section>}
    {deck.theme && element && element.type !== 'image' && <section className="panel-section"><div className="section-title">主题样式</div><p className="rich-text-help">手工颜色或字体会保留。需要统一外观时可重新采用整稿主题。</p><button className="text-action" disabled={fieldReadOnly} onClick={() => onAction('restoreThemeStyle')}>恢复主题样式</button></section>}
    </div><section className="panel-section layer-section">
      <div className="section-title"><span><Layers size={14} /> 页面对象</span><span className="tiny-label">{slide.elements.length}</span></div>
      {slide.elements.length === 0 && <p className="muted">从工具栏插入第一个对象。</p>}
      {selectionUnits(slide, slide.elements.map(e => e.id)).reverse().map(unit => {
        const combined = slide.groups?.find(g => g.id === unit.id);
        const rows = [...unit.objectIds].reverse().map(id => {
          const item = slide.elements.find(e => e.id === id)!;
          const Icon = item.type === 'text' ? Type : item.type === 'image' ? Image : Square;
          return <div className={`layer-entry ${item.hidden ? 'is-hidden' : ''}`} key={item.id}><button className={`layer-row ${selectedIds.includes(item.id) ? 'selected' : ''}`} aria-pressed={selectedIds.includes(item.id)} onClick={event => onSelect(item.id, event.shiftKey || event.ctrlKey || event.metaKey)} onDoubleClick={() => { if (!readOnly && !item.locked) { if (hasTextBody(item.type)) onEditText(item); if (item.type === 'image') onEditImage(item); } }}><Icon size={14} /><span>{item.name}</span></button>{controls([item.id], item.name)}</div>;
        });
        return combined ? <div className="layer-group" key={unit.id}><div className="layer-entry"><button className={`layer-row group-row ${unit.objectIds.every(id => selectedIds.includes(id)) ? 'selected' : ''}`} aria-label={unit.name} aria-pressed={unit.objectIds.every(id => selectedIds.includes(id))} onClick={event => onSelect(unit.id, event.shiftKey || event.ctrlKey || event.metaKey)}><Group size={14} /><span>{unit.name}</span><small>{unit.objectIds.length}</small></button>{controls(unit.objectIds, unit.name)}</div><div className="group-members">{rows}</div></div> : rows;
      })}
    </section>
  </div>;
}

function BatchFormatFields({ deck, slide, selectedIds, readOnly, submit }:
  Pick<Props, 'deck' | 'slide' | 'selectedIds' | 'readOnly' | 'submit'>) {
  const { style, mixed, textCount, fillCount, strokeCount, skipped } =
    deriveFormatSelection(slide.elements.filter(e => selectedIds.includes(e.id)));
  const patch = (changes: Partial<Element['style']>, base = deck) => {
    const page = base.slides.find(s => s.id === slide.id);
    if (!page || readOnly || base.id !== deck.id) return;
    const ops = buildBatchStyleOps(page, selectedIds, changes);
    if (ops.length) submit(ops, base);
  };
  function colour(key: 'color' | 'fill' | 'stroke', label: string) {
    return <label>{label}
      <span className="batch-colour" data-mixed={mixed.has(key)}>
        <ColorInput aria-label={'批量' + label} disabled={readOnly} value={style[key] ?? '#000000'}
          onChange={e => patch({ [key]: e.target.value, ...(key === 'fill' ? { fillOpacity: 1 } : key === 'stroke' ? { strokeOpacity: 1 } : {}) })} />
      </span>
      {mixed.has(key) && <small>多种</small>}
    </label>;
  }
  return <div className="batch-format" data-testid="batch-format">
    {skipped > 0 && <p className="batch-hint">已跳过 {skipped} 个锁定、隐藏或不兼容的对象</p>}
    {mixed.size > 0 && <p className="batch-hint">选区包含多种样式，仅统一你修改的属性。</p>}
    {textCount > 0 && <div className="batch-format-block">
      <b>文字 · {textCount} 项</b>
      <div className="font-row">
        <select aria-label="批量字体" disabled={readOnly} value={style.fontFamily ?? ''}
          onChange={e => patch({ fontFamily: e.target.value })}>
          <option disabled value="">多种字体</option>
          <option value="Noto Sans CJK SC">Noto 简体中文</option>
          <option value="Arial">Arial</option>
          {style.fontFamily && !['Noto Sans CJK SC','Arial'].includes(style.fontFamily) && <option>{style.fontFamily}</option>}
        </select>
        <label className="font-size">
          <CommitField label="批量字号" type="number" min={6} max={144} placeholder="多种"
            value={style.fontSizePt ?? ''} deck={deck} disabled={readOnly}
            onCommit={(v, base) => { if (+v >= 6 && +v <= 144) patch({ fontSizePt: +v }, base); }} />
          pt
        </label>
      </div>
      <div className="text-style-row">
        {(['bold','italic','underline'] as const).map((key, i) => {
          const Icon = [Bold, Italic, Underline][i];
          return <IconButton key={key} label={['批量粗体','批量斜体','批量下划线'][i]} active={style[key]}
            aria-pressed={mixed.has(key) ? 'mixed' : Boolean(style[key])} disabled={readOnly}
            onClick={() => patch({ [key]: !style[key] })}><Icon size={15}/></IconButton>;
        })}
        {(['left','center','right'] as const).map((align, i) => {
          const Icon = [AlignLeft, AlignCenter, AlignRight][i];
          return <IconButton key={align} label={['批量左对齐','批量居中对齐','批量右对齐'][i]}
            active={style.align === align} aria-pressed={style.align === align} disabled={readOnly}
            onClick={() => patch({ align })}><Icon size={15}/></IconButton>;
        })}
      </div>
      <div className="batch-format-colours">{colour('color','文字颜色')}</div>
    </div>}
    {strokeCount > 0 && <div className="batch-format-block">
      <b>形状与线条 · {strokeCount} 项</b>
      <div className="batch-format-colours">
        {fillCount > 0 && colour('fill','填充颜色')}
        {colour('stroke','描边颜色')}
        <label>线宽
          <CommitField label="批量描边宽度" className="field-input batch-width" type="number" min={0} max={20}
            placeholder="多种" value={style.strokeWidth ?? ''} deck={deck} disabled={readOnly}
            onCommit={(v, base) => { if (v && +v >= 0 && +v <= 20) patch({strokeWidth: +v}, base); }} />
        </label>
      </div>
    </div>}
  </div>;
}
