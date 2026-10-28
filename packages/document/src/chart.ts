import { z } from 'zod';
import { defaultStyle, makeElement, parseTableTsv, type ElementInput, type Operation, type Theme } from './index.ts';
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const chartSeriesSchema = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), name: z.string().min(1).max(100), values: z.array(z.number().finite().min(-1e12).max(1e12)).min(1).max(50), color: color.optional(), version: z.number().int().positive().optional() });
export const chartOptionsSchema = z.object({ kind: z.enum(['bar', 'line', 'pie']), title: z.string().max(150), legend: z.boolean(), labels: z.boolean(), grid: z.boolean(), colors: z.array(color).min(1).max(8), themeColors: z.boolean() });
export const chartDataSchema = z.object({ categories: z.array(z.string().min(1).max(100)).min(1).max(50), series: z.array(chartSeriesSchema).min(1).max(8) })
  .refine(c => c.series.every(s => s.values.length === c.categories.length), '每个系列必须为每个分类提供一个数值')
  .refine(c => new Set(c.series.map(s => s.id)).size === c.series.length, '系列 ID 不能重复');
export const chartSchema = chartDataSchema.safeExtend({ options: chartOptionsSchema }).refine(c => c.options.kind !== 'pie' || c.series.length === 1 && c.series[0].values.every(v => v >= 0) && c.series[0].values.some(v => v > 0), '饼图只支持一个非负系列，且至少有一个正数');
export type Chart = z.infer<typeof chartSchema>;
export type ChartSeries = z.infer<typeof chartSeriesSchema>;
export type ChartOptions = z.infer<typeof chartOptionsSchema>;
export const chartKindLabels = { bar: '柱状图', line: '折线图', pie: '饼图' };
export const defaultChartOptions: ChartOptions = { kind: 'bar', title: '数据概览', legend: true, labels: false, grid: true, colors: ['#536FE7', '#C68D55', '#4D9577', '#8B66C4', '#D16672', '#4B9BB0'], themeColors: true };
export function chartThemeColors(theme: Theme): string[] {
  return [theme.colors.accent, '#C68D55', '#4D9577', '#8B66C4', '#D16672', '#4B9BB0'];
}
export function createChart(objectId: string, kind: ChartOptions['kind'], freshId: () => string): ElementInput {
  return makeElement({ id: objectId, type: 'chart', name: chartKindLabels[kind], text: '', geometry: { x: 180, y: 160, width: 920, height: 480, rotation: 0 },
    chart: { categories: ['第一季度', '第二季度', '第三季度', '第四季度'], series: [{ id: freshId(), name: '系列 1', values: [24, 38, 31, 52] }], options: { ...structuredClone(defaultChartOptions), kind } },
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
  }), ...(previous.series[c]?.color ? { color: previous.series[c].color } : {}) })) };
  return chartDataSchema.parse(data);
}
export function chartEditOperations(slideId: string, before: ElementInput, draft: ElementInput): Operation[] {
  const old = before.chart!, next = chartSchema.parse(draft.chart), ops: Operation[] = [];
  if (JSON.stringify(old.categories) !== JSON.stringify(next.categories) || JSON.stringify(old.series.map(s => s.id)) !== JSON.stringify(next.series.map(s => s.id))) ops.push({ type: 'setChartData', slideId, objectId: before.id, categories: next.categories, series: next.series });
  else for (const s of next.series) { const previous = old.series.find(p => p.id === s.id)!; if (s.name !== previous.name || JSON.stringify(s.values) !== JSON.stringify(previous.values) || s.color !== previous.color) ops.push({ type: 'setChartSeries', slideId, objectId: before.id, seriesId: s.id, name: s.name, values: s.values, color: s.color ?? null }); }
  if (JSON.stringify(old.options) !== JSON.stringify(next.options)) ops.push({ type: 'setChartOptions', slideId, objectId: before.id, options: next.options });
  return ops;
}

