import { z } from 'zod';
import {
  applyBatch,
  chartKindLabels,
  chartSchema,
  chartThemeColors,
  defaultChartOptions,
  defaultStyle,
  defaultTableOptions,
  dependenciesFor,
  diagnoseDeck,
  DocumentError,
  footerOptions,
  geometryBounds,
  idSchema,
  layoutOperations,
  layoutSlots,
  layoutText,
  layoutWarnings,
  makeElement,
  maxOperationsPerBatch,
  measureFontText,
  notesSchema,
  placeholderRole,
  planQualityRepair,
  qualityContent,
  qualityRole,
  resolveGeometry,
  tableGrid,
  tableIds,
  tableSchema,
  themedStyle,
  themedTableOptions,
  themeOptions,
  type Anchor,
  type Chart,
  type Connector,
  type Deck,
  type Dependency,
  type Element,
  type ElementInput,
  type Geometry,
  type GroupInput,
  type LayoutName,
  type Operation,
  type PlaceholderRole,
  type QualityIssue,
  type QualityProfile,
  type Slide,
  type SlideLayout,
  type TextParagraph,
  type Theme,
} from './index.ts';
import {
  buildVectorScene,
  vectorCalloutSpecSchema,
  vectorConnectionSpecSchema,
  vectorSceneItemSchema,
  vectorSceneSpecSchema,
} from './vector.ts';
import {
  buildEditorialSlide,
  editorialBarItemSchema,
  editorialCompositionCatalog,
  editorialCompositions,
  editorialCompositionSchema,
  heroSpotlightSchema,
  type EditorialComposition,
} from './editorial.ts';
export {
  buildEditorialSlide,
  editorialBarItemSchema,
  editorialCompositionCatalog,
  editorialCompositions,
  editorialCompositionSchema,
  heroSpotlightSchema,
  type EditorialBarItem,
  type EditorialComposition,
  type HeroSpotlightSpec,
} from './editorial.ts';

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const compositionDomains = [
  'business',
  'academic',
  'launch',
  'tech',
  'data',
  'education',
  'pitch',
  'urban',
] as const;
export const compositionDomainSchema = z.enum(compositionDomains);
export type CompositionDomain = z.infer<typeof compositionDomainSchema>;

export const pageLayoutSchema = z.enum([
  'cover',
  'agenda',
  'section',
  'content',
  'columns',
  'comparison',
  'metrics',
  'process',
  'timeline',
  'picture',
  'data',
  'closing',
]);
export type PageLayout = z.infer<typeof pageLayoutSchema>;

const sharedFonts = { heading: 'Noto Sans CJK SC', body: 'Noto Sans CJK SC' } as const;

export type DomainSpec = {
  domain: CompositionDomain;
  label: string;
  qualityProfile: QualityProfile;
  theme: Theme;
  margins: { x: number; top: number; bottom: number; gap: number };
  typography: { coverTitlePt: number; titlePt: number; subtitlePt: number; bodyPt: number; sourcePt: number };
  sequence: { layout: PageLayout; role: string; hint: string }[];
};

export const domainProfiles: Record<CompositionDomain, DomainSpec> = {
  business: {
    domain: 'business',
    label: '商业汇报',
    qualityProfile: 'business',
    theme: {
      name: '清透蓝·商业',
      colors: { background: '#FFFFFF', heading: '#17213B', text: '#3E4C63', accent: '#3B63E6', softAccent: '#EDF2FF' },
      fonts: { ...sharedFonts },
    },
    margins: { x: 88, top: 56, bottom: 54, gap: 28 },
    typography: { coverTitlePt: 44, titlePt: 34, subtitlePt: 22, bodyPt: 20, sourcePt: 13 },
    sequence: [
      { layout: 'cover', role: '封面', hint: '点明汇报主题、时间周期与核心结论' },
      { layout: 'agenda', role: '执行摘要与目录', hint: '列出 3-5 个核心章节与主线结论' },
      { layout: 'metrics', role: '关键经营指标', hint: '展示 3-4 项核心 KPI 数值、口径与同比变化' },
      { layout: 'data', role: '核心趋势分析', hint: '使用原生柱状/折线/组合图展示趋势并标注数据来源' },
      { layout: 'comparison', role: '方案或阶段对比', hint: '左右并列对比现状与目标、优劣势或投入产出' },
      { layout: 'process', role: '推进路径与协同', hint: '使用原生箭头连接关键执行阶段与责任分工' },
      { layout: 'data', role: '分项明细核对', hint: '使用原生表格列出分项与合计，确保小计合计一致' },
      { layout: 'closing', role: '总结与决策建议', hint: '收束行动项、时间节点与需要确认的决策' },
    ],
  },
  academic: {
    domain: 'academic',
    label: '学术答辩',
    qualityProfile: 'academic',
    theme: {
      name: '典雅灰蓝·学术',
      colors: { background: '#FCFDFE', heading: '#162436', text: '#3D4D61', accent: '#2B5B84', softAccent: '#EAF0F6' },
      fonts: { ...sharedFonts },
    },
    margins: { x: 88, top: 56, bottom: 54, gap: 24 },
    typography: { coverTitlePt: 44, titlePt: 34, subtitlePt: 21, bodyPt: 19, sourcePt: 13 },
    sequence: [
      { layout: 'cover', role: '论文/课题封面', hint: '课题名称、作者、机构与研究范围' },
      { layout: 'content', role: '研究背景与问题定义', hint: '界定核心科学或工程问题、文献缺口与贡献点' },
      { layout: 'process', role: '方法框架与实验流程', hint: '以原生流程图箭头展示模型/实验步骤与输入输出' },
      { layout: 'data', role: '主实验结果图表', hint: '使用原生图表对比实验组与基线，附样本口径与来源' },
      { layout: 'data', role: '消融或分项统计表', hint: '使用原生表格展示多指标定量结果并核对合计/均值' },
      { layout: 'comparison', role: '方法对比与局限分析', hint: '对比不同条件下方法表现、适用边界与威胁有效性因素' },
      { layout: 'timeline', role: '后续研究计划', hint: '分阶段推进节点与预期成果' },
      { layout: 'closing', role: '结论与致谢', hint: '概括主要发现、学术价值与参考文献说明' },
    ],
  },
  launch: {
    domain: 'launch',
    label: '产品发布',
    qualityProfile: 'business',
    theme: {
      name: '深邃夜蓝·发布',
      colors: { background: '#141E33', heading: '#F8FAFF', text: '#CBD6EC', accent: '#6E9BFF', softAccent: '#233252' },
      fonts: { ...sharedFonts },
    },
    margins: { x: 88, top: 56, bottom: 54, gap: 28 },
    typography: { coverTitlePt: 44, titlePt: 34, subtitlePt: 22, bodyPt: 20, sourcePt: 13 },
    sequence: [
      { layout: 'cover', role: '发布主视觉封面', hint: '产品名称、版本号与一句话核心价值主张' },
      { layout: 'metrics', role: '代际突破指标', hint: '用 3-4 项关键体验或性能跃升指标建立印象' },
      { layout: 'picture', role: '核心场景展示', hint: '图文结合展示核心特性；仅使用真实图片资产 ID 或待填图框' },
      { layout: 'comparison', role: '新旧体验对比', hint: '对比旧版痛点与新版能力升级' },
      { layout: 'process', role: '核心工作原理', hint: '用原生箭头拆解从输入到交付的关键链路' },
      { layout: 'data', role: '实测基准表现', hint: '用原生图表呈现基准评测结果并注明测试环境来源' },
      { layout: 'timeline', role: '上市与生态路线图', hint: '发布批次、开放范围与后续里程碑' },
      { layout: 'closing', role: '立即体验与行动号召', hint: '获取方式、迁移指引与问答' },
    ],
  },
  tech: {
    domain: 'tech',
    label: '技术方案',
    qualityProfile: 'general',
    theme: {
      name: '极客青蓝·技术',
      colors: { background: '#F7FAFC', heading: '#0F2338', text: '#394E63', accent: '#0E7490', softAccent: '#E2F2F7' },
      fonts: { ...sharedFonts },
    },
    margins: { x: 88, top: 56, bottom: 54, gap: 26 },
    typography: { coverTitlePt: 44, titlePt: 34, subtitlePt: 21, bodyPt: 19, sourcePt: 13 },
    sequence: [
      { layout: 'cover', role: '技术架构封面', hint: '系统名称、设计目标与适用边界' },
      { layout: 'content', role: '设计约束与非功能目标', hint: '吞吐、延迟、一致性、安全与可观测性约束' },
      { layout: 'process', role: '分层架构与调用链路', hint: '原生节点与箭头表达数据流、控制流与边界' },
      { layout: 'comparison', role: '架构选型权衡', hint: '对比候选技术方案的复杂度、成本与演进性' },
      { layout: 'data', role: '接口规格与容量清单', hint: '使用原生表格整理模块职责、配额或资源汇总' },
      { layout: 'data', role: '压测与延迟分布', hint: '使用原生图表展示各负载下吞吐/延迟表现及压测来源' },
      { layout: 'timeline', role: '灰度迁移与回滚计划', hint: '分阶段上线里程碑、监控护栏与回滚预案' },
      { layout: 'closing', role: '评审结论与待办', hint: '风险清单、依赖团队与下一步行动' },
    ],
  },
  data: {
    domain: 'data',
    label: '数据分析',
    qualityProfile: 'business',
    theme: {
      name: '洞察靛蓝·数据',
      colors: { background: '#FFFFFF', heading: '#182235', text: '#404E65', accent: '#4355D6', softAccent: '#EEF0FF' },
      fonts: { ...sharedFonts },
    },
    margins: { x: 88, top: 56, bottom: 54, gap: 26 },
    typography: { coverTitlePt: 44, titlePt: 34, subtitlePt: 21, bodyPt: 19, sourcePt: 13 },
    sequence: [
      { layout: 'cover', role: '数据专题封面', hint: '分析主题、统计周期与样本口径概述' },
      { layout: 'metrics', role: '核心指标总览', hint: '展示总量、结构占比与变化幅度' },
      { layout: 'data', role: '时序趋势拆解', hint: '使用原生折线图或柱线组合图展示长期走势' },
      { layout: 'data', role: '结构分布对比', hint: '使用原生柱状/条形/饼图展示分部构成' },
      { layout: 'data', role: '分项核算明细表', hint: '使用原生表格提供分项、小计与合计，严格核对加总关系' },
      { layout: 'comparison', role: '异动归因对比', hint: '对比高增长与低增长分群的关键驱动因素' },
      { layout: 'content', role: '策略建议与口径说明', hint: '基于证据提炼可执行举措与统计局限' },
      { layout: 'closing', role: '核心结论回顾', hint: '提炼三条关键洞察与后续跟踪指标' },
    ],
  },
  education: {
    domain: 'education',
    label: '教学培训',
    qualityProfile: 'general',
    theme: {
      name: '温润暖纸·教学',
      colors: { background: '#FBF7EF', heading: '#332B22', text: '#574D41', accent: '#9E5A21', softAccent: '#F3E7D6' },
      fonts: { ...sharedFonts },
    },
    margins: { x: 88, top: 56, bottom: 54, gap: 26 },
    typography: { coverTitlePt: 44, titlePt: 34, subtitlePt: 22, bodyPt: 20, sourcePt: 13 },
    sequence: [
      { layout: 'cover', role: '课程封面', hint: '课程主题、适用学段/对象与学习时长' },
      { layout: 'agenda', role: '学习目标与目录', hint: '明确本讲掌握的核心能力与模块划分' },
      { layout: 'content', role: '核心概念精讲', hint: '定义清晰、例证具体，配合讲师备注说明讲解节奏' },
      { layout: 'process', role: '解题或实操步骤', hint: '用原生箭头串联标准化步骤与关键检查点' },
      { layout: 'comparison', role: '易错点正误辨析', hint: '并列对比常见误区与规范做法' },
      { layout: 'data', role: '知识点对照表', hint: '用原生表格归纳定义、适用条件与典型案例' },
      { layout: 'closing', role: '课堂小结与练习', hint: '回顾重点并布置课后思考或实践任务' },
    ],
  },
  pitch: {
    domain: 'pitch',
    label: '创投路演',
    qualityProfile: 'business',
    theme: {
      name: '创投曜蓝·路演',
      colors: { background: '#F8FAFF', heading: '#111C33', text: '#3B4963', accent: '#2554D9', softAccent: '#E6EEFF' },
      fonts: { ...sharedFonts },
    },
    margins: { x: 88, top: 56, bottom: 54, gap: 28 },
    typography: { coverTitlePt: 44, titlePt: 34, subtitlePt: 22, bodyPt: 20, sourcePt: 13 },
    sequence: [
      { layout: 'cover', role: '项目路演封面', hint: '项目名称、定位主张与轮次概述' },
      { layout: 'content', role: '行业痛点与市场契机', hint: '聚焦真实客户痛点与结构性变化契机' },
      { layout: 'picture', role: '产品与解决方案', hint: '清晰展示核心产品形态与价值闭环' },
      { layout: 'metrics', role: '验证进展与北极星指标', hint: '真实营收、留存、复购或交付效率指标' },
      { layout: 'data', role: '市场规模与增长预测', hint: '原生图表展示业务增长或市场测算并注明第三方来源' },
      { layout: 'comparison', role: '竞争格局与差异化壁垒', hint: '多维对比传统方案、竞品与本项目核心优势' },
      { layout: 'data', role: '商业模式与资金用途表', hint: '原生表格列明收入结构或资金分配，核对分项与合计一致' },
      { layout: 'timeline', role: '里程碑与融资规划', hint: '未来 12-24 个月研发、商业化节点与目标' },
      { layout: 'closing', role: '团队优势与联系交流', hint: '核心团队背景摘要与合作沟通方式' },
    ],
  },
  urban: {
    domain: 'urban',
    label: '城市规划',
    qualityProfile: 'general',
    theme: {
      name: '生态翠绿·城市',
      colors: { background: '#F3F8F5', heading: '#1A3A2C', text: '#3B594B', accent: '#2F7D5C', softAccent: '#DCECE3' },
      fonts: { ...sharedFonts },
    },
    margins: { x: 88, top: 56, bottom: 54, gap: 26 },
    typography: { coverTitlePt: 44, titlePt: 34, subtitlePt: 21, bodyPt: 19, sourcePt: 13 },
    sequence: [
      { layout: 'cover', role: '规划专题封面', hint: '规划片区/专项名称、编制阶段与研究范围' },
      { layout: 'metrics', role: '总体发展控制指标', hint: '人口、用地、绿地率、公共服务覆盖等核心指标' },
      { layout: 'comparison', role: '现状问题与规划愿景对比', hint: '对比现状短板与更新后的空间功能布局' },
      { layout: 'process', role: '多部门治理协同机制', hint: '使用原生箭头表达规划—建设—运营闭环联动' },
      { layout: 'data', role: '用地或设施结构图表', hint: '使用原生图表呈现结构占比与历年变化并标注统计来源' },
      { layout: 'data', role: '分片区建设指标平衡表', hint: '使用原生表格列示各片区分项、小计与总计指标' },
      { layout: 'timeline', role: '近期与远期建设时序', hint: '明确首期示范、中期完善与远期深化节点' },
      { layout: 'closing', role: '保障措施与总结', hint: '政策、资金、公众参与及实施保障建议' },
    ],
  },
};

export const compactChartSeriesInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  values: z.array(z.number().finite().min(-1e12).max(1e12)).min(1).max(50),
  plotKind: z.enum(['bar', 'line']).optional(),
  markers: z.boolean().optional(),
  color: hexColorSchema.optional(),
});

export const compactChartSpecSchema = z.object({
  kind: z.enum(['bar', 'horizontalBar', 'line', 'pie', 'combo']).default('bar'),
  title: z.string().trim().min(1).max(150).optional(),
  categories: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
  series: z.array(compactChartSeriesInputSchema).min(1).max(8),
  valueTitle: z.string().trim().max(150).optional(),
  categoryTitle: z.string().trim().max(150).optional(),
  valueFormat: z.string().trim().max(100).optional(),
  labels: z.boolean().optional(),
  legend: z.boolean().optional(),
});
export type CompactChartSpec = z.input<typeof compactChartSpecSchema>;

export const compactTableSpecSchema = z.object({
  headers: z.array(z.string().max(500)).min(1).max(20).optional(),
  rows: z.array(z.array(z.string().max(2000)).min(1).max(20)).min(1).max(49),
  bandedRows: z.boolean().optional(),
  columnWidths: z.array(z.number().finite().positive()).min(1).max(20).optional(),
});
export type CompactTableSpec = z.input<typeof compactTableSpecSchema>;

export const compactDiagramNodeSchema = z.object({
  key: idSchema.optional(),
  label: z.string().trim().min(1).max(120),
  detail: z.string().trim().max(240).optional(),
  shape: z.enum(['roundRect', 'rect', 'ellipse']).optional(),
});

export const compactDiagramEdgeSchema = z.object({
  from: z.union([z.number().int().min(0), idSchema]),
  to: z.union([z.number().int().min(0), idSchema]),
  startArrow: z.boolean().optional(),
  endArrow: z.boolean().default(true),
  arrowStyle: z.enum(['triangle', 'open']).optional(),
});

export const compactDiagramSpecSchema = z.object({
  kind: z.enum(['flow', 'timeline', 'hierarchy', 'matrix', 'hub']).default('flow'),
  direction: z.enum(['horizontal', 'vertical']).default('horizontal'),
  nodes: z.array(compactDiagramNodeSchema).min(2).max(12),
  edges: z.array(compactDiagramEdgeSchema).max(24).optional(),
});
export type CompactDiagramSpec = z.input<typeof compactDiagramSpecSchema>;

export const compactColumnSchema = z.object({
  title: z.string().trim().min(1).max(120),
  items: z.array(z.string().trim().min(1).max(400)).min(1).max(10),
});

export const compactMetricSchema = z.object({
  value: z.string().trim().min(1).max(60),
  label: z.string().trim().min(1).max(100),
  detail: z.string().trim().max(160).optional(),
});

export const compactStepSchema = z.object({
  title: z.string().trim().min(1).max(100),
  detail: z.string().trim().max(240).optional(),
});

export const compactPageLayoutOrCompositionSchema = z.union([
  pageLayoutSchema,
  editorialCompositionSchema,
]);

export const compactPageSchema = z.object({
  slideId: idSchema.optional(),
  name: z.string().trim().min(1).max(100).optional(),
  layout: compactPageLayoutOrCompositionSchema.optional(),
  composition: editorialCompositionSchema.optional(),
  focalSide: z.enum(['left', 'right']).optional(),
  title: z.string().trim().min(1).max(200),
  subtitle: z.string().trim().max(300).optional(),
  kicker: z.string().trim().max(80).optional(),
  body: z.array(z.string().trim().min(1).max(600)).max(20).optional(),
  bars: z.array(editorialBarItemSchema).min(2).max(8).optional(),
  columns: z.array(compactColumnSchema).min(2).max(3).optional(),
  metrics: z.array(compactMetricSchema).min(2).max(4).optional(),
  steps: z.array(compactStepSchema).min(2).max(6).optional(),
  diagram: compactDiagramSpecSchema.optional(),
  chart: compactChartSpecSchema.optional(),
  table: compactTableSpecSchema.optional(),
  svg: z.string().trim().min(1).max(128_000).optional(),
  illustration: vectorSceneSpecSchema.optional(),
  assetId: idSchema.optional(),
  imageFit: z.enum(['cover', 'contain']).optional(),
  spotlight: heroSpotlightSchema.optional(),
  caption: z.string().trim().max(240).optional(),
  source: z.string().trim().max(240).optional(),
  notes: notesSchema.optional(),
});
export type CompactPage = z.input<typeof compactPageSchema>;
type ParsedCompactPage = z.output<typeof compactPageSchema>;

export const presentationPlanInputSchema = z.object({
  topic: z.string().trim().min(1).max(1000),
  domain: compositionDomainSchema.default('business'),
  pageCount: z.number().int().min(1).max(30).default(8),
  visualStyle: z.enum(['classic', 'editorial']).optional(),
});
export type PresentationPlanInput = z.input<typeof presentationPlanInputSchema>;

