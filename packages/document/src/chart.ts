import { z } from 'zod';
import { measureFontText } from './fontMetrics.ts';
import { runStyleSchema, type RunStyle } from './text.ts';
import { defaultStyle, makeElement, parseTableTsv, type ElementInput, type Operation, type Theme } from './index.ts';
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const chartSeriesSchema = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), name: z.string().min(1).max(100), values: z.array(z.number().finite().min(-1e12).max(1e12)).min(1).max(50), color: color.optional(), pointColors: z.array(color.nullable()).min(1).max(50).optional(), plotKind: z.enum(['bar', 'line']).optional(), markers: z.boolean().optional(), version: z.number().int().positive().optional() });
export const chartOptionsSchema = z.object({ kind: z.enum(['bar', 'horizontalBar', 'line', 'pie', 'combo']), title: z.string().max(150), legend: z.boolean(), labels: z.boolean(), grid: z.boolean(), colors: z.array(color).min(1).max(8), themeColors: z.boolean(), reverseCategories: z.boolean().optional(), showValueAxis: z.boolean().optional(), valueMin: z.number().finite().min(-1e12).max(1e12).nullable().optional(), valueMax: z.number().finite().min(-1e12).max(1e12).nullable().optional(), valueStep: z.number().finite().positive().max(1e12).nullable().optional(), valueFormat: z.string().max(100).optional(), gapWidth: z.number().int().min(0).max(500).optional(), categoryColor: color.optional(), valueColor: color.optional(), categoryFontSizePt: z.number().finite().min(6).max(144).optional(), valueFontSizePt: z.number().finite().min(6).max(144).optional(), dataLabelFontSizePt: z.number().finite().min(6).max(144).optional(), categoryTitle: z.string().max(150).optional(), valueTitle: z.string().max(150).optional(), categoryTitleStyle: runStyleSchema.optional(), valueTitleStyle: runStyleSchema.optional() });
export const chartDataSchema = z.object({ categories: z.array(z.string().min(1).max(100)).min(1).max(50), series: z.array(chartSeriesSchema).min(1).max(8) })
  .refine(c => c.series.every(s => s.values.length === c.categories.length), '每个系列必须为每个分类提供一个数值')
  .refine(c => c.series.every(s => !s.pointColors || s.pointColors.length === c.categories.length), '数据点颜色必须与分类数一致')
  .refine(c => new Set(c.series.map(s => s.id)).size === c.series.length, '系列 ID 不能重复');
export const chartSchema = chartDataSchema.safeExtend({ options: chartOptionsSchema }).refine(c => c.options.kind !== 'pie' || c.series.length === 1 && c.series[0].values.every(v => v >= 0) && c.series[0].values.some(v => v > 0), '饼图只支持一个非负系列，且至少有一个正数').refine(c => c.options.valueMin == null || c.options.valueMax == null || c.options.valueMin < c.options.valueMax, '数值轴最小值必须小于最大值')
  .refine(c => c.options.kind !== 'combo' || ['bar', 'line'].every(kind => c.series.some((s, i) => (s.plotKind ?? (i === 0 ? 'bar' : 'line')) === kind)), '组合图至少需要一个柱状系列和一个折线系列');