export type ChartPrimitive = { kind: 'rect'; x: number; y: number; width: number; height: number; fill: string } | { kind: 'line'; points: number[]; color: string; width: number } | { kind: 'circle'; x: number; y: number; radius: number; fill: string } | { kind: 'path'; d: string; fill: string } | { kind: 'text'; x: number; y: number; text: string; color: string; size: number; anchor: 'start' | 'middle' | 'end'; bold?: boolean };
export function chartDrawing(element: ElementInput): ChartPrimitive[] {
  const c = element.chart!, o = c.options, w = element.geometry.width, h = element.geometry.height, font = element.style.fontSizePt * 4 / 3, result: ChartPrimitive[] = [{ kind: 'rect', x: 0, y: 0, width: w, height: h, fill: element.style.fill }];
  const text = (x: number, y: number, value: string, anchor: 'start' | 'middle' | 'end' = 'start', size = font, bold = false) => result.push({ kind: 'text', x, y, text: value, anchor, size, color: element.style.color, bold });
  const shorten = (value: string, max: number) => [...value].length <= max ? value : [...value].slice(0, max - 1).join('') + '…';
  const seriesColor = (index: number) => c.series[index].color ?? o.colors[index % o.colors.length];
  const legends = o.kind === 'pie' ? c.categories.map((name, i) => ({ name, color: o.colors[i % o.colors.length] })) : c.series.map((s, i) => ({ name: s.name, color: seriesColor(i) }));
  const perRow = Math.max(1, Math.floor((w - 32) / 160)), legendRows = o.legend ? Math.min(Math.ceil(legends.length / perRow), Math.max(1, Math.floor(h * .3 / (font + 10)))) : 0, legendHeight = legendRows * (font + 10), top = o.title ? font * 2 + 20 : 24, bottom = h - 30 - legendHeight, left = Math.max(64, font * 4), right = w - 32;
  if (o.title) text(w / 2, font + 18, shorten(o.title, Math.max(6, Math.floor(w / (font * .85)))), 'middle', font * 1.2, true);
  if (o.kind === 'pie') {
    const radius = Math.max(4, Math.min(w - 80, bottom - top) / 2), cx = w / 2, cy = (top + bottom) / 2, total = c.series[0].values.reduce((s, v) => s + v, 0); let angle = -Math.PI / 2;
    c.series[0].values.forEach((value, i) => { if (!value) return; const span = value / total * Math.PI * 2, end = angle + span, mid = angle + span / 2, color = o.colors[i % o.colors.length];
      if (span > Math.PI * 2 - .00001) result.push({ kind: 'circle', x: cx, y: cy, radius, fill: color });
      else result.push({ kind: 'path', d: `M ${cx} ${cy} L ${cx + radius * Math.cos(angle)} ${cy + radius * Math.sin(angle)} A ${radius} ${radius} 0 ${span > Math.PI ? 1 : 0} 1 ${cx + radius * Math.cos(end)} ${cy + radius * Math.sin(end)} Z`, fill: color });
      if (o.labels && value / total >= .03) { const p = radius * .68; text(cx + p * Math.cos(mid), cy + p * Math.sin(mid) + font / 3, `${Math.round(value / total * 100)}%`, 'middle'); } angle = end;
    });
  } else {
    const values = c.series.flatMap(s => s.values), min = Math.min(0, ...values), max = Math.max(0, ...values), span = Math.max(1e-12, max - min || 1), raw = span / 5, power = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].find(n => n * power >= raw)! * power;
    const low = Math.floor(min / step) * step, high = Math.max(low + step, Math.ceil(max / step) * step), plotH = Math.max(10, bottom - top - font * 2), plotW = Math.max(10, right - left), y = (v: number) => top + (high - v) / (high - low) * plotH, band = plotW / c.categories.length;
    const label = (v: number) => Math.abs(v) >= 1e6 || Math.abs(v) < .001 && v !== 0 ? v.toExponential(1) : String(Number(v.toPrecision(5)));
    for (let i = 0; i <= Math.round((high - low) / step); i++) { const v = low + i * step, py = y(v); if (o.grid) result.push({ kind: 'line', points: [left, py, right, py], color: '#DCE2ED', width: 1 }); text(left - 10, py + font / 3, label(v), 'end', font * .85); }
    result.push({ kind: 'line', points: [left, y(0), right, y(0)], color: element.style.color, width: 1 });
    const every = Math.max(1, Math.ceil(c.categories.length / Math.max(1, Math.floor(plotW / 70))));
    c.categories.forEach((name, i) => { if (i % every === 0) text(left + band * (i + .5), top + plotH + font * 1.6, shorten(name, Math.max(3, Math.floor(band * every / font))), 'middle', font * .85); });
    c.series.forEach((s, si) => {
      const color = seriesColor(si), points: number[] = [];
      s.values.forEach((v, i) => { const x = left + band * (i + .5), py = y(v);
        if (o.kind === 'bar') { const bar = band * .72 / c.series.length; result.push({ kind: 'rect', x: x - band * .36 + si * bar, y: Math.min(py, y(0)), width: bar * .9, height: Math.max(.5, Math.abs(py - y(0))), fill: color }); }
        else { points.push(x, py); result.push({ kind: 'circle', x, y: py, radius: 3, fill: color }); }
        if (o.labels && c.categories.length * c.series.length <= 60) text(o.kind === 'bar' ? x - band * .36 + (si + .45) * band * .72 / c.series.length : x, py + (v >= 0 ? -8 : font + 4), label(v), 'middle', font * .8);
      });
      if (o.kind === 'line') result.push({ kind: 'line', points, color, width: 2.5 });
    });
  }
  if (o.legend) legends.slice(0, perRow * legendRows).forEach((item, i) => { const row = Math.floor(i / perRow), count = Math.min(perRow, legends.length - row * perRow), x = (w - count * 160) / 2 + (i % perRow) * 160, y = h - legendHeight + row * (font + 10); result.push({ kind: 'rect', x, y: y - font * .65, width: 12, height: 12, fill: item.color }); text(x + 20, y + 2, shorten(item.name, 11), 'start', font * .85); });
  return result;
}
export function chartSvg(element: ElementInput): string {
  const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const primitives = chartDrawing(element).map(p => p.kind === 'rect' ? `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" fill="${p.fill}"/>` : p.kind === 'circle' ? `<circle cx="${p.x}" cy="${p.y}" r="${p.radius}" fill="${p.fill}"/>` : p.kind === 'line' ? `<polyline points="${p.points.join(' ')}" fill="none" stroke="${p.color}" stroke-width="${p.width}"/>` : p.kind === 'path' ? `<path d="${p.d}" fill="${p.fill}"/>` : `<text x="${p.x}" y="${p.y}" font-size="${p.size}" text-anchor="${p.anchor}" font-weight="${p.bold ? 700 : 400}" fill="${p.color}">${escape(p.text)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${element.geometry.width}" height="${element.geometry.height}" viewBox="0 0 ${element.geometry.width} ${element.geometry.height}" font-family="${escape(element.style.fontFamily)}, Noto Sans SC, sans-serif">${primitives}</svg>`;
}