export const slideCreateInputSchema = z.object({
  domain: compositionDomainSchema.optional(),
  visualStyle: z.enum(['classic', 'editorial']).optional(),
  deckTitle: z.string().trim().min(1).max(150).optional(),
  footerText: z.string().trim().max(120).optional(),
  showSlideNumber: z.boolean().optional(),
  insertIndex: z.number().int().min(0).max(100).optional(),
  pages: z.array(compactPageSchema).min(1).max(25),
});
export type SlideCreateInput = z.input<typeof slideCreateInputSchema>;

export const vectorCreateBaseSchema = z.object({
  slideId: idSchema,
  box: z.object({
    x: z.number().finite().min(0).max(1260),
    y: z.number().finite().min(0).max(700),
    width: z.number().finite().min(20).max(1280),
    height: z.number().finite().min(20).max(720),
  }).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  caption: z.string().trim().max(240).optional(),
  svg: z.string().trim().min(1).max(128_000).optional(),
  items: z.array(vectorSceneItemSchema).max(60).optional(),
  connections: z.array(vectorConnectionSpecSchema).max(40).optional(),
  callouts: z.array(vectorCalloutSpecSchema).max(20).optional(),
  groupName: z.string().trim().min(1).max(80).optional(),
  source: z.string().trim().max(240).optional(),
  notes: notesSchema.optional(),
});
export const vectorCreateInputSchema = vectorCreateBaseSchema.refine(
  v => Boolean(v.svg || v.items?.length || v.connections?.length || v.callouts?.length),
  '请至少提供 svg、items、connections 或 callouts 之一',
);
export type VectorCreateInput = z.input<typeof vectorCreateInputSchema>;

export const diagramCreateInputSchema = z.object({
  slideId: idSchema,
  title: z.string().trim().min(1).max(200).optional(),
  kind: z.enum(['flow', 'timeline', 'hierarchy', 'matrix', 'hub']).default('flow'),
  direction: z.enum(['horizontal', 'vertical']).default('horizontal'),
  nodes: z.array(compactDiagramNodeSchema).min(2).max(12),
  edges: z.array(compactDiagramEdgeSchema).max(24).optional(),
  source: z.string().trim().max(240).optional(),
  notes: notesSchema.optional(),
});
export type DiagramCreateInput = z.input<typeof diagramCreateInputSchema>;

export const chartCreateInputSchema = z.object({
  slideId: idSchema,
  slideTitle: z.string().trim().min(1).max(200).optional(),
  takeaways: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
  kind: z.enum(['bar', 'horizontalBar', 'line', 'pie', 'combo']).default('bar'),
  title: z.string().trim().min(1).max(150),
  categories: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
  series: z.array(compactChartSeriesInputSchema).min(1).max(8),
  valueTitle: z.string().trim().max(150).optional(),
  categoryTitle: z.string().trim().max(150).optional(),
  valueFormat: z.string().trim().max(100).optional(),
  labels: z.boolean().optional(),
  legend: z.boolean().optional(),
  source: z.string().trim().max(240).optional(),
  notes: notesSchema.optional(),
});
export type ChartCreateInput = z.input<typeof chartCreateInputSchema>;

export const tableCreateInputSchema = z.object({
  slideId: idSchema,
  slideTitle: z.string().trim().min(1).max(200).optional(),
  takeaways: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
  headers: z.array(z.string().max(500)).min(1).max(20).optional(),
  rows: z.array(z.array(z.string().max(2000)).min(1).max(20)).min(1).max(49),
  bandedRows: z.boolean().default(true),
  columnWidths: z.array(z.number().finite().positive()).min(1).max(20).optional(),
  source: z.string().trim().max(240).optional(),
  notes: notesSchema.optional(),
});
export type TableCreateInput = z.input<typeof tableCreateInputSchema>;

export const slideLayoutTargetSchema = z.enum([
  'blank',
  'title',
  'content',
  'columns',
  'agenda',
  'section',
  'picture',
  'closing',
  'data',
  'comparison',
  'metrics',
]);
export type SlideLayoutTarget = z.infer<typeof slideLayoutTargetSchema>;

export const slideLayoutInputSchema = z.object({
  slideId: idSchema,
  layout: slideLayoutTargetSchema,
  slots: z.object({
    title: idSchema.optional(),
    subtitle: idSchema.optional(),
    body: idSchema.optional(),
    body2: idSchema.optional(),
    picture: idSchema.optional(),
    data: idSchema.optional(),
  }).optional(),
});
export type SlideLayoutInput = z.infer<typeof slideLayoutInputSchema>;

export const slideRepairInputSchema = z.object({
  slideId: idSchema.optional(),
  profile: z.enum(['general', 'business', 'academic']).default('general'),
  issueIds: z.array(z.string().min(1).max(512)).max(50).optional(),
});
export type SlideRepairInput = z.input<typeof slideRepairInputSchema>;

export const presentationReviewInputSchema = z.object({
  expectedPages: z.number().int().min(1).max(100).optional(),
  requireSource: z.boolean().default(true),
  requireNotes: z.boolean().default(true),
  profile: z.enum(['general', 'business', 'academic']).default('general'),
});
export type PresentationReviewInput = z.input<typeof presentationReviewInputSchema>;

export type PlannedChunk = {
  ops: Operation[];
  readSet: Dependency[];
  label: string;
};

export type PlanOptions = {
  seed?: string;
  allowedSlideIds?: string[] | null;
  allowedObjectIds?: string[] | null;
};

export function isBlankSlide(slide: Pick<Slide, 'elements' | 'notes'>): boolean {
  return slide.elements.length === 0 && !slide.notes?.trim();
}

function hashToken(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i + 17), 0x85ebca6b) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

function collectUsedIds(deck: Deck): Set<string> {
  const used = new Set<string>([deck.id, ...Object.keys(deck.deletedIds)]);
  for (const slide of deck.slides) {
    used.add(slide.id);
    for (const group of slide.groups ?? []) used.add(group.id);
    for (const element of slide.elements) {
      used.add(element.id);
      if (element.table) for (const item of tableIds(element.table)) used.add(item.id);
      if (element.chart) for (const s of element.chart.series) used.add(s.id);
    }
  }
  return used;
}

export function createDeterministicIdFactory(deck: Deck, seed = 'cmp') {
  const used = collectUsedIds(deck);
  const cleanSeed = seed.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24) || 'cmp';
  let seq = 0;
  return (prefix = 'el'): string => {
    while (true) {
      seq++;
      const token = hashToken(`${seed}:${prefix}:${seq}`);
      const candidate = `${prefix}_${cleanSeed.slice(0, 10)}_${token}_${seq}`.slice(0, 96);
      if (!used.has(candidate)) {
        used.add(candidate);
        return candidate;
      }
    }
  };
}

export function buildPresentationPlan(
  value: PresentationPlanInput,
  context?: { deck?: Deck; allowedSlideIds?: string[] | null },
) {
  const input = presentationPlanInputSchema.parse(value);
  const spec = domainProfiles[input.domain];
  const baseSequence = spec.sequence;
  const templates: {
    page: number;
    layout: PageLayout;
    role: string;
    hint: string;
    needsSource: boolean;
    needsNotes: boolean;
    recommendedComposition?: EditorialComposition;
  }[] = [];
  if (input.pageCount === 1) {
    templates.push({ page: 1, layout: 'content', role: '单页核心摘要', hint: '包含明确结论标题、要点/数据与来源备注', needsSource: true, needsNotes: true });
  } else if (input.pageCount === 2) {
    templates.push(
      { page: 1, layout: 'cover', role: baseSequence[0].role, hint: baseSequence[0].hint, needsSource: false, needsNotes: true },
      { page: 2, layout: 'data', role: '核心数据与结论', hint: '展示关键指标、原生图表或表格，附明确来源与备注', needsSource: true, needsNotes: true },
    );
  } else {
    templates.push({ page: 1, layout: 'cover', role: baseSequence[0].role, hint: baseSequence[0].hint, needsSource: false, needsNotes: true });
    const middlePool = baseSequence.slice(1, -1);
    const middleCount = input.pageCount - 2;
    for (let i = 0; i < middleCount; i++) {
      const item = middlePool[i % middlePool.length];
      const cycle = Math.floor(i / middlePool.length);
      const layout: PageLayout = cycle > 0 && item.layout === 'agenda' ? 'section' : item.layout;
      const role = cycle > 0 && item.layout === 'agenda' ? `章节过渡 ${cycle + 1}` : cycle > 0 ? `${item.role}（专题 ${cycle + 1}）` : item.role;
      const structural = layout === 'agenda' || layout === 'section';
      templates.push({
        page: i + 2,
        layout,
        role,
        hint: item.hint,
        needsSource: !structural,
        needsNotes: true,
      });
    }
    const last = baseSequence.at(-1)!;
    templates.push({ page: input.pageCount, layout: last.layout, role: last.role, hint: last.hint, needsSource: false, needsNotes: true });
  }

  const deck = context?.deck;
  const blankSlides = deck ? deck.slides.filter(isBlankSlide).map(s => s.id) : [];
  const pageLimited = Boolean(context?.allowedSlideIds?.length);
  const editorialSuggestionFor = (layout: PageLayout, idx: number): EditorialComposition | undefined => {
    if (layout === 'cover') return 'editorial-cover';
    if (layout === 'section') return 'editorial-section';
    if (layout === 'metrics') return 'thesis-bars';
    if (layout === 'picture') return 'hero-spotlight';
    if (layout === 'process' || layout === 'timeline') return idx % 2 === 0 ? 'curve-architecture' : 'asymmetric-figure';
    if (layout === 'data') return idx % 2 === 1 ? 'thesis-bars' : undefined;
    return undefined;
  };
  const enrichedTemplates = input.visualStyle === 'editorial'
    ? templates.map((t, idx) => {
        const recommendedComposition = editorialSuggestionFor(t.layout, idx);
        return recommendedComposition ? { ...t, recommendedComposition } : t;
      })
    : templates;

  return {
    topic: input.topic,
    domain: spec.domain,
    domainLabel: spec.label,
    qualityProfile: spec.qualityProfile,
    theme: spec.theme,
    typography: spec.typography,
    margins: spec.margins,
    editorialCompositions: editorialCompositionCatalog,
    scope: deck
      ? {
          pageLimited,
          authorizedSlideCount: deck.slides.length,
          reusableBlankSlideIds: blankSlides,
          reusesFirstBlankSlide: !pageLimited && deck.slides.length === 1 && blankSlides.length === 1,
        }
      : undefined,
    pageTemplates: enrichedTemplates,
    workflow: pageLimited
      ? 'draft_begin -> slide_create（可指定 editorial composition）或 vector_create/chart_create/table_create/diagram_create -> presentation_review -> draft_finish'
      : 'draft_begin -> slide_create（一次提交 pages 数组，可混搭 composition 留白构图，自动设置主题并复用首页空白页）-> presentation_review -> draft_finish',
  };
}

function normalizeSourceText(source: string): string {
  const trimmed = source.trim().replace(/[\r\n]+/g, ' ');
  if (!trimmed) return '';
  return /^(?:数据来源|资料来源|来源|出处|参考|source)\s*[：:]/i.test(trimmed) ? trimmed : `来源：${trimmed}`;
}

function fitParagraphElement(
  base: {
    id: string;
    name: string;
    geometry: Geometry;
    paragraphs: TextParagraph[];
    theme: Theme;
    role: 'heading' | 'text';
    fontSizePt: number;
    minFontSizePt?: number;
    bold?: boolean;
    align?: 'left' | 'center' | 'right';
    valign?: 'top' | 'middle' | 'bottom';
    lineHeight?: number;
    maxBottom?: number;
  },
): ElementInput {
  const minPt = base.minFontSizePt ?? 18;
  const align = base.align ?? 'left';
  const text = base.paragraphs.map(p => p.runs.map(r => r.text).join('')).join('\n');
  let chosenPt = base.fontSizePt;
  let chosenParagraphs = structuredClone(base.paragraphs);
  let chosenGeometry = { ...base.geometry };

  const buildProbe = (pt: number, paragraphs: TextParagraph[], geometry: Geometry): ElementInput => {
    const el = makeElement({
      id: base.id,
      type: 'text',
      name: base.name,
      text,
      paragraphs,
      geometry,
      style: {
        ...defaultStyle,
        fill: base.theme.colors.background,
        stroke: base.theme.colors.background,
        strokeWidth: 0,
        color: base.role === 'heading' ? base.theme.colors.heading : base.theme.colors.text,
        fontFamily: base.role === 'heading' ? base.theme.fonts.heading : base.theme.fonts.body,
        fontSizePt: pt,
        bold: Boolean(base.bold),
        lineHeight: base.lineHeight ?? 1.32,
        align,
        valign: base.valign ?? 'top',
        opacity: 1,
        theme: {
          color: base.role,
          fontFamily: base.role === 'heading' ? 'heading' : 'body',
        },
      },
    });
    el.style = themedStyle(el, base.theme);
    return el;
  };

  for (let pt = base.fontSizePt; pt >= minPt; pt--) {
    const scale = pt / base.fontSizePt;
    const scaled = base.paragraphs.map(p => ({
      ...structuredClone(p),
      ...(p.spaceAfterPt !== undefined ? { spaceAfterPt: Math.max(4, Math.round(p.spaceAfterPt * scale)) } : {}),
      runs: p.runs.map(r => ({
        ...structuredClone(r),
        ...(r.style?.fontSizePt !== undefined
          ? { style: { ...r.style, fontSizePt: Math.max(minPt, Math.round(r.style.fontSizePt * scale)) } }
          : {}),
      })),
    }));
    const probe = buildProbe(pt, scaled, chosenGeometry);
    const measured = layoutText(probe, measureFontText);
    chosenPt = pt;
    chosenParagraphs = scaled;
    if (!measured.overflow) return probe;
    if (base.maxBottom && base.maxBottom > chosenGeometry.y + chosenGeometry.height) {
      const allowedHeight = base.maxBottom - chosenGeometry.y;
      if (Math.ceil(measured.height) + 4 <= allowedHeight) {
        chosenGeometry = { ...chosenGeometry, height: Math.ceil(measured.height) + 4 };
        const grown = buildProbe(pt, scaled, chosenGeometry);
        if (!layoutText(grown, measureFontText).overflow) return grown;
      }
    }
  }

  if (base.maxBottom && base.maxBottom > chosenGeometry.y + chosenGeometry.height) {
    chosenGeometry = { ...chosenGeometry, height: base.maxBottom - chosenGeometry.y };
  }
  const tight = chosenParagraphs.map(p => ({
    ...p,
    lineHeight: Math.max(1.12, (p.lineHeight ?? base.lineHeight ?? 1.25) - 0.12),
    ...(p.spaceAfterPt ? { spaceAfterPt: Math.max(2, Math.floor(p.spaceAfterPt * 0.6)) } : {}),
  }));
  const candidate = buildProbe(chosenPt, tight, chosenGeometry);
  const check = layoutText(candidate, measureFontText);
  if (check.overflow && chosenGeometry.y + Math.ceil(check.height) + 2 <= 716 && !base.maxBottom) {
    return buildProbe(chosenPt, tight, { ...chosenGeometry, height: Math.ceil(check.height) + 4 });
  }
  return candidate;
}

function makeCardBackground(
  id: string,
  name: string,
  geometry: Geometry,
  theme: Theme,
  emphasized = false,
): ElementInput {
  const rect = makeElement({
    id,
    type: 'rect',
    name,
    text: '',
    geometry,
    style: {
      ...defaultStyle,
      fill: theme.colors.softAccent,
      stroke: theme.colors.accent,
      strokeWidth: emphasized ? 2 : 1,
      color: theme.colors.heading,
      fontFamily: theme.fonts.body,
      fontSizePt: 18,
      bold: false,
      align: 'left',
      opacity: 1,
      theme: { fill: 'softAccent', stroke: 'accent' },
    },
  });
  rect.style = themedStyle(rect, theme);
  return rect;
}

function makeAccentBar(id: string, geometry: Geometry, theme: Theme, name = '装饰色条'): ElementInput {
  const bar = makeElement({
    id,
    type: 'rect',
    name,
    text: '',
    geometry,
    style: {
      ...defaultStyle,
      fill: theme.colors.accent,
      stroke: theme.colors.accent,
      strokeWidth: 0,
      color: theme.colors.heading,
      fontFamily: theme.fonts.heading,
      fontSizePt: 18,
      bold: false,
      align: 'left',
      opacity: 1,
      theme: { fill: 'accent', stroke: 'accent' },
    },
  });
  bar.style = themedStyle(bar, theme);
  return bar;
}

function bulletParagraphs(items: string[], numbered = false, spaceAfterPt = 10): TextParagraph[] {
  return items.map(item => {
    const match = /^([^：:]{1,20}[：:])\s*(.+)$/.exec(item);
    return {
      list: numbered ? ('number' as const) : ('bullet' as const),
      spaceAfterPt,
      lineHeight: 1.32,
      runs: match
        ? [{ text: match[1], style: { bold: true } }, { text: match[2] }]
        : [{ text: item }],
    };
  });
}

export function buildChartElement(
  spec: CompactChartSpec,
  geometry: Geometry,
  theme: Theme,
  freshId: (prefix?: string) => string,
  fallbackTitle: string,
): ElementInput {
  const parsed = compactChartSpecSchema.parse(spec);
  if (parsed.series.some(s => s.values.length !== parsed.categories.length)) {
    throw new DocumentError(422, 'CHART_SERIES_MISMATCH', '每个图表系列的数值数量必须与分类数量一致');
  }
  if (parsed.kind === 'pie') {
    if (parsed.series.length !== 1 || parsed.series[0].values.some(v => v < 0) || !parsed.series[0].values.some(v => v > 0)) {
      throw new DocumentError(422, 'INVALID_PIE_CHART', '饼图仅支持单个非负系列，且至少包含一个正数');
    }
  }
  let seriesInput = parsed.series.map((s, index) => ({
    id: freshId('sr'),
    name: s.name,
    values: [...s.values],
    ...(s.color ? { color: s.color } : {}),
    ...(parsed.kind === 'combo'
      ? { plotKind: s.plotKind ?? (index === 0 ? ('bar' as const) : ('line' as const)), markers: s.markers ?? (s.plotKind ?? (index === 0 ? 'bar' : 'line')) === 'line' }
      : s.plotKind
        ? { plotKind: s.plotKind }
        : {}),
    ...(s.markers !== undefined && parsed.kind !== 'combo' ? { markers: s.markers } : {}),
  }));
  if (parsed.kind === 'combo' && seriesInput.length < 2) {
    throw new DocumentError(422, 'INVALID_COMBO_CHART', '柱线组合图至少需要两个系列（柱状与折线各至少一个）');
  }
  const rawTitle = parsed.title?.trim() || '';
  const maxTitleChars = Math.max(12, Math.floor(geometry.width / 15));
  const meaningfulTitle = !rawTitle || /^(数据概览|图表标题|chart title)$/i.test(rawTitle)
    ? `${fallbackTitle} · ${parsed.series.map(s => s.name).join('与')}`.slice(0, maxTitleChars)
    : rawTitle;
  const legendCapacity = Math.max(1, Math.floor((geometry.width - 32) / 160)) * Math.max(1, Math.floor((geometry.height * 0.3) / 26));
  const legendItems = parsed.kind === 'pie' ? parsed.categories.length : seriesInput.length;
  const showLegend = parsed.legend ?? (legendItems <= legendCapacity && (parsed.kind === 'pie' || seriesInput.length > 1));
  const allNonNegative = seriesInput.every(s => s.values.every(v => v >= 0));
  const chart: Chart = chartSchema.parse({
    categories: parsed.categories,
    series: seriesInput,
    options: {
      ...structuredClone(defaultChartOptions),
      kind: parsed.kind,
      title: meaningfulTitle,
      legend: showLegend,
      labels: parsed.labels ?? (parsed.categories.length * seriesInput.length <= 16),
      grid: parsed.kind !== 'pie',
      colors: chartThemeColors(theme),
      themeColors: !seriesInput.some(s => Boolean(s.color)),
      categoryFontSizePt: 12,
      valueFontSizePt: 12,
      dataLabelFontSizePt: 12,
      ...(['bar', 'horizontalBar'].includes(parsed.kind) && allNonNegative ? { valueMin: 0 } : {}),
      ...(parsed.valueTitle ? { valueTitle: parsed.valueTitle } : {}),
      ...(parsed.categoryTitle ? { categoryTitle: parsed.categoryTitle } : {}),
      ...(parsed.valueFormat ? { valueFormat: parsed.valueFormat } : {}),
    },
  });
  const el = makeElement({
    id: freshId('ch'),
    type: 'chart',
    name: chartKindLabels[parsed.kind],
    text: '',
    geometry,
    chart,
    style: {
      ...defaultStyle,
      fill: theme.colors.background,
      stroke: theme.colors.background,
      strokeWidth: 0,
      color: theme.colors.heading,
      fontFamily: theme.fonts.body,
      fontSizePt: 12,
      bold: false,
      align: 'left',
      opacity: 1,
      theme: { fill: 'background', color: 'heading', fontFamily: 'body' },
    },
  });
  el.style = themedStyle(el, theme);
  return el;
}

