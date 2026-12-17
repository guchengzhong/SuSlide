import type PptxGenJS from 'pptxgenjs';
import type JSZip from 'jszip';
import { chartSeriesKind, chartSeriesMarkers, chartSeriesOrder, type Deck, type Element } from '@suslide/document';
import { ns, readXml, relationships, resolvePart, serializeXml } from './archive.ts';
import { xmlChildren as children, xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';
export function addChart(slide: PptxGenJS.Slide, element: Element) {
  const c = element.chart!, o = c.options, g = element.geometry, s = element.style, face = s.fontFamily === 'Noto Sans CJK SC' ? 'Noto Sans SC' : s.fontFamily;
  const titleFace = (family?: string) => (family ?? face) === 'Noto Sans CJK SC' ? 'Noto Sans SC' : family ?? face;
  const options: PptxGenJS.IChartOpts = {
    x: g.x / 96, y: g.y / 96, w: g.width / 96, h: g.height / 96, objectName: element.id,
    chartColors: (o.kind === 'pie' ? o.colors : c.series.map((series, i) => series.color ?? o.colors[i % o.colors.length])).map(color => color.slice(1)),
    chartArea: { fill: { color: s.fill.slice(1) }, roundedCorners: false }, plotArea: { fill: { color: s.fill.slice(1) } },
    showTitle: Boolean(o.title), title: o.title, titleColor: s.color.slice(1), titleFontFace: face, titleFontSize: s.fontSizePt * 1.2,
    showLegend: o.legend, legendPos: 'b', legendFontFace: face, legendFontSize: s.fontSizePt, legendColor: s.color.slice(1),
    showValue: o.kind !== 'pie' && o.labels, showPercent: o.kind === 'pie' && o.labels, showLabel: false, dataLabelFormatCode: o.kind === 'pie' ? '0%' : o.valueFormat ?? 'General', dataLabelPosition: o.kind === 'pie' ? 'bestFit' : o.kind === 'horizontalBar' ? 'outEnd' : undefined,
    dataLabelColor: s.color.slice(1), dataLabelFontFace: face, dataLabelFontSize: o.dataLabelFontSizePt ?? s.fontSizePt,
    barDir: o.kind === 'horizontalBar' ? 'bar' : 'col', barGrouping: 'clustered', barGapWidthPct: o.gapWidth ?? 50, lineSize: 2, lineDataSymbol: 'circle', lineDataSymbolSize: 5,
    catAxisLabelFontFace: face, catAxisLabelFontSize: o.categoryFontSizePt ?? s.fontSizePt, catAxisLabelColor: (o.categoryColor ?? s.color).slice(1), catAxisLabelPos: 'low',
    catAxisLabelFrequency: String(Math.max(1, Math.ceil(c.categories.length / Math.max(1, Math.floor(o.kind === 'horizontalBar' ? g.height / (s.fontSizePt * 2) : g.width / 70))))),
    valAxisLabelFontFace: face, valAxisLabelFontSize: o.valueFontSizePt ?? s.fontSizePt, valAxisLabelColor: (o.valueColor ?? s.color).slice(1), valAxisLabelFormatCode: o.valueFormat ?? 'General', valAxisMinVal: o.valueMin ?? undefined, valAxisMaxVal: o.valueMax ?? undefined, valAxisMajorUnit: o.valueStep ?? undefined,
    showCatAxisTitle: Boolean(o.categoryTitle), catAxisTitle: o.categoryTitle, catAxisTitleFontFace: titleFace(o.categoryTitleStyle?.fontFamily), catAxisTitleFontSize: o.categoryTitleStyle?.fontSizePt ?? s.fontSizePt * 1.2, catAxisTitleColor: (o.categoryTitleStyle?.color ?? s.color).slice(1), catAxisTitleRotate: o.kind === 'horizontalBar' ? -90 : 0,
    showValAxisTitle: Boolean(o.valueTitle), valAxisTitle: o.valueTitle, valAxisTitleFontFace: titleFace(o.valueTitleStyle?.fontFamily), valAxisTitleFontSize: o.valueTitleStyle?.fontSizePt ?? s.fontSizePt * 1.2, valAxisTitleColor: (o.valueTitleStyle?.color ?? s.color).slice(1), valAxisTitleRotate: o.kind === 'horizontalBar' ? 0 : -90,
    catAxisLineColor: s.color.slice(1), valAxisLineShow: false, catGridLine: { style: 'none' }, valGridLine: { style: o.grid ? 'solid' : 'none', color: 'DCE2ED', size: 1 },
    lang: 'zh-CN',
  };
  const data = (i: number) => ({ name: c.series[i].name, labels: c.categories, values: c.series[i].values });
  if (o.kind === 'combo') {
    const parts: PptxGenJS.IChartMulti[] = (['bar', 'line'] as const).map(type => {
      const indices = chartSeriesOrder(c).filter(i => chartSeriesKind(c, i) === type);
      return { type, data: indices.map(data), options: { chartColors: indices.map(i => (c.series[i].color ?? o.colors[i % o.colors.length]).slice(1)), lineDataSymbol: 'circle' } };
    });
    // The library's runtime accepts multi-chart options as argument two; its typings omit that overload.
    (slide.addChart as unknown as (parts: PptxGenJS.IChartMulti[], options: PptxGenJS.IChartOpts) => void)(parts, options);
  } else slide.addChart(o.kind === 'horizontalBar' ? 'bar' : o.kind, c.series.map((_, i) => data(i)), options);
}
export async function addChartFontMetadata(zip: JSZip, deck: Deck) {
  for (const entry of zip.file(/^ppt\/charts\/chart\d+\.xml$/)) {
    const xml = await entry.async('string');
    // Native chart text also needs East Asian fonts; latin alone falls back in WPS.
    zip.file(entry.name, xml.replace(/<a:latin\b([^>]*?)\/>/g, (_, attrs: string) => `<a:latin${attrs}/><a:ea${attrs}/><a:cs${attrs}/>`));
  }
  const chartNs = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
  for (const [slideIndex, slide] of deck.slides.entries()) {
    const elements = new Map(slide.elements.filter(e => e.chart).map(e => [e.id, e]));
    if (!elements.size) continue;
    const part = `ppt/slides/slide${slideIndex + 1}.xml`, document = await readXml(zip, part), rels = await relationships(zip, part);
    for (const frame of Array.from(document.getElementsByTagNameNS(ns.p, 'graphicFrame'))) {
      const element = elements.get(descendant(frame, 'cNvPr')?.getAttribute('name') ?? ''), relationship = rels.find(r => r.id === descendant(frame, 'chart')?.getAttributeNS(ns.r, 'id'));
      if (!element?.chart || !relationship) continue;
      const chartPart = resolvePart(part, relationship.target), doc = await readXml(zip, chartPart), chart = element.chart;
      const create = (name: string, attributes: Record<string, string> = {}) => { const node = doc.createElementNS(chartNs, `c:${name}`); for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value); return node; };
      // PptxGenJS also emits a third, undeclared series-axis reference on 2D plots.
      const plot = descendant(doc, 'plotArea'), axes = new Set(['catAx', 'valAx'].flatMap(name => children(plot, name).map(axis => child(axis, 'axId')?.getAttribute('val'))));
      for (const type of [...children(plot, 'barChart'), ...children(plot, 'lineChart')]) for (const ref of children(type, 'axId')) if (!axes.has(ref.getAttribute('val'))) type.removeChild(ref);
      const order = chartSeriesOrder(chart);
      for (const [index, series] of Array.from(doc.getElementsByTagNameNS(chartNs, 'ser')).entries()) {
        const modelIndex = order[index], data = chart.series[modelIndex]; if (!data) continue;
        const kind = chartSeriesKind(chart, modelIndex);
        if (kind === 'line') {
          let marker = child(series, 'marker'); if (!marker) { marker = create('marker'); series.insertBefore(marker, child(series, 'dPt') ?? child(series, 'dLbls') ?? child(series, 'cat') ?? null); }
          series.insertBefore(marker, child(series, 'dPt') ?? child(series, 'dLbls') ?? child(series, 'cat') ?? null);
          const invert = child(series, 'invertIfNegative'); if (invert) series.removeChild(invert);
          let symbol = child(marker, 'symbol'); if (!symbol) { symbol = create('symbol'); marker.insertBefore(symbol, marker.firstChild); }
          symbol.setAttribute('val', chartSeriesMarkers(chart, modelIndex) ? 'circle' : 'none');
        }
        if (!data.pointColors) continue;
        for (const point of children(series, 'dPt')) series.removeChild(point);
        data.pointColors.forEach((color, i) => {
          const fill = color ?? (chart.options.kind === 'pie' ? chart.options.colors[i % chart.options.colors.length] : null); if (!fill) return;
          const point = create('dPt'); point.appendChild(create('idx', { val: String(i) }));
          const props = doc.createElementNS(chartNs, 'c:spPr'), solid = doc.createElementNS(ns.a, 'a:solidFill'), rgb = doc.createElementNS(ns.a, 'a:srgbClr'); rgb.setAttribute('val', fill.slice(1)); solid.appendChild(rgb); props.appendChild(solid);
          if (kind === 'line') { const marker = create('marker'); marker.appendChild(props); point.appendChild(marker); } else point.appendChild(props);
          // dPt precedes dLbls/cat/val in every supported series type.
          series.insertBefore(point, child(series, 'dLbls') ?? child(series, 'cat') ?? child(series, 'val') ?? null);
        });
      }
      for (const line of children(plot, 'lineChart')) {
        if (!child(line, 'grouping')) line.insertBefore(create('grouping', { val: 'standard' }), line.firstChild);
        let marker = child(line, 'marker'); if (!marker) { marker = create('marker'); line.insertBefore(marker, child(line, 'smooth') ?? child(line, 'axId') ?? null); }
        marker.setAttribute('val', children(line, 'ser').some(series => child(child(series, 'marker'), 'symbol')?.getAttribute('val') !== 'none') ? '1' : '0');
      }
      for (const pie of children(plot, 'pieChart')) {
        const showPercent = chart.options.labels ? '1' : '0';
        for (const labels of [...children(pie, 'dLbls'), ...children(pie, 'ser').flatMap(series => children(series, 'dLbls'))]) {
          const point = child(labels, 'dLbl'), txPr = child(point, 'txPr'), pos = child(point, 'dLblPos');
          if (txPr && child(labels, 'txPr')) labels.replaceChild(txPr.cloneNode(true), child(labels, 'txPr')!);
          if (pos?.getAttribute('val') && child(labels, 'dLblPos')) child(labels, 'dLblPos')!.setAttribute('val', pos.getAttribute('val')!);
          for (const target of [labels, ...children(labels, 'dLbl')]) {
            const before = child(target, 'separator') ?? child(target, 'showLeaderLines') ?? child(target, 'leaderLines') ?? child(target, 'extLst') ?? null;
            for (const [name, value] of [['showLegendKey', '0'], ['showVal', '0'], ['showCatName', '0'], ['showSerName', '0'], ['showPercent', showPercent], ['showBubbleSize', '0']] as const) {
              let flag = child(target, name);
              if (!flag) { flag = create(name); target.insertBefore(flag, before); }
              flag.setAttribute('val', value);
            }
          }
        }
      }
      const category = descendant(doc, 'catAx'), value = descendant(doc, 'valAx');
      for (const [axis, style] of [[category, chart.options.categoryTitleStyle], [value, chart.options.valueTitleStyle]] as const) {
        const title = child(axis, 'title'); if (!title) continue;
        for (const name of ['defRPr', 'rPr', 'endParaRPr']) for (const run of Array.from(title.getElementsByTagNameNS(ns.a, name))) {
          run.setAttribute('b', (style?.bold ?? true) ? '1' : '0'); run.setAttribute('i', style?.italic ? '1' : '0'); run.setAttribute('u', style?.underline ? 'sng' : 'none');
        }
      }
      if (chart.options.reverseCategories) descendant(category, 'orientation')?.setAttribute('val', 'maxMin');
      if (chart.options.showValueAxis === false && value) { const deleted = child(value, 'delete'); if (deleted) deleted.setAttribute('val', '1'); else value.insertBefore(create('delete', { val: '1' }), child(value, 'axPos') ?? null); }
      zip.file(chartPart, serializeXml(doc));
    }
  }
}