export type Chart = z.infer<typeof chartSchema>;
export type ChartSeries = z.infer<typeof chartSeriesSchema>;
export type ChartOptions = z.infer<typeof chartOptionsSchema>;
export const chartKindLabels = { bar: '柱状图', horizontalBar: '水平条形图', line: '折线图', pie: '饼图', combo: '柱线组合图' };
export const chartSeriesKind = (chart: Chart, index: number) => chart.options.kind === 'combo' ? chart.series[index].plotKind ?? (index === 0 ? 'bar' : 'line') : chart.options.kind;
export const chartSeriesMarkers = (chart: Chart, index: number) => chartSeriesKind(chart, index) === 'line' && (chart.series[index].markers ?? chart.options.kind === 'line');
export function chartSeriesOrder(chart: Chart): number[] {
  const indices = chart.series.map((_, i) => i);
  return chart.options.kind === 'combo' ? indices.sort((a, b) => Number(chartSeriesKind(chart, a) === 'line') - Number(chartSeriesKind(chart, b) === 'line')) : indices;
}
export const defaultChartOptions: ChartOptions = { kind: 'bar', title: '数据概览', legend: true, labels: false, grid: true, colors: ['#536FE7', '#C68D55', '#4D9577', '#8B66C4', '#D16672', '#4B9BB0'], themeColors: true };
export function chartThemeColors(theme: Theme): string[] {
  return [theme.colors.accent, '#C68D55', '#4D9577', '#8B66C4', '#D16672', '#4B9BB0'];
}
export function createChart(objectId: string, kind: ChartOptions['kind'], freshId: () => string): ElementInput {
  return makeElement({ id: objectId, type: 'chart', name: chartKindLabels[kind], text: '', geometry: { x: 180, y: 160, width: 920, height: 480, rotation: 0 },
    chart: { categories: ['第一季度', '第二季度', '第三季度', '第四季度'], series: [{ id: freshId(), name: '系列 1', values: [24, 38, 31, 52] }, ...(kind === 'combo' ? [{ id: freshId(), name: '参考线', values: [30, 30, 30, 30], plotKind: 'line' as const, markers: false }] : [])], options: { ...structuredClone(defaultChartOptions), kind } },
    style: { ...defaultStyle, fill: '#FFFFFF', color: '#17213B', fontSizePt: 12, theme: { fill: 'background', color: 'heading', fontFamily: 'body' } } });
}
export function copyChart(chart: Chart, freshId: () => string): Chart {
  return { ...structuredClone(chart), series: chart.series.map(({ version, ...s }) => ({ ...structuredClone(s), id: freshId() })) };
}
export function parseChartTsv(text: string, previous: Chart, freshId: () => string): Pick<Chart, 'categories' | 'series'> {
  const rows = parseTableTsv(text, 51);
  if (rows.length < 2 || rows[0].length < 2 || rows[0].length > 9) throw new Error('第一行为系列名，首列为分类；需要至少一行数据，最多 8 个系列');
  const data = { categories: rows.slice(1).map(r => r[0]), series: rows[0].slice(1).map((name, c) => ({ id: previous.series[c]?.id ?? freshId(), name, values: rows.slice(1).map((row, r) => {
    const value = row[c + 1].trim(); if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(value))) throw new Error(`第 ${r + 2} 行第 ${c + 2} 列需要数值（小数使用点号）`);
    return Number(value);
  }), ...(previous.series[c]?.color ? { color: previous.series[c].color } : {}), ...(previous.series[c]?.pointColors ? { pointColors: rows.slice(1).map((r, i) => r[0] === previous.categories[i] ? previous.series[c].pointColors![i] ?? null : null) } : {}), ...(previous.series[c]?.plotKind ? { plotKind: previous.series[c].plotKind } : {}), ...(previous.series[c]?.markers !== undefined ? { markers: previous.series[c].markers } : {}) })) };
  return chartDataSchema.parse(data);
}
export function chartEditOperations(slideId: string, before: ElementInput, draft: ElementInput): Operation[] {
  const old = before.chart!, next = chartSchema.parse(draft.chart), ops: Operation[] = [];
  if (JSON.stringify(old.categories) !== JSON.stringify(next.categories) || JSON.stringify(old.series.map(s => s.id)) !== JSON.stringify(next.series.map(s => s.id))) ops.push({ type: 'setChartData', slideId, objectId: before.id, categories: next.categories, series: next.series });
  else for (const s of next.series) { const previous = old.series.find(p => p.id === s.id)!; if (s.name !== previous.name || JSON.stringify(s.values) !== JSON.stringify(previous.values) || s.color !== previous.color || JSON.stringify(s.pointColors) !== JSON.stringify(previous.pointColors) || s.plotKind !== previous.plotKind || s.markers !== previous.markers) ops.push({ type: 'setChartSeries', slideId, objectId: before.id, seriesId: s.id, name: s.name, values: s.values, color: s.color ?? null, pointColors: s.pointColors ?? null, plotKind: s.plotKind ?? null, markers: s.markers ?? null }); }
  if (JSON.stringify(old.options) !== JSON.stringify(next.options)) ops.push({ type: 'setChartOptions', slideId, objectId: before.id, options: next.options });
  if (draft.geometry.width !== before.geometry.width || draft.geometry.height !== before.geometry.height) ops.push({ type: 'setGeometry', slideId, objectId: before.id, geometry: { width: draft.geometry.width, height: draft.geometry.height } });
  return ops;
}