export function buildTableElement(
  spec: CompactTableSpec,
  geometry: Geometry,
  theme: Theme,
  freshId: (prefix?: string) => string,
): ElementInput {
  const parsed = compactTableSpecSchema.parse(spec);
  const allRows = parsed.headers ? [parsed.headers, ...parsed.rows] : [...parsed.rows];
  const columnCount = Math.max(...allRows.map(r => r.length));
  if (columnCount < 1 || columnCount > 20) {
    throw new DocumentError(422, 'TABLE_DIMENSIONS', '表格列数需在 1～20 之间');
  }
  if (allRows.length < 1 || allRows.length > 50) {
    throw new DocumentError(422, 'TABLE_DIMENSIONS', '表格总行数需在 1～50 之间');
  }
  if (parsed.columnWidths && parsed.columnWidths.length !== columnCount) {
    throw new DocumentError(422, 'TABLE_DIMENSIONS', 'columnWidths 数量必须与表格列数一致');
  }
  const normalizedRows = allRows.map(r => Array.from({ length: columnCount }, (_, c) => String(r[c] ?? '').trim()));
  const weights = parsed.columnWidths ?? Array.from({ length: columnCount }, (_, col) => {
    const longest = Math.max(3, ...normalizedRows.map(r => Math.min(28, [...r[col]].length + 2)));
    return Math.max(1, longest);
  });
  const weightSum = weights.reduce((s, w) => s + w, 0);
  const minColPx = Math.min(56, geometry.width / columnCount);
  const rawWidths = weights.map(w => Math.max(minColPx, (w / weightSum) * geometry.width));
  const rawSum = rawWidths.reduce((s, w) => s + w, 0);
  const colWidths = rawWidths.map(w => (w / rawSum) * geometry.width);

  const fontSizePt = allRows.length > 10 || columnCount > 6 ? 15 : allRows.length > 7 || columnCount > 5 ? 16 : 18;
  const padding = allRows.length > 9 ? 5 : 6;
  const rowHeight = Math.max(28, Math.min(56, geometry.height / allRows.length));
  const options = themedTableOptions(
    {
      ...structuredClone(defaultTableOptions),
      headerRows: parsed.headers || allRows.length > 1 ? 1 : 0,
      bandedRows: parsed.bandedRows ?? true,
      padding,
    },
    theme.colors,
  );
  const table = tableSchema.parse({
    columns: colWidths.map(width => ({ id: freshId('tc'), width })),
    rows: normalizedRows.map((cells, rIdx) => {
      const isSummaryRow = rIdx > 0 && /^(合计|总计|小计|汇总|总额|总量|total|subtotal|sum)\b/i.test(cells[0]);
      return {
        id: freshId('tr'),
        height: rowHeight,
        cells: cells.map((cellText, cIdx) => {
          const numeric = cIdx > 0 && rIdx >= options.headerRows && /^[+-]?[$¥€]?\s*\d[\d,]*(?:\.\d+)?\s*(?:%|万|亿|元|倍)?$/.test(cellText);
          const cellStyle = isSummaryRow || numeric
            ? {
                ...(isSummaryRow ? { bold: true } : {}),
                ...(numeric ? { align: 'right' as const } : {}),
              }
            : undefined;
          return {
            id: freshId('cl'),
            text: cellText,
            ...(cellStyle ? { style: cellStyle } : {}),
          };
        }),
      };
    }),
    options,
  });

  const baseHeight = Math.max(48, Math.min(geometry.height, allRows.length * 46));
  const el = makeElement({
    id: freshId('tb'),
    type: 'table',
    name: '数据表格',
    text: '',
    table,
    geometry: { ...geometry, height: baseHeight },
    style: {
      ...defaultStyle,
      fill: theme.colors.background,
      stroke: theme.colors.accent,
      strokeWidth: 0,
      color: theme.colors.heading,
      fontFamily: theme.fonts.body,
      fontSizePt,
      bold: false,
      valign: 'middle',
      align: 'left',
      opacity: 1,
      theme: { fill: 'background', color: 'heading', fontFamily: 'body' },
    },
  });
  el.style = themedStyle(el, theme);
  const actualHeight = tableGrid(el).rowHeights.reduce((sum, h) => sum + h, 0);
  if (actualHeight > geometry.height && el.style.fontSizePt > 13) {
    el.style = { ...el.style, fontSizePt: Math.max(13, el.style.fontSizePt - 2) };
  }
  return el;
}

function chooseAnchors(from: Geometry, to: Geometry): { startAnchor: Anchor; endAnchor: Anchor } {
  const fromCx = from.x + from.width / 2;
  const fromCy = from.y + from.height / 2;
  const toCx = to.x + to.width / 2;
  const toCy = to.y + to.height / 2;
  const dx = toCx - fromCx;
  const dy = toCy - fromCy;
  if (Math.abs(dx) >= Math.abs(dy) * 0.9) {
    return dx >= 0 ? { startAnchor: 'right', endAnchor: 'left' } : { startAnchor: 'left', endAnchor: 'right' };
  }
  return dy >= 0 ? { startAnchor: 'bottom', endAnchor: 'top' } : { startAnchor: 'top', endAnchor: 'bottom' };
}

function fitShapeNode(
  id: string,
  shape: 'roundRect' | 'rect' | 'ellipse',
  name: string,
  label: string,
  detail: string | undefined,
  geometry: Geometry,
  theme: Theme,
  accentFilled = false,
): ElementInput {
  const headingColor = accentFilled ? theme.colors.background : theme.colors.heading;
  const bodyColor = accentFilled ? theme.colors.background : theme.colors.text;
  const baseParagraphs: TextParagraph[] = detail
    ? [
        { align: 'center', spaceAfterPt: 4, lineHeight: 1.22, runs: [{ text: label, style: { bold: true, fontSizePt: 20, color: headingColor } }] },
        { align: 'center', lineHeight: 1.25, runs: [{ text: detail, style: { fontSizePt: 18, color: bodyColor } }] },
      ]
    : [{ align: 'center', lineHeight: 1.25, runs: [{ text: label, style: { bold: true, fontSizePt: 20, color: headingColor } }] }];
  const text = baseParagraphs.map(p => p.runs.map(r => r.text).join('')).join('\n');

  for (const pt of [18, 17, 16, 15, 14]) {
    const scale = pt / 18;
    const paragraphs = baseParagraphs.map(p => ({
      ...p,
      runs: p.runs.map(r => ({
        ...r,
        style: r.style
          ? { ...r.style, fontSizePt: Math.max(13, Math.round((r.style.fontSizePt ?? 18) * scale)) }
          : undefined,
      })),
    }));
    const node = makeElement({
      id,
      type: shape,
      name,
      text,
      paragraphs,
      geometry,
      style: {
        ...defaultStyle,
        fill: accentFilled ? theme.colors.accent : theme.colors.softAccent,
        stroke: theme.colors.accent,
        strokeWidth: 2,
        color: headingColor,
        fontFamily: theme.fonts.body,
        fontSizePt: pt,
        bold: !detail,
        lineHeight: 1.25,
        align: 'center',
        valign: 'middle',
        opacity: 1,
        theme: accentFilled
          ? { fill: 'accent', stroke: 'accent', fontFamily: 'body' }
          : { fill: 'softAccent', stroke: 'accent', color: 'heading', fontFamily: 'body' },
      },
    });
    if (!accentFilled) node.style = themedStyle(node, theme);
    if (!layoutText(node, measureFontText).overflow || pt === 14) return node;
  }
  throw new DocumentError(422, 'DIAGRAM_FIT_FAILED', '流程图节点文本排版失败');
}

export function buildDiagramElements(
  spec: CompactDiagramSpec,
  box: { x: number; y: number; width: number; height: number },
  theme: Theme,
  freshId: (prefix?: string) => string,
): ElementInput[] {
  const parsed = compactDiagramSpecSchema.parse(spec);
  const count = parsed.nodes.length;
  const nodeGeometries: Geometry[] = [];

  if (parsed.kind === 'timeline') {
    const gap = count > 4 ? 22 : 28;
    const itemW = (box.width - gap * (count - 1)) / count;
    const badgeH = Math.min(84, Math.max(64, box.height * 0.24));
    for (let i = 0; i < count; i++) {
      nodeGeometries.push({
        x: box.x + i * (itemW + gap),
        y: box.y + 12,
        width: itemW,
        height: parsed.nodes.some(n => Boolean(n.detail)) ? badgeH : Math.min(180, box.height * 0.55),
        rotation: 0,
      });
    }
  } else if (parsed.kind === 'hierarchy') {
    const rootW = Math.min(380, box.width * 0.45);
    const topH = Math.min(116, box.height * 0.32);
    nodeGeometries.push({
      x: box.x + (box.width - rootW) / 2,
      y: box.y,
      width: rootW,
      height: topH,
      rotation: 0,
    });
    const children = count - 1;
    const cols = Math.min(children, 4);
    const rows = Math.ceil(children / cols);
    const gapX = 24;
    const gapY = 36;
    const childStartY = box.y + topH + 64;
    const availH = Math.max(90, box.height - topH - 64);
    const rowH = (availH - gapY * (rows - 1)) / rows;
    for (let idx = 0; idx < children; idx++) {
      const row = Math.floor(idx / cols);
      const inRow = Math.min(cols, children - row * cols);
      const col = idx % cols;
      const itemW = (box.width - gapX * (inRow - 1)) / inRow;
      nodeGeometries.push({
        x: box.x + col * (itemW + gapX),
        y: childStartY + row * (rowH + gapY),
        width: itemW,
        height: rowH,
        rotation: 0,
      });
    }
  } else if (parsed.kind === 'hub') {
    const hubW = Math.min(280, box.width * 0.28);
    const hubH = Math.min(130, box.height * 0.34);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    nodeGeometries.push({ x: cx - hubW / 2, y: cy - hubH / 2, width: hubW, height: hubH, rotation: 0 });
    const satellites = count - 1;
    const leftCount = Math.ceil(satellites / 2);
    const rightCount = satellites - leftCount;
    const sideW = Math.min(310, (box.width - hubW - 140) / 2);
    const placeSide = (sideTotal: number, sideX: number) => {
      const gapY = 22;
      const itemH = Math.min(120, (box.height - gapY * Math.max(0, sideTotal - 1)) / Math.max(1, sideTotal));
      const totalH = itemH * sideTotal + gapY * Math.max(0, sideTotal - 1);
      const startY = box.y + (box.height - totalH) / 2;
      for (let i = 0; i < sideTotal; i++) {
        nodeGeometries.push({ x: sideX, y: startY + i * (itemH + gapY), width: sideW, height: itemH, rotation: 0 });
      }
    };
    placeSide(leftCount, box.x);
    if (rightCount > 0) placeSide(rightCount, box.x + box.width - sideW);
  } else if (parsed.kind === 'matrix' || (parsed.kind === 'flow' && count > 4 && parsed.direction === 'horizontal')) {
    const cols = count <= 4 ? 2 : 3;
    const rows = Math.ceil(count / cols);
    const gapX = 44;
    const gapY = 44;
    const itemW = (box.width - gapX * (cols - 1)) / cols;
    const itemH = (box.height - gapY * (rows - 1)) / rows;
    for (let i = 0; i < count; i++) {
      const row = Math.floor(i / cols);
      const rawCol = i % cols;
      const col = parsed.kind === 'flow' && row % 2 === 1 ? cols - 1 - rawCol : rawCol;
      nodeGeometries.push({
        x: box.x + col * (itemW + gapX),
        y: box.y + row * (itemH + gapY),
        width: itemW,
        height: itemH,
        rotation: 0,
      });
    }
  } else if (parsed.direction === 'vertical') {
    const gapY = count > 4 ? 22 : 32;
    const itemH = (box.height - gapY * (count - 1)) / count;
    const itemW = Math.min(860, box.width);
    const startX = box.x + (box.width - itemW) / 2;
    for (let i = 0; i < count; i++) {
      nodeGeometries.push({
        x: startX,
        y: box.y + i * (itemH + gapY),
        width: itemW,
        height: itemH,
        rotation: 0,
      });
    }
  } else {
    const gapX = count >= 4 ? 36 : 48;
    const itemW = (box.width - gapX * (count - 1)) / count;
    const itemH = Math.min(240, Math.max(130, box.height * 0.62));
    const startY = box.y + (box.height - itemH) / 2;
    for (let i = 0; i < count; i++) {
      nodeGeometries.push({
        x: box.x + i * (itemW + gapX),
        y: startY,
        width: itemW,
        height: itemH,
        rotation: 0,
      });
    }
  }

  const shapeNodes: ElementInput[] = [];
  const detailElements: ElementInput[] = [];
  const keyToIndex = new Map<string, number>();

  parsed.nodes.forEach((node, index) => {
    if (node.key) {
      if (keyToIndex.has(node.key)) throw new DocumentError(422, 'DUPLICATE_NODE_KEY', `重复的节点标识: ${node.key}`);
      keyToIndex.set(node.key, index);
    }
    const id = freshId('nd');
    const shape = node.shape ?? 'roundRect';
    const isTimelineWithCard = parsed.kind === 'timeline' && parsed.nodes.some(n => Boolean(n.detail));
    const accentNode = (parsed.kind === 'hierarchy' || parsed.kind === 'hub') && index === 0;
    shapeNodes.push(
      fitShapeNode(
        id,
        shape,
        `节点 ${index + 1}`,
        node.label,
        isTimelineWithCard ? undefined : node.detail,
        nodeGeometries[index],
        theme,
        accentNode,
      ),
    );
    if (isTimelineWithCard) {
      const g = nodeGeometries[index];
      const cardY = g.y + g.height + 20;
      const cardH = Math.max(110, box.y + box.height - cardY);
      const cardGeo: Geometry = { x: g.x, y: cardY, width: g.width, height: cardH, rotation: 0 };
      detailElements.push(makeCardBackground(freshId('cd'), `里程碑卡片 ${index + 1}`, cardGeo, theme, index === count - 1));
      detailElements.push(
        fitParagraphElement({
          id: freshId('tx'),
          name: `里程碑说明 ${index + 1}`,
          geometry: { x: g.x + 16, y: cardY + 16, width: Math.max(40, g.width - 32), height: Math.max(40, cardH - 32), rotation: 0 },
          paragraphs: [{ lineHeight: 1.32, runs: [{ text: node.detail || node.label }] }],
          theme,
          role: 'text',
          fontSizePt: 18,
          minFontSizePt: 18,
          maxBottom: box.y + box.height - 6,
        }),
      );
    }
  });

  const resolveIndex = (ref: number | string): number => {
    if (typeof ref === 'number') {
      if (ref < 0 || ref >= count) throw new DocumentError(422, 'INVALID_DIAGRAM_EDGE', `节点序号超出范围: ${ref}`);
      return ref;
    }
    const byKey = keyToIndex.get(ref);
    if (byKey !== undefined) return byKey;
    if (/^\d+$/.test(ref)) {
      const parsedIdx = Number(ref);
      if (parsedIdx >= 0 && parsedIdx < count) return parsedIdx;
    }
    throw new DocumentError(422, 'INVALID_DIAGRAM_EDGE', `找不到流程图边引用的节点: ${ref}`);
  };

  const defaultEdges: NonNullable<typeof parsed.edges> =
    parsed.kind === 'hierarchy' || parsed.kind === 'hub'
      ? Array.from({ length: count - 1 }, (_, i) => ({ from: 0, to: i + 1, endArrow: true }))
      : parsed.kind === 'matrix'
        ? []
        : Array.from({ length: count - 1 }, (_, i) => ({ from: i, to: i + 1, endArrow: true }));

  const edges = parsed.edges ?? defaultEdges;
  const lineElements: ElementInput[] = [];
  for (const [edgeIdx, edge] of edges.entries()) {
    const fromIdx = resolveIndex(edge.from);
    const toIdx = resolveIndex(edge.to);
    if (fromIdx === toIdx) throw new DocumentError(422, 'INVALID_DIAGRAM_EDGE', '连接线起点与终点不能为同一节点');
    const { startAnchor, endAnchor } = chooseAnchors(nodeGeometries[fromIdx], nodeGeometries[toIdx]);
    const connector: Connector = {
      start: { objectId: shapeNodes[fromIdx].id, anchor: startAnchor },
      end: { objectId: shapeNodes[toIdx].id, anchor: endAnchor },
      ...(edge.startArrow !== undefined ? { startArrow: edge.startArrow } : {}),
      endArrow: edge.endArrow ?? true,
      endArrowStyle: edge.arrowStyle ?? 'triangle',
      ...(edge.startArrow ? { startArrowStyle: edge.arrowStyle ?? 'triangle' } : {}),
    };
    const line = makeElement({
      id: freshId('ln'),
      type: 'line',
      name: `连接箭头 ${edgeIdx + 1}`,
      text: '',
      connector,
      geometry: { x: 0, y: 0, width: 80, height: 4, rotation: 0 },
      style: {
        ...defaultStyle,
        fill: theme.colors.accent,
        stroke: theme.colors.accent,
        strokeWidth: 2.5,
        color: theme.colors.accent,
        fontFamily: theme.fonts.body,
        fontSizePt: 18,
        bold: false,
        align: 'left',
        opacity: 1,
        theme: { stroke: 'accent' },
      },
    });
    line.style = themedStyle(line, theme);
    lineElements.push(line);
  }

  // Shape nodes and detail cards MUST precede connector lines so every endpoint resolves immediately.
  return [...detailElements, ...shapeNodes, ...lineElements];
}

const editorialCompositionSet = new Set<string>(editorialCompositions);

function resolveEditorialComposition(
  page: ParsedCompactPage,
  isFirstSlideOfNewDeck: boolean,
  visualStyle?: 'classic' | 'editorial',
): EditorialComposition | null {
  if (page.composition) return page.composition;
  if (page.layout && editorialCompositionSet.has(page.layout)) {
    return page.layout as EditorialComposition;
  }
  if (!page.layout) {
    if (page.bars?.length) return 'thesis-bars';
    if (page.spotlight) return 'hero-spotlight';
    if (page.svg || page.illustration) return 'asymmetric-figure';
  }
  if (visualStyle === 'editorial' && !page.table && !page.columns?.length) {
    const inferred = inferPageLayout(page, isFirstSlideOfNewDeck);
    if (inferred === 'cover') return 'editorial-cover';
    if (inferred === 'section') return 'editorial-section';
    if (inferred === 'picture' && !page.diagram && !page.steps?.length && !page.metrics?.length) return 'hero-spotlight';
    if ((inferred === 'process' || inferred === 'timeline') && !page.chart && !page.metrics?.length) return 'curve-architecture';
    if (inferred === 'metrics' && !page.diagram && !page.steps?.length && page.metrics?.every(m => /\d/.test(m.value))) return 'thesis-bars';
    if (inferred === 'data' && page.chart && page.chart.kind === 'horizontalBar' && !page.diagram && !page.steps?.length) return 'thesis-bars';
  }
  return null;
}

function inferPageLayout(page: ParsedCompactPage, isFirstSlideOfNewDeck: boolean): PageLayout {
  if (page.layout && !editorialCompositionSet.has(page.layout)) return page.layout as PageLayout;
  if (page.chart || page.table) return 'data';
  if (page.assetId) return 'picture';
  if (page.metrics?.length) return 'metrics';
  if (page.diagram) return page.diagram.kind === 'timeline' ? 'timeline' : 'process';
  if (page.steps?.length) return 'process';
  if (page.columns?.length) return 'comparison';
  if (isFirstSlideOfNewDeck && page.subtitle && !page.body?.length) return 'cover';
  return 'content';
}

