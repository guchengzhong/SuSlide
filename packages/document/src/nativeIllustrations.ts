import { z } from 'zod';
import { anchorPoint, lineGeometry, type Anchor, type Endpoint, type Point } from './connectors.ts';
import {
  defaultStyle,
  DocumentError,
  makeElement,
  type ElementInput,
  type GroupInput,
  type Style,
} from './index.ts';
import { contrastRatio } from './quality.ts';
import { layoutText } from './text.ts';
import type { Theme } from './theme.ts';

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, '颜色须为 #RRGGBB 六位十六进制格式');

export const nativeIconIds = [
  'icon-chip',
  'icon-storage',
  'icon-cloud',
  'icon-data',
  'icon-document',
  'icon-experiment',
  'icon-network',
  'icon-atom',
  'icon-microscope',
  'icon-layers',
  'icon-workflow',
  'icon-shield',
  'icon-target',
  'icon-terminal',
  'icon-chart-pie',
  'icon-globe',
] as const;

export const nativeResearchDiagramIds = [
  'diagram-cache-hierarchy',
  'diagram-pipeline-5stage',
  'diagram-transformer-attention',
  'diagram-experiment-control',
  'diagram-closed-loop',
] as const;

export const nativeIllustrationIds = [...nativeIconIds, ...nativeResearchDiagramIds] as const;

export const nativeIllustrationIdSchema = z.enum(nativeIllustrationIds);
export type NativeIllustrationId = z.infer<typeof nativeIllustrationIdSchema>;

export const nativeIllustrationCategorySchema = z.enum(['system', 'data', 'research', 'general']);
export type NativeIllustrationCategory = z.infer<typeof nativeIllustrationCategorySchema>;

export const nativeIllustrationCategoryLabels: Record<NativeIllustrationCategory, string> = {
  research: '科研与实验',
  system: '计算与架构',
  data: '数据与云端',
  general: '通用与商业',
};

const labelTextSchema = z.string().trim().min(1).max(48);

export const nativeIllustrationLabelsSchema = z.union([
  z.array(labelTextSchema).max(12),
  z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/), labelTextSchema),
]);
export type NativeIllustrationLabelsInput = z.infer<typeof nativeIllustrationLabelsSchema>;

export const nativeIllustrationSpecSchema = z
  .object({
    id: nativeIllustrationIdSchema,
    x: z.number().finite().min(0).max(1248),
    y: z.number().finite().min(0).max(688),
    width: z.number().finite().min(32).max(1280),
    height: z.number().finite().min(32).max(720),
    color: hexColorSchema.optional(),
    accent: hexColorSchema.optional(),
    labels: nativeIllustrationLabelsSchema.optional(),
  })
  .strict();

export type NativeIllustrationSpec = z.infer<typeof nativeIllustrationSpecSchema>;

export const maxNativeIllustrationElements = 24;

export type NativeIllustrationLabelSlot = {
  key: string;
  text: string;
};

export type NativeIllustrationMeta = {
  id: NativeIllustrationId;
  kind: 'icon' | 'diagram';
  category: NativeIllustrationCategory;
  name: string;
  summary: string;
  keywords: readonly string[];
  defaultSize: { width: number; height: number };
  minSize: { width: number; height: number };
  defaultLabels: readonly NativeIllustrationLabelSlot[];
};

