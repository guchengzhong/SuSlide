import type PptxGenJS from 'pptxgenjs';
import type JSZip from 'jszip';
import type { Element } from '@mappt/document';
export function addChart(slide: PptxGenJS.Slide, element: Element) {
  const c = element.chart!, o = c.options, g = element.geometry, s = element.style, face = s.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : s.fontFamily;
  slide.addChart(o.kind, c.series.map(series => ({ name: series.name, labels: c.categories, values: series.values })), {
    x: g.x / 96, y: g.y / 96, w: g.width / 96, h: g.height / 96, objectName: element.id,
    chartColors: (o.kind === 'pie' ? o.colors : c.series.map((series, i) => series.color ?? o.colors[i % o.colors.length])).map(color => color.slice(1)),
    chartArea: { fill: { color: s.fill.slice(1) }, roundedCorners: false }, plotArea: { fill: { color: s.fill.slice(1) } },
    showTitle: Boolean(o.title), title: o.title, titleColor: s.color.slice(1), titleFontFace: face, titleFontSize: s.fontSizePt * 1.2,
    showLegend: o.legend, legendPos: 'b', legendFontFace: face, legendFontSize: s.fontSizePt, legendColor: s.color.slice(1),
    showValue: o.kind !== 'pie' && o.labels, showPercent: o.kind === 'pie' && o.labels, showLabel: false, dataLabelFormatCode: o.kind === 'pie' ? '0%' : 'General', dataLabelPosition: o.kind === 'pie' ? 'bestFit' : undefined,
    dataLabelColor: s.color.slice(1), dataLabelFontFace: face, dataLabelFontSize: s.fontSizePt,
    barDir: 'col', barGrouping: 'clustered', barGapWidthPct: 50, lineSize: 2, lineDataSymbol: 'circle', lineDataSymbolSize: 5,
    catAxisLabelFontFace: face, catAxisLabelFontSize: s.fontSizePt, catAxisLabelColor: s.color.slice(1), catAxisLabelPos: 'low',
    catAxisLabelFrequency: String(Math.max(1, Math.ceil(c.categories.length / Math.max(1, Math.floor(g.width / 70))))),
    valAxisLabelFontFace: face, valAxisLabelFontSize: s.fontSizePt, valAxisLabelColor: s.color.slice(1), valAxisLabelFormatCode: 'General',
    catAxisLineColor: s.color.slice(1), valAxisLineShow: false, catGridLine: { style: 'none' }, valGridLine: { style: o.grid ? 'solid' : 'none', color: 'DCE2ED', size: 1 },
    lang: 'zh-CN',
  });
}
export async function addChartFontMetadata(zip: JSZip) {
  for (const entry of zip.file(/^ppt\/charts\/chart\d+\.xml$/)) {
    const xml = await entry.async('string');
    // Native chart text also needs East Asian fonts; latin alone falls back in WPS.
    zip.file(entry.name, xml.replace(/<a:latin\b([^>]*?)\/>/g, (_, attrs: string) => `<a:latin${attrs}/><a:ea${attrs}/><a:cs${attrs}/>`));
  }
}