function parseMetricsFromBody(body: string[] | undefined, fallbackTitle: string) {
  if (!body?.length) {
    return [
      { value: '核心指标 1', label: fallbackTitle, detail: '关键业务进展' },
      { value: '核心指标 2', label: '覆盖范围', detail: '稳步持续拓展' },
    ];
  }
  return body.slice(0, 4).map((line, i) => {
    const parts = line.split(/\s*[|｜]\s*/);
    if (parts.length >= 2) return { value: parts[0], label: parts[1], detail: parts.slice(2).join(' · ') || undefined };
    const kv = /^([^：:]{1,24})[：:]\s*(.+)$/.exec(line);
    if (kv) {
      const numMatch = /^([+-]?[$¥]?\d[\d,.]*\s*(?:%|万|亿|倍|x|X|\+)?)\s*(.*)$/.exec(kv[2]);
      if (numMatch && numMatch[1].trim()) {
        return { value: numMatch[1].trim(), label: kv[1].trim(), detail: numMatch[2].trim() || undefined };
      }
      return { value: kv[2].slice(0, 24), label: kv[1].trim(), detail: kv[2].length > 24 ? kv[2] : undefined };
    }
    return { value: `0${i + 1}`, label: line.slice(0, 32), detail: line.length > 32 ? line.slice(32) : undefined };
  });
}

function parseColumnsFromBody(body: string[] | undefined) {
  const items = body?.length ? body : ['要点一', '要点二'];
  const mid = Math.ceil(items.length / 2);
  const left = items.slice(0, Math.max(1, mid));
  const right = items.slice(Math.max(1, mid));
  return [
    { title: '维度一', items: left },
    { title: '维度二', items: right.length ? right : left },
  ];
}

function parseStepsFromBody(body: string[] | undefined, fallbackTitle: string) {
  const items = body?.length ? body.slice(0, 6) : [`${fallbackTitle} · 阶段一`, `${fallbackTitle} · 阶段二`, `${fallbackTitle} · 阶段三`];
  return items.map((line, i) => {
    const kv = /^([^：:—-]{1,22})[：:—-]\s*(.+)$/.exec(line);
    if (kv) return { title: `${i + 1}. ${kv[1].trim()}`, detail: kv[2].trim() };
    return { title: `步骤 ${i + 1}`, detail: line };
  });
}

function detachElementTheme(element: ElementInput): ElementInput {
  const { theme: _theme, ...style } = element.style;
  const next: ElementInput = {
    ...element,
    style,
  };
  if (next.chart) {
    next.chart = {
      ...next.chart,
      options: {
        ...next.chart.options,
        themeColors: false,
      },
    };
  }
  if (next.table) {
    const tableOpts = { ...next.table.options } as Record<string, unknown>;
    if (typeof tableOpts.themeColors === 'boolean') tableOpts.themeColors = false;
    if (typeof tableOpts.followTheme === 'boolean') tableOpts.followTheme = false;
    next.table = {
      ...next.table,
      options: tableOpts as typeof next.table.options,
    };
  }
  return next;
}

export function buildCompactSlide(
  rawPage: CompactPage,
  options: {
    theme: Theme;
    freshId: (prefix?: string) => string;
    isFirstSlideOfNewDeck?: boolean;
    followTheme?: boolean;
    visualStyle?: 'classic' | 'editorial';
  },
): {
  name: string;
  notes?: string;
  background: string;
  themeBackground: boolean;
  layout?: SlideLayout;
  elements: ElementInput[];
  groups?: GroupInput[];
} {
  const page = compactPageSchema.parse(rawPage);
  const { theme, freshId } = options;
  const followTheme = options.followTheme ?? true;

  const editorialKind = resolveEditorialComposition(page, Boolean(options.isFirstSlideOfNewDeck), options.visualStyle);
  if (editorialKind) {
    const builtEditorial = buildEditorialSlide(
      editorialKind,
      {
        title: page.title,
        subtitle: page.subtitle,
        kicker: page.kicker,
        body: page.body,
        bars: page.bars,
        metrics: page.metrics,
        steps: page.steps,
        diagram: page.diagram,
        hasChart: Boolean(page.chart),
        hasTable: Boolean(page.table),
        hasColumns: Boolean(page.columns?.length),
        chartElementBuilder: page.chart ? geo => buildChartElement(page.chart!, geo, theme, freshId, page.title) : undefined,
        svg: page.svg,
        illustration: page.illustration,
        assetId: page.assetId,
        imageFit: page.imageFit,
        spotlight: page.spotlight,
        caption: page.caption,
        focalSide: page.focalSide,
        source: page.source,
        notes: page.notes,
        name: page.name,
      },
      { theme, freshId },
    );
    return {
      name: (page.name?.trim() || page.title.trim()).slice(0, 100),
      ...(page.notes !== undefined ? { notes: page.notes } : {}),
      background: theme.colors.background,
      themeBackground: followTheme,
      ...(builtEditorial.layout ? { layout: builtEditorial.layout } : {}),
      elements: followTheme ? builtEditorial.elements : builtEditorial.elements.map(detachElementTheme),
      ...(builtEditorial.groups?.length ? { groups: builtEditorial.groups } : {}),
    };
  }

  const layoutKind = inferPageLayout(page, Boolean(options.isFirstSlideOfNewDeck));
  const elements: ElementInput[] = [];
  let slideLayout: SlideLayout | undefined;

  const hasSource = Boolean(page.source?.trim());
  const contentBottom = hasSource ? 624 : 648;
  const marginX = 88;
  const contentWidth = 1280 - marginX * 2; // 1104

  if (layoutKind === 'cover' || layoutKind === 'closing') {
    const isClosing = layoutKind === 'closing';
    elements.push(
      makeAccentBar(
        freshId('ac'),
        isClosing
          ? { x: 596, y: 196, width: 88, height: 7, rotation: 0 }
          : { x: marginX, y: 184, width: 88, height: 8, rotation: 0 },
        theme,
      ),
    );
    if (page.kicker) {
      elements.push(
        fitParagraphElement({
          id: freshId('kk'),
          name: '眉题标签',
          geometry: { x: marginX, y: 140, width: contentWidth, height: 34, rotation: 0 },
          paragraphs: [{ align: isClosing ? 'center' : 'left', runs: [{ text: page.kicker, style: { bold: true, color: theme.colors.accent } }] }],
          theme,
          role: 'text',
          fontSizePt: 18,
          minFontSizePt: 18,
          bold: true,
          align: isClosing ? 'center' : 'left',
        }),
      );
    }
    const titleId = freshId('ti');
    elements.push(
      fitParagraphElement({
        id: titleId,
        name: '标题',
        geometry: { x: marginX, y: 220, width: contentWidth, height: 120, rotation: 0 },
        paragraphs: [{ align: isClosing ? 'center' : 'left', lineHeight: 1.2, runs: [{ text: page.title }] }],
        theme,
        role: 'heading',
        fontSizePt: 44,
        minFontSizePt: 30,
        bold: true,
        align: isClosing ? 'center' : 'left',
        maxBottom: 352,
      }),
    );
    const subtitleText = (page.subtitle || (page.body?.length ? page.body.join(' · ') : '')).trim();
    let subtitleId: string | undefined;
    if (subtitleText) {
      subtitleId = freshId('sb');
      elements.push(
        fitParagraphElement({
          id: subtitleId,
          name: '副标题',
          geometry: { x: marginX, y: 360, width: contentWidth, height: 96, rotation: 0 },
          paragraphs: [{ align: isClosing ? 'center' : 'left', lineHeight: 1.35, runs: [{ text: subtitleText }] }],
          theme,
          role: 'text',
          fontSizePt: 22,
          minFontSizePt: 18,
          align: isClosing ? 'center' : 'left',
          maxBottom: 470,
        }),
      );
    }
    if (page.subtitle && page.body?.length) {
      elements.push(
        fitParagraphElement({
          id: freshId('bd'),
          name: '封面补充信息',
          geometry: { x: marginX, y: 480, width: contentWidth, height: 120, rotation: 0 },
          paragraphs: [{ align: isClosing ? 'center' : 'left', lineHeight: 1.35, runs: [{ text: page.body.join('   |   ') }] }],
          theme,
          role: 'text',
          fontSizePt: 18,
          minFontSizePt: 18,
          align: isClosing ? 'center' : 'left',
          maxBottom: contentBottom,
        }),
      );
    }
    slideLayout = {
      type: isClosing ? 'closing' : 'title',
      slots: { title: titleId, ...(subtitleId ? { subtitle: subtitleId } : {}) },
    };
  } else if (layoutKind === 'section') {
    elements.push(makeAccentBar(freshId('ac'), { x: marginX, y: 224, width: 72, height: 8, rotation: 0 }, theme));
    if (page.kicker) {
      elements.push(
        fitParagraphElement({
          id: freshId('kk'),
          name: '章节编号',
          geometry: { x: marginX, y: 178, width: 600, height: 36, rotation: 0 },
          paragraphs: [{ runs: [{ text: page.kicker, style: { bold: true, color: theme.colors.accent } }] }],
          theme,
          role: 'text',
          fontSizePt: 19,
          minFontSizePt: 18,
          bold: true,
        }),
      );
    }
    const titleId = freshId('ti');
    elements.push(
      fitParagraphElement({
        id: titleId,
        name: '标题',
        geometry: { x: marginX, y: 252, width: contentWidth, height: 116, rotation: 0 },
        // Keep base style fontSizePt=34 matching content pages while highlighting section text at 40pt.
        paragraphs: [{ lineHeight: 1.2, runs: [{ text: page.title, style: { fontSizePt: 40, bold: true } }] }],
        theme,
        role: 'heading',
        fontSizePt: 34,
        minFontSizePt: 28,
        bold: true,
        maxBottom: 380,
      }),
    );
    const subText = (page.subtitle || (page.body?.length ? page.body.join(' · ') : '')).trim();
    let subtitleId: string | undefined;
    if (subText) {
      subtitleId = freshId('sb');
      elements.push(
        fitParagraphElement({
          id: subtitleId,
          name: '副标题',
          geometry: { x: marginX, y: 390, width: contentWidth, height: 110, rotation: 0 },
          paragraphs: [{ lineHeight: 1.35, runs: [{ text: subText }] }],
          theme,
          role: 'text',
          fontSizePt: 21,
          minFontSizePt: 18,
          maxBottom: contentBottom,
        }),
      );
    }
    slideLayout = { type: 'section', slots: { title: titleId, ...(subtitleId ? { subtitle: subtitleId } : {}) } };
  } else {
    // Standard content header zone across all non-cover/non-section layouts
    const titleId = freshId('ti');
    elements.push(
      fitParagraphElement({
        id: titleId,
        name: '标题',
        geometry: { x: marginX, y: 52, width: contentWidth, height: 84, rotation: 0 },
        paragraphs: [{ lineHeight: 1.18, runs: [{ text: page.title }] }],
        theme,
        role: 'heading',
        fontSizePt: 34,
        minFontSizePt: 28,
        bold: true,
        maxBottom: 142,
      }),
    );
    elements.push(makeAccentBar(freshId('ac'), { x: marginX, y: 144, width: 64, height: 4, rotation: 0 }, theme));

    let bodyTop = 166;
    if (page.subtitle) {
      elements.push(
        fitParagraphElement({
          id: freshId('sb'),
          name: '副标题说明',
          geometry: { x: marginX, y: 156, width: contentWidth, height: 42, rotation: 0 },
          paragraphs: [{ lineHeight: 1.25, runs: [{ text: page.subtitle }] }],
          theme,
          role: 'text',
          fontSizePt: 19,
          minFontSizePt: 18,
          maxBottom: 204,
        }),
      );
      bodyTop = 208;
    }
    const bodyHeight = contentBottom - bodyTop;

    if (layoutKind === 'agenda') {
      const items = page.body?.length ? page.body : (page.steps?.map(s => `${s.title}${s.detail ? `：${s.detail}` : ''}`) ?? ['核心议题一', '核心议题二', '核心议题三']);
      if (items.length <= 4) {
        const cols = items.length === 4 ? 2 : 1;
        const rows = Math.ceil(items.length / cols);
        const gapX = 28;
        const gapY = 18;
        const cardW = (contentWidth - gapX * (cols - 1)) / cols;
        const cardH = Math.min(108, (bodyHeight - gapY * (rows - 1)) / rows);
        items.forEach((item, idx) => {
          const r = Math.floor(idx / cols);
          const c = idx % cols;
          const x = marginX + c * (cardW + gapX);
          const y = bodyTop + r * (cardH + gapY);
          elements.push(makeCardBackground(freshId('cd'), `目录卡片 ${idx + 1}`, { x, y, width: cardW, height: cardH, rotation: 0 }, theme));
          elements.push(
            fitParagraphElement({
              id: freshId('ag'),
              name: `目录条目 ${idx + 1}`,
              geometry: { x: x + 22, y: y + 14, width: cardW - 44, height: cardH - 28, rotation: 0 },
              paragraphs: [
                {
                  lineHeight: 1.28,
                  runs: [
                    { text: `0${idx + 1}   `, style: { bold: true, color: theme.colors.accent, fontSizePt: 22 } },
                    { text: item, style: { bold: true, color: theme.colors.heading, fontSizePt: 21 } },
                  ],
                },
              ],
              theme,
              role: 'heading',
              fontSizePt: 20,
              minFontSizePt: 18,
              valign: 'middle',
              maxBottom: y + cardH - 4,
            }),
          );
        });
      } else {
        const bodyId = freshId('bd');
        elements.push(
          fitParagraphElement({
            id: bodyId,
            name: '目录条目',
            geometry: { x: marginX + 12, y: bodyTop + 8, width: contentWidth - 24, height: bodyHeight - 16, rotation: 0 },
            paragraphs: bulletParagraphs(items, true, 12),
            theme,
            role: 'heading',
            fontSizePt: 22,
            minFontSizePt: 18,
            maxBottom: contentBottom,
          }),
        );
        slideLayout = { type: 'agenda', slots: { title: titleId, body: bodyId } };
      }
    } else if (layoutKind === 'metrics') {
      const metrics = page.metrics?.length ? page.metrics : parseMetricsFromBody(page.body, page.title);
      const count = metrics.length;
      const gap = 24;
      const hasBottomTakeaway = Boolean(page.metrics?.length && page.body?.length);
      const cardsHeight = hasBottomTakeaway ? Math.min(256, bodyHeight * 0.58) : Math.min(310, bodyHeight * 0.72);
      const cardW = (contentWidth - gap * (count - 1)) / count;
      metrics.forEach((m, idx) => {
        const x = marginX + idx * (cardW + gap);
        const y = bodyTop + 8;
        elements.push(makeCardBackground(freshId('cd'), `指标卡 ${idx + 1}`, { x, y, width: cardW, height: cardsHeight, rotation: 0 }, theme, idx === 0));
        const paragraphs: TextParagraph[] = [
          { spaceAfterPt: 10, lineHeight: 1.15, runs: [{ text: m.value, style: { fontSizePt: 36, bold: true, color: theme.colors.accent } }] },
          { spaceAfterPt: 8, lineHeight: 1.25, runs: [{ text: m.label, style: { fontSizePt: 21, bold: true, color: theme.colors.heading } }] },
          ...(m.detail ? [{ lineHeight: 1.3, runs: [{ text: m.detail, style: { fontSizePt: 18, color: theme.colors.text } }] }] : []),
        ];
        elements.push(
          fitParagraphElement({
            id: freshId('mt'),
            name: `指标说明 ${idx + 1}`,
            geometry: { x: x + 22, y: y + 22, width: Math.max(60, cardW - 44), height: Math.max(60, cardsHeight - 44), rotation: 0 },
            paragraphs,
            theme,
            role: 'text',
            fontSizePt: 18,
            minFontSizePt: 18,
            valign: 'middle',
            maxBottom: y + cardsHeight - 6,
          }),
        );
      });
      if (hasBottomTakeaway && page.body) {
        const noteY = bodyTop + cardsHeight + 28;
        const noteH = Math.max(84, contentBottom - noteY);
        elements.push(
          fitParagraphElement({
            id: freshId('bd'),
            name: '指标解读',
            geometry: { x: marginX, y: noteY, width: contentWidth, height: noteH, rotation: 0 },
            paragraphs: bulletParagraphs(page.body, false, 8),
            theme,
            role: 'text',
            fontSizePt: 19,
            minFontSizePt: 18,
            maxBottom: contentBottom,
          }),
        );
      }
    } else if (layoutKind === 'columns' || layoutKind === 'comparison') {
      const cols = page.columns?.length ? page.columns : parseColumnsFromBody(page.body);
      const count = cols.length;
      const gap = 28;
      const colW = (contentWidth - gap * (count - 1)) / count;
      const textIds: string[] = [];
      cols.forEach((col, idx) => {
        const x = marginX + idx * (colW + gap);
        const y = bodyTop + 4;
        const h = bodyHeight - 8;
        const emphasized = layoutKind === 'comparison' && idx === count - 1;
        elements.push(makeCardBackground(freshId('cd'), `分栏卡片 ${idx + 1}`, { x, y, width: colW, height: h, rotation: 0 }, theme, emphasized));
        const colTextId = freshId('clt');
        textIds.push(colTextId);
        const paragraphs: TextParagraph[] = [
          {
            spaceAfterPt: 12,
            lineHeight: 1.25,
            runs: [{ text: col.title, style: { fontSizePt: 22, bold: true, color: emphasized ? theme.colors.accent : theme.colors.heading } }],
          },
          ...bulletParagraphs(col.items, false, 9),
        ];
        elements.push(
          fitParagraphElement({
            id: colTextId,
            name: idx === 0 ? '左栏正文' : idx === 1 ? '右栏正文' : `第 ${idx + 1} 栏正文`,
            geometry: { x: x + 24, y: y + 22, width: Math.max(80, colW - 48), height: Math.max(80, h - 44), rotation: 0 },
            paragraphs,
            theme,
            role: 'text',
            fontSizePt: 19,
            minFontSizePt: 18,
            maxBottom: y + h - 8,
          }),
        );
      });
      if (count === 2) {
        slideLayout = { type: 'columns', slots: { title: titleId, body: textIds[0], body2: textIds[1] } };
      }
    } else if (layoutKind === 'process' || layoutKind === 'timeline') {
      const diagramSpec: CompactDiagramSpec = page.diagram
        ? { ...page.diagram, kind: layoutKind === 'timeline' ? 'timeline' : page.diagram.kind }
        : {
            kind: layoutKind === 'timeline' ? 'timeline' : 'flow',
            direction: 'horizontal',
            nodes: (page.steps?.length ? page.steps : parseStepsFromBody(page.body, page.title)).map(s => ({
              label: s.title,
              detail: s.detail,
            })),
          };
      const hasExtraNotes = Boolean((page.steps?.length || page.diagram) && page.body?.length);
      const diagHeight = hasExtraNotes ? Math.max(230, bodyHeight - 124) : bodyHeight - 12;
      elements.push(
        ...buildDiagramElements(
          diagramSpec,
          { x: marginX, y: bodyTop + 6, width: contentWidth, height: diagHeight },
          theme,
          freshId,
        ),
      );
      if (hasExtraNotes && page.body) {
        const extraY = bodyTop + diagHeight + 18;
        elements.push(
          fitParagraphElement({
            id: freshId('bd'),
            name: '流程补充说明',
            geometry: { x: marginX, y: extraY, width: contentWidth, height: Math.max(70, contentBottom - extraY), rotation: 0 },
            paragraphs: bulletParagraphs(page.body, false, 6),
            theme,
            role: 'text',
            fontSizePt: 18,
            minFontSizePt: 18,
            maxBottom: contentBottom,
          }),
        );
      }
    } else if (layoutKind === 'picture') {
      const bodyItems = page.body?.length ? page.body : [page.subtitle || `${page.title}核心说明`];
      const bodyId = freshId('bd');
      const leftW = 504;
      const gap = 32;
      const picW = contentWidth - leftW - gap;
      elements.push(
        fitParagraphElement({
          id: bodyId,
          name: '正文',
          geometry: { x: marginX, y: bodyTop + 6, width: leftW, height: bodyHeight - 12, rotation: 0 },
          paragraphs: bulletParagraphs(bodyItems, false, 11),
          theme,
          role: 'text',
          fontSizePt: 20,
          minFontSizePt: 18,
          maxBottom: contentBottom,
        }),
      );
      const picId = freshId('im');
      const picGeo: Geometry = { x: marginX + leftW + gap, y: bodyTop + 6, width: picW, height: bodyHeight - 12, rotation: 0 };
      elements.push(
        makeElement({
          id: picId,
          type: 'image',
          name: '图片',
          text: '',
          ...(page.assetId ? { assetId: page.assetId } : { emptyImage: true }),
          image: { crop: { x: 0, y: 0, width: 1, height: 1 }, fit: page.imageFit ?? 'cover' },
          geometry: picGeo,
        }),
      );
      slideLayout = { type: 'picture', slots: { title: titleId, body: bodyId, picture: picId } };
    } else if (layoutKind === 'data' && (page.chart || page.table)) {
      const hasBody = Boolean(page.body?.length);
      if (page.chart && page.table) {
        let dataTop = bodyTop + 4;
        if (hasBody && page.body) {
          elements.push(
            fitParagraphElement({
              id: freshId('bd'),
              name: '数据摘要',
              geometry: { x: marginX, y: dataTop, width: contentWidth, height: 74, rotation: 0 },
              paragraphs: [{ lineHeight: 1.28, runs: [{ text: page.body.join('；') }] }],
              theme,
              role: 'text',
              fontSizePt: 18,
              minFontSizePt: 18,
              maxBottom: dataTop + 82,
            }),
          );
          dataTop += 84;
        }
        const availH = Math.max(240, contentBottom - dataTop);
        const gap = 28;
        const halfW = (contentWidth - gap) / 2;
        const chartEl = buildChartElement(page.chart, { x: marginX, y: dataTop, width: halfW, height: availH, rotation: 0 }, theme, freshId, page.title);
        const tableEl = buildTableElement(page.table, { x: marginX + halfW + gap, y: dataTop, width: halfW, height: availH, rotation: 0 }, theme, freshId);
        elements.push(chartEl, tableEl);
      } else if (hasBody && page.body) {
        const wideData = page.chart
          ? page.chart.categories.length >= 6 || page.chart.categories.some(c => [...c].length >= 7)
          : Math.max(...[...(page.table!.headers ? [page.table!.headers] : []), ...page.table!.rows].map(r => r.length)) >= 6;
        if (wideData) {
          const stripH = 82;
          elements.push(makeCardBackground(freshId('cd'), '数据解读条', { x: marginX, y: bodyTop + 2, width: contentWidth, height: stripH, rotation: 0 }, theme));
          elements.push(
            fitParagraphElement({
              id: freshId('bd'),
              name: '数据说明',
              geometry: { x: marginX + 20, y: bodyTop + 12, width: contentWidth - 40, height: stripH - 24, rotation: 0 },
              paragraphs: [{ lineHeight: 1.25, runs: [{ text: page.body.join('；') }] }],
              theme,
              role: 'text',
              fontSizePt: 18,
              minFontSizePt: 18,
              valign: 'middle',
              maxBottom: bodyTop + stripH,
            }),
          );
          const dataTop = bodyTop + stripH + 16;
          const dataGeo: Geometry = { x: marginX, y: dataTop, width: contentWidth, height: Math.max(240, contentBottom - dataTop), rotation: 0 };
          const dataEl = page.chart
            ? buildChartElement(page.chart, dataGeo, theme, freshId, page.title)
            : buildTableElement(page.table!, dataGeo, theme, freshId);
          elements.push(dataEl);
        } else {
          const leftW = 308;
          const gap = 28;
          const rightW = contentWidth - leftW - gap;
          const bodyId = freshId('bd');
          elements.push(makeCardBackground(freshId('cd'), '数据解读卡片', { x: marginX, y: bodyTop + 4, width: leftW, height: bodyHeight - 8, rotation: 0 }, theme));
          elements.push(
            fitParagraphElement({
              id: bodyId,
              name: '数据说明',
              geometry: { x: marginX + 20, y: bodyTop + 22, width: leftW - 40, height: bodyHeight - 44, rotation: 0 },
              paragraphs: bulletParagraphs(page.body, false, 10),
              theme,
              role: 'text',
              fontSizePt: 19,
              minFontSizePt: 18,
              maxBottom: contentBottom - 8,
            }),
          );
          const dataGeo: Geometry = { x: marginX + leftW + gap, y: bodyTop + 4, width: rightW, height: bodyHeight - 8, rotation: 0 };
          const dataEl = page.chart
            ? buildChartElement(page.chart, dataGeo, theme, freshId, page.title)
            : buildTableElement(page.table!, dataGeo, theme, freshId);
          elements.push(dataEl);
          slideLayout = { type: 'data', slots: { title: titleId, body: bodyId, data: dataEl.id } };
        }
      } else {
        const dataGeo: Geometry = { x: marginX, y: bodyTop + 4, width: contentWidth, height: bodyHeight - 8, rotation: 0 };
        const dataEl = page.chart
          ? buildChartElement(page.chart, dataGeo, theme, freshId, page.title)
          : buildTableElement(page.table!, dataGeo, theme, freshId);
        elements.push(dataEl);
      }
    } else {
      // Standard content slide
      const items = page.body?.length
        ? page.body
        : page.metrics?.map(m => `${m.label}：${m.value}${m.detail ? `（${m.detail}）` : ''}`)
          ?? page.steps?.map(s => `${s.title}${s.detail ? `：${s.detail}` : ''}`)
          ?? [page.subtitle || page.title];
      const bodyId = freshId('bd');
      elements.push(
        fitParagraphElement({
          id: bodyId,
          name: '正文',
          geometry: { x: marginX + 4, y: bodyTop + 8, width: contentWidth - 8, height: bodyHeight - 16, rotation: 0 },
          paragraphs: bulletParagraphs(items, false, 12),
          theme,
          role: 'text',
          fontSizePt: items.length <= 4 ? 22 : 20,
          minFontSizePt: 18,
          maxBottom: contentBottom,
        }),
      );
      slideLayout = { type: 'content', slots: { title: titleId, body: bodyId } };
    }
  }

  if (hasSource && page.source) {
    // Placed at y=638 (>= 630 caption zone) above the y=674 deck footer, avoiding overlap and body size false alarms.
    const sourceText = normalizeSourceText(page.source);
    const sourceEl = makeElement({
      id: freshId('src'),
      type: 'text',
      name: '来源说明',
      text: sourceText,
      geometry: { x: marginX, y: 638, width: 1020, height: 28, rotation: 0 },
      style: {
        ...defaultStyle,
        fill: theme.colors.background,
        stroke: theme.colors.background,
        strokeWidth: 0,
        color: theme.colors.text,
        fontFamily: theme.fonts.body,
        fontSizePt: 13,
        bold: false,
        lineHeight: 1.2,
        align: 'left',
        valign: 'middle',
        opacity: 1,
        theme: { color: 'text', fontFamily: 'body' },
      },
    });
    sourceEl.style = themedStyle(sourceEl, theme);
    elements.push(sourceEl);
  }

  return {
    name: (page.name?.trim() || page.title.trim()).slice(0, 100),
    ...(page.notes !== undefined ? { notes: page.notes } : {}),
    background: theme.colors.background,
    themeBackground: followTheme,
    ...(slideLayout ? { layout: slideLayout } : {}),
    elements: followTheme ? elements : elements.map(detachElementTheme),
  };
}