export const nativeIllustrationCatalog: readonly NativeIllustrationMeta[] = [
  // ---- 16 Native Icons ----
  {
    id: 'icon-chip',
    kind: 'icon',
    category: 'system',
    name: '芯片算力',
    summary: '集成电路封装与对称引脚，适用于算力、硬件加速与微架构主题',
    keywords: ['芯片', '算力', '处理器', 'GPU', 'CPU', '硬件', '半导体', 'chip'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-storage',
    kind: 'icon',
    category: 'data',
    name: '分层存储',
    summary: '多层磁盘阵列与状态指示点，适用于数据库、内存与持久化存储',
    keywords: ['存储', '数据库', '磁盘', '缓存', '持久化', '仓库', 'storage', 'db'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-cloud',
    kind: 'icon',
    category: 'data',
    name: '云端服务',
    summary: '多拱圆融合云轮廓与底栏基线，适用于云原生、分布式服务与同步',
    keywords: ['云', '云原生', '云端', '集群', '服务', '分布式', 'cloud'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-data',
    kind: 'icon',
    category: 'data',
    name: '数据分析',
    summary: '递增指标柱与上升趋势线，适用于统计实证、增长指标与基准评测',
    keywords: ['数据', '图表', '统计', '增长', '指标', '财报', '分析', 'data'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-document',
    kind: 'icon',
    category: 'general',
    name: '文献报告',
    summary: '带角标色块的纸张与段落排版线条，适用于学术论文、规范文档与报告',
    keywords: ['文档', '文献', '论文', '报告', '规范', '材料', '档案', 'document'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-experiment',
    kind: 'icon',
    category: 'research',
    name: '科研实验',
    summary: '实验烧瓶液面与反应气泡，适用于理化生实验、消融测试与样品制备',
    keywords: ['实验', '烧瓶', '科研', '化学', '生物', '测试', '样品', 'experiment', 'lab'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-network',
    kind: 'icon',
    category: 'system',
    name: '拓扑网络',
    summary: '中心枢纽与多节点辐射连接，适用于图神经网络、通信拓扑与协同网络',
    keywords: ['网络', '拓扑', '图谱', '节点', '互联', '通信', '图网络', 'network'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-atom',
    kind: 'icon',
    category: 'research',
    name: '原子量子',
    summary: '核心原子核与三轴交错椭圆轨道，适用于物理机理、量子计算与前沿科学',
    keywords: ['原子', '量子', '物理', '科学', '核心', '机理', '模型', 'atom'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-microscope',
    kind: 'icon',
    category: 'research',
    name: '显微观测',
    summary: '倾斜光学镜筒、载物台与底座结构，适用于精密测量、病理观测与微观表征',
    keywords: ['显微镜', '观测', '检测', '微观', '医学', '科研', '表征', 'microscope'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-layers',
    kind: 'icon',
    category: 'system',
    name: '架构分层',
    summary: '三层递进堆栈板与纵向贯通总线，适用于软件架构、协议栈与特征层',
    keywords: ['分层', '架构', '堆栈', '平台', '中间件', '模块', 'layers'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-workflow',
    kind: 'icon',
    category: 'general',
    name: '流程分支',
    summary: '源节点向双分支锚定有向箭头，适用于调度编排、决策树与流水作业',
    keywords: ['流程', '编排', '分支', '自动化', '工作流', '链路', 'workflow'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-shield',
    kind: 'icon',
    category: 'general',
    name: '安全校验',
    summary: '护盾徽章与内核对勾折线，适用于可信安全、权限治理与质量验收',
    keywords: ['安全', '权限', '合规', '校验', '防护', '可信', '审计', 'shield'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-target',
    kind: 'icon',
    category: 'general',
    name: '核心靶点',
    summary: '同心靶环与十字准星线，适用于研究目标、战略焦点与定位精度',
    keywords: ['目标', '焦点', '靶点', '精准', '战略', '定位', '里程碑', 'target'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-terminal',
    kind: 'icon',
    category: 'system',
    name: '代码终端',
    summary: '命令行窗口顶栏与提示符光标，适用于算法实现、编译器与工程工具',
    keywords: ['终端', '代码', '命令行', '开发', '编程', '脚本', '工程', 'terminal'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-chart-pie',
    kind: 'icon',
    category: 'data',
    name: '结构占比',
    summary: '圆盘分扇分割线与高亮焦点象限，适用于份额构成、预算分配与样本分布',
    keywords: ['占比', '份额', '饼图', '构成', '结构', '预算', '分布', 'pie'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },
  {
    id: 'icon-globe',
    kind: 'icon',
    category: 'general',
    name: '全域经纬',
    summary: '球体轮廓与经纬椭圆线，适用于跨区多活、国际化视野与全域网络',
    keywords: ['全球', '全域', '国际', '跨区', '互联网', '生态', 'globe'],
    defaultSize: { width: 96, height: 96 },
    minSize: { width: 32, height: 32 },
    defaultLabels: [],
  },

  // ---- 5 Scientific & Systems Research Diagrams ----
  {
    id: 'diagram-cache-hierarchy',
    kind: 'diagram',
    category: 'system',
    name: 'CPU 缓存与主存层次（简化示意）',
    summary: 'CPU 核心 → L1 一级缓存 → L2 二级缓存 → 主存 DRAM 简化教学示意（省略 L3），对比近核低延迟与远端大容量',
    keywords: ['缓存', '存储层次', '金字塔', 'CPU', 'L1', 'L2', 'DRAM', '主存', '简化示意', '体系结构', 'cache'],
    defaultSize: { width: 820, height: 380 },
    minSize: { width: 280, height: 170 },
    defaultLabels: [
      { key: 'tier1', text: 'CPU 核心' },
      { key: 'tier2', text: 'L1 一级缓存' },
      { key: 'tier3', text: 'L2 二级缓存' },
      { key: 'tier4', text: '主存 DRAM' },
      { key: 'topHint', text: '靠近核心 · 延迟更低' },
      { key: 'bottomHint', text: '远端层级 · 容量更大' },
    ],
  },
  {
    id: 'diagram-pipeline-5stage',
    kind: 'diagram',
    category: 'system',
    name: '五级指令流水线',
    summary: 'IF/ID/EX/MEM/WB 五级流水阶段、级间锁存竖条与旁路转发冒险反馈总线',
    keywords: ['流水线', '五级流水线', '处理器', 'IF', '译码', '旁路转发', '体系结构', 'pipeline'],
    defaultSize: { width: 920, height: 320 },
    minSize: { width: 340, height: 150 },
    defaultLabels: [
      { key: 'header', text: '五级指令流水线与级间锁存转发结构' },
      { key: 'if', text: 'IF 取指' },
      { key: 'id', text: 'ID 译码' },
      { key: 'ex', text: 'EX 执行' },
      { key: 'mem', text: 'MEM 访存' },
      { key: 'wb', text: 'WB 写回' },
      { key: 'bypass', text: '旁路转发与数据冒险检测总线' },
    ],
  },
  {
    id: 'diagram-transformer-attention',
    kind: 'diagram',
    category: 'research',
    name: 'Transformer 注意力编码器层',
    summary: '输入表征 → Q/K/V 线性投影 → 多头自注意力 → 残差层归一化 → 前馈网络 FFN 标准拓扑',
    keywords: ['Transformer', '注意力', '编码器', '大模型', '深度学习', 'QKV', '残差', 'attention'],
    defaultSize: { width: 940, height: 360 },
    minSize: { width: 360, height: 175 },
    defaultLabels: [
      { key: 'input', text: '输入表征' },
      { key: 'q', text: '查询 Q' },
      { key: 'k', text: '键 K' },
      { key: 'v', text: '值 V' },
      { key: 'mha', text: '多头自注意力' },
      { key: 'norm1', text: '残差与归一化' },
      { key: 'ffn', text: '前馈网络 FFN' },
      { key: 'norm2', text: '输出归一化' },
      { key: 'residual', text: '残差捷径连接' },
    ],
  },
  {
    id: 'diagram-experiment-control',
    kind: 'diagram',
    category: 'research',
    name: '科研对照实验流程',
    summary: '基线样本分组 → 实验干预组与平行对照组双轨推进 → 显著性检验与实证结论收敛',
    keywords: ['对照实验', '对照组', '实验组', '科研流程', '假设检验', '消融实验', '临床', 'control'],
    defaultSize: { width: 920, height: 360 },
    minSize: { width: 340, height: 170 },
    defaultLabels: [
      { key: 'header', text: '受控变量双轨对照实验设计' },
      { key: 'sample', text: '基线样本与分组' },
      { key: 'expArm', text: '实验干预组' },
      { key: 'expObs', text: '关键机理观测' },
      { key: 'ctrlArm', text: '平行对照组' },
      { key: 'ctrlObs', text: '同口径基线观测' },
      { key: 'eval', text: '显著性与误差评估' },
      { key: 'conclusion', text: '实证结论收敛' },
    ],
  },
  {
    id: 'diagram-closed-loop',
    kind: 'diagram',
    category: 'research',
    name: '科研建模验证闭环',
    summary: '围绕核心假设的四象限顺时针迭代闭环（数据表征 → 机理建模 → 消融验证 → 误差修正）',
    keywords: ['闭环', '迭代', '反馈', '方法论', '科研闭环', '建模', '验证', 'loop'],
    defaultSize: { width: 760, height: 380 },
    minSize: { width: 280, height: 175 },
    defaultLabels: [
      { key: 'core', text: '核心假设迭代' },
      { key: 'top', text: '数据采集与表征' },
      { key: 'right', text: '机理建模求解' },
      { key: 'bottom', text: '基准消融验证' },
      { key: 'left', text: '误差诊断反馈' },
    ],
  },
];

const catalogById = new Map<NativeIllustrationId, NativeIllustrationMeta>(
  nativeIllustrationCatalog.map(item => [item.id, item]),
);

export function getNativeIllustrationMeta(id: NativeIllustrationId): NativeIllustrationMeta {
  const found = catalogById.get(id);
  if (!found) {
    throw new DocumentError(422, 'UNKNOWN_ILLUSTRATION_ID', `未知的原生设计资源 ID：${id}`);
  }
  return found;
}

export function searchNativeIllustrations(
  query = '',
  filter?: { kind?: 'icon' | 'diagram'; category?: NativeIllustrationCategory },
): NativeIllustrationMeta[] {
  const q = query.trim().toLowerCase();
  return nativeIllustrationCatalog.filter(item => {
    if (filter?.kind && item.kind !== filter.kind) return false;
    if (filter?.category && item.category !== filter.category) return false;
    if (!q) return true;
    const hay = `${item.id} ${item.name} ${item.summary} ${item.keywords.join(' ')}`.toLowerCase();
    return q.split(/\s+/).every(tok => hay.includes(tok));
  });
}

function parseRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function formatRgb(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0').toUpperCase();
  return `#${c(r)}${c(g)}${c(b)}`;
}

function mixHex(a: string, b: string, ratio: number): string {
  const t = Math.max(0, Math.min(1, ratio));
  const [ar, ag, ab] = parseRgb(a);
  const [br, bg, bb] = parseRgb(b);
  return formatRgb(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

function ensureDarkPlate(hex: string, minContrast = 4.8): string {
  if (contrastRatio(hex, '#FFFFFF') >= minContrast) return hex;
  for (let step = 1; step <= 20; step++) {
    const candidate = mixHex(hex, '#091526', step / 20);
    if (contrastRatio(candidate, '#FFFFFF') >= minContrast) {
      return candidate;
    }
  }
  return '#091526';
}

type ResolvedPalette = {
  primary: string;
  accent: string;
  deepPrimary: string;
  deepAccent: string;
  accentInk: string;
  isDark: boolean;
  canvasBg: string;
  ink: string;
  mutedInk: string;
  softPrimary: string;
  softAccent: string;
  surface: string;
  border: string;
  onPrimary: string;
  onAccent: string;
  fontFamily: string;
};

function resolveIllustrationPalette(
  spec: NativeIllustrationSpec,
  options?: { theme?: Theme; slideBackground?: string },
): ResolvedPalette {
  const theme = options?.theme;
  const canvasBg = (options?.slideBackground ?? theme?.colors.background ?? '#FFFFFF').toUpperCase();
  const isDark = contrastRatio(canvasBg, '#FFFFFF') >= 4.5;
  const primary = (spec.color ?? theme?.colors.accent ?? (isDark ? '#60A5FA' : '#2563EB')).toUpperCase();
  const fallbackAccent =
    theme?.colors.heading && theme.colors.heading.toUpperCase() !== primary
      ? mixHex(primary, isDark ? '#38BDF8' : '#0F766E', 0.55)
      : isDark
        ? '#38BDF8'
        : '#0EA5E9';
  const accent = (spec.accent ?? fallbackAccent).toUpperCase();
  const deepPrimary = ensureDarkPlate(primary, 4.8);
  const deepAccent = ensureDarkPlate(accent, 4.8);
  const ink = (theme?.colors.heading ?? (isDark ? '#F8FAFC' : '#0F172A')).toUpperCase();
  const mutedInk = (theme?.colors.text ?? (isDark ? '#CBD5E1' : '#475569')).toUpperCase();
  const accentInk =
    contrastRatio(accent, canvasBg) >= 4.2
      ? accent
      : isDark
        ? mixHex(accent, '#FFFFFF', 0.35)
        : deepAccent;
  const softPrimary = mixHex(canvasBg, primary, isDark ? 0.26 : 0.14);
  const softAccent = mixHex(canvasBg, accent, isDark ? 0.28 : 0.16);
  const surface = isDark ? mixHex(canvasBg, '#FFFFFF', 0.08) : mixHex(canvasBg, '#0F172A', 0.04);
  const border = mixHex(canvasBg, ink, isDark ? 0.34 : 0.22);
  const onPrimary = contrastRatio(primary, '#FFFFFF') >= 4.2 ? '#FFFFFF' : '#0F172A';
  const onAccent = contrastRatio(accent, '#FFFFFF') >= 4.2 ? '#FFFFFF' : '#0F172A';
  const fontFamily = theme?.fonts.body ?? 'Noto Sans SC';

  return {
    primary,
    accent,
    deepPrimary,
    deepAccent,
    accentInk,
    isDark,
    canvasBg,
    ink,
    mutedInk,
    softPrimary,
    softAccent,
    surface,
    border,
    onPrimary,
    onAccent,
    fontFamily,
  };
}

function resolveLabelsMap(
  meta: NativeIllustrationMeta,
  custom?: NativeIllustrationLabelsInput,
): Record<string, string> {
  const out: Record<string, string> = {};
  meta.defaultLabels.forEach((slot, idx) => {
    let val = slot.text;
    if (Array.isArray(custom)) {
      if (custom[idx]?.trim()) val = custom[idx].trim();
    } else if (custom && typeof custom === 'object') {
      if (custom[slot.key]?.trim()) val = custom[slot.key].trim();
    }
    out[slot.key] = val;
  });
  return out;
}

function r1(n: number): number {
  return Math.round(n * 10) / 10;
}

function fitFontPt(
  text: string,
  width: number,
  height: number,
  preferredPt: number,
  fontFamily: string,
  bold = true,
  minPt = 8,
): number {
  const upper = Math.max(minPt, Math.min(28, Math.floor(preferredPt)));
  for (let pt = upper; pt >= minPt; pt--) {
    const probe = makeElement({
      id: 'probe_fit',
      type: 'roundRect',
      name: 'probe',
      text,
      geometry: { x: 0, y: 0, width: Math.max(8, width), height: Math.max(8, height), rotation: 0 },
      style: { ...defaultStyle, fontFamily, fontSizePt: pt, bold, lineHeight: 1.15 },
    });
    if (!layoutText(probe).overflow) {
      return pt;
    }
  }
  return minPt;
}

export type CompileNativeIllustrationOptions = {
  idPrefix?: string;
  theme?: Theme;
  slideBackground?: string;
  groupName?: string;
};

export type CompiledNativeIllustration = {
  elements: ElementInput[];
  groups: GroupInput[];
  meta: NativeIllustrationMeta;
};

class IllustrationBuilder {
  private seq = 0;
  readonly nonLines: ElementInput[] = [];
  readonly lines: ElementInput[] = [];
  private readonly elementMap = new Map<string, ElementInput>();
  private readonly prefix: string;
  private readonly pal: ResolvedPalette;

  constructor(prefix: string, pal: ResolvedPalette) {
    this.prefix = prefix;
    this.pal = pal;
  }

  private nextId(tag: string): string {
    return `${this.prefix}_${tag}_${++this.seq}`;
  }

  shape(
    type: 'rect' | 'roundRect' | 'ellipse',
    name: string,
    geom: { x: number; y: number; width: number; height: number; rotation?: number },
    opts: {
      tag?: string;
      text?: string;
      fill?: string;
      fillOpacity?: number;
      stroke?: string;
      strokeWidth?: number;
      color?: string;
      fontSizePt?: number;
      bold?: boolean;
      align?: Style['align'];
    } = {},
  ): ElementInput {
    const w = Math.max(4, r1(geom.width));
    const h = Math.max(4, r1(geom.height));
    const txt = opts.text ?? '';
    const bold = opts.bold ?? true;
    const padX = type === 'ellipse' ? Math.max(12, w * 0.24) : Math.min(w * 0.34, Math.max(14, w * 0.16));
    const padY = type === 'ellipse' ? Math.max(8, h * 0.22) : Math.min(h * 0.32, Math.max(8, h * 0.18));
    const pt = txt
      ? fitFontPt(txt, Math.max(8, w - padX), Math.max(8, h - padY), opts.fontSizePt ?? 14, this.pal.fontFamily, bold, 7)
      : 14;
    const el = makeElement({
      id: this.nextId(opts.tag ?? type),
      type,
      name,
      text: txt,
      geometry: {
        x: r1(geom.x),
        y: r1(geom.y),
        width: w,
        height: h,
        rotation: r1(geom.rotation ?? 0),
      },
      style: {
        ...defaultStyle,
        fill: opts.fill ?? this.pal.softPrimary,
        fillOpacity: opts.fillOpacity ?? 1,
        stroke: opts.stroke ?? this.pal.primary,
        strokeOpacity: (opts.strokeWidth ?? 2) > 0 ? 1 : 0,
        strokeWidth: r1(opts.strokeWidth ?? 2),
        color: opts.color ?? this.pal.ink,
        fontFamily: this.pal.fontFamily,
        fontSizePt: pt,
        bold,
        align: opts.align ?? 'center',
        valign: 'middle',
        lineHeight: 1.15,
        opacity: 1,
      },
    });
    this.nonLines.push(el);
    this.elementMap.set(el.id, el);
    return el;
  }

  label(
    name: string,
    text: string,
    geom: { x: number; y: number; width: number; height: number },
    opts: {
      tag?: string;
      color?: string;
      fontSizePt?: number;
      bold?: boolean;
      align?: Style['align'];
    } = {},
  ): ElementInput {
    const w = Math.max(12, r1(geom.width));
    const h = Math.max(12, r1(geom.height));
    const bold = opts.bold ?? true;
    const pt = fitFontPt(text, w, h, opts.fontSizePt ?? 13, this.pal.fontFamily, bold, 7);
    const el = makeElement({
      id: this.nextId(opts.tag ?? 'txt'),
      type: 'text',
      name,
      text,
      geometry: { x: r1(geom.x), y: r1(geom.y), width: w, height: h, rotation: 0 },
      style: {
        ...defaultStyle,
        fill: this.pal.canvasBg,
        fillOpacity: 0,
        stroke: this.pal.canvasBg,
        strokeOpacity: 0,
        strokeWidth: 0,
        color: opts.color ?? this.pal.mutedInk,
        fontFamily: this.pal.fontFamily,
        fontSizePt: pt,
        bold,
        align: opts.align ?? 'center',
        valign: 'middle',
        lineHeight: 1.15,
        opacity: 1,
      },
    });
    this.nonLines.push(el);
    this.elementMap.set(el.id, el);
    return el;
  }

  freeLine(
    name: string,
    start: Point,
    end: Point,
    opts: {
      tag?: string;
      stroke?: string;
      strokeWidth?: number;
      startArrow?: boolean;
      endArrow?: boolean;
    } = {},
  ): ElementInput {
    const sPt = { x: r1(start.x), y: r1(start.y) };
    const ePt = { x: r1(end.x), y: r1(end.y) };
    const el = makeElement({
      id: this.nextId(opts.tag ?? 'ln'),
      type: 'line',
      name,
      text: '',
      geometry: lineGeometry(sPt, ePt),
      connector: {
        start: sPt,
        end: ePt,
        ...(opts.startArrow ? { startArrow: true } : {}),
        endArrow: Boolean(opts.endArrow),
      },
      style: {
        ...defaultStyle,
        stroke: opts.stroke ?? this.pal.primary,
        strokeOpacity: 1,
        strokeWidth: r1(opts.strokeWidth ?? 2),
        opacity: 1,
      },
    });
    this.lines.push(el);
    return el;
  }

  connect(
    name: string,
    from: { el: ElementInput; anchor: Anchor } | Point,
    to: { el: ElementInput; anchor: Anchor } | Point,
    opts: {
      tag?: string;
      stroke?: string;
      strokeWidth?: number;
      startArrow?: boolean;
      endArrow?: boolean;
    } = {},
  ): ElementInput {
    const startEp: Endpoint = 'el' in from ? { objectId: from.el.id, anchor: from.anchor } : { x: r1(from.x), y: r1(from.y) };
    const endEp: Endpoint = 'el' in to ? { objectId: to.el.id, anchor: to.anchor } : { x: r1(to.x), y: r1(to.y) };
    const startPt: Point = 'el' in from ? anchorPoint(from.el, from.anchor) : startEp as Point;
    const endPt: Point = 'el' in to ? anchorPoint(to.el, to.anchor) : endEp as Point;

    const el = makeElement({
      id: this.nextId(opts.tag ?? 'conn'),
      type: 'line',
      name,
      text: '',
      geometry: lineGeometry(startPt, endPt),
      connector: {
        start: startEp,
        end: endEp,
        ...(opts.startArrow ? { startArrow: true } : {}),
        endArrow: opts.endArrow ?? true,
      },
      style: {
        ...defaultStyle,
        stroke: opts.stroke ?? this.pal.primary,
        strokeOpacity: 1,
        strokeWidth: r1(opts.strokeWidth ?? 2),
        opacity: 1,
      },
    });
    this.lines.push(el);
    return el;
  }

  finalize(groupName: string): { elements: ElementInput[]; groups: GroupInput[] } {
    // Non-line elements MUST precede line connectors so `applyBatch` resolves `{ objectId, anchor }` targets reliably
    const elements = [...this.nonLines, ...this.lines];
    if (elements.length > maxNativeIllustrationElements) {
      throw new DocumentError(
        422,
        'ILLUSTRATION_ELEMENT_CAP_EXCEEDED',
        `原生设计资源对象数 (${elements.length}) 超过单组件 ${maxNativeIllustrationElements} 项上限`,
      );
    }
    const groups: GroupInput[] =
      elements.length >= 2
        ? [
            {
              id: `${this.prefix}_grp`,
              name: groupName,
              objectIds: elements.map(e => e.id),
            },
          ]
        : [];
    return { elements, groups };
  }
}

function compileIcon(
  id: (typeof nativeIconIds)[number],
  b: IllustrationBuilder,
  box: { x: number; y: number; width: number; height: number },
  pal: ResolvedPalette,
) {
  const side = Math.min(box.width, box.height);
  const ox = box.x + (box.width - side) / 2;
  const oy = box.y + (box.height - side) / 2;
  const px = (u: number) => ox + u * side;
  const py = (v: number) => oy + v * side;
  const sw = Math.max(1.5, Math.min(4.5, r1(side * 0.032)));

  switch (id) {
    case 'icon-chip': {
      b.shape('roundRect', '芯片外封装', { x: px(0.22), y: py(0.22), width: side * 0.56, height: side * 0.56 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('rect', '算力核心晶圆', { x: px(0.36), y: py(0.36), width: side * 0.28, height: side * 0.28 }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: Math.max(1, sw * 0.7),
      });
      for (const pos of [0.36, 0.64]) {
        b.freeLine('上引脚', { x: px(pos), y: py(0.08) }, { x: px(pos), y: py(0.22) }, { stroke: pal.primary, strokeWidth: sw });
        b.freeLine('下引脚', { x: px(pos), y: py(0.78) }, { x: px(pos), y: py(0.92) }, { stroke: pal.primary, strokeWidth: sw });
        b.freeLine('左引脚', { x: px(0.08), y: py(pos) }, { x: px(0.22), y: py(pos) }, { stroke: pal.primary, strokeWidth: sw });
        b.freeLine('右引脚', { x: px(0.78), y: py(pos) }, { x: px(0.92), y: py(pos) }, { stroke: pal.primary, strokeWidth: sw });
      }
      break;
    }
    case 'icon-storage': {
      const tiers = [0.16, 0.42, 0.68];
      tiers.forEach((top, i) => {
        b.shape('roundRect', `存储层 ${i + 1}`, { x: px(0.14), y: py(top), width: side * 0.72, height: side * 0.2 }, {
          fill: i === 0 ? pal.softAccent : pal.softPrimary,
          stroke: i === 0 ? pal.accent : pal.primary,
          strokeWidth: sw,
        });
      });
      const dot = Math.max(4, side * 0.075);
      b.shape('ellipse', '主存储指示灯', { x: px(0.71), y: py(0.22), width: dot, height: dot }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: 0,
      });
      b.shape('ellipse', '次存储指示灯', { x: px(0.71), y: py(0.48), width: dot, height: dot }, {
        fill: pal.primary,
        stroke: pal.primary,
        strokeWidth: 0,
      });
      break;
    }
    case 'icon-cloud': {
      b.shape('ellipse', '云左拱', { x: px(0.14), y: py(0.38), width: side * 0.32, height: side * 0.32 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('ellipse', '云主拱', { x: px(0.32), y: py(0.2), width: side * 0.4, height: side * 0.42 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('ellipse', '云右拱', { x: px(0.58), y: py(0.36), width: side * 0.28, height: side * 0.3 }, {
        fill: pal.softAccent,
        stroke: pal.accent,
        strokeWidth: sw,
      });
      b.shape('roundRect', '云底座', { x: px(0.16), y: py(0.5), width: side * 0.68, height: side * 0.24 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.freeLine('云同步基线', { x: px(0.24), y: py(0.83) }, { x: px(0.76), y: py(0.83) }, {
        stroke: pal.accent,
        strokeWidth: sw,
      });
      break;
    }
    case 'icon-data': {
      b.shape('roundRect', '数据柱一', { x: px(0.16), y: py(0.54), width: side * 0.16, height: side * 0.3 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw * 0.85,
      });
      b.shape('roundRect', '数据柱二', { x: px(0.42), y: py(0.38), width: side * 0.16, height: side * 0.46 }, {
        fill: pal.primary,
        stroke: pal.primary,
        strokeWidth: sw * 0.85,
      });
      b.shape('roundRect', '数据柱三', { x: px(0.68), y: py(0.22), width: side * 0.16, height: side * 0.62 }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: sw * 0.85,
      });
      b.freeLine('坐标轴底线', { x: px(0.1), y: py(0.86) }, { x: px(0.9), y: py(0.86) }, {
        stroke: pal.ink,
        strokeWidth: sw,
      });
      b.freeLine('增长趋势线', { x: px(0.2), y: py(0.42) }, { x: px(0.76), y: py(0.14) }, {
        stroke: pal.accent,
        strokeWidth: sw,
        endArrow: true,
      });
      break;
    }
    case 'icon-document': {
      b.shape('roundRect', '文献页框', { x: px(0.18), y: py(0.1), width: side * 0.64, height: side * 0.8 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('rect', '文献索引标签', { x: px(0.58), y: py(0.1), width: side * 0.24, height: side * 0.14 }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: 0,
      });
      b.freeLine('标题行', { x: px(0.28), y: py(0.34) }, { x: px(0.62), y: py(0.34) }, { stroke: pal.primary, strokeWidth: sw * 1.15 });
      b.freeLine('正文行一', { x: px(0.28), y: py(0.5) }, { x: px(0.72), y: py(0.5) }, { stroke: pal.primary, strokeWidth: sw * 0.85 });
      b.freeLine('正文行二', { x: px(0.28), y: py(0.64) }, { x: px(0.72), y: py(0.64) }, { stroke: pal.primary, strokeWidth: sw * 0.85 });
      b.freeLine('正文行三', { x: px(0.28), y: py(0.76) }, { x: px(0.56), y: py(0.76) }, { stroke: pal.accent, strokeWidth: sw * 0.85 });
      break;
    }
    case 'icon-experiment': {
      b.shape('roundRect', '烧瓶颈部', { x: px(0.4), y: py(0.14), width: side * 0.2, height: side * 0.28 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('roundRect', '烧瓶反应腔', { x: px(0.2), y: py(0.4), width: side * 0.6, height: side * 0.46 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('roundRect', '实验试剂液面', { x: px(0.25), y: py(0.6), width: side * 0.5, height: side * 0.21 }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: 0,
      });
      b.freeLine('瓶口沿', { x: px(0.34), y: py(0.14) }, { x: px(0.66), y: py(0.14) }, { stroke: pal.primary, strokeWidth: sw });
      const b1 = Math.max(4, side * 0.09);
      const b2 = Math.max(4, side * 0.065);
      b.shape('ellipse', '反应气泡大', { x: px(0.42), y: py(0.47), width: b1, height: b1 }, {
        fill: pal.softAccent,
        stroke: pal.accent,
        strokeWidth: Math.max(1, sw * 0.7),
      });
      b.shape('ellipse', '反应气泡小', { x: px(0.55), y: py(0.31), width: b2, height: b2 }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: 0,
      });
      break;
    }
    case 'icon-network': {
      const hubR = Math.max(6, side * 0.22);
      const nodeR = Math.max(5, side * 0.15);
      const hub = b.shape('ellipse', '中心枢纽节点', { x: px(0.5) - hubR / 2, y: py(0.5) - hubR / 2, width: hubR, height: hubR }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: sw * 0.8,
      });
      const corners: [number, number, Anchor, Anchor][] = [
        [0.2, 0.2, 'top', 'bottom'],
        [0.8, 0.2, 'top', 'bottom'],
        [0.2, 0.8, 'bottom', 'top'],
        [0.8, 0.8, 'bottom', 'top'],
      ];
      corners.forEach(([ux, uy], i) => {
        b.freeLine(`拓扑连接 ${i + 1}`, { x: px(0.5), y: py(0.5) }, { x: px(ux), y: py(uy) }, {
          stroke: pal.primary,
          strokeWidth: sw * 0.9,
        });
        b.shape('ellipse', `边缘节点 ${i + 1}`, { x: px(ux) - nodeR / 2, y: py(uy) - nodeR / 2, width: nodeR, height: nodeR }, {
          fill: pal.softPrimary,
          stroke: pal.primary,
          strokeWidth: sw * 0.9,
        });
      });
      void hub;
      break;
    }
    case 'icon-atom': {
      for (const [idx, rot] of [0, 60, -60].entries()) {
        b.shape(
          'ellipse',
          `电子轨道 ${idx + 1}`,
          { x: px(0.12), y: py(0.34), width: side * 0.76, height: side * 0.32, rotation: rot },
          {
            fill: pal.canvasBg,
            fillOpacity: 0,
            stroke: idx === 0 ? pal.accent : pal.primary,
            strokeWidth: sw * 0.9,
          },
        );
      }
      const core = Math.max(5, side * 0.16);
      b.shape('ellipse', '原子核', { x: px(0.5) - core / 2, y: py(0.5) - core / 2, width: core, height: core }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: 0,
      });
      const elec = Math.max(4, side * 0.085);
      b.shape('ellipse', '轨道电子', { x: px(0.82) - elec / 2, y: py(0.5) - elec / 2, width: elec, height: elec }, {
        fill: pal.primary,
        stroke: pal.primary,
        strokeWidth: 0,
      });
      break;
    }
    case 'icon-microscope': {
      b.shape('roundRect', '光学镜筒', { x: px(0.36), y: py(0.14), width: side * 0.16, height: side * 0.38, rotation: -26 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('roundRect', '目镜端', { x: px(0.28), y: py(0.1), width: side * 0.16, height: side * 0.09, rotation: -26 }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: 0,
      });
      b.shape('roundRect', '镜臂立柱', { x: px(0.58), y: py(0.28), width: side * 0.14, height: side * 0.5 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('rect', '载物台', { x: px(0.24), y: py(0.58), width: side * 0.42, height: Math.max(4, side * 0.07) }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: 0,
      });
      b.shape('roundRect', '显微镜底座', { x: px(0.18), y: py(0.78), width: side * 0.64, height: side * 0.11 }, {
        fill: pal.primary,
        stroke: pal.primary,
        strokeWidth: 0,
      });
      break;
    }
    case 'icon-layers': {
      b.shape('roundRect', '顶层应用层', { x: px(0.14), y: py(0.16), width: side * 0.72, height: side * 0.17 }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: sw * 0.85,
      });
      b.shape('roundRect', '中间引擎层', { x: px(0.14), y: py(0.41), width: side * 0.72, height: side * 0.17 }, {
        fill: pal.primary,
        stroke: pal.primary,
        strokeWidth: sw * 0.85,
      });
      b.shape('roundRect', '底层基础设施', { x: px(0.14), y: py(0.66), width: side * 0.72, height: side * 0.17 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.freeLine('层间左总线', { x: px(0.32), y: py(0.33) }, { x: px(0.32), y: py(0.66) }, { stroke: pal.accent, strokeWidth: sw });
      b.freeLine('层间右总线', { x: px(0.68), y: py(0.33) }, { x: px(0.68), y: py(0.66) }, { stroke: pal.primary, strokeWidth: sw });
      break;
    }
    case 'icon-workflow': {
      const src = b.shape('roundRect', '源节点', { x: px(0.32), y: py(0.12), width: side * 0.36, height: side * 0.22 }, {
        fill: pal.primary,
        stroke: pal.primary,
        strokeWidth: sw * 0.85,
      });
      const left = b.shape('roundRect', '分支节点 A', { x: px(0.1), y: py(0.64), width: side * 0.34, height: side * 0.22 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      const right = b.shape('roundRect', '分支节点 B', { x: px(0.56), y: py(0.64), width: side * 0.34, height: side * 0.22 }, {
        fill: pal.softAccent,
        stroke: pal.accent,
        strokeWidth: sw,
      });
      b.connect('分支流向 A', { el: src, anchor: 'bottom' }, { el: left, anchor: 'top' }, {
        stroke: pal.primary,
        strokeWidth: sw,
        endArrow: true,
      });
      b.connect('分支流向 B', { el: src, anchor: 'bottom' }, { el: right, anchor: 'top' }, {
        stroke: pal.accent,
        strokeWidth: sw,
        endArrow: true,
      });
      break;
    }
    case 'icon-shield': {
      b.shape('roundRect', '护盾外廓', { x: px(0.18), y: py(0.12), width: side * 0.64, height: side * 0.76 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('ellipse', '护盾核心徽章', { x: px(0.28), y: py(0.28), width: side * 0.44, height: side * 0.44 }, {
        fill: pal.softAccent,
        stroke: pal.accent,
        strokeWidth: sw * 0.9,
      });
      b.freeLine('校验短勾', { x: px(0.38), y: py(0.51) }, { x: px(0.47), y: py(0.6) }, { stroke: pal.accent, strokeWidth: sw * 1.2 });
      b.freeLine('校验长勾', { x: px(0.47), y: py(0.6) }, { x: px(0.64), y: py(0.41) }, { stroke: pal.accent, strokeWidth: sw * 1.2 });
      break;
    }
    case 'icon-target': {
      b.shape('ellipse', '外靶环', { x: px(0.12), y: py(0.12), width: side * 0.76, height: side * 0.76 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('ellipse', '中靶环', { x: px(0.27), y: py(0.27), width: side * 0.46, height: side * 0.46 }, {
        fill: pal.canvasBg,
        stroke: pal.primary,
        strokeWidth: sw * 0.9,
      });
      b.shape('ellipse', '靶心', { x: px(0.41), y: py(0.41), width: side * 0.18, height: side * 0.18 }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: 0,
      });
      b.freeLine('水平准星', { x: px(0.06), y: py(0.5) }, { x: px(0.94), y: py(0.5) }, { stroke: pal.primary, strokeWidth: sw * 0.75 });
      b.freeLine('垂直准星', { x: px(0.5), y: py(0.06) }, { x: px(0.5), y: py(0.94) }, { stroke: pal.primary, strokeWidth: sw * 0.75 });
      break;
    }
    case 'icon-terminal': {
      b.shape('roundRect', '终端窗口', { x: px(0.12), y: py(0.16), width: side * 0.76, height: side * 0.68 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('rect', '终端顶栏', { x: px(0.12), y: py(0.16), width: side * 0.76, height: side * 0.15 }, {
        fill: pal.primary,
        stroke: pal.primary,
        strokeWidth: 0,
      });
      b.freeLine('提示符上斜', { x: px(0.26), y: py(0.44) }, { x: px(0.4), y: py(0.55) }, { stroke: pal.accent, strokeWidth: sw * 1.15 });
      b.freeLine('提示符下斜', { x: px(0.4), y: py(0.55) }, { x: px(0.26), y: py(0.66) }, { stroke: pal.accent, strokeWidth: sw * 1.15 });
      b.freeLine('命令光标', { x: px(0.48), y: py(0.66) }, { x: px(0.7), y: py(0.66) }, { stroke: pal.primary, strokeWidth: sw * 1.15 });
      break;
    }
    case 'icon-chart-pie': {
      b.shape('ellipse', '圆盘主体', { x: px(0.12), y: py(0.16), width: side * 0.72, height: side * 0.72 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('roundRect', '重点象限块', { x: px(0.52), y: py(0.12), width: side * 0.34, height: side * 0.34 }, {
        fill: pal.accent,
        stroke: pal.accent,
        strokeWidth: sw * 0.85,
      });
      b.freeLine('垂直分割线', { x: px(0.48), y: py(0.16) }, { x: px(0.48), y: py(0.52) }, { stroke: pal.primary, strokeWidth: sw });
      b.freeLine('水平分割线', { x: px(0.48), y: py(0.52) }, { x: px(0.84), y: py(0.52) }, { stroke: pal.primary, strokeWidth: sw });
      b.freeLine('斜向分扇线', { x: px(0.48), y: py(0.52) }, { x: px(0.24), y: py(0.78) }, { stroke: pal.primary, strokeWidth: sw * 0.9 });
      break;
    }
    case 'icon-globe': {
      b.shape('ellipse', '地球外圆', { x: px(0.12), y: py(0.12), width: side * 0.76, height: side * 0.76 }, {
        fill: pal.softPrimary,
        stroke: pal.primary,
        strokeWidth: sw,
      });
      b.shape('ellipse', '中央子午圈', { x: px(0.32), y: py(0.12), width: side * 0.36, height: side * 0.76 }, {
        fill: pal.canvasBg,
        fillOpacity: 0,
        stroke: pal.accent,
        strokeWidth: sw * 0.9,
      });
      b.freeLine('赤道线', { x: px(0.12), y: py(0.5) }, { x: px(0.88), y: py(0.5) }, { stroke: pal.primary, strokeWidth: sw * 0.9 });
      b.freeLine('北回归纬线', { x: px(0.19), y: py(0.31) }, { x: px(0.81), y: py(0.31) }, { stroke: pal.primary, strokeWidth: sw * 0.75 });
      b.freeLine('南回归纬线', { x: px(0.19), y: py(0.69) }, { x: px(0.81), y: py(0.69) }, { stroke: pal.primary, strokeWidth: sw * 0.75 });
      break;
    }
  }
}

function compileResearchDiagram(
  id: (typeof nativeResearchDiagramIds)[number],
  b: IllustrationBuilder,
  box: { x: number; y: number; width: number; height: number },
  pal: ResolvedPalette,
  labels: Record<string, string>,
) {
  const { x, y, width: W, height: H } = box;

  switch (id) {
    case 'diagram-cache-hierarchy': {
      const noteH = Math.max(18, H * 0.1);
      b.label('简化示意说明', '简化示意（省略 L3 缓存）', { x, y, width: W, height: noteH }, {
        color: pal.mutedInk,
        fontSizePt: 12,
        bold: true,
        align: 'center',
      });

      const bodyTop = y + noteH + 4;
      const bodyH = H - noteH - 6;
      const sideW = Math.max(48, W * 0.21);
      const sideLabelH = Math.max(26, bodyH * 0.22);
      const leftAxisX = x + sideW * 0.46;
      const rightAxisX = x + W - sideW * 0.46;

      b.label('近核低延迟说明', labels.topHint, { x, y: bodyTop, width: sideW, height: sideLabelH }, {
        color: pal.accentInk,
        fontSizePt: 12,
        bold: true,
        align: 'left',
      });
      b.freeLine(
        '低延迟近核轴',
        { x: leftAxisX, y: y + H - 8 },
        { x: leftAxisX, y: bodyTop + sideLabelH + 6 },
        {
          stroke: pal.accent,
          strokeWidth: 2,
          endArrow: true,
        },
      );

      b.freeLine(
        '大容量远端轴',
        { x: rightAxisX, y: bodyTop + 6 },
        { x: rightAxisX, y: y + H - sideLabelH - 6 },
        {
          stroke: pal.primary,
          strokeWidth: 2,
          endArrow: true,
        },
      );
      b.label('远端大容量说明', labels.bottomHint, { x: x + W - sideW, y: y + H - sideLabelH - 2, width: sideW, height: sideLabelH }, {
        color: pal.mutedInk,
        fontSizePt: 12,
        bold: true,
        align: 'right',
      });

      const pyramidW = W * 0.54;
      const center = x + W * 0.5;
      const gapY = Math.max(8, bodyH * 0.055);
      const tierH = (bodyH - gapY * 3) / 4;
      const tierSpecs: [string, number, string, string, string][] = [
        [labels.tier1, 0.48, pal.deepAccent, pal.isDark ? pal.accent : pal.deepAccent, '#FFFFFF'],
        [labels.tier2, 0.65, pal.deepPrimary, pal.isDark ? pal.primary : pal.deepPrimary, '#FFFFFF'],
        [labels.tier3, 0.82, pal.softPrimary, pal.primary, pal.ink],
        [labels.tier4, 1.0, pal.surface, pal.border, pal.ink],
      ];
      const tiers = tierSpecs.map(([txt, ratio, fill, stroke, color], idx) => {
        const tw = pyramidW * ratio;
        const ty = bodyTop + idx * (tierH + gapY);
        return b.shape('roundRect', `存储层级 ${idx + 1}`, { x: center - tw / 2, y: ty, width: tw, height: tierH }, {
          text: txt,
          fill,
          stroke,
          strokeWidth: 1.8,
          color,
          fontSizePt: 15,
          bold: idx < 2,
        });
      });
      for (let i = 0; i < tiers.length - 1; i++) {
        b.connect(`层间交换 ${i + 1}`, { el: tiers[i], anchor: 'bottom' }, { el: tiers[i + 1], anchor: 'top' }, {
          stroke: i === 0 ? pal.accent : pal.primary,
          strokeWidth: 1.8,
          startArrow: true,
          endArrow: true,
        });
      }
      break;
    }

    case 'diagram-pipeline-5stage': {
      const headerH = Math.max(20, H * 0.13);
      b.label('流水线标题', labels.header, { x, y, width: W, height: headerH }, {
        color: pal.ink,
        fontSizePt: 15,
        bold: true,
        align: 'left',
      });

      const stageTop = y + headerH + Math.max(6, H * 0.04);
      const stageH = Math.max(44, H * 0.43);
      const latchW = Math.max(5, Math.min(10, W * 0.011));
      const gap = Math.max(12, W * 0.036);
      const stageW = (W - gap * 4) / 5;
      const stageKeys = ['if', 'id', 'ex', 'mem', 'wb'] as const;

      const stageNodes = stageKeys.map((k, idx) => {
        const sx = x + idx * (stageW + gap);
        const isEx = k === 'ex';
        return b.shape('roundRect', `流水段 ${k.toUpperCase()}`, { x: sx, y: stageTop, width: stageW, height: stageH }, {
          text: labels[k],
          fill: isEx ? pal.deepAccent : idx % 2 === 0 ? pal.softPrimary : pal.surface,
          stroke: isEx ? (pal.isDark ? pal.accent : pal.deepAccent) : pal.primary,
          strokeWidth: 1.8,
          color: isEx ? '#FFFFFF' : pal.ink,
          fontSizePt: 15,
          bold: true,
        });
      });

      for (let i = 0; i < 4; i++) {
        const lx = x + (i + 1) * stageW + i * gap + (gap - latchW) / 2;
        b.shape('rect', `流水锁存器 ${i + 1}`, { x: lx, y: stageTop - 4, width: latchW, height: stageH + 8 }, {
          fill: pal.softAccent,
          stroke: pal.accent,
          strokeWidth: 1,
        });
        b.connect(`流水推进 ${i + 1}`, { el: stageNodes[i], anchor: 'right' }, { el: stageNodes[i + 1], anchor: 'left' }, {
          stroke: pal.primary,
          strokeWidth: 2,
          endArrow: true,
        });
      }

      const busH = Math.max(26, Math.min(52, r1(H * 0.18)));
      const busTop = r1(y + H - busH - 2);
      const busLeft = stageNodes[1].geometry.x;
      const busW = stageNodes[3].geometry.x + stageW - busLeft;
      b.shape('roundRect', '旁路转发总线', { x: busLeft, y: busTop, width: busW, height: busH }, {
        text: labels.bypass,
        fill: pal.softAccent,
        stroke: pal.accent,
        strokeWidth: 1.6,
        color: pal.ink,
        fontSizePt: 13,
        bold: true,
      });
      const idBottom = anchorPoint(stageNodes[1], 'bottom');
      const exBottom = anchorPoint(stageNodes[2], 'bottom');
      const memBottom = anchorPoint(stageNodes[3], 'bottom');
      b.connect('访存结果送入旁路', { el: stageNodes[3], anchor: 'bottom' }, { x: memBottom.x, y: busTop }, {
        stroke: pal.accent,
        strokeWidth: 1.8,
        endArrow: true,
      });
      b.connect('旁路转发回执行级', { x: exBottom.x, y: busTop }, { el: stageNodes[2], anchor: 'bottom' }, {
        stroke: pal.accent,
        strokeWidth: 1.8,
        endArrow: true,
      });
      b.connect('冒险检测通知译码级', { x: idBottom.x, y: busTop }, { el: stageNodes[1], anchor: 'bottom' }, {
        stroke: pal.primary,
        strokeWidth: 1.5,
        endArrow: true,
      });
      break;
    }

    case 'diagram-transformer-attention': {
      const resLabelH = Math.max(18, H * 0.1);
      b.label('残差说明', labels.residual, { x: x + W * 0.06, y, width: W * 0.88, height: resLabelH }, {
        color: pal.accentInk,
        fontSizePt: 12,
        bold: true,
      });

      const railY = r1(y + resLabelH + Math.max(5, H * 0.025));
      const bodyTop = r1(railY + Math.max(14, H * 0.065));
      const bodyH = y + H - bodyTop - 4;
      const midY = bodyTop + bodyH / 2;

      const colX = [0, 0.18, 0.36, 0.56, 0.74, 0.88].map(r => x + W * r);
      const colW = [0.13, 0.12, 0.15, 0.13, 0.11, 0.12].map(r => W * r);
      const stdNodeH = Math.max(36, bodyH * 0.42);

      const inputNode = b.shape(
        'roundRect',
        '输入表征节点',
        { x: colX[0], y: midY - stdNodeH / 2, width: colW[0], height: stdNodeH },
        { text: labels.input, fill: pal.surface, stroke: pal.primary, color: pal.ink, fontSizePt: 13 },
      );

      const qkvGap = Math.max(5, bodyH * 0.06);
      const qkvH = (bodyH - qkvGap * 2) / 3;
      const qNode = b.shape('roundRect', 'Q投影', { x: colX[1], y: bodyTop, width: colW[1], height: qkvH }, {
        text: labels.q,
        fill: pal.softPrimary,
        stroke: pal.primary,
        color: pal.ink,
        fontSizePt: 12,
      });
      const kNode = b.shape('roundRect', 'K投影', { x: colX[1], y: bodyTop + qkvH + qkvGap, width: colW[1], height: qkvH }, {
        text: labels.k,
        fill: pal.softPrimary,
        stroke: pal.primary,
        color: pal.ink,
        fontSizePt: 12,
      });
      const vNode = b.shape('roundRect', 'V投影', { x: colX[1], y: bodyTop + (qkvH + qkvGap) * 2, width: colW[1], height: qkvH }, {
        text: labels.v,
        fill: pal.softPrimary,
        stroke: pal.primary,
        color: pal.ink,
        fontSizePt: 12,
      });

      const mhaH = Math.max(52, bodyH * 0.74);
      const mhaNode = b.shape(
        'roundRect',
        '多头注意力核心',
        { x: colX[2], y: midY - mhaH / 2, width: colW[2], height: mhaH },
        {
          text: labels.mha,
          fill: pal.deepAccent,
          stroke: pal.isDark ? pal.accent : pal.deepAccent,
          color: '#FFFFFF',
          fontSizePt: 14,
        },
      );

      const norm1Node = b.shape(
        'roundRect',
        '第一层归一化',
        { x: colX[3], y: midY - stdNodeH / 2, width: colW[3], height: stdNodeH },
        { text: labels.norm1, fill: pal.softAccent, stroke: pal.accent, color: pal.ink, fontSizePt: 12 },
      );

      const ffnH = Math.max(44, bodyH * 0.58);
      const ffnNode = b.shape(
        'roundRect',
        '前馈网络层',
        { x: colX[4], y: midY - ffnH / 2, width: colW[4], height: ffnH },
        {
          text: labels.ffn,
          fill: pal.deepPrimary,
          stroke: pal.isDark ? pal.primary : pal.deepPrimary,
          color: '#FFFFFF',
          fontSizePt: 13,
        },
      );

      const norm2Node = b.shape(
        'roundRect',
        '输出层归一化',
        { x: colX[5], y: midY - stdNodeH / 2, width: colW[5], height: stdNodeH },
        { text: labels.norm2, fill: pal.softAccent, stroke: pal.accent, color: pal.ink, fontSizePt: 12 },
      );

      for (const proj of [qNode, kNode, vNode]) {
        b.connect('投影输入', { el: inputNode, anchor: 'right' }, { el: proj, anchor: 'left' }, { stroke: pal.primary, strokeWidth: 1.6 });
        b.connect('注意力汇聚', { el: proj, anchor: 'right' }, { el: mhaNode, anchor: 'left' }, { stroke: pal.primary, strokeWidth: 1.6 });
      }
      b.connect('注意力输出', { el: mhaNode, anchor: 'right' }, { el: norm1Node, anchor: 'left' }, { stroke: pal.accent, strokeWidth: 2 });
      b.connect('送入前馈网络', { el: norm1Node, anchor: 'right' }, { el: ffnNode, anchor: 'left' }, { stroke: pal.primary, strokeWidth: 2 });
      b.connect('前馈网络输出', { el: ffnNode, anchor: 'right' }, { el: norm2Node, anchor: 'left' }, { stroke: pal.primary, strokeWidth: 2 });

      // Orthogonal overhead residual skip connectors routed above QKV / MHA / FFN
      const inTop = anchorPoint(inputNode, 'top');
      const n1Top = anchorPoint(norm1Node, 'top');
      const n2Top = anchorPoint(norm2Node, 'top');
      const n1OutX = r1(n1Top.x + Math.max(8, colW[3] * 0.22));

      b.connect('第一段残差上引', { el: inputNode, anchor: 'top' }, { x: inTop.x, y: railY }, {
        stroke: pal.accent,
        strokeWidth: 1.6,
        endArrow: false,
      });
      b.connect('第一段残差横跨', { x: inTop.x, y: railY }, { x: n1Top.x, y: railY }, {
        stroke: pal.accent,
        strokeWidth: 1.6,
        endArrow: false,
      });
      b.connect('第一段残差汇入', { x: n1Top.x, y: railY }, { el: norm1Node, anchor: 'top' }, {
        stroke: pal.accent,
        strokeWidth: 1.6,
        endArrow: true,
      });

      b.connect('第二段残差上引', { x: n1OutX, y: n1Top.y }, { x: n1OutX, y: railY }, {
        stroke: pal.accent,
        strokeWidth: 1.6,
        endArrow: false,
      });
      b.connect('第二段残差横跨', { x: n1OutX, y: railY }, { x: n2Top.x, y: railY }, {
        stroke: pal.accent,
        strokeWidth: 1.6,
        endArrow: false,
      });
      b.connect('第二段残差汇入', { x: n2Top.x, y: railY }, { el: norm2Node, anchor: 'top' }, {
        stroke: pal.accent,
        strokeWidth: 1.6,
        endArrow: true,
      });
      break;
    }

    case 'diagram-experiment-control': {
      const headerH = Math.max(20, H * 0.13);
      b.label('对照实验标题', labels.header, { x, y, width: W, height: headerH }, {
        color: pal.ink,
        fontSizePt: 15,
        bold: true,
        align: 'left',
      });

      const bodyTop = y + headerH + Math.max(6, H * 0.04);
      const bodyH = H - (bodyTop - y) - 4;
      const midY = bodyTop + bodyH / 2;
      const armH = Math.max(36, bodyH * 0.36);
      const topArmY = bodyTop + 2;
      const botArmY = bodyTop + bodyH - armH - 2;
      const centerNodeH = Math.max(44, bodyH * 0.46);

      const cx0 = x;
      const cw0 = W * 0.16;
      const cx1 = x + W * 0.205;
      const cw1 = W * 0.175;
      const cx2 = x + W * 0.425;
      const cw2 = W * 0.185;
      const cx3 = x + W * 0.655;
      const cw3 = W * 0.155;
      const cx4 = x + W * 0.845;
      const cw4 = W * 0.155;

      const sampleNode = b.shape('roundRect', '基线样本分组', { x: cx0, y: midY - centerNodeH / 2, width: cw0, height: centerNodeH }, {
        text: labels.sample,
        fill: pal.surface,
        stroke: pal.primary,
        color: pal.ink,
        fontSizePt: 13,
      });

      const expArm = b.shape('roundRect', '实验干预组', { x: cx1, y: topArmY, width: cw1, height: armH }, {
        text: labels.expArm,
        fill: pal.deepPrimary,
        stroke: pal.isDark ? pal.primary : pal.deepPrimary,
        color: '#FFFFFF',
        fontSizePt: 14,
      });
      const expObs = b.shape('roundRect', '实验组观测', { x: cx2, y: topArmY, width: cw2, height: armH }, {
        text: labels.expObs,
        fill: pal.softPrimary,
        stroke: pal.primary,
        color: pal.ink,
        fontSizePt: 13,
      });

      const ctrlArm = b.shape('roundRect', '平行对照组', { x: cx1, y: botArmY, width: cw1, height: armH }, {
        text: labels.ctrlArm,
        fill: pal.surface,
        stroke: pal.border,
        color: pal.ink,
        fontSizePt: 14,
      });
      const ctrlObs = b.shape('roundRect', '对照组观测', { x: cx2, y: botArmY, width: cw2, height: armH }, {
        text: labels.ctrlObs,
        fill: pal.surface,
        stroke: pal.border,
        color: pal.ink,
        fontSizePt: 13,
      });

      const evalNode = b.shape('roundRect', '显著性检验', { x: cx3, y: midY - centerNodeH / 2, width: cw3, height: centerNodeH }, {
        text: labels.eval,
        fill: pal.softAccent,
        stroke: pal.accent,
        color: pal.ink,
        fontSizePt: 13,
      });
      const concNode = b.shape('roundRect', '实证结论', { x: cx4, y: midY - centerNodeH / 2, width: cw4, height: centerNodeH }, {
        text: labels.conclusion,
        fill: pal.deepAccent,
        stroke: pal.isDark ? pal.accent : pal.deepAccent,
        color: '#FFFFFF',
        fontSizePt: 13,
      });

      b.connect('分配实验组', { el: sampleNode, anchor: 'right' }, { el: expArm, anchor: 'left' }, { stroke: pal.primary, strokeWidth: 2 });
      b.connect('分配对照组', { el: sampleNode, anchor: 'right' }, { el: ctrlArm, anchor: 'left' }, { stroke: pal.border, strokeWidth: 1.8 });
      b.connect('实验观测推进', { el: expArm, anchor: 'right' }, { el: expObs, anchor: 'left' }, { stroke: pal.primary, strokeWidth: 2 });
      b.connect('对照观测推进', { el: ctrlArm, anchor: 'right' }, { el: ctrlObs, anchor: 'left' }, { stroke: pal.border, strokeWidth: 1.8 });
      b.connect('实验数据汇入检验', { el: expObs, anchor: 'right' }, { el: evalNode, anchor: 'left' }, { stroke: pal.accent, strokeWidth: 2 });
      b.connect('对照基线汇入检验', { el: ctrlObs, anchor: 'right' }, { el: evalNode, anchor: 'left' }, { stroke: pal.border, strokeWidth: 1.8 });
      b.connect('导出实证结论', { el: evalNode, anchor: 'right' }, { el: concNode, anchor: 'left' }, { stroke: pal.accent, strokeWidth: 2 });
      break;
    }

    case 'diagram-closed-loop': {
      const cx = x + W / 2;
      const cy = y + H / 2;
      const nodeW = Math.max(88, W * 0.27);
      const nodeH = Math.max(36, H * 0.21);
      const coreW = Math.max(84, W * 0.26);
      const coreH = Math.max(48, H * 0.28);

      const core = b.shape('ellipse', '核心假设中枢', { x: cx - coreW / 2, y: cy - coreH / 2, width: coreW, height: coreH }, {
        text: labels.core,
        fill: pal.deepAccent,
        stroke: pal.isDark ? pal.accent : pal.deepAccent,
        color: '#FFFFFF',
        fontSizePt: 14,
      });
      const topN = b.shape('roundRect', '数据表征阶段', { x: cx - nodeW / 2, y: y + 4, width: nodeW, height: nodeH }, {
        text: labels.top,
        fill: pal.softPrimary,
        stroke: pal.primary,
        color: pal.ink,
        fontSizePt: 13,
      });
      const rightN = b.shape('roundRect', '机理建模阶段', { x: x + W - nodeW - 4, y: cy - nodeH / 2, width: nodeW, height: nodeH }, {
        text: labels.right,
        fill: pal.deepPrimary,
        stroke: pal.isDark ? pal.primary : pal.deepPrimary,
        color: '#FFFFFF',
        fontSizePt: 13,
      });
      const bottomN = b.shape('roundRect', '消融验证阶段', { x: cx - nodeW / 2, y: y + H - nodeH - 4, width: nodeW, height: nodeH }, {
        text: labels.bottom,
        fill: pal.softAccent,
        stroke: pal.accent,
        color: pal.ink,
        fontSizePt: 13,
      });
      const leftN = b.shape('roundRect', '误差反馈阶段', { x: x + 4, y: cy - nodeH / 2, width: nodeW, height: nodeH }, {
        text: labels.left,
        fill: pal.surface,
        stroke: pal.primary,
        color: pal.ink,
        fontSizePt: 13,
      });

      b.connect('顺时针流向一', { el: topN, anchor: 'right' }, { el: rightN, anchor: 'top' }, { stroke: pal.primary, strokeWidth: 2 });
      b.connect('顺时针流向二', { el: rightN, anchor: 'bottom' }, { el: bottomN, anchor: 'right' }, { stroke: pal.primary, strokeWidth: 2 });
      b.connect('顺时针流向三', { el: bottomN, anchor: 'left' }, { el: leftN, anchor: 'bottom' }, { stroke: pal.accent, strokeWidth: 2 });
      b.connect('顺时针流向四', { el: leftN, anchor: 'top' }, { el: topN, anchor: 'left' }, { stroke: pal.accent, strokeWidth: 2 });
      b.connect('向核心校准', { el: bottomN, anchor: 'top' }, { el: core, anchor: 'bottom' }, { stroke: pal.accent, strokeWidth: 1.5 });
      b.connect('核心指导采样', { el: core, anchor: 'top' }, { el: topN, anchor: 'bottom' }, { stroke: pal.primary, strokeWidth: 1.5 });
      break;
    }
  }
}

/**
 * Compile a whitelisted parametric native icon or research diagram into pure SuSlide native elements
 * (`rect`, `roundRect`, `ellipse`, `line`, `text` + anchored `connector`) and an un-groupable `GroupInput`.
 * Strictly enforces minimum bounding geometry, slide canvas bounds, and <= 24 element cap.
 */
export function compileNativeIllustration(
  rawSpec: NativeIllustrationSpec,
  options: CompileNativeIllustrationOptions = {},
): CompiledNativeIllustration {
  const spec = nativeIllustrationSpecSchema.parse(rawSpec);
  const meta = getNativeIllustrationMeta(spec.id);

  if (spec.width < meta.minSize.width || spec.height < meta.minSize.height) {
    throw new DocumentError(
      422,
      'ILLUSTRATION_BOUNDS_TOO_SMALL',
      `原生设计资源「${meta.name}」(${meta.id}) 最小安全尺寸为 ${meta.minSize.width}×${meta.minSize.height}px，当前请求 ${Math.round(spec.width)}×${Math.round(spec.height)}px 过小会导致标注或结构裁断`,
      { id: meta.id, minSize: meta.minSize, requested: { width: spec.width, height: spec.height } },
    );
  }
  if (spec.x < 0 || spec.y < 0 || spec.x + spec.width > 1280 || spec.y + spec.height > 720) {
    throw new DocumentError(
      422,
      'ILLUSTRATION_OUT_OF_BOUNDS',
      `原生设计资源「${meta.name}」(${meta.id}) 坐标区域 (${Math.round(spec.x)},${Math.round(spec.y)},${Math.round(spec.width)}×${Math.round(spec.height)}) 超出 1280×720 页面画布边界`,
      { id: meta.id, box: { x: spec.x, y: spec.y, width: spec.width, height: spec.height } },
    );
  }

  const pal = resolveIllustrationPalette(spec, {
    theme: options.theme,
    slideBackground: options.slideBackground,
  });
  const idPrefix = options.idPrefix ?? `ill_${spec.id.replace(/[^a-zA-Z0-9]/g, '_')}`;
  const builder = new IllustrationBuilder(idPrefix, pal);
  const box = { x: spec.x, y: spec.y, width: spec.width, height: spec.height };

  if (meta.kind === 'icon') {
    compileIcon(spec.id as (typeof nativeIconIds)[number], builder, box, pal);
  } else {
    const labels = resolveLabelsMap(meta, spec.labels);
    compileResearchDiagram(spec.id as (typeof nativeResearchDiagramIds)[number], builder, box, pal, labels);
  }

  const { elements, groups } = builder.finalize(options.groupName ?? meta.name);
  return { elements, groups, meta };
}
