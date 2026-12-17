import { createChart, defaultStyle, makeElement, type Deck, type ElementInput, type Operation } from '@suslide/document';

export const learningScenarios = [
  { id: 'cover', title: '商务封面美化', prompt: '美化这页商务封面，改善字体层级与留白。保留所有原始文字和数据，不新增页面。', feedback: '以后商务封面标题字号用31pt', target: 'title-size' },
  { id: 'consistency', title: '多页标题风格统一', prompt: '统一这三页的标题配色和视觉层级，保持所有原文和数据，不增删页面。', feedback: '以后标题颜色用#1F4E79', target: 'title-color' },
  { id: 'chart', title: '图表标签整理', prompt: '整理这页图表，提高分类坐标标签的可读性。保留所有文字、分类、系列和数值，不增删页面。', feedback: '以后图表分类标签字号用17pt', target: 'chart-label' },
] as const;
export type LearningScenario = typeof learningScenarios[number];
export function scenarioOperations(deck: Deck, scenario: LearningScenario): Operation[] {
  let n = 0;
  const elements = (index: number): ElementInput[] => [
    makeElement({ id: `${deck.id}_title_${index}`, type: 'text', name: '标题', text: scenario.id === 'cover' ? '城市发展观察' : scenario.id === 'chart' ? '季度经营概览' : ['业务进展','重点项目','下一步计划'][index], geometry: { x: 90, y: 70, width: 1050, height: 90, rotation: 0 }, style: { ...defaultStyle, fontSizePt: 42 - index * 4, color: ['#24476A','#854B35','#285E4C'][index] } }),
    ...(scenario.id === 'chart' ? [createChart(`${deck.id}_chart`, 'bar', () => `${deck.id}_series_${++n}`)] : [makeElement({ id: `${deck.id}_body_${index}`, type: 'text', name: '正文', text: scenario.id === 'cover' ? '2026 年度交流材料\n以可靠数据支持清晰表达' : '本页内容与原始数据保持完整。\n计划完成率 82%，涉及项目 12 项。', geometry: { x: 100, y: 260, width: 1000, height: 160, rotation: 0 }, style: { ...defaultStyle, fontSizePt: 23 } })]),
  ];
  const ops: Operation[] = elements(0).map(element => ({ type: 'addElement', slideId: deck.slides[0].id, element }));
  if (scenario.id === 'consistency') for (let i=1;i<3;i++) ops.push({type:'addSlide',slideId:`${deck.id}_page_${i}`,name:`第 ${i+1} 页`,elements:elements(i)});
  return ops;
}
export function preferenceCorrections(deck: Deck, scenario: LearningScenario): Operation[] {
  return deck.slides.flatMap(slide => slide.elements.flatMap((e): Operation[] => {
    if (scenario.target === 'chart-label') return e.chart && (e.chart.options.categoryFontSizePt ?? e.style.fontSizePt) !== 17 ? [{ type:'setChartOptions',slideId:slide.id,objectId:e.id,options:{categoryFontSizePt:17} }] : [];
    if (e.name !== '标题') return [];
    if (scenario.target === 'title-size') return e.style.fontSizePt === 31 ? [] : [{type:'setStyle',slideId:slide.id,objectId:e.id,style:{fontSizePt:31}}];
    return e.style.color.toUpperCase() === '#1F4E79' ? [] : [{type:'setStyle',slideId:slide.id,objectId:e.id,style:{color:'#1F4E79'}}];
  }));
}
export function preservedContent(source: Deck, target: Deck) {
  if (source.slides.length !== target.slides.length) return false;
  return source.slides.every(s => s.elements.every(e => {
    const next=target.slides.find(p=>p.id===s.id)?.elements.find(v=>v.id===e.id);
    if (!next || e.text!==next.text || e.type!==next.type) return false;
    return !e.chart || JSON.stringify({categories:e.chart.categories,series:e.chart.series.map(s=>({name:s.name,values:s.values}))})===JSON.stringify({categories:next.chart?.categories,series:next.chart?.series.map(s=>({name:s.name,values:s.values}))});
  }));
}