export function chunkOperations(
  source: Deck,
  operationGroups: { ops: Operation[]; label: string }[],
  maxPerChunk = 60,
): { chunks: PlannedChunk[]; deck: Deck; totalOps: number } {
  const flatCount = operationGroups.reduce((n, g) => n + g.ops.length, 0);
  if (flatCount > maxOperationsPerBatch) {
    throw new DocumentError(422, 'DRAFT_OPERATION_LIMIT', `操作总数 ${flatCount} 超过单份草稿上限 ${maxOperationsPerBatch}`);
  }
  const mergedGroups: { ops: Operation[]; label: string }[] = [];
  for (const group of operationGroups) {
    if (!group.ops.length) continue;
    if (group.ops.length > maxPerChunk) {
      for (let i = 0; i < group.ops.length; i += maxPerChunk) {
        mergedGroups.push({ ops: group.ops.slice(i, i + maxPerChunk), label: group.label });
      }
      continue;
    }
    const prev = mergedGroups.at(-1);
    if (prev && prev.ops.length + group.ops.length <= maxPerChunk) {
      prev.ops.push(...group.ops);
      prev.label = group.label;
    } else {
      mergedGroups.push({ ops: [...group.ops], label: group.label });
    }
  }

  let current = source;
  const chunks: PlannedChunk[] = [];
  for (const [idx, group] of mergedGroups.entries()) {
    const readSet = dependenciesFor(current, group.ops);
    current = applyBatch(current, { idempotencyKey: `plan_chunk_${idx}`, ops: group.ops, readSet }, { actorRole: 'agent' }).deck;
    chunks.push({ ops: group.ops, readSet, label: group.label });
  }
  return { chunks, deck: current, totalOps: flatCount };
}

function populateExistingBlankSlideOps(
  slide: Slide,
  built: ReturnType<typeof buildCompactSlide>,
): Operation[] {
  const ops: Operation[] = [];
  if (slide.name !== built.name) {
    ops.push({ type: 'renameSlide', slideId: slide.id, name: built.name });
  }
  if (slide.background.toUpperCase() !== built.background.toUpperCase() || slide.themeBackground !== built.themeBackground) {
    ops.push({ type: 'setBackground', slideId: slide.id, background: built.background, followTheme: built.themeBackground });
  }
  if (built.notes !== undefined && built.notes !== (slide.notes ?? '')) {
    ops.push({ type: 'setNotes', slideId: slide.id, notes: built.notes });
  }
  for (const element of built.elements) {
    ops.push({ type: 'addElement', slideId: slide.id, element });
  }
  for (const group of built.groups ?? []) {
    ops.push({ type: 'groupElements', slideId: slide.id, groupId: group.id, name: group.name, objectIds: group.objectIds });
  }
  if (built.layout) {
    ops.push({ type: 'setLayout', slideId: slide.id, layout: built.layout });
  }
  return ops;
}

export function planSlideCreate(
  deck: Deck,
  rawInput: SlideCreateInput,
  options: PlanOptions = {},
) {
  if (options.allowedObjectIds?.length) {
    throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '当前任务仅限修改所选对象，不能批量创建页面');
  }
  const input = slideCreateInputSchema.parse(rawInput);
  const pageScoped = Boolean(options.allowedSlideIds?.length);
  if (pageScoped && (input.domain || input.deckTitle || input.footerText !== undefined || input.showSlideNumber !== undefined || input.insertIndex !== undefined)) {
    throw new DocumentError(403, 'AGENT_SCOPE', '限定页面授权不能修改整稿主题、标题、页脚或插入页序');
  }

  const freshId = createDeterministicIdFactory(deck, options.seed ?? 'slide_create');
  const isSingleBlankNewDeck =
    !pageScoped &&
    deck.slides.length === 1 &&
    isBlankSlide(deck.slides[0]) &&
    (input.insertIndex === undefined || input.insertIndex === 0 || input.pages[0]?.slideId === deck.slides[0].id);
  const activeTheme = input.domain ? domainProfiles[input.domain].theme : themeOptions(deck);
  const followDeckTheme = isSingleBlankNewDeck || !input.domain;
  const groups: { ops: Operation[]; label: string }[] = [];

  if (!pageScoped) {
    const setupOps: Operation[] = [];
    if (isSingleBlankNewDeck && input.domain && JSON.stringify(deck.theme) !== JSON.stringify(activeTheme)) {
      setupOps.push({ type: 'setTheme', theme: activeTheme });
    }
    if (input.deckTitle && input.deckTitle !== deck.title) {
      setupOps.push({ type: 'renameDeck', title: input.deckTitle });
    }
    if (input.footerText !== undefined || input.showSlideNumber !== undefined) {
      const currentFooter = footerOptions(deck);
      const footerColor = isSingleBlankNewDeck
        ? activeTheme.colors.text
        : (deck.footer?.color ?? themeOptions(deck).colors.text);
      setupOps.push({
        type: 'setFooter',
        footer: {
          ...currentFooter,
          ...(input.footerText !== undefined ? { text: input.footerText } : {}),
          ...(input.showSlideNumber !== undefined ? { showSlideNumber: input.showSlideNumber } : { showSlideNumber: true }),
          showOnFirstSlide: false,
          color: footerColor,
        },
      });
    } else if (isSingleBlankNewDeck && !deck.footer && input.pages.length >= 3) {
      setupOps.push({
        type: 'setFooter',
        footer: {
          ...footerOptions(deck),
          showSlideNumber: true,
          showOnFirstSlide: false,
          color: activeTheme.colors.text,
        },
      });
    }
    if (setupOps.length) groups.push({ ops: setupOps, label: '设置整稿主题与页脚规范' });
  }

  const createdSlideIds: string[] = [];
  const reusedSlideIds: string[] = [];
  const assignedExisting = new Set<string>();

  const autoReusableQueue: Slide[] = pageScoped
    ? deck.slides.filter(s => options.allowedSlideIds!.includes(s.id) && isBlankSlide(s))
    : deck.slides.length === 1 && isBlankSlide(deck.slides[0]) && (input.insertIndex === undefined || input.insertIndex === 0)
      ? [deck.slides[0]]
      : [];

  let nextInsertIndex = input.insertIndex;

  for (const [idx, page] of input.pages.entries()) {
    let targetExisting: Slide | undefined;
    if (page.slideId) {
      if (pageScoped && !options.allowedSlideIds!.includes(page.slideId)) {
        throw new DocumentError(403, 'AGENT_SCOPE', '此页面不在 Agent 授权范围内');
      }
      targetExisting = deck.slides.find(s => s.id === page.slideId);
      if (!targetExisting) throw new DocumentError(410, 'TARGET_DELETED', '目标页面已不存在', { slideId: page.slideId });
      if (assignedExisting.has(targetExisting.id)) {
        throw new DocumentError(422, 'DUPLICATE_TARGET_SLIDE', '同一空白页不能在单次调用中重复写入', { slideId: page.slideId });
      }
      if (!isBlankSlide(targetExisting)) {
        throw new DocumentError(409, 'SLIDE_NOT_EMPTY', '目标页面已有内容，禁止覆盖已有内容', { slideId: page.slideId });
      }
    } else {
      while (autoReusableQueue.length && assignedExisting.has(autoReusableQueue[0].id)) autoReusableQueue.shift();
      if (autoReusableQueue.length) {
        targetExisting = autoReusableQueue.shift()!;
      } else if (pageScoped) {
        const hasNonBlank = deck.slides.some(s => options.allowedSlideIds!.includes(s.id) && !isBlankSlide(s));
        if (hasNonBlank && input.pages.length <= options.allowedSlideIds!.length) {
          throw new DocumentError(409, 'SLIDE_NOT_EMPTY', '授权页面已有内容，禁止覆盖已有内容');
        }
        throw new DocumentError(403, 'AGENT_SCOPE', '当前授权仅允许填写已授权的空白页面，不能新增额外页面');
      }
    }

    const isFirstOfNewDeck = isSingleBlankNewDeck && idx === 0 && Boolean(targetExisting && deck.slides[0]?.id === targetExisting.id);
    const built = buildCompactSlide(page, {
      theme: activeTheme,
      freshId,
      isFirstSlideOfNewDeck: isFirstOfNewDeck,
      followTheme: followDeckTheme,
      visualStyle: input.visualStyle,
    });

    if (targetExisting) {
      assignedExisting.add(targetExisting.id);
      reusedSlideIds.push(targetExisting.id);
      const setThemeUpdatesBg = Boolean(
        isSingleBlankNewDeck &&
          input.domain &&
          JSON.stringify(deck.theme) !== JSON.stringify(activeTheme) &&
          (targetExisting.themeBackground === true || (targetExisting.themeBackground !== false && targetExisting.background.toUpperCase() === '#FFFFFF')),
      );
      const slideView: Slide = setThemeUpdatesBg
        ? { ...targetExisting, background: activeTheme.colors.background, themeBackground: true }
        : targetExisting;
      const ops = populateExistingBlankSlideOps(slideView, built);
      groups.push({ ops, label: `生成第 ${idx + 1} 页：${built.name}` });
      if (nextInsertIndex !== undefined && nextInsertIndex === 0) nextInsertIndex = 1;
    } else {
      const slideId = freshId('sl');
      createdSlideIds.push(slideId);
      const addOp: Operation = {
        type: 'addSlide',
        slideId,
        name: built.name,
        ...(built.notes !== undefined ? { notes: built.notes } : {}),
        background: built.background,
        themeBackground: built.themeBackground,
        ...(built.layout ? { layout: built.layout } : {}),
        elements: built.elements,
        ...(built.groups?.length ? { groups: built.groups } : {}),
        ...(nextInsertIndex !== undefined ? { index: nextInsertIndex++ } : {}),
      };
      groups.push({ ops: [addOp], label: `新增第 ${idx + 1} 页：${built.name}` });
    }
  }

  const planned = chunkOperations(deck, groups);
  return {
    ...planned,
    slideIds: [...reusedSlideIds, ...createdSlideIds],
    reusedSlideIds,
    createdSlideIds,
    theme: activeTheme.name,
  };
}

function assertSlideTargetAndNonOverwriting(
  deck: Deck,
  slideId: string,
  options: PlanOptions & { newTitle?: string; newNotes?: string; newSource?: string },
): {
  slide: Slide;
  titleElement: Element | undefined;
  contentBox: { x: number; y: number; width: number; height: number };
} {
  if (options.allowedObjectIds?.length) {
    throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '当前任务仅限修改所选对象，不能在页面新增组件');
  }
  if (options.allowedSlideIds?.length && !options.allowedSlideIds.includes(slideId)) {
    throw new DocumentError(403, 'AGENT_SCOPE', '此页面不在 Agent 授权范围内');
  }
  const slide = deck.slides.find(s => s.id === slideId);
  if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面已不存在', { slideId });

  const visible = slide.elements.filter(e => !e.hidden);
  const titles = visible.filter(e => e.type === 'text' && e.text.trim() && qualityRole(slide, e) === 'title');
  const titleElement = titles[0];
  if (options.newTitle && titleElement && titleElement.text.trim() !== options.newTitle.trim()) {
    throw new DocumentError(409, 'CONTENT_EXISTS', '目标页面已有不同标题，禁止覆盖已有标题', { slideId, objectId: titleElement.id });
  }
  if (options.newNotes !== undefined && slide.notes?.trim() && slide.notes.trim() !== options.newNotes.trim()) {
    throw new DocumentError(409, 'CONTENT_EXISTS', '目标页面已有演讲者备注，禁止覆盖已有备注', { slideId });
  }
  const existingSources = visible.filter(e => e.type === 'text' && (e.geometry.y >= 630 || /^(?:数据来源|资料来源|来源|出处|参考|source)\s*[：:]/i.test(e.text.trim())));
  if (options.newSource && existingSources.length && existingSources.every(e => !e.text.includes(options.newSource!.trim()))) {
    throw new DocumentError(409, 'CONTENT_EXISTS', '目标页面已有来源说明，禁止覆盖已有来源', { slideId });
  }

  const hasSource = Boolean(options.newSource || existingSources.length);
  const bottomLimit = hasSource ? 624 : 648;
  const contentObstacles = visible.filter(e => e !== titleElement && !existingSources.includes(e) && !(e.type === 'rect' && e.geometry.height <= 10 && e.geometry.y < 175));

  if (!contentObstacles.length) {
    return {
      slide,
      titleElement,
      contentBox: { x: 88, y: 172, width: 1104, height: bottomLimit - 172 },
    };
  }

  // Check if existing content leaves an open right half, left half, or bottom half without overlapping.
  const bounds = contentObstacles.map(e => geometryBounds(resolveGeometry(slide, e)));
  const maxRight = Math.max(...bounds.map(b => b.x + b.width));
  const minLeft = Math.min(...bounds.map(b => b.x));
  const maxBottom = Math.max(...bounds.map(b => b.y + b.height));

  if (maxRight <= 560) {
    return { slide, titleElement, contentBox: { x: Math.max(588, Math.ceil(maxRight) + 28), y: 172, width: 1192 - Math.max(588, Math.ceil(maxRight) + 28), height: bottomLimit - 172 } };
  }
  if (minLeft >= 680) {
    return { slide, titleElement, contentBox: { x: 88, y: 172, width: Math.floor(minLeft) - 116, height: bottomLimit - 172 } };
  }
  if (maxBottom <= 360 && bottomLimit - (Math.ceil(maxBottom) + 24) >= 200) {
    const top = Math.ceil(maxBottom) + 24;
    return { slide, titleElement, contentBox: { x: 88, y: top, width: 1104, height: bottomLimit - top } };
  }

  throw new DocumentError(409, 'CONTENT_EXISTS', '目标页面主体区域已有内容，禁止覆盖已有对象；请新建页面或指定空白区域页面', { slideId });
}

