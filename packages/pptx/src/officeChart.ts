import { chartSchema, defaultChartOptions, defaultStyle, makeElement, type ChartOptions, type ChartSeries, type ElementInput, type Geometry, type RunStyle } from '@suslide/document';

import { xmlElements, xmlChildren as children, xmlChild as child, xmlDescendant as descendant } from './officeXml.ts';

export class OfficeChartError extends Error { name = 'OfficeChartError'; }
const unsupported = (message: string): never => { throw new OfficeChartError(message); };
const yes = (value: string | null | undefined) => value === '1' || value === 'true';

const unsupportedChartLabels: Record<string, string> = {
  scatterChart: '散点图暂不支持直接编辑',
  bubbleChart: '气泡图暂不支持直接编辑',
  radarChart: '雷达图暂不支持直接编辑',
  areaChart: '面积图暂不支持直接编辑',
  area3DChart: '三维面积图暂不支持直接编辑',
  doughnutChart: '环形图暂不支持直接编辑',
  surfaceChart: '曲面图暂不支持直接编辑',
  surface3DChart: '三维曲面图暂不支持直接编辑',
  stockChart: '股价图暂不支持直接编辑',
  ofPieChart: '复合饼图暂不支持直接编辑',
  bar3DChart: '三维柱状图暂不支持直接编辑',
  line3DChart: '三维折线图暂不支持直接编辑',
  pie3DChart: '三维饼图暂不支持直接编辑',
};

const supportedMarkerSymbols = new Set(['none', 'circle', 'auto', 'dot', 'square', 'diamond', 'triangle']);

function assertSafeChartFormula(owner: globalThis.Element | undefined) {
  const formula = descendant(owner, 'f')?.textContent?.trim();
  if (!formula) return;
  if (/[\[\]|]|^[a-z][a-z\d+.-]*:\/\/|^\\\\/i.test(formula)) {
    unsupported('图表包含外部工作簿或特殊公式引用，暂不支持直接编辑');
  }
}