export type ChartPrimitive = { kind: 'rect'; x: number; y: number; width: number; height: number; fill: string } | { kind: 'line'; points: number[]; color: string; width: number } | { kind: 'circle'; x: number; y: number; radius: number; fill: string } | { kind: 'path'; d: string; fill: string } | { kind: 'text'; x: number; y: number; text: string; color: string; size: number; anchor: 'start' | 'middle' | 'end'; bold?: boolean; fontFamily?: string; italic?: boolean; underline?: boolean; rotation?: number };
export function chartDrawing(element: ElementInput): ChartPrimitive[] {
  const c = element.chart!, o = c.options, w = element.geometry.width, h = element.geometry.height, font = element.style.fontSizePt * 4 / 3, result: ChartPrimitive[] = [{ kind: 'rect', x: 0, y: 0, width: w, height: h, fill: element.style.fill }];
  const categoryFont = (o.categoryFontSizePt ?? element.style.fontSizePt) * 4 / 3, valueFont = (o.valueFontSizePt ?? element.style.fontSizePt) * 4 / 3, labelFont = (o.dataLabelFontSizePt ?? element.style.fontSizePt) * 4 / 3;
  const measure = (value: string, size: number, bold = false) => measureFontText(value, { fontFamily: element.style.fontFamily, fontSizePt: size * .75, bold, italic: false, underline: false, color: element.style.color });
  const text = (x: number, y: number, value: string, anchor: 'start' | 'middle' | 'end' = 'start', size = font, bold = false, color = element.style.color) => result.push({ kind: 'text', x, y, text: value, anchor, size, color, bold });
  const fitLabel = (value: string, width: number, size: number, bold = false) => {
    if (measure(value, size, bold) <= width) return value;
    const glyphs = [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(value)].map(g => g.segment);
    let low = 0, high = glyphs.length;
    while (low < high) { const middle = Math.ceil((low + high) / 2); if (measure(glyphs.slice(0, middle).join('') + '…', size, bold) <= width) low = middle; else high = middle - 1; }
    return glyphs.slice(0, low).join('') + '…';
  };
  const seriesColor = (index: number) => c.series[index].color ?? o.colors[index % o.colors.length];
  const pointColor = (series: number, point: number) => c.series[series].pointColors?.[point] ?? (o.kind === 'pie' ? o.colors[point % o.colors.length] : seriesColor(series));
  const order = chartSeriesOrder(c);
  const legends = o.kind === 'pie' ? c.categories.map((name, i) => ({ name, color: pointColor(0, i) })) : order.map(i => ({ name: c.series[i].name, color: seriesColor(i) }));
  const horizontal = o.kind === 'horizontalBar', bottomTitle = horizontal ? o.valueTitle : o.categoryTitle, leftTitle = horizontal ? o.categoryTitle : o.valueTitle;
  const bottomTitleStyle = horizontal ? o.valueTitleStyle : o.categoryTitleStyle, leftTitleStyle = horizontal ? o.categoryTitleStyle : o.valueTitleStyle;
  const titleSize = (style?: RunStyle) => (style?.fontSizePt ?? element.style.fontSizePt * 1.2) * 4 / 3;
  const perRow = Math.max(1, Math.floor((w - 32) / 160)), legendRows = o.legend ? Math.min(Math.ceil(legends.length / perRow), Math.max(1, Math.floor(h * .3 / (font + 10)))) : 0, legendHeight = legendRows * (font + 10), top = o.title ? font * 2 + 20 : 20, bottom = h - 30 - legendHeight - (bottomTitle ? titleSize(bottomTitleStyle) * 1.4 : 0), left = Math.max(64, font * 4) + (leftTitle ? titleSize(leftTitleStyle) * 1.4 : 0), right = w - 16;
  let plotCenter = { x: (left + right) / 2, y: (top + bottom) / 2 };
  if (o.title) text(w / 2, font + 18, fitLabel(o.title, w - 32, font * 1.2, true), 'middle', font * 1.2, true);
  if (o.kind === 'pie') {
    const radius = Math.max(4, Math.min(w - 80, bottom - top) / 2), cx = w / 2, cy = (top + bottom) / 2, total = c.series[0].values.reduce((s, v) => s + v, 0); let angle = -Math.PI / 2;
    c.series[0].values.forEach((value, i) => { if (!value) return; const span = value / total * Math.PI * 2, end = angle + span, mid = angle + span / 2, color = pointColor(0, i);
      if (span > Math.PI * 2 - .00001) result.push({ kind: 'circle', x: cx, y: cy, radius, fill: color });
      else result.push({ kind: 'path', d: `M ${cx} ${cy} L ${cx + radius * Math.cos(angle)} ${cy + radius * Math.sin(angle)} A ${radius} ${radius} 0 ${span > Math.PI ? 1 : 0} 1 ${cx + radius * Math.cos(end)} ${cy + radius * Math.sin(end)} Z`, fill: color });
      if (o.labels && value / total >= .03) { const p = radius * .68; text(cx + p * Math.cos(mid), cy + p * Math.sin(mid) + labelFont / 3, `${Math.round(value / total * 100)}%`, 'middle', labelFont); } angle = end;
    });
  } else {
    const values = c.series.flatMap(s => s.values);
    let min = o.valueMin ?? Math.min(0, ...values), max = o.valueMax ?? Math.max(0, ...values);
    if (min >= max) { if (o.valueMax != null) min = Math.min(0, max - Math.max(1, Math.abs(max) * .1)); else max = Math.max(0, min + Math.max(1, Math.abs(min) * .1)); }
    const span = Math.max(1e-300, max - min), raw = span / 5, power = 10 ** Math.floor(Math.log10(raw)), step = o.valueStep ?? [1, 2, 2.5, 5, 10].find(n => n * power >= raw)! * power;
    const round = (v: number, direction: 'floor' | 'ceil') => Number.isFinite(v / step) ? Math[direction](v / step) * step : v;
    const low = o.valueMin ?? Math.min(round(min, 'floor'), (o.valueMax ?? Infinity) - step), high = o.valueMax ?? Math.max(low + step, round(max, 'ceil'));
    const density = (high - low) / step, tickStep = Number.isFinite(density) ? step * Math.max(1, Math.ceil(density / 100)) : (high - low) / 100;
    const plotH = Math.max(10, bottom - top - categoryFont * 1.2);
    const label = (v: number) => {
      const format = /^(0|#,##0)(?:\.(0{1,12}))?(%)?(?:"([^"]*)")?$/.exec(o.valueFormat ?? '');
      if (format) return (v * (format[3] ? 100 : 1)).toLocaleString('en-US', { useGrouping: format[1] === '#,##0', minimumFractionDigits: format[2]?.length ?? 0, maximumFractionDigits: format[2]?.length ?? 0 }) + (format[3] ?? '') + (format[4] ?? '');
      return Math.abs(v) >= 1e6 || Math.abs(v) < .001 && v !== 0 ? v.toExponential(1) : String(Number(v.toPrecision(5)));
    };
    const axisLeft = o.showValueAxis === false ? left : Math.max(left, Math.max(measure(label(low), valueFont), measure(label(high), valueFont)) + 28 + (leftTitle ? titleSize(leftTitleStyle) * 1.4 : 0));
    const plotW = Math.max(10, right - axisLeft), y = (v: number) => top + (high - Math.min(high, Math.max(low, v))) / (high - low) * plotH, band = plotW / c.categories.length;
    plotCenter = { x: (axisLeft + right) / 2, y: top + plotH / 2 };
    if (o.kind === 'horizontalBar') {
      const categoryEnd = Math.min(w * .35, Math.max(50, Math.max(...c.categories.map(name => measure(name, categoryFont))) + 14)) + (leftTitle ? titleSize(leftTitleStyle) * 1.4 : 0);
      const negativeSpace = o.labels ? Math.max(0, ...values.filter(v => v < 0).map(v => measure(label(v), labelFont) + 8)) : 0;
      const start = categoryEnd + 14 + negativeSpace, horizontalTop = o.title ? top : 12, horizontalHeight = Math.max(10, h - legendHeight - 12 - horizontalTop - (o.showValueAxis === false ? 0 : valueFont * 2) - (bottomTitle ? titleSize(bottomTitleStyle) * 1.4 : 0));
      let width = Math.max(10, w - start - 16);
      if (o.labels) for (const v of values.filter(v => v >= 0)) { const ratio = (Math.min(high, Math.max(low, v)) - low) / (high - low); if (ratio > 0) width = Math.max(10, Math.min(width, (w - 16 - start - 8 - measure(label(v), labelFont)) / ratio)); }
      const x = (v: number) => start + (Math.min(high, Math.max(low, v)) - low) / (high - low) * width, row = horizontalHeight / c.categories.length;
      plotCenter = { x: start + width / 2, y: horizontalTop + horizontalHeight / 2 };
      for (let i = 0; i <= Math.floor((high - low) / tickStep + 1e-8); i++) { const v = low + i * tickStep, px = x(v); if (o.grid) result.push({ kind: 'line', points: [px, horizontalTop, px, horizontalTop + horizontalHeight], color: '#DCE2ED', width: 1 }); if (o.showValueAxis !== false) text(px, horizontalTop + horizontalHeight + valueFont * 1.6, label(v), 'middle', valueFont, false, o.valueColor); }
      if (o.showValueAxis !== false) result.push({ kind: 'line', points: [x(0), horizontalTop, x(0), horizontalTop + horizontalHeight], color: element.style.color, width: 1 });
      const every = Math.max(1, Math.ceil(categoryFont * 1.3 / row));
      c.categories.forEach((name, i) => {
        // Native Office horizontal bars place the first category at the bottom.
        const py = horizontalTop + row * ((o.reverseCategories ? i : c.categories.length - 1 - i) + .5), bar = row / (c.series.length + (o.gapWidth ?? 50) / 100), thickness = bar * c.series.length, barHeight = bar * (c.series.length > 1 ? .9 : 1);
        if (i % every === 0) text(categoryEnd, py + categoryFont / 3, fitLabel(name, categoryEnd - 10 - (leftTitle ? titleSize(leftTitleStyle) * 1.4 : 0), categoryFont), 'end', categoryFont, false, o.categoryColor);
        c.series.forEach((s, si) => { const v = s.values[i], center = py - thickness / 2 + (si + .5) * bar;
          result.push({ kind: 'rect', x: Math.min(x(v), x(0)), y: center - barHeight / 2, width: Math.max(.5, Math.abs(x(v) - x(0))), height: barHeight, fill: pointColor(si, i) });
          if (o.labels && c.categories.length * c.series.length <= 60) text(x(v) + (v >= 0 ? 8 : -8), center + labelFont / 3, label(v), v >= 0 ? 'start' : 'end', labelFont);
        });
      });
    } else {
    for (let i = 0; i <= Math.floor((high - low) / tickStep + 1e-8); i++) { const v = low + i * tickStep, py = y(v); if (o.grid) result.push({ kind: 'line', points: [axisLeft, py, right, py], color: '#DCE2ED', width: 1 }); if (o.showValueAxis !== false) text(axisLeft - 14, py + valueFont / 3, label(v), 'end', valueFont, false, o.valueColor); }
    result.push({ kind: 'line', points: [axisLeft, y(0), right, y(0)], color: element.style.color, width: 1 });
    const every = Math.max(1, Math.ceil((Math.max(...c.categories.map(name => measure(name, categoryFont))) + 8) / band));
    c.categories.forEach((name, i) => { if (i % every === 0) text(axisLeft + band * ((o.reverseCategories ? c.categories.length - 1 - i : i) + .5), top + plotH + categoryFont * 1.5, fitLabel(name, band * every - 8, categoryFont), 'middle', categoryFont, false, o.categoryColor); });
    const barIndices = order.filter(i => chartSeriesKind(c, i) === 'bar');
    order.forEach(si => {
      const s = c.series[si], kind = chartSeriesKind(c, si), color = seriesColor(si), points: number[] = [], bar = band / (Math.max(1, barIndices.length) + (o.gapWidth ?? 50) / 100), cluster = bar * barIndices.length, barIndex = barIndices.indexOf(si);
      s.values.forEach((v, i) => { const x = axisLeft + band * ((o.reverseCategories ? c.categories.length - 1 - i : i) + .5), py = y(v);
        if (kind === 'bar') { result.push({ kind: 'rect', x: x - cluster / 2 + barIndex * bar, y: Math.min(py, y(0)), width: bar * (barIndices.length > 1 ? .9 : 1), height: Math.max(.5, Math.abs(py - y(0))), fill: pointColor(si, i) }); }
        else { points.push(x, py); if (chartSeriesMarkers(c, si)) result.push({ kind: 'circle', x, y: py, radius: 3, fill: pointColor(si, i) }); }
        if (o.labels && c.categories.length * c.series.length <= 60) text(kind === 'bar' ? x - cluster / 2 + (barIndex + .5) * bar : x, py + (v >= 0 ? -8 : labelFont + 4), label(v), 'middle', labelFont);
      });
      if (kind === 'line') result.push({ kind: 'line', points, color, width: 2.5 });
    });
    }
  }
  if (o.kind !== 'pie') {
    const axisTitle = (value: string, style: RunStyle | undefined, x: number, y: number, rotation = 0) => result.push({ kind: 'text', x, y, text: value, anchor: 'middle', size: titleSize(style), color: style?.color ?? element.style.color, fontFamily: style?.fontFamily, bold: style?.bold ?? true, italic: style?.italic, underline: style?.underline, rotation });
    if (bottomTitle) axisTitle(bottomTitle, bottomTitleStyle, plotCenter.x, h - legendHeight - (o.legend ? 22 : 18));
    if (leftTitle) axisTitle(leftTitle, leftTitleStyle, titleSize(leftTitleStyle), plotCenter.y, -90);
  }
  if (o.legend) legends.slice(0, perRow * legendRows).forEach((item, i) => { const row = Math.floor(i / perRow), count = Math.min(perRow, legends.length - row * perRow), x = (w - count * 160) / 2 + (i % perRow) * 160, y = h - legendHeight + row * (font + 10); result.push({ kind: 'rect', x, y: y - font * .65, width: 12, height: 12, fill: item.color }); text(x + 20, y + 2, fitLabel(item.name, 132, font * .85), 'start', font * .85); });
  return result;
}
export function chartSvg(element: ElementInput): string {
  const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const primitives = chartDrawing(element).map(p => p.kind === 'rect' ? `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" fill="${p.fill}"/>` : p.kind === 'circle' ? `<circle cx="${p.x}" cy="${p.y}" r="${p.radius}" fill="${p.fill}"/>` : p.kind === 'line' ? `<polyline points="${p.points.join(' ')}" fill="none" stroke="${p.color}" stroke-width="${p.width}"/>` : p.kind === 'path' ? `<path d="${p.d}" fill="${p.fill}"/>` : `<text x="${p.x}" y="${p.y}" font-size="${p.size}" text-anchor="${p.anchor}" font-weight="${p.bold ? 700 : 400}" font-style="${p.italic ? 'italic' : 'normal'}" text-decoration="${p.underline ? 'underline' : 'none'}"${p.fontFamily ? ` font-family="${escape(p.fontFamily)}"` : ''}${p.rotation ? ` transform="rotate(${p.rotation} ${p.x} ${p.y})"` : ''} fill="${p.color}">${escape(p.text)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${element.geometry.width}" height="${element.geometry.height}" viewBox="0 0 ${element.geometry.width} ${element.geometry.height}" font-family="${escape(element.style.fontFamily)}, Noto Sans SC, sans-serif">${primitives}</svg>`;
}