function appendHeaderSourceNotesOps(
  slide: Slide,
  titleElement: Element | undefined,
  theme: Theme,
  freshId: (prefix?: string) => string,
  meta: { title?: string; source?: string; notes?: string },
): { ops: Operation[]; titleId?: string } {
  const ops: Operation[] = [];
  let titleId = titleElement?.id;
  if (meta.title && !titleElement) {
    const createdTitle = fitParagraphElement({
      id: freshId('ti'),
      name: '标题',
      geometry: { x: 88, y: 52, width: 1104, height: 84, rotation: 0 },
      paragraphs: [{ lineHeight: 1.18, runs: [{ text: meta.title }] }],
      theme,
      role: 'heading',
      fontSizePt: 34,
      minFontSizePt: 28,
      bold: true,
      maxBottom: 142,
    });
    titleId = createdTitle.id;
    ops.push(
      { type: 'addElement', slideId: slide.id, element: createdTitle },
      { type: 'addElement', slideId: slide.id, element: makeAccentBar(freshId('ac'), { x: 88, y: 144, width: 64, height: 4, rotation: 0 }, theme) },
      ...(isBlankSlide(slide) ? [{ type: 'renameSlide' as const, slideId: slide.id, name: meta.title.slice(0, 100) }] : []),
    );
  }
  if (meta.source) {
    const alreadyHas = slide.elements.some(e => e.type === 'text' && e.text.includes(meta.source!.trim()));
    if (!alreadyHas) {
      const sourceEl = makeElement({
        id: freshId('src'),
        type: 'text',
        name: '来源说明',
        text: normalizeSourceText(meta.source),
        geometry: { x: 88, y: 638, width: 1020, height: 28, rotation: 0 },
        style: {
          ...defaultStyle,
          fill: theme.colors.background,
          stroke: theme.colors.background,
          strokeWidth: 0,
          color: theme.colors.text,
          fontFamily: theme.fonts.body,
          fontSizePt: 13,
          bold: false,
          align: 'left',
          valign: 'middle',
          opacity: 1,
          theme: { color: 'text', fontFamily: 'body' },
        },
      });
      sourceEl.style = themedStyle(sourceEl, theme);
      ops.push({ type: 'addElement', slideId: slide.id, element: sourceEl });
    }
  }
  if (meta.notes !== undefined && !slide.notes?.trim()) {
    ops.push({ type: 'setNotes', slideId: slide.id, notes: meta.notes });
  }
  return { ops, titleId };
}

export function planDiagramCreate(
  deck: Deck,
  rawInput: DiagramCreateInput,
  options: PlanOptions = {},
) {
  const input = diagramCreateInputSchema.parse(rawInput);
  const { slide, titleElement, contentBox } = assertSlideTargetAndNonOverwriting(deck, input.slideId, {
    ...options,
    newTitle: input.title,
    newNotes: input.notes,
    newSource: input.source,
  });
  const theme = themeOptions(deck);
  const freshId = createDeterministicIdFactory(deck, options.seed ?? 'diagram_create');
  const header = appendHeaderSourceNotesOps(slide, titleElement, theme, freshId, {
    title: input.title,
    source: input.source,
    notes: input.notes,
  });
  const diagramElements = buildDiagramElements(
    { kind: input.kind, direction: input.direction, nodes: input.nodes, edges: input.edges },
    contentBox,
    theme,
    freshId,
  );
  const ops: Operation[] = [
    ...header.ops,
    ...diagramElements.map(element => ({ type: 'addElement' as const, slideId: slide.id, element })),
  ];
  const planned = chunkOperations(deck, [{ ops, label: `在“${slide.name}”创建原生流程图` }]);
  return {
    ...planned,
    slideId: slide.id,
    nodeIds: diagramElements.filter(e => e.type !== 'line' && !e.name.startsWith('里程碑')).map(e => e.id),
    connectorIds: diagramElements.filter(e => e.type === 'line').map(e => e.id),
  };
}

export function planVectorCreate(
  deck: Deck,
  rawInput: VectorCreateInput,
  options: PlanOptions = {},
) {
  const input = vectorCreateInputSchema.parse(rawInput);
  if (options.allowedObjectIds?.length) {
    throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '当前任务仅限修改所选对象，不能在页面新增矢量组件');
  }
  if (options.allowedSlideIds?.length && !options.allowedSlideIds.includes(input.slideId)) {
    throw new DocumentError(403, 'AGENT_SCOPE', '此页面不在 Agent 授权范围内');
  }

  let slide: Slide;
  let titleElement: Element | undefined;
  let targetBox: { x: number; y: number; width: number; height: number };

  const annotationOnly = !input.svg && !input.items?.length && Boolean(input.connections?.length || input.callouts?.length);
  if (!input.box && !annotationOnly) {
    const checked = assertSlideTargetAndNonOverwriting(deck, input.slideId, {
      ...options,
      newTitle: input.title,
      newNotes: input.notes,
      newSource: input.source,
    });
    slide = checked.slide;
    titleElement = checked.titleElement;
    targetBox = checked.contentBox;
  } else {
    const found = deck.slides.find(s => s.id === input.slideId);
    if (!found) throw new DocumentError(410, 'TARGET_DELETED', '目标页面已不存在', { slideId: input.slideId });
    slide = found;
    const visible = slide.elements.filter(e => !e.hidden);
    titleElement = visible.find(e => e.type === 'text' && e.text.trim() && qualityRole(slide, e) === 'title');
    if (input.title && titleElement && titleElement.text.trim() !== input.title.trim()) {
      throw new DocumentError(409, 'CONTENT_EXISTS', '目标页面已有不同标题，禁止覆盖已有标题', { slideId: slide.id, objectId: titleElement.id });
    }
    if (input.notes !== undefined && slide.notes?.trim() && slide.notes.trim() !== input.notes.trim()) {
      throw new DocumentError(409, 'CONTENT_EXISTS', '目标页面已有演讲者备注，禁止覆盖已有备注', { slideId: slide.id });
    }
    const existingSources = visible.filter(e => e.type === 'text' && (e.geometry.y >= 630 || /^(?:数据来源|资料来源|来源|出处|参考|source)\s*[：:]/i.test(e.text.trim())));
    if ((input.source || input.caption) && existingSources.length && input.source && existingSources.every(e => !e.text.includes(input.source!.trim()))) {
      throw new DocumentError(409, 'CONTENT_EXISTS', '目标页面已有来源说明，禁止覆盖已有来源', { slideId: slide.id });
    }
    targetBox = input.box ?? { x: 88, y: 172, width: 1104, height: input.source || input.caption ? 452 : 476 };
  }

  const theme = themeOptions(deck);
  const freshId = createDeterministicIdFactory(deck, options.seed ?? 'vector_create');
  const combinedSourceOrCaption = input.caption && input.source
    ? `${input.caption.trim()}   ·   ${normalizeSourceText(input.source)}`
    : input.source
      ? normalizeSourceText(input.source)
      : undefined;

  const header = appendHeaderSourceNotesOps(slide, titleElement, theme, freshId, {
    title: input.title,
    source: combinedSourceOrCaption,
    notes: input.notes,
  });

  const ops: Operation[] = [...header.ops];
  if (input.caption && !input.source) {
    const captionEl = makeElement({
      id: freshId('cap'),
      type: 'text',
      name: '图注说明',
      text: input.caption.trim(),
      geometry: { x: 88, y: 638, width: 1020, height: 28, rotation: 0 },
      style: {
        ...defaultStyle,
        fill: theme.colors.background,
        fillOpacity: 0,
        stroke: theme.colors.background,
        strokeWidth: 0,
        color: theme.colors.text,
        fontFamily: theme.fonts.body,
        fontSizePt: 13,
        bold: false,
        align: 'left',
        valign: 'middle',
        opacity: 1,
        theme: { color: 'text', fontFamily: 'body' },
      },
    });
    captionEl.style = themedStyle(captionEl, theme);
    captionEl.style.fillOpacity = 0;
    ops.push({ type: 'addElement', slideId: slide.id, element: captionEl });
  }

  const scene = buildVectorScene(
    {
      svg: input.svg,
      items: input.items,
      connections: input.connections,
      callouts: input.callouts,
      groupName: input.groupName,
    },
    { box: targetBox, theme, freshId, slide },
  );

  for (const element of scene.elements) {
    ops.push({ type: 'addElement', slideId: slide.id, element });
  }
  for (const group of scene.groups) {
    ops.push({
      type: 'groupElements',
      slideId: slide.id,
      groupId: group.id,
      name: group.name,
      objectIds: group.objectIds,
    });
  }

  const planned = chunkOperations(deck, [{ ops, label: `在“${slide.name}”创建可编辑矢量插画` }]);
  return {
    ...planned,
    slideId: slide.id,
    objectIds: scene.elements.map(e => e.id),
    groupIds: scene.groups.map(g => g.id),
    keyedObjectIds: scene.keyedObjectIds,
    warnings: scene.warnings,
  };
}

export function planChartCreate(
  deck: Deck,
  rawInput: ChartCreateInput,
  options: PlanOptions = {},
) {
  const input = chartCreateInputSchema.parse(rawInput);
  const { slide, titleElement, contentBox } = assertSlideTargetAndNonOverwriting(deck, input.slideId, {
    ...options,
    newTitle: input.slideTitle,
    newNotes: input.notes,
    newSource: input.source,
  });
  const theme = themeOptions(deck);
  const freshId = createDeterministicIdFactory(deck, options.seed ?? 'chart_create');
  const header = appendHeaderSourceNotesOps(slide, titleElement, theme, freshId, {
    title: input.slideTitle,
    source: input.source,
    notes: input.notes,
  });

  const ops: Operation[] = [...header.ops];
  let chartGeo: Geometry = { ...contentBox, rotation: 0 };
  let bodyId: string | undefined;

  if (input.takeaways?.length && contentBox.width >= 900) {
    const leftW = 308;
    const gap = 28;
    ops.push({
      type: 'addElement',
      slideId: slide.id,
      element: makeCardBackground(freshId('cd'), '图表解读卡片', { x: contentBox.x, y: contentBox.y, width: leftW, height: contentBox.height, rotation: 0 }, theme),
    });
    const takeawayEl = fitParagraphElement({
      id: freshId('bd'),
      name: '数据说明',
      geometry: { x: contentBox.x + 20, y: contentBox.y + 20, width: leftW - 40, height: contentBox.height - 40, rotation: 0 },
      paragraphs: bulletParagraphs(input.takeaways, false, 10),
      theme,
      role: 'text',
      fontSizePt: 19,
      minFontSizePt: 18,
      maxBottom: contentBox.y + contentBox.height - 8,
    });
    bodyId = takeawayEl.id;
    ops.push({ type: 'addElement', slideId: slide.id, element: takeawayEl });
    chartGeo = { x: contentBox.x + leftW + gap, y: contentBox.y, width: contentBox.width - leftW - gap, height: contentBox.height, rotation: 0 };
  }

  const chartEl = buildChartElement(
    {
      kind: input.kind,
      title: input.title,
      categories: input.categories,
      series: input.series,
      valueTitle: input.valueTitle,
      categoryTitle: input.categoryTitle,
      valueFormat: input.valueFormat,
      labels: input.labels,
      legend: input.legend,
    },
    chartGeo,
    theme,
    freshId,
    input.slideTitle || titleElement?.text || slide.name,
  );
  ops.push({ type: 'addElement', slideId: slide.id, element: chartEl });
  if (header.titleId && bodyId && !slide.layout) {
    ops.push({ type: 'setLayout', slideId: slide.id, layout: { type: 'data', slots: { title: header.titleId, body: bodyId, data: chartEl.id } } });
  }
  const planned = chunkOperations(deck, [{ ops, label: `在“${slide.name}”创建原生${chartKindLabels[input.kind]}` }]);
  return { ...planned, slideId: slide.id, objectId: chartEl.id };
}

export function planTableCreate(
  deck: Deck,
  rawInput: TableCreateInput,
  options: PlanOptions = {},
) {
  const input = tableCreateInputSchema.parse(rawInput);
  const { slide, titleElement, contentBox } = assertSlideTargetAndNonOverwriting(deck, input.slideId, {
    ...options,
    newTitle: input.slideTitle,
    newNotes: input.notes,
    newSource: input.source,
  });
  const theme = themeOptions(deck);
  const freshId = createDeterministicIdFactory(deck, options.seed ?? 'table_create');
  const header = appendHeaderSourceNotesOps(slide, titleElement, theme, freshId, {
    title: input.slideTitle,
    source: input.source,
    notes: input.notes,
  });

  const ops: Operation[] = [...header.ops];
  let tableGeo: Geometry = { ...contentBox, rotation: 0 };
  let bodyId: string | undefined;

  if (input.takeaways?.length && contentBox.width >= 900) {
    const leftW = 308;
    const gap = 28;
    ops.push({
      type: 'addElement',
      slideId: slide.id,
      element: makeCardBackground(freshId('cd'), '表格解读卡片', { x: contentBox.x, y: contentBox.y, width: leftW, height: contentBox.height, rotation: 0 }, theme),
    });
    const takeawayEl = fitParagraphElement({
      id: freshId('bd'),
      name: '数据说明',
      geometry: { x: contentBox.x + 20, y: contentBox.y + 20, width: leftW - 40, height: contentBox.height - 40, rotation: 0 },
      paragraphs: bulletParagraphs(input.takeaways, false, 10),
      theme,
      role: 'text',
      fontSizePt: 19,
      minFontSizePt: 18,
      maxBottom: contentBox.y + contentBox.height - 8,
    });
    bodyId = takeawayEl.id;
    ops.push({ type: 'addElement', slideId: slide.id, element: takeawayEl });
    tableGeo = { x: contentBox.x + leftW + gap, y: contentBox.y, width: contentBox.width - leftW - gap, height: contentBox.height, rotation: 0 };
  }

  const tableEl = buildTableElement(
    { headers: input.headers, rows: input.rows, bandedRows: input.bandedRows, columnWidths: input.columnWidths },
    tableGeo,
    theme,
    freshId,
  );
  ops.push({ type: 'addElement', slideId: slide.id, element: tableEl });
  if (header.titleId && bodyId && !slide.layout) {
    ops.push({ type: 'setLayout', slideId: slide.id, layout: { type: 'data', slots: { title: header.titleId, body: bodyId, data: tableEl.id } } });
  }
  const planned = chunkOperations(deck, [{ ops, label: `在“${slide.name}”创建原生数据表` }]);
  return { ...planned, slideId: slide.id, objectId: tableEl.id };
}

export function planSlideLayout(
  deck: Deck,
  rawInput: SlideLayoutInput,
  options: PlanOptions = {},
) {
  if (options.allowedObjectIds?.length) {
    throw new DocumentError(403, 'AGENT_OBJECT_SCOPE', '当前任务仅限修改所选对象，不能调整整页版式');
  }
  const input = slideLayoutInputSchema.parse(rawInput);
  if (options.allowedSlideIds?.length && !options.allowedSlideIds.includes(input.slideId)) {
    throw new DocumentError(403, 'AGENT_SCOPE', '此页面不在 Agent 授权范围内');
  }
  const slide = deck.slides.find(s => s.id === input.slideId);
  if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面已不存在', { slideId: input.slideId });

  const freshId = createDeterministicIdFactory(deck, options.seed ?? 'slide_layout');
  const theme = themeOptions(deck);
  const groupedIds = new Set((slide.groups ?? []).flatMap(g => g.objectIds));
  const candidateElements = slide.elements.filter(e => !e.locked && !e.hidden && !groupedIds.has(e.id));

  if (input.layout === 'comparison' || input.layout === 'metrics') {
    const texts = candidateElements.filter(e => e.type === 'text' && e.geometry.y < 630);
    const titleEl = (input.slots?.title ? texts.find(e => e.id === input.slots!.title) : undefined)
      ?? texts.find(e => qualityRole(slide, e) === 'title')
      ?? texts[0];
    const bodyTexts = texts.filter(e => e !== titleEl);
    const ops: Operation[] = [];
    if (titleEl) {
      ops.push(
        { type: 'setGeometry', slideId: slide.id, objectId: titleEl.id, geometry: { x: 88, y: 56, width: 1104, height: 88, rotation: 0 } },
        { type: 'setStyle', slideId: slide.id, objectId: titleEl.id, style: { fontSizePt: 34, bold: true, align: 'left', color: theme.colors.heading } },
      );
    }
    if (bodyTexts.length) {
      const count = bodyTexts.length;
      const gap = 28;
      const itemW = (1104 - gap * (count - 1)) / count;
      const topY = 190;
      const boxH = input.layout === 'metrics' ? 280 : 410;
      bodyTexts.forEach((el, idx) => {
        const nextGeo: Geometry = { x: 88 + idx * (itemW + gap), y: topY, width: itemW, height: boxH, rotation: 0 };
        const probe = { ...el, geometry: nextGeo };
        const neededH = Math.max(boxH, Math.min(626 - topY, Math.ceil(layoutText(probe, measureFontText).height) + 8));
        ops.push({ type: 'setGeometry', slideId: slide.id, objectId: el.id, geometry: { ...nextGeo, height: neededH } });
      });
    }
    if (slide.layout) {
      const nextSlots: SlideLayout['slots'] = titleEl && bodyTexts.length >= 2 && input.layout === 'comparison'
        ? { title: titleEl.id, body: bodyTexts[0].id, body2: bodyTexts[1].id }
        : {};
      ops.push({ type: 'setLayout', slideId: slide.id, layout: Object.keys(nextSlots).length ? { type: 'columns', slots: nextSlots } : null });
    }
    const planned = chunkOperations(deck, [{ ops, label: `重排“${slide.name}”为${input.layout === 'metrics' ? '指标并列' : '对比'}版式` }]);
    return { ...planned, slideId: slide.id, layout: input.layout };
  }

  const nativeType: LayoutName = input.layout;
  const specs = layoutSlots[nativeType];
  if (nativeType === 'blank') {
    const ops: Operation[] = slide.layout ? [{ type: 'setLayout', slideId: slide.id, layout: null }] : [];
    const planned = chunkOperations(deck, [{ ops, label: `解除“${slide.name}”占位符版式绑定` }]);
    return { ...planned, slideId: slide.id, layout: nativeType };
  }

  const used = new Set<string>();
  const slots: Record<string, string> = {};
  const texts = candidateElements.filter(e => e.type === 'text' && e.geometry.y < 630);
  const images = candidateElements.filter(e => e.type === 'image');
  const datas = candidateElements.filter(e => e.type === 'chart' || e.type === 'table');

  for (const spec of specs) {
    const explicit = input.slots?.[spec.role];
    if (explicit) {
      used.add(explicit);
      slots[spec.role] = explicit;
      continue;
    }
    const byCurrentRole = candidateElements.find(e => !used.has(e.id) && placeholderRole(slide, e.id) === spec.role);
    if (byCurrentRole) {
      used.add(byCurrentRole.id);
      slots[spec.role] = byCurrentRole.id;
      continue;
    }
    if (spec.kind === 'data') {
      const match = datas.find(e => !used.has(e.id));
      if (!match) {
        throw new DocumentError(422, 'MISSING_DATA_ELEMENT', '页面尚无原生图表或表格，请先用 chart_create 或 table_create 创建数据对象再切换为 data 版式');
      }
      used.add(match.id);
      slots[spec.role] = match.id;
    } else if (spec.kind === 'image') {
      const match = images.find(e => !used.has(e.id));
      if (match) {
        used.add(match.id);
        slots[spec.role] = match.id;
      } else {
        slots[spec.role] = freshId('im');
      }
    } else if (spec.role === 'title') {
      const match = texts.find(e => !used.has(e.id) && qualityRole(slide, e) === 'title') ?? texts.find(e => !used.has(e.id));
      if (match) {
        used.add(match.id);
        slots[spec.role] = match.id;
      } else {
        slots[spec.role] = freshId('ti');
      }
    } else {
      const match = texts.find(e => !used.has(e.id) && qualityRole(slide, e) === 'body') ?? texts.find(e => !used.has(e.id));
      if (match) {
        used.add(match.id);
        slots[spec.role] = match.id;
      } else {
        slots[spec.role] = freshId(spec.role);
      }
    }
  }

  const targetLayout: SlideLayout = { type: nativeType, slots: slots as SlideLayout['slots'] };
  const layoutOps = layoutOperations(deck, slide, targetLayout);
  let probeDeck = applyBatch(deck, { idempotencyKey: 'layout_probe', ops: layoutOps, readSet: dependenciesFor(deck, layoutOps) }, { actorRole: 'agent' }).deck;
  const probeSlide = probeDeck.slides.find(s => s.id === slide.id)!;

  // Ensure re-laid-out existing text boxes do not clip existing text after slot resize.
  const followUpOps: Operation[] = [];
  for (const role of Object.keys(slots) as PlaceholderRole[]) {
    const id = slots[role];
    const afterEl = probeSlide.elements.find(e => e.id === id);
    if (afterEl && afterEl.type === 'text' && afterEl.text.trim()) {
      const measured = layoutText(afterEl, measureFontText);
      if (measured.overflow && afterEl.geometry.y + Math.ceil(measured.height) <= 660) {
        followUpOps.push({ type: 'setGeometry', slideId: slide.id, objectId: id, geometry: { height: Math.ceil(measured.height) + 6 } });
      }
    }
  }

  const groups: { ops: Operation[]; label: string }[] = [{ ops: layoutOps, label: `切换“${slide.name}”版式` }];
  if (followUpOps.length) groups.push({ ops: followUpOps, label: `自适应“${slide.name}”文本框高度` });
  const planned = chunkOperations(deck, groups);
  return { ...planned, slideId: slide.id, layout: nativeType, slots };
}