/** Cached chart values are sufficient; never follow external workbook links. */
export function parseOfficeChart(
  doc: Document,
  id: string,
  name: string,
  geometry: Geometry,
  freshId: () => string,
  color: (node: globalThis.Element | undefined, fallback: string) => string,
  pageScale = 1,
  font?: (node: globalThis.Element | undefined, text?: string) => RunStyle,
): ElementInput {
  const plot = descendant(doc, 'plotArea');
  if (!plot) unsupported('图表缺少绘图区域定义');
  const types = xmlElements(plot).filter(n => n.localName.endsWith('Chart'));
  if (!types.length) unsupported('图表没有可识别的数据序列类型');

  for (const t of types) {
    if (unsupportedChartLabels[t.localName]) unsupported(unsupportedChartLabels[t.localName]);
  }

  const kindOf = (chart: globalThis.Element): Exclude<ChartOptions['kind'], 'combo'> | undefined =>
    chart.localName === 'barChart'
      ? (child(chart, 'barDir')?.getAttribute('val') === 'bar'
          ? 'horizontalBar'
          : (child(chart, 'barDir')?.getAttribute('val') ?? 'col') === 'col'
            ? 'bar'
            : undefined)
      : ({ lineChart: 'line', pieChart: 'pie' } as const)[chart.localName as 'lineChart' | 'pieChart'];

  const kinds = types.map(kindOf);
  const combined = types.length === 2 && kinds.includes('bar') && kinds.includes('line');
  if (!combined && types.length !== 1) unsupported('双轴或多图层组合图表暂不支持直接编辑');

  const chart = types[0];
  const kind: ChartOptions['kind'] | undefined = combined ? 'combo' : kinds[0];
  if (!kind) unsupported('此图表结构暂不支持直接编辑');

  const catAxes = [...children(plot, 'catAx'), ...children(plot, 'dateAx')];
  const valAxes = children(plot, 'valAx');
  const serAxes = children(plot, 'serAx');
  if (kind !== 'pie') {
    if (catAxes.length !== 1 || valAxes.length !== 1 || serAxes.length > 0) {
      unsupported('双轴或多坐标轴图表暂不支持直接编辑');
    }
    const catAxNode = catAxes[0];
    if (catAxNode.localName === 'dateAx' && child(catAxNode, 'baseTimeUnit')) {
      unsupported('按日期单位自动聚合的时间轴图表暂不支持直接编辑');
    }
  }

  if (combined) {
    const declared = new Set([...catAxes, ...valAxes].map(n => child(n, 'axId')?.getAttribute('val')));
    const axes = types.map(t => children(t, 'axId').map(n => n.getAttribute('val')).filter(aid => declared.has(aid)).sort());
    if (axes.some(ids => ids.length !== 2 || new Set(ids).size !== 2) || JSON.stringify(axes[0]) !== JSON.stringify(axes[1])) {
      unsupported('双轴组合图表暂不支持直接编辑');
    }
  }

  if (Math.abs(geometry.rotation) > .001) unsupported('旋转的图表暂不支持直接编辑');
  if (geometry.width < 120 || geometry.height < 80) unsupported('图表尺寸过小，暂不支持直接编辑');

  for (const t of types) {
    const grouping = child(t, 'grouping')?.getAttribute('val');
    if (grouping && ['stacked', 'percentStacked'].includes(grouping)) unsupported('堆叠图表暂不支持直接编辑');
    if (grouping && !['clustered', 'standard'].includes(grouping)) unsupported('此图表分组方式暂不支持直接编辑');
  }

  const series = types.flatMap(t => children(t, 'ser'));
  if (!series.length) unsupported('图表缺少数据系列，暂不支持直接编辑');
  if (series.length > 8) unsupported('图表系列数量超出 8 个的编辑上限');

  const values = (node: globalThis.Element | undefined): string[] | null => {
    if (!node) return null;
    assertSafeChartFormula(node);
    const cache = descendant(node, 'strCache') ?? descendant(node, 'numCache') ?? descendant(node, 'multiLvlStrCache') ?? descendant(node, 'strLit') ?? descendant(node, 'numLit');
    if (!cache) return null;
    const levels = children(cache, 'lvl');
    if (cache.localName === 'multiLvlStrCache' && levels.length !== 1) return null;
    const points = children(levels[0] ?? cache, 'pt');
    const ptCountNode = child(cache, 'ptCount');
    const count = ptCountNode ? Number(ptCountNode.getAttribute('val')) : points.length;
    if (!Number.isInteger(count) || count < 1 || count > 50 || points.length !== count) return null;
    const result = Array<string>(count);
    for (const p of points) {
      const rawIdx = p.getAttribute('idx');
      const i = rawIdx === null ? NaN : Number(rawIdx);
      if (!Number.isInteger(i) || i < 0 || i >= count || result[i] !== undefined) return null;
      result[i] = child(p, 'v')?.textContent ?? '';
    }
    return result.every(v => v !== undefined) ? result : null;
  };

  const rawCategories = values(child(series[0], 'cat'));
  if (!rawCategories || rawCategories.some(c => !c.trim())) {
    throw new OfficeChartError('图表缺少完整分类缓存数据，暂不支持直接编辑');
  }
  const categories: string[] = rawCategories;

  const palette = defaultChartOptions.colors.map((fallback, i) => {
    const fill = doc.createElementNS('http://schemas.openxmlformats.org/drawingml/2006/main', 'a:solidFill');
    const scheme = doc.createElementNS(fill.namespaceURI, 'a:schemeClr');
    scheme.setAttribute('val', `accent${i + 1}`);
    fill.appendChild(scheme);
    return color(fill, fallback);
  });

  const data: ChartSeries[] = [];
  const explicitSeriesFill: boolean[] = [];
  const groupSeriesMap = new Map<globalThis.Element, number[]>();

  for (const [index, s] of series.entries()) {
    const group = s.parentNode as globalThis.Element;
    const plotKind = kindOf(group);
    let groupList = groupSeriesMap.get(group);
    if (!groupList) { groupList = []; groupSeriesMap.set(group, groupList); }
    groupList.push(index);

    assertSafeChartFormula(child(s, 'tx'));
    const serMarker = child(s, 'marker');
    const symbol = child(serMarker, 'symbol')?.getAttribute('val');
    if (plotKind === 'line') {
      if (symbol && !supportedMarkerSymbols.has(symbol)) unsupported('折线图包含特殊标记符号，暂不支持直接编辑');
      const markerSpPr = child(serMarker, 'spPr');
      if (markerSpPr && xmlElements(markerSpPr).some(n => ['gradFill', 'blipFill', 'pattFill'].includes(n.localName))) {
        unsupported('折线图标记包含特殊填充效果，暂不支持直接编辑');
      }
    }
    const markers = plotKind === 'line'
      ? (serMarker ? symbol !== 'none' : !['0', 'false'].includes(child(group, 'marker')?.getAttribute('val') ?? ''))
      : undefined;

    const catNode = child(s, 'cat');
    const category = !catNode && index > 0 ? categories : values(catNode);
    const rawNumbers = values(child(s, 'val'));
    if (!rawNumbers || !category || JSON.stringify(category) !== JSON.stringify(categories) || rawNumbers.some(v => !v.trim() || !Number.isFinite(Number(v)))) {
      throw new OfficeChartError('图表缺少完整数值缓存数据或分类不一致，暂不支持直接编辑');
    }
    const numbers: string[] = rawNumbers;
    if (descendant(s, 'errBars') || descendant(s, 'trendline')) unsupported('包含误差线或趋势线的图表暂不支持直接编辑');

    const serSpPr = child(s, 'spPr');
    const lineSolid = child(child(serSpPr, 'ln'), 'solidFill');
    const areaSolid = child(serSpPr, 'solidFill');
    const markerSolid = plotKind === 'line'
      ? (child(child(serMarker, 'spPr'), 'solidFill') ?? child(child(child(serMarker, 'spPr'), 'ln'), 'solidFill'))
      : undefined;
    if (serSpPr && xmlElements(serSpPr).some(n => ['gradFill', 'blipFill', 'pattFill'].includes(n.localName))) {
      unsupported('图表系列包含渐变或纹理填充，暂不支持直接编辑');
    }
    const fillNode = plotKind === 'line' ? (lineSolid ?? areaSolid ?? markerSolid) : areaSolid;
    explicitSeriesFill.push(Boolean(fillNode));
    let seriesColor = color(fillNode, palette[index % palette.length]);

    const pointColors: (string | null)[] = Array(categories.length).fill(null);
    const seen = new Set<number>();
    for (const point of children(s, 'dPt')) {
      const raw = child(point, 'idx')?.getAttribute('val'), i = Number(raw);
      const marker = child(point, 'marker');
      const props = child(point, 'spPr') ?? child(marker, 'spPr');
      const fill = child(props, 'solidFill') ?? (plotKind === 'line' ? child(child(props, 'ln'), 'solidFill') : undefined);
      if (raw == null || !Number.isInteger(i) || i < 0 || i >= categories.length || seen.has(i)) {
        unsupported('图表数据点索引无效，暂不支持直接编辑');
      }
      seen.add(i);
      if (
        xmlElements(point).some(n => !['idx', 'spPr', 'marker', 'invertIfNegative', 'bubble3D', 'extLst'].includes(n.localName)) ||
        ['invertIfNegative', 'bubble3D'].some(n => yes(child(point, n)?.getAttribute('val')))
      ) {
        unsupported('图表数据点包含扇区分离或特殊三维属性，暂不支持直接编辑');
      }
      if (marker) {
        if (plotKind !== 'line' || xmlElements(marker).some(n => !['symbol', 'size', 'spPr', 'extLst'].includes(n.localName))) {
          unsupported('图表数据点标记结构暂不支持直接编辑');
        }
        const ptSymbol = child(marker, 'symbol')?.getAttribute('val');
        if (ptSymbol && (!supportedMarkerSymbols.has(ptSymbol) || (ptSymbol === 'none') === Boolean(markers))) {
          unsupported('图表包含逐点不同的标记开关，暂不支持直接编辑');
        }
      }
      if (props) {
        for (const member of xmlElements(props)) {
          if (member.localName === 'solidFill' || member.localName === 'prstGeom' || member.localName === 'extLst') continue;
          if (member.localName === 'effectLst' && xmlElements(member).length === 0) continue;
          if (member.localName === 'ln') {
            if (child(member, 'noFill') || Number(member.getAttribute('w') ?? '12700') === 0) continue;
            const lnChildren = xmlElements(member);
            if (lnChildren.length === 0) continue;
            if (
              !['gradFill', 'pattFill', 'custDash'].some(k => child(member, k)) &&
              (child(member, 'prstDash')?.getAttribute('val') ?? 'solid') === 'solid' &&
              child(member, 'solidFill')
            ) continue;
          }
          unsupported('图表数据点包含渐变、阴影或特殊边框，暂不支持直接编辑');
        }
      }
      if (fill) pointColors[i] = color(fill, kind === 'pie' ? palette[i % palette.length] : seriesColor);
    }

    if (!fillNode && pointColors.every(Boolean)) {
      seriesColor = pointColors[0]!;
    }
    const rawSeriesName = (descendant(child(s, 'tx'), 'v')?.textContent || child(child(s, 'tx'), 'v')?.textContent || '').trim().slice(0, 100);
    data.push({
      id: freshId(),
      name: rawSeriesName || `系列 ${index + 1}`,
      values: numbers.map(Number),
      color: seriesColor,
      ...(pointColors.some(Boolean) ? { pointColors } : {}),
      ...(combined ? { plotKind: plotKind as 'bar' | 'line' } : {}),
      ...(markers !== undefined ? { markers } : {}),
    });
  }

  const valueAxis = valAxes[0], catAxis = catAxes[0];
  const scaling = child(valueAxis, 'scaling');
  const axisLimit = (limitName: string) => {
    const value = child(scaling, limitName)?.getAttribute('val');
    return value == null ? undefined : Number(value);
  };
  if (descendant(valueAxis, 'logBase') || descendant(valueAxis, 'orientation')?.getAttribute('val') === 'maxMin') {
    unsupported('对数或反向数值轴图表暂不支持直接编辑');
  }

  if (kind !== 'pie') {
    for (const [t, indices] of groupSeriesMap.entries()) {
      if (!yes(child(t, 'varyColors')?.getAttribute('val'))) continue;
      if (indices.length === 1) {
        const only = data[indices[0]];
        if (!only.pointColors || only.pointColors.some(c => !c)) {
          unsupported('图表启用自动分点变色但缺少完整显式点颜色，暂不支持直接编辑');
        }
      } else {
        const allExplicit = indices.every(idx => explicitSeriesFill[idx] || Boolean(data[idx].pointColors?.every(Boolean)));
        if (!allExplicit) {
          unsupported('图表启用自动变色且缺少显式系列颜色，暂不支持直接编辑');
        }
      }
    }
  }

  const titleText = (titleNode: globalThis.Element | undefined) =>
    Array.from(titleNode?.getElementsByTagNameNS('*', 't') ?? []).map(t => t.textContent).join('').replace(/\s+/g, ' ').trim();
  const title = titleText(child(child(doc.documentElement, 'chart'), 'title')).slice(0, 150);

  const seriesLabelVisible = (s: globalThis.Element) => {
    const sLbls = child(s, 'dLbls'), gLbls = child(s.parentNode as globalThis.Element, 'dLbls');
    if (yes(child(sLbls, 'delete')?.getAttribute('val'))) return false;
    const flag = kind === 'pie' ? 'showPercent' : 'showVal';
    const raw = child(sLbls, flag)?.getAttribute('val') ?? (yes(child(gLbls, 'delete')?.getAttribute('val')) ? '0' : child(gLbls, flag)?.getAttribute('val')) ?? '';
    return yes(raw);
  };
  const labels = series.map(seriesLabelVisible);
  if (labels.some(value => value !== labels[0])) unsupported('图表各系列的数据标签开关不一致，暂不支持直接编辑');

  const format = (labels[0]
    ? descendant(child(series[0], 'dLbls'), 'numFmt')?.getAttribute('formatCode') ?? child(child(chart, 'dLbls'), 'numFmt')?.getAttribute('formatCode')
    : undefined) ?? child(valueAxis, 'numFmt')?.getAttribute('formatCode') ?? undefined;
  const rawGap = child(types.find(t => kindOf(t) === 'bar' || kindOf(t) === 'horizontalBar'), 'gapWidth')?.getAttribute('val');
  const parsedGap = rawGap == null ? undefined : Math.round(Number(rawGap.trim().replace(/%$/, '')));
  if (parsedGap !== undefined && (!Number.isFinite(parsedGap) || parsedGap < 0 || parsedGap > 500)) {
    unsupported('柱状图间距超出可编辑范围');
  }
  const major = child(valueAxis, 'majorUnit')?.getAttribute('val');

  const textProps = (owner: globalThis.Element | undefined) => descendant(child(owner, 'txPr'), 'defRPr') ?? descendant(child(owner, 'txPr'), 'endParaRPr');
  const size = (owner: globalThis.Element | undefined) => {
    const value = textProps(owner)?.getAttribute('sz');
    if (value == null) return undefined;
    const scaled = Number(value) / 100 * pageScale;
    return Number.isFinite(scaled) ? Math.max(6, Math.min(144, scaled)) : undefined;
  };
  const labelSizes = series.map(s => size(child(s, 'dLbls')) ?? size(child(s.parentNode as globalThis.Element, 'dLbls')));
  const labelSize = labelSizes.find(value => value !== undefined);
  const base = font?.(textProps(doc.documentElement)) ?? {};
  const defaultPt = Math.max(6, Math.min(144, 12 * pageScale));
  if (labels[0] && labelSizes.some(value => Math.abs((value ?? base.fontSizePt ?? defaultPt) - (labelSize ?? base.fontSizePt ?? defaultPt)) > .05)) {
    unsupported('图表各系列的数据标签字号不一致，暂不支持直接编辑');
  }

  const axisTitleStyle = (axis: globalThis.Element | undefined) => {
    const axisTitle = child(axis, 'title');
    if (!axisTitle) return undefined;
    const text = titleText(axisTitle);
    return { ...font?.(descendant(axisTitle, 'defRPr'), text), ...font?.(descendant(axisTitle, 'rPr'), text) };
  };

  const parsed = chartSchema.safeParse({
    categories: categories.map(c => c.trim().slice(0, 100)),
    series: data,
    options: {
      ...structuredClone(defaultChartOptions),
      colors: palette,
      kind,
      title,
      legend: Boolean(descendant(doc, 'legend') && !yes(child(descendant(doc, 'legend'), 'delete')?.getAttribute('val'))),
      labels: labels[0],
      grid: Boolean(descendant(plot, 'majorGridlines')),
      themeColors: false,
      reverseCategories: descendant(catAxis, 'orientation')?.getAttribute('val') === 'maxMin',
      showValueAxis: !yes(child(valueAxis, 'delete')?.getAttribute('val')),
      valueMin: axisLimit('min'),
      valueMax: axisLimit('max'),
      valueStep: major == null ? undefined : Number(major),
      valueFormat: format?.slice(0, 100),
      gapWidth: parsedGap,
      categoryColor: font?.(textProps(catAxis)).color,
      valueColor: font?.(textProps(valueAxis)).color,
      categoryFontSizePt: size(catAxis),
      valueFontSizePt: size(valueAxis),
      dataLabelFontSizePt: labelSize,
      categoryTitle: titleText(child(catAxis, 'title')).slice(0, 150) || undefined,
      valueTitle: titleText(child(valueAxis, 'title')).slice(0, 150) || undefined,
      categoryTitleStyle: axisTitleStyle(catAxis),
      valueTitleStyle: axisTitleStyle(valueAxis),
    },
  });
  if (!parsed.success) unsupported('图表的数值范围或坐标轴属性超出编辑范围');
  return makeElement({
    id,
    name,
    type: 'chart',
    geometry,
    chart: parsed.data,
    style: { ...defaultStyle, fontFamily: 'Arial', fontSizePt: defaultPt, fill: '#FFFFFF', color: '#000000', ...base },
  });
}

export function officeChart(
  doc: Document,
  id: string,
  name: string,
  geometry: Geometry,
  freshId: () => string,
  color: (node: globalThis.Element | undefined, fallback: string) => string,
  pageScale = 1,
  font?: (node: globalThis.Element | undefined, text?: string) => RunStyle,
): ElementInput | null {
  try {
    return parseOfficeChart(doc, id, name, geometry, freshId, color, pageScale, font);
  } catch (error) {
    if (error instanceof OfficeChartError) return null;
    throw error;
  }
}