export function planSlideRepair(
  deck: Deck,
  rawInput: SlideRepairInput,
  options: PlanOptions = {},
) {
  const input = slideRepairInputSchema.parse(rawInput);
  if (input.slideId) {
    if (options.allowedSlideIds?.length && !options.allowedSlideIds.includes(input.slideId)) {
      throw new DocumentError(403, 'AGENT_SCOPE', '此页面不在 Agent 授权范围内');
    }
    if (!deck.slides.some(s => s.id === input.slideId)) {
      throw new DocumentError(410, 'TARGET_DELETED', '目标页面已不存在', { slideId: input.slideId });
    }
  }

  const targetSlideIds = input.slideId
    ? [input.slideId]
    : options.allowedSlideIds?.length
      ? deck.slides.filter(s => options.allowedSlideIds!.includes(s.id)).map(s => s.id)
      : deck.slides.map(s => s.id);

  const scopedView = (d: Deck): Deck => ({
    ...d,
    slides: d.slides.filter(s => targetSlideIds.includes(s.id)),
  });

  const qualityOpts = {
    profile: input.profile,
    objectIds: options.allowedObjectIds ?? undefined,
    measure: measureFontText,
  };

  let working = deck;
  const groups: { ops: Operation[]; label: string }[] = [];
  const fixedIssues: { id: string; kind: string; slideId: string; title: string }[] = [];
  const skippedReasons = new Map<string, string>();
  const requestedSet = input.issueIds?.length ? new Set(input.issueIds) : null;
  const baselineContent = qualityContent(deck);

  for (let pass = 0; pass < 24; pass++) {
    const analysis = diagnoseDeck(scopedView(working), qualityOpts);
    const candidate = analysis.issues.find(issue => {
      if (requestedSet && !requestedSet.has(issue.id)) return false;
      if (skippedReasons.has(issue.id)) return false;
      return issue.repairable;
    });
    if (!candidate) break;

    const repair = planQualityRepair(scopedView(working), candidate.id, qualityOpts);
    if (!repair.ops.length) {
      skippedReasons.set(candidate.id, repair.reason);
      continue;
    }
    const readSet = dependenciesFor(working, repair.ops);
    const next = applyBatch(working, { idempotencyKey: `repair_${pass}`, ops: repair.ops, readSet }, { actorRole: 'agent' }).deck;
    if (qualityContent(next) !== baselineContent) {
      skippedReasons.set(candidate.id, '修复会改动原始文字或数据，已跳过');
      continue;
    }
    working = next;
    groups.push({ ops: repair.ops, label: `修复排版问题：${candidate.title}` });
    fixedIssues.push({ id: candidate.id, kind: candidate.kind, slideId: candidate.slideId, title: candidate.title });
  }

  const finalAnalysis = diagnoseDeck(scopedView(working), qualityOpts);
  const remainingIssues: QualityIssue[] = finalAnalysis.issues.filter(i => !requestedSet || requestedSet.has(i.id));
  const manualIssues = remainingIssues
    .filter(i => !i.repairable || skippedReasons.has(i.id))
    .map(i => ({
      id: i.id,
      kind: i.kind,
      severity: i.severity,
      slideId: i.slideId,
      title: i.title,
      reason: skippedReasons.get(i.id) ?? i.recommendation,
    }));

  const planned = chunkOperations(deck, groups);
  return {
    ...planned,
    fixedCount: fixedIssues.length,
    fixedIssues,
    remainingCount: remainingIssues.length,
    remainingIssues: remainingIssues.slice(0, 40),
    manualIssues: manualIssues.slice(0, 40),
    contentPreserved: qualityContent(planned.deck) === baselineContent,
  };
}

export type ReviewFindingKind =
  | 'page-count'
  | 'missing-source'
  | 'missing-notes'
  | 'empty-content'
  | 'duplicate-content'
  | 'data-sum-mismatch'
  | 'layout-warning'
  | 'quality-issue';

export type ReviewFinding = {
  id: string;
  kind: ReviewFindingKind;
  severity: 'error' | 'warning' | 'advice';
  slideId?: string;
  objectIds?: string[];
  title: string;
  evidence: string;
  recommendation: string;
};

type ParsedNumber = { value: number; isPercent: boolean; decimals: number; unit: string };

function parseNumericCell(raw: string): ParsedNumber | null {
  const cleaned = raw.trim().replace(/^[¥$€£]\s*/, '');
  if (!cleaned || /^[-—–/\\]+$|^n\/?a$/i.test(cleaned)) return null;
  const match = /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?)\s*(%|％|万|亿|元|千元|万元|亿元|万吨|亿吨|人|户|台|件|次|个)?$/.exec(cleaned);
  if (!match) return null;
  const num = Number(match[1].replaceAll(',', ''));
  if (!Number.isFinite(num)) return null;
  const rawUnit = match[3] ?? '';
  const unit = rawUnit === '％' ? '%' : rawUnit;
  return {
    value: num,
    isPercent: unit === '%',
    decimals: match[2]?.length ?? 0,
    unit,
  };
}

const nonAdditiveMetricPattern =
  /同比|环比|增速|增幅|降幅|涨幅|跌幅|涨跌|(?<!功|市占|占有)率|进度|单价|均价|平均|均值|中位|排名|得分|评分|满意度|系数|倍数|百分点|\b(?:ROI|CAGR|YoY|MoM|QoQ|Rate|Ratio|Margin|Yield|Avg|Average|Median|Rank|Index|Score)\b/i;
const nonAdditiveColumnPattern =
  /同比|环比|增速|增幅|降幅|涨幅|跌幅|涨跌|(?<!功|市占|占有)率|进度|单价|均价|平均|均值|中位|排名|序号|编号|年份|日期|时间|^(?:统计|所属)?(?:季度|月份)$|得分|评分|满意度|系数|倍数|百分点|\b(?:ROI|CAGR|YoY|MoM|QoQ|Rate|Ratio|Margin|Yield|Avg|Average|Median|Rank|Index|Score)\b/i;
const labelUnitSuffixSrc = String.raw`(?:\s*[(（\[【][^)\]）】]*[)）\]】]|\s*[/／]\s*[\u4e00-\u9fa5A-Za-z%％]+)?`;
const subtotalLabelPattern = new RegExp(
  String.raw`^(?:小计|分项小计|阶段小计|区域小计|部门小计|类别小计|sub-?total)${labelUnitSuffixSrc}$|小计${labelUnitSuffixSrc}$`,
  'i',
);
const grandTotalLabelPattern = new RegExp(
  String.raw`^(?:合计|总计|总额|总量|汇总|全口径合计|全年合计|年度合计|年度总计|总和|total|grand\s*total|sum)${labelUnitSuffixSrc}$|(?:^|[^小])(?:合计|总计)${labelUnitSuffixSrc}$`,
  'i',
);

function checkTableReconciliation(slide: Slide, element: Element): ReviewFinding[] {
  const table = element.table;
  if (!table || table.rows.length < 2 || table.columns.length < 2) return [];
  const findings: ReviewFinding[] = [];
  const headerRows = table.options.headerRows;
  const headers = headerRows > 0 ? table.rows[0].cells.map(c => c.text.trim()) : table.columns.map((_, i) => `列${i + 1}`);
  const dataStart = headerRows;

  // 1. Vertical subtotal & grand total check per additive numeric column
  for (let col = 1; col < table.columns.length; col++) {
    const colHeader = headers[col] || `第 ${col + 1} 列`;
    if (nonAdditiveColumnPattern.test(colHeader)) continue;

    let segmentLeaves: ParsedNumber[] = [];
    let allLeaves: ParsedNumber[] = [];
    let standaloneSubtotals: ParsedNumber[] = [];

    for (let row = dataStart; row < table.rows.length; row++) {
      const label = table.rows[row].cells[0]?.text.trim() ?? '';
      const cellText = table.rows[row].cells[col]?.text.trim() ?? '';
      const parsed = parseNumericCell(cellText);
      const isSub = subtotalLabelPattern.test(label);
      const isGrand = !isSub && grandTotalLabelPattern.test(label);

      if (isSub) {
        if (parsed && segmentLeaves.length >= 1) {
          const units = new Set(segmentLeaves.map(v => v.unit));
          if (units.size <= 1 && segmentLeaves[0].isPercent === parsed.isPercent && (!parsed.unit || units.has(parsed.unit) || units.has(''))) {
            const sum = segmentLeaves.reduce((s, v) => s + v.value, 0);
            const maxDec = Math.max(parsed.decimals, ...segmentLeaves.map(v => v.decimals));
            const tol = Math.max(0.05, 1.5 * Math.pow(10, -maxDec));
            if (Math.abs(sum - parsed.value) > tol) {
              findings.push({
                id: `data-sum-mismatch:${slide.id}:${element.id}:row_${row}_col_${col}`,
                kind: 'data-sum-mismatch',
                severity: 'error',
                slideId: slide.id,
                objectIds: [element.id],
                title: '表格小计与分项之和不一致',
                evidence: `“${colHeader}”列在“${label}”（第 ${row + 1} 行）标称值为 ${cellText}，但上方分项加总为 ${Number(sum.toFixed(Math.max(2, maxDec)))}${parsed.unit}。`,
                recommendation: '请核对原始数据口径，修正分项数值或小计结果，如含四舍五入差异请在备注或来源中说明。',
              });
            }
          }
          segmentLeaves = [];
        } else if (parsed && segmentLeaves.length === 0) {
          standaloneSubtotals.push(parsed);
        }
      } else if (isGrand) {
        const pool = allLeaves.length > 0 ? [...allLeaves, ...standaloneSubtotals] : standaloneSubtotals;
        if (parsed && pool.length >= 2) {
          const units = new Set(pool.map(v => v.unit));
          if (units.size <= 1 && pool[0].isPercent === parsed.isPercent && (!parsed.unit || units.has(parsed.unit) || units.has(''))) {
            const sum = pool.reduce((s, v) => s + v.value, 0);
            const maxDec = Math.max(parsed.decimals, ...pool.map(v => v.decimals));
            const tol = parsed.isPercent ? Math.max(0.25, 2 * Math.pow(10, -maxDec)) : Math.max(0.05, 1.5 * Math.pow(10, -maxDec));
            if (Math.abs(sum - parsed.value) > tol) {
              findings.push({
                id: `data-sum-mismatch:${slide.id}:${element.id}:total_${row}_col_${col}`,
                kind: 'data-sum-mismatch',
                severity: 'error',
                slideId: slide.id,
                objectIds: [element.id],
                title: '表格合计与分项/小计之和不一致',
                evidence: `“${colHeader}”列在“${label}”（第 ${row + 1} 行）标称值为 ${cellText}，但分项加总为 ${Number(sum.toFixed(Math.max(2, maxDec)))}${parsed.unit}。`,
                recommendation: '请核对分项、小计与合计数值是否一致，避免汇报数据前后矛盾。',
              });
            }
          }
        }
        segmentLeaves = [];
      } else if (parsed) {
        segmentLeaves.push(parsed);
        allLeaves.push(parsed);
      }
    }
  }

  // 2. Horizontal total column check (supports total/subtotal columns even when followed by YoY/rate/share columns)
  let segmentAdditiveCols: number[] = [];
  const allLeafAdditiveCols: number[] = [];
  let seenHorizontalGrandTotal = false;

  for (let col = 1; col < table.columns.length; col++) {
    const colHeader = headers[col] ?? '';
    const isSubCol = subtotalLabelPattern.test(colHeader);
    const isGrandCol = !isSubCol && grandTotalLabelPattern.test(colHeader);

    if (isSubCol || isGrandCol) {
      const additiveCols = isSubCol || seenHorizontalGrandTotal ? segmentAdditiveCols : allLeafAdditiveCols;
      if (additiveCols.length >= 2) {
        for (let row = dataStart; row < table.rows.length; row++) {
          const rawTotalText = table.rows[row].cells[col]?.text ?? '';
          const totalCell = parseNumericCell(rawTotalText);
          if (!totalCell) continue;
          const parts = additiveCols.map(c => parseNumericCell(table.rows[row].cells[c]?.text ?? ''));
          if (parts.some(p => p === null)) continue;
          const validParts = parts as ParsedNumber[];
          const units = new Set(validParts.map(p => p.unit));
          if (units.size > 1) continue;
          if (validParts[0].isPercent !== totalCell.isPercent) continue;
          if (totalCell.unit && !units.has(totalCell.unit) && !units.has('')) continue;
          const sum = validParts.reduce((s, p) => s + p.value, 0);
          const maxDec = Math.max(totalCell.decimals, ...validParts.map(p => p.decimals));
          const tol = Math.max(0.05, 1.5 * Math.pow(10, -maxDec));
          if (Math.abs(sum - totalCell.value) > tol) {
            const rowName = table.rows[row].cells[0]?.text.trim() || `第 ${row + 1} 行`;
            findings.push({
              id: `data-sum-mismatch:${slide.id}:${element.id}:hrow_${row}_col_${col}`,
              kind: 'data-sum-mismatch',
              severity: 'error',
              slideId: slide.id,
              objectIds: [element.id],
              title: '表格横向行合计与各列之和不一致',
              evidence: `“${rowName}”在“${colHeader}”列标称为 ${rawTotalText.trim()}，但横向各分项列加总为 ${Number(sum.toFixed(Math.max(2, maxDec)))}${totalCell.unit}。`,
              recommendation: '请检查该行各列数据与横向合计列是否口径一致。',
            });
          }
        }
      }
      segmentAdditiveCols = [];
      if (isGrandCol) seenHorizontalGrandTotal = true;
    } else if (!nonAdditiveColumnPattern.test(colHeader) && !/占比|份额|比例|比重|%|％|备注|说明|口径/.test(colHeader)) {
      segmentAdditiveCols.push(col);
      allLeafAdditiveCols.push(col);
    }
  }

  return findings;
}

type StatedSlideTotal = {
  raw: string;
  value: number;
  unit: string;
  decimals: number;
  objectIds: string[];
};

const partialSubsetPrefixPattern = /(?:与|和|及|、|上半[年季]|下半[年季]|前[一二三两1-3]季)/;

function isStandaloneTotalLabel(rawLabel: string): boolean {
  const trimmed = rawLabel.trim();
  if (!trimmed || trimmed.length > 36 || /[\r\n]/.test(trimmed)) return false;
  if (/[%％]|百分比|百分点|占比|份额|比重|比例/.test(trimmed)) return false;
  if (nonAdditiveMetricPattern.test(trimmed)) return false;
  if (partialSubsetPrefixPattern.test(trimmed)) return false;
  const stripped = trimmed
    .replace(/[：:]\s*$/, '')
    .replace(/^(?:19|20)\d{2}\s*年?\s*/, '')
    .replace(/\s*(?:[(（\[【][^)\]）】]*[)）\]】]|[/／]\s*[\u4e00-\u9fa5A-Za-z]+)\s*$/, '')
    .trim();
  if (!stripped || /\d/.test(stripped)) return false;
  if (/小计|sub-?total/i.test(stripped)) return false;
  return (
    /^(?:[\u4e00-\u9fa5]{0,12})?(?:合计|总计|总额|总量|汇总|总和)(?:金额|数值|规模|收入|营收|产值|销量|产量|投资|预算|支出|成本)?$/i.test(stripped) ||
    /^(?:grand\s*total|annual\s+total|full[- ]year\s+total|total|sum)$/i.test(stripped)
  );
}

function parseStandaloneTotalValue(rawVal: string): ParsedNumber | null {
  const trimmed = rawVal.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\s+/g, ' ');
  if (/^[+-]/.test(normalized) || /[%％]|百分点|倍/.test(normalized)) return null;
  const parsed = parseNumericCell(normalized);
  if (!parsed || parsed.isPercent) return null;
  return parsed;
}

function boxGap(a: Pick<Geometry, 'x' | 'y' | 'width' | 'height'>, b: Pick<Geometry, 'x' | 'y' | 'width' | 'height'>): { gapX: number; gapY: number; edgeDist: number; score: number } {
  const gapX = Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width));
  const gapY = Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height));
  const edgeDist = Math.hypot(gapX, gapY);
  const aCx = a.x + a.width / 2;
  const aCy = a.y + a.height / 2;
  const bCx = b.x + b.width / 2;
  const bCy = b.y + b.height / 2;
  const alignPenalty = gapY >= gapX ? Math.abs(aCx - bCx) * 0.15 : Math.abs(aCy - bCy) * 0.15;
  return { gapX, gapY, edgeDist, score: edgeDist + alignPenalty };
}

function collectStatedSlideTotals(slide: Slide, visible: Element[]): StatedSlideTotal[] {
  const sourceCaptionPattern = /^(?:数据来源|资料来源|来源|出处|参考|统计口径|source)\s*[：:]/i;
  const textEls = visible.filter(e => e.type === 'text' && e.text.trim().length > 0 && !sourceCaptionPattern.test(e.text.trim()));
  const statedTotals: StatedSlideTotal[] = [];

  const inlineTotalRegex =
    /([^\n，。；,;：:]{0,16}?)(合计|总计|总额|总量)(?:\s*[(（\[【]([^)\]）】]*)[)）\]】])?\s*(?:[：:约为达是]|共计|达到)?\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?)\s*(%|％|个?百分点|万|亿|元|千元|万元|亿元|万吨|亿吨|倍)?/g;

  for (const el of textEls) {
    let matchedInElement = false;
    for (const line of el.text.split(/\r?\n/)) {
      for (const m of line.matchAll(inlineTotalRegex)) {
        const prefix = m[1] ?? '';
        const keyword = m[2] ?? '';
        const parenUnit = m[3] ?? '';
        const numStr = m[4] ?? '';
        const decimals = m[5]?.length ?? 0;
        const unit = m[6] ?? '';
        const tail = line.slice((m.index ?? 0) + m[0].length);

        if (/^\+/.test(numStr)) continue;
        if (/[%％]|百分点|倍/.test(unit) || /^\s*(?:%|％|个?百分点|倍)/.test(tail)) continue;
        const labelContext = `${prefix}${keyword}${parenUnit ? `(${parenUnit})` : ''}`;
        if (/[%％]|百分比|百分点|占比|份额|比重|比例/.test(labelContext)) continue;
        if (nonAdditiveMetricPattern.test(labelContext)) continue;
        if (partialSubsetPrefixPattern.test(prefix)) continue;

        const value = Number(numStr.replaceAll(',', ''));
        if (!Number.isFinite(value)) continue;
        statedTotals.push({
          raw: m[0].trim(),
          value,
          unit: unit || parenUnit.trim(),
          decimals,
          objectIds: [el.id],
        });
        matchedInElement = true;
      }
    }

    if (!matchedInElement) {
      const lines = el.text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (lines.length >= 2 && lines.length <= 4) {
        for (let i = 0; i < lines.length; i++) {
          if (!isStandaloneTotalLabel(lines[i])) continue;
          const nextParsed = i + 1 < lines.length ? parseStandaloneTotalValue(lines[i + 1]) : null;
          const prevParsed = !nextParsed && i > 0 ? parseStandaloneTotalValue(lines[i - 1]) : null;
          const chosen = nextParsed ?? prevParsed;
          const chosenText = nextParsed ? lines[i + 1] : i > 0 ? lines[i - 1] : '';
          if (chosen) {
            statedTotals.push({
              raw: `${lines[i]} ${chosenText}`,
              value: chosen.value,
              unit: chosen.unit,
              decimals: chosen.decimals,
              objectIds: [el.id],
            });
            break;
          }
        }
      }
    }
  }

  // Pair standalone total label text boxes (e.g. “全年合计（万元）”) with nearby standalone numeric text boxes (e.g. “585”).
  const totalLabelEls = textEls.filter(el => isStandaloneTotalLabel(el.text));
  if (totalLabelEls.length > 0) {
    const numericEls = textEls
      .map(el => ({
        el,
        parsed: parseStandaloneTotalValue(el.text),
        bounds: geometryBounds(resolveGeometry(slide, el)),
      }))
      .filter((x): x is { el: Element; parsed: ParsedNumber; bounds: Geometry } => x.parsed !== null);

    const competingMetricLabelBounds = textEls
      .filter(el => {
        const t = el.text.trim();
        if (!t || t.length > 36 || /[\r\n]/.test(t)) return false;
        if (totalLabelEls.includes(el) || numericEls.some(n => n.el.id === el.id)) return false;
        return (
          nonAdditiveMetricPattern.test(t) ||
          /[%％]|百分比|百分点|占比|份额|比重|比例/.test(t) ||
          /目标|预算|上年|去年|同期|基线|计划|小计|上半|下半/.test(t) ||
          /[(（\[【][^)\]）】]+[)）\]】]/.test(t)
        );
      })
      .map(el => geometryBounds(resolveGeometry(slide, el)));

    const shareGroup = (aId: string, bId: string): boolean =>
      Boolean(slide.groups?.some(g => g.objectIds.includes(aId) && g.objectIds.includes(bId)));

    for (const labelEl of totalLabelEls) {
      const labelBounds = geometryBounds(resolveGeometry(slide, labelEl));
      let best: { cand: (typeof numericEls)[number]; rankScore: number } | null = null;

      for (const cand of numericEls) {
        if (cand.el.id === labelEl.id) continue;
        const { gapX, gapY, edgeDist, score } = boxGap(labelBounds, cand.bounds);
        const inGroup = shareGroup(labelEl.id, cand.el.id);
        const isNearby = inGroup || (gapX <= 80 && gapY <= 180) || (gapY <= 48 && gapX <= 280);
        if (!isNearby) continue;
        if (!inGroup && competingMetricLabelBounds.some(cb => boxGap(cb, cand.bounds).edgeDist + 8 < edgeDist)) {
          continue;
        }
        const rankScore = inGroup ? score - 200 : score;
        if (!best || rankScore < best.rankScore) {
          best = { cand, rankScore };
        }
      }

      if (best) {
        statedTotals.push({
          raw: `${labelEl.text.trim()} ${best.cand.el.text.trim().replace(/\s+/g, ' ')}`,
          value: best.cand.parsed.value,
          unit: best.cand.parsed.unit,
          decimals: best.cand.parsed.decimals,
          objectIds: [labelEl.id, best.cand.el.id],
        });
      }
    }
  }

  return statedTotals;
}

function checkChartAndSlideTotals(slide: Slide): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const visible = slide.elements.filter(e => !e.hidden);
  const chartEls = visible.filter(e => Boolean(e.chart));
  const hasTable = visible.some(e => Boolean(e.table));
  const statedTotals = chartEls.length === 1 && !hasTable ? collectStatedSlideTotals(slide, visible) : [];

  for (const el of chartEls) {
    const chart = el.chart!;
    if (chart.options.kind === 'pie' && chart.series.length === 1) {
      const vals = chart.series[0].values;
      const sum = vals.reduce((s, v) => s + v, 0);
      const looksLikePercent = (/%|占比|份额|比例/.test(chart.options.title + (chart.options.valueFormat ?? '')) || vals.every(v => v <= 100)) && sum > 85 && sum < 115;
      if (looksLikePercent && Math.abs(sum - 100) > 0.6) {
        findings.push({
          id: `data-sum-mismatch:${slide.id}:${el.id}:pie_percent`,
          kind: 'data-sum-mismatch',
          severity: 'warning',
          slideId: slide.id,
          objectIds: [el.id],
          title: '饼图百分比份额加总偏离 100%',
          evidence: `饼图“${chart.options.title}”各分类数值之和为 ${Number(sum.toFixed(2))}，与 100% 存在偏差。`,
          recommendation: '确认饼图各分项是否遗漏“其他”项或存在百分比加总错误。',
        });
      }
    }
    if (
      ['bar', 'horizontalBar', 'line', 'pie'].includes(chart.options.kind) &&
      chart.series.length === 1 &&
      chart.categories.length >= 2 &&
      statedTotals.length >= 1 &&
      !hasTable
    ) {
      const seriesAndAxisMeta = [
        chart.series[0].name,
        chart.options.valueTitle ?? '',
        chart.options.valueFormat ?? '',
      ].join(' ');
      const hasExplicitAdditiveUnit = /(?:万元|亿元|千元|万吨|亿吨|万|亿|元|人|户|台|件|次|个)/.test(seriesAndAxisMeta);
      const seriesIsRateOrPercent =
        nonAdditiveMetricPattern.test(seriesAndAxisMeta) ||
        /[%％]|百分比/.test(seriesAndAxisMeta) ||
        (chart.options.kind !== 'pie' && /占比|份额|比例|比重/.test(seriesAndAxisMeta));
      const titleIsRateOrPercent =
        !hasExplicitAdditiveUnit &&
        (nonAdditiveMetricPattern.test(chart.options.title) ||
          /[%％]|百分比/.test(chart.options.title) ||
          (chart.options.kind !== 'pie' && /占比|份额|比例|比重/.test(chart.options.title)));

      if (!seriesIsRateOrPercent && !titleIsRateOrPercent) {
        const sum = chart.series[0].values.reduce((s, v) => s + v, 0);
        const anyMatches = statedTotals.some(s => {
          const tol = Math.max(0.1, 1.5 * Math.pow(10, -s.decimals));
          return Math.abs(sum - s.value) <= tol;
        });
        if (!anyMatches && sum > 0) {
          // Flag when values are in the same order of magnitude (e.g. within 50% of stated total) yet do not equal it.
          const stated = statedTotals.find(s => {
            const tol = Math.max(0.1, 1.5 * Math.pow(10, -s.decimals));
            return s.value > 0 && Math.abs(sum - s.value) > tol && sum / s.value > 0.5 && sum / s.value < 1.8;
          });
          if (stated) {
            findings.push({
              id: `data-sum-mismatch:${slide.id}:${el.id}:stated_total`,
              kind: 'data-sum-mismatch',
              severity: 'error',
              slideId: slide.id,
              objectIds: [...new Set([el.id, ...stated.objectIds])],
              title: '页面文案合计与图表分项加总不一致',
              evidence: `页面文案表述“${stated.raw.trim()}”，但图表“${chart.options.title}”各分项加总为 ${Number(sum.toFixed(2))}。`,
              recommendation: '请核对页面正文结论中的总计数与图表各分类数值之和是否一致。',
            });
          }
        }
      }
    }
  }
  return findings;
}

function slideHasSource(deck: Deck, slide: Slide): boolean {
  if (deck.footer?.text && /(?:来源|出处|统计|source)/i.test(deck.footer.text)) return true;
  const sourceRegex = /(?:数据来源|资料来源|来源|出处|参考|统计口径|source)\s*[：:]/i;
  if (slide.notes && sourceRegex.test(slide.notes)) return true;
  return slide.elements.some(e => !e.hidden && e.type === 'text' && (sourceRegex.test(e.text) || (e.geometry.y >= 630 && e.text.trim().length >= 3)));
}

function isStructuralSlide(deck: Deck, slide: Slide, index: number): boolean {
  if (slide.layout && ['title', 'closing', 'section', 'agenda'].includes(slide.layout.type)) return true;
  if (slide.elements.some(e => e.name.startsWith('目录条目') || e.name.startsWith('目录卡片') || e.name === '章节编号')) return true;
  if (index === 0 && slide.elements.filter(e => e.type === 'text' && e.text.trim()).length <= 4 && !slide.elements.some(e => e.chart || e.table)) return true;
  return false;
}

function collectFindingsForDeck(deck: Deck, input: PresentationReviewInput): ReviewFinding[] {
  const findings: ReviewFinding[] = [];

  if (input.expectedPages !== undefined && deck.slides.length !== input.expectedPages) {
    findings.push({
      id: `page-count:deck:expected_${input.expectedPages}`,
      kind: 'page-count',
      severity: 'error',
      title: '页面数量与要求不一致',
      evidence: `当前范围内共 ${deck.slides.length} 页，要求页数为 ${input.expectedPages} 页。`,
      recommendation: deck.slides.length < input.expectedPages ? '补充缺失的专题页面以达到要求页数。' : '合并或精简超出要求数量的页面。',
    });
  }

  const seenTitles = new Map<string, string>();
  const seenSlideSignatures = new Map<string, string>();
  const stubRegex = /^(?:todo|tbd|待补充|待填写|此处填写|示例文本|占位文字|lorem ipsum)$/i;

  deck.slides.forEach((slide, index) => {
    const visible = slide.elements.filter(e => !e.hidden);
    if (visible.length === 0) {
      findings.push({
        id: `empty-content:${slide.id}:blank_slide`,
        kind: 'empty-content',
        severity: 'error',
        slideId: slide.id,
        title: '空白页面尚未填充内容',
        evidence: `第 ${index + 1} 页（${slide.name}）没有任何可见对象。`,
        recommendation: '复用该空白页填入真实内容，或由用户确认删除多余空白页。',
      });
      return;
    }

    const structural = isStructuralSlide(deck, slide, index);
    const hasDataOrNumbers = visible.some(e => Boolean(e.chart || e.table) || (e.type === 'text' && /\d+(?:\.\d+)?\s*(?:%|万|亿|元|倍)/.test(e.text)));

    if (input.requireNotes && (!slide.notes || slide.notes.trim().length < 4)) {
      findings.push({
        id: `missing-notes:${slide.id}`,
        kind: 'missing-notes',
        severity: 'warning',
        slideId: slide.id,
        title: '缺少演讲者备注',
        evidence: `第 ${index + 1} 页（${slide.name}）备注为空或过短。`,
        recommendation: '补充本页核心讲述口径、过渡衔接与补充背景备注。',
      });
    }

    if (input.requireSource && !structural && !slideHasSource(deck, slide)) {
      findings.push({
        id: `missing-source:${slide.id}`,
        kind: 'missing-source',
        severity: hasDataOrNumbers ? 'error' : 'warning',
        slideId: slide.id,
        title: hasDataOrNumbers ? '数据/指标页缺少明确来源' : '内容页未标注来源或口径',
        evidence: `第 ${index + 1} 页（${slide.name}）未检测到“来源：…”标注或口径说明。`,
        recommendation: '在页脚来源区或备注中明确标出真实数据出处、统计周期或材料来源，切勿编造出处。',
      });
    }

    const titles = visible.filter(e => e.type === 'text' && e.text.trim() && qualityRole(slide, e) === 'title');
    const normTitle = titles[0]?.text.trim().replace(/\s+/g, ' ').toLowerCase();
    if (normTitle) {
      const prevSlideId = seenTitles.get(normTitle);
      if (prevSlideId) {
        findings.push({
          id: `duplicate-content:${slide.id}:title`,
          kind: 'duplicate-content',
          severity: 'warning',
          slideId: slide.id,
          objectIds: [titles[0].id],
          title: '跨页标题重复',
          evidence: `本页标题“${titles[0].text.trim().slice(0, 60)}”与前面页面（${prevSlideId}）完全相同。`,
          recommendation: '为每页提炼区分度明确的结论型标题（或添加“（续）”/具体维度）。',
        });
      } else {
        seenTitles.set(normTitle, slide.id);
      }
    }

    const bodyLines: string[] = [];
    const seenBulletsOnSlide = new Set<string>();
    for (const el of visible) {
      if (el.type === 'text') {
        const trimmed = el.text.trim();
        if (!trimmed) {
          findings.push({
            id: `empty-content:${slide.id}:${el.id}:empty_text`,
            kind: 'empty-content',
            severity: 'warning',
            slideId: slide.id,
            objectIds: [el.id],
            title: '存在空白文本框',
            evidence: `文本框“${el.name}”内容为空。`,
            recommendation: '填入实际文字或移除未使用的空占位框。',
          });
        } else if (stubRegex.test(trimmed)) {
          findings.push({
            id: `empty-content:${slide.id}:${el.id}:stub_text`,
            kind: 'empty-content',
            severity: 'error',
            slideId: slide.id,
            objectIds: [el.id],
            title: '存在未完成的占位草稿字样',
            evidence: `对象“${el.name}”内容仍为“${trimmed}”。`,
            recommendation: '替换为核实后的正式内容。',
          });
        } else if (el !== titles[0] && el.geometry.y < 630) {
          for (const line of trimmed.split(/\r?\n/).map(l => l.trim()).filter(l => l.length >= 6)) {
            const normLine = line.replace(/\s+/g, ' ').toLowerCase();
            if (seenBulletsOnSlide.has(normLine)) {
              findings.push({
                id: `duplicate-content:${slide.id}:${el.id}:bullet`,
                kind: 'duplicate-content',
                severity: 'warning',
                slideId: slide.id,
                objectIds: [el.id],
                title: '页内要点文字重复',
                evidence: `要点“${line.slice(0, 50)}”在同一页重复出现。`,
                recommendation: '合并或删除重复表述。',
              });
            }
            seenBulletsOnSlide.add(normLine);
            bodyLines.push(normLine);
          }
        }
      } else if (el.type === 'image' && (el.emptyImage || !el.assetId)) {
        findings.push({
          id: `empty-content:${slide.id}:${el.id}:empty_image`,
          kind: 'empty-content',
          severity: 'advice',
          slideId: slide.id,
          objectIds: [el.id],
          title: '存在待填入真实图片的空图框',
          evidence: `图片框“${el.name}”尚未绑定图片资产（emptyImage）。`,
          recommendation: '由用户上传或指定已授权的真实图片 assetId，禁止编造素材 ID。',
        });
      } else if (el.table) {
        const dataRows = el.table.rows.slice(el.table.options.headerRows);
        if (dataRows.length > 0 && dataRows.every(r => r.cells.every(c => !c.text.trim()))) {
          findings.push({
            id: `empty-content:${slide.id}:${el.id}:empty_table`,
            kind: 'empty-content',
            severity: 'error',
            slideId: slide.id,
            objectIds: [el.id],
            title: '表格数据单元格全部为空',
            evidence: `表格“${el.name}”有 ${dataRows.length} 行数据行但均无文字。`,
            recommendation: '填入真实表格数据或改用文字版式。',
          });
        }
        findings.push(...checkTableReconciliation(slide, el));
      }
    }

    if (bodyLines.length >= 2) {
      const signature = `${normTitle ?? ''}||${bodyLines.join('|')}`;
      const prevBodySlide = seenSlideSignatures.get(signature);
      if (prevBodySlide) {
        findings.push({
          id: `duplicate-content:${slide.id}:slide_body`,
          kind: 'duplicate-content',
          severity: 'error',
          slideId: slide.id,
          title: '整页内容与前页重复',
          evidence: `第 ${index + 1} 页与页面 ${prevBodySlide} 的标题和正文要点完全重复。`,
          recommendation: '检查是否由重复请求或拆页失误产生，保留一页并深化另一页内容。',
        });
      } else {
        seenSlideSignatures.set(signature, slide.id);
      }
    }

    findings.push(...checkChartAndSlideTotals(slide));
  });

  for (const w of layoutWarnings(deck, measureFontText)) {
    findings.push({
      id: `layout-warning:${w.slideId}:${w.objectId}:${w.cellId ?? 'box'}`,
      kind: 'layout-warning',
      severity: 'error',
      slideId: w.slideId,
      objectIds: [w.objectId],
      title: '排版溢出或越界警告',
      evidence: w.message,
      recommendation: '可调用 slide_repair 自动调整尺寸/字号，或精简文字。',
    });
  }

  const quality = diagnoseDeck(deck, { profile: input.profile, measure: measureFontText });
  for (const q of quality.issues) {
    if (q.kind === 'text-overflow' || q.kind === 'out-of-bounds') continue; // Already captured with cell detail via layoutWarnings
    findings.push({
      id: `quality:${q.id}`,
      kind: 'quality-issue',
      severity: q.severity === 'error' ? 'error' : 'advice',
      slideId: q.slideId,
      objectIds: q.objectIds,
      title: q.title,
      evidence: q.evidence,
      recommendation: q.recommendation,
    });
  }

  return findings;
}

export const manualReviewLimitations = [
  '外部事实真实性、引用来源原文准确性与最新业务统计口径无法由工具自动证实，须人工核对原始材料。',
  '演讲叙事张力、受众语境措辞、品牌视觉审美及配图语义契合度需人工审阅。',
  '网页草稿预览不等同于最终放映环境，导出 PowerPoint/WPS/PDF 后的跨端字体与分页表现需人工确认。',
  '所有 Agent 写入均停留在待审草稿（Proposal），不会直接提交正式稿，须经用户在网页批准或按其自动合入策略生效。',
] as const;

export function reviewPresentation(
  deck: Deck,
  rawInput: Partial<PresentationReviewInput> = {},
  baselineDeck?: Deck,
) {
  const input = presentationReviewInputSchema.parse(rawInput);
  const currentFindings = collectFindingsForDeck(deck, input);

  // Exclude deck-wide expectedPages check when evaluating an untouched 1-page baseline against a multi-page target.
  const baselineFindings = baselineDeck
    ? collectFindingsForDeck(baselineDeck, { ...input, expectedPages: undefined })
    : null;

  const baselineIds = new Set((baselineFindings ?? []).map(f => f.id));
  const currentIds = new Set(currentFindings.map(f => f.id));

  const introduced = baselineDeck ? currentFindings.filter(f => !baselineIds.has(f.id)) : [];
  const existing = baselineDeck ? currentFindings.filter(f => baselineIds.has(f.id)) : currentFindings;
  const resolved = baselineDeck ? (baselineFindings ?? []).filter(f => !currentIds.has(f.id)) : [];

  const slidesWithNotes = deck.slides.filter(s => Boolean(s.notes?.trim())).length;
  const slidesWithSource = deck.slides.filter(s => slideHasSource(deck, s)).length;
  const nativeCharts = deck.slides.reduce((n, s) => n + s.elements.filter(e => Boolean(e.chart)).length, 0);
  const nativeTables = deck.slides.reduce((n, s) => n + s.elements.filter(e => Boolean(e.table)).length, 0);
  const nativeArrows = deck.slides.reduce((n, s) => n + s.elements.filter(e => e.type === 'line' && Boolean(e.connector?.endArrow || e.connector?.startArrow)).length, 0);

  const errorCount = currentFindings.filter(f => f.severity === 'error').length;
  const warningCount = currentFindings.filter(f => f.severity === 'warning').length;
  const adviceCount = currentFindings.filter(f => f.severity === 'advice').length;

  return {
    mode: baselineDeck ? ('draft_vs_formal' as const) : ('formal' as const),
    passed: errorCount === 0 && warningCount === 0,
    summary: {
      slideCount: deck.slides.length,
      expectedPages: input.expectedPages ?? null,
      pageCountMatched: input.expectedPages === undefined ? true : deck.slides.length === input.expectedPages,
      slidesWithNotes,
      slidesWithSource,
      nativeCharts,
      nativeTables,
      nativeArrows,
      counts: {
        total: currentFindings.length,
        errors: errorCount,
        warnings: warningCount,
        advice: adviceCount,
        introduced: introduced.length,
        existing: existing.length,
        resolved: resolved.length,
      },
    },
    introduced: introduced.slice(0, 80),
    existing: existing.slice(0, 80),
    resolved: resolved.slice(0, 60),
    manualReviewLimitations: [...manualReviewLimitations],
  };
}
