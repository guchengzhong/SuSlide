# SuSlide v0.3 Visual Design & Vector Authoring API

本文档定义 SuSlide v0.3 新增的 **Editorial 高审美版式构图协议** 与 **可编辑矢量/SVG 创作协议**。保持与 v0.2 `slide_create`、`presentation_plan`、底层 `Deck` Schema 及既有 20 页测试 100% 向后兼容。

---

## 1. 稳定构图枚举（预留专业模式与 Agent 共用）

导出常量 `editorialCompositions` / `editorialCompositionSchema`（位于 `@suslide/document`）：

| 枚举值 (`EditorialComposition`) | 构图定位与视觉轮廓 | 核心输入字段 |
| --- | --- | --- |
| `editorial-cover` | **留白封面**：>65% 呼吸留白、顶部极细标尺与眉题、非对称黄金分割大字主标题与底部克制署名/出处，无厚重底卡 | `title`, `subtitle?`, `kicker?`, `body?`, `caption?`, `source?`, `notes?` |
| `editorial-section` | **留白过渡**：大号克制章节锚点 + 细线分割 + 核心章节主张与导读要点，轮廓与内容页截然不同 | `kicker?`, `title`, `subtitle?`, `body?`, `caption?`, `source?`, `notes?` |
| `thesis-bars` | **中心观点 + 强势对齐条形证据**：一侧大字号核心论断（无背景框），另一侧零基线对齐比较证据（原生 `chart` 或可编辑带标签条形 `bars`） | `title`, `subtitle?`, `kicker?`, `body?`, `chart?` \| `bars?` \| `metrics?`, `focalSide?`, `caption?`, `source?`, `notes?` |
| `asymmetric-figure` | **非对称科学插图与图注/源**：窄栏结论与机理要点 + 宽幅（约 68%）矢量插画/SVG/结构图/实景图 + 底部规范图注与来源 | `title`, `subtitle?`, `kicker?`, `body?`, `svg?` \| `illustration?` \| `diagram?` \| `assetId?` \| `chart?`, `caption?`, `focalSide?`, `source?`, `notes?` |
| `hero-spotlight` | **主角全幅图片与局部放大**：大画幅出血/主视觉图框（真实 `assetId` 或待填图框）+ 留白叙事边栏；可选 `spotlight` 矢量遮罩放大镜与引导线 | `title`, `subtitle?`, `kicker?`, `body?`, `assetId?`, `spotlight?` (`{ crop, shape?, label? }`), `caption?`, `focalSide?`, `source?`, `notes?` |
| `curve-architecture` | **自由曲线路径 / 时间演进 / 系统层级**：贝塞尔自由曲线演进轨迹、无卡片细线分层架构或带障碍避让的拓扑关系 | `kicker?`, `title`, `subtitle?`, `steps?` \| `diagram?` \| `illustration?` \| `svg?`, `body?`, `caption?`, `source?`, `notes?` |

### `slide_create` 新增可选参数（精简增量）

- 顶层 `slide_create`：
  - `visualStyle?: 'classic' | 'editorial'`：默认 `'classic'`（完全保持 v0.2 行为）；设为 `'editorial'` 时未显式指定 `composition` 的常规页也自动映射至对应留白构图。
- 单页 `pages[i]`：
  - `composition?: EditorialComposition`（亦可直接写在 `layout` 字段，二选一即可，模型极易发现）。
  - `focalSide?: 'left' | 'right'`：翻转非对称重心方向，避免连续页面同侧单调。
  - `bars?: { label: string; value: number; displayValue?: string; note?: string; emphasis?: boolean }[]`（2–8 项）：用于 `thesis-bars` 生成零卡片、可独立编辑文字与长度比例的原生对齐比较条。
  - `caption?: string`：插图/主图图注，原样保留。
  - `spotlight?: { crop: { x: number; y: number; width: number; height: number }; shape?: 'circle' | 'roundRect'; label?: string }`：用于 `hero-spotlight` 局部裁剪矢量遮罩放大。
  - `svg?: string` / `illustration?: VectorSceneSpec`：内嵌受限安全 SVG 或声明式贝塞尔/布尔/标注插画。

### 内容保真、不适用字段拦截与超长拒绝策略

- **零编造、全字段保真**：全部 6 类构图均严格原样保留调用方传入的 `title`、`subtitle`、`kicker`、`body`、`caption`、`source`、`notes` 及对应数据/图形数值，绝不静默丢弃字段、截断文字或编造占位事实。
- **不适用结构字段明确拒绝**：当向某构图传入不适用或互相冲突的结构字段（如在 Editorial 构图上传入 `table`/`columns`、在 `editorial-cover` 上传入 `bars`、或在同一页同时传入 `bars` 与 `chart`）时，抛出 `DocumentError(422, 'EDITORIAL_FIELD_UNSUPPORTED', ...)` 并提示适用版式。
- **超长清晰拒绝**：依据真实字号与 `lineHeight` 行高测量，当输入文本或条目超出高留白构图在 `>=18pt` 正文字号下的排版容量时，抛出 `DocumentError(422, 'EDITORIAL_CONTENT_OVERFLOW', ...)`，并在 `details.choices` 返回明确选项（`split_pages` 拆页、`move_detail_to_notes` 细节移入备注、`use_standard_layout` 改用常规高密度版式）。

---

## 2. 矢量创作与安全 SVG 导入协议

### 2.1 MCP 工具 `vector_create`

在草稿指定页空白或指定 `box` 区域创建原生可编辑矢量插画（已注册至 `apps/api/src/mcp.ts` 与 `apps/api/src/codex.ts` `taskTools`）：

```ts
{
  deckId: string;
  draftId: string;
  slideId: string;
  box?: { x: number; y: number; width: number; height: number };
  title?: string;          // 可选：仅当目标页尚无标题时补充，不覆盖已有标题
  caption?: string;        // 可选：底部图注
  source?: string;         // 可选：真实来源说明
  notes?: string;          // 可选：演讲者备注
  groupName?: string;      // 可选：将生成对象组合为一个可解组 ElementGroup
  svg?: string;            // 受限安全 SVG 字符串，自动分解为可编辑原生形状/Path/文本/组合
  items?: VectorSceneItem[];       // 声明式形状、贝塞尔样条(bezier)、布尔几何(boolean)、遮罩图片(maskedImage)
  connections?: VectorConnectionSpec[]; // 支持 auto/smooth/orthogonal 障碍物自动避让路径与箭头
  callouts?: VectorCalloutSpec[];       // 贝塞尔/折线科学引线标注与焦点圆环
}
```

### 2.2 受限安全 SVG 子集、降级提示与网页剪贴板粘贴

- **导出函数**：`importSvgToElements(svgText, options): SvgImportResult`（`@suslide/document`，含 `elements`、`groups`、`bounds`、`viewBox`、`warnings`），前后端共用纯 TypeScript 实现。
- **支持特性与精确语义**：
  - 基础几何与变换：`<svg viewBox>`、`<g transform>`（平移/缩放/旋转/斜切/矩阵）、`<path d="M L H V C S Q T A Z">`、`<rect>`、`<circle>`、`<ellipse>`、`<line>`（含箭头 `<marker>` 识别）、`<polyline>`、`<polygon>`、`<defs>`、本地 `<use href="#id">` 及透明度（`opacity`/`fill-opacity`/`stroke-opacity`）。
  - `<clipPath>`（多节点布尔并集）：同一 `<clipPath>` 内包含多个形状节点时，严格按 SVG 规范先求多节点**布尔并集**（`clip1 ∪ clip2 ∪ ...`），再与目标路径/多边形/折线精确求交裁剪（支持分离双窗与中空裁剪）。
  - `<linearGradient>`（有向向量投影色带分解）：按真实有向渐变向量 `(x1, y1) -> (x2, y2)`（支持反向如 `x1="100%" x2="0%"`、`y1="100%" y2="0%"`、任意对角斜向、`objectBoundingBox` 与 `userSpaceOnUse`）分解为可编辑原生矢量色带组，并在 `warnings` 中返回明确降级提示（文本或描边引用线性渐变时亦提示降级为中点纯色）。
  - `<text>` 与富文本 `<tspan>`：支持 `<tspan>` 独立内联样式（`fill`、`font-weight`、`font-style`、`font-size`、`text-decoration="underline"`、`style`/`class`），自动转换为原生 `TextParagraph` 多段 `runs` 富文本并精确测量总宽度与行高。
- **明确拒绝边界（绝不静默误解）**：
  - `SVG_TOO_LARGE` / `SVG_TOO_COMPLEX`：超过 128 KB、嵌套过深或节点过多。
  - `SVG_UNSAFE`：拒绝 `<!DOCTYPE` / `<!ENTITY`、`<script>`、`<foreignObject>`、`on*` 事件属性、任何外部链接（`http(s):`、`//`、`javascript:`、`data:`）及 `<image>` 位图嵌入。
  - `SVG_UNSUPPORTED`：明确拒绝 `<radialGradient>` 径向渐变、带 `gradientTransform` 或非 `pad` `spreadMethod` 的线性渐变、`clipPathUnits="objectBoundingBox"`、对 `<text>` 应用 `clip-path`、含独立坐标偏移或字距排版的 `<tspan>`（`x`/`y`/`dx`/`dy`/`rotate`/`textLength`/`letter-spacing`/`baseline-shift` 等），以及 `<filter>`、`<pattern>`、`<mask>`、`<textPath>`、动画标签。
- **网页端粘贴**：`apps/web/src/clipboard.ts` 自动识别剪贴板中的 `image/svg+xml` 或 `<svg>` 源码并分解为画布可编辑对象；违规或不支持特性的 SVG 直接抛出中文 `DocumentError` 原因提示。

### 2.3 图像矢量遮罩 (`image.clipPath`)、翻转组合与 PPTX 真实回读

- `ImageOptions` 新增可选 `clipPath?: VectorPath`（归一化 `0..1` 矢量路径），支持 `setImage` 更新与清空（`clipPath: null`）。
- **四端一致（含 `flipH` / `flipV` 翻转组合）**：网页画布（`Path2D` 裁剪）、服务端 PNG/PDF（SVG `<clipPath>`）、导出 PPTX（`<p:pic>` 原生 `<a:custGeom>`，当组合 `flipH`/`flipV` 时自动在 `<a:xfrm>` 翻转坐标系中预镜像路径）与 `importPptx` 回读（自动反镜像还原至元素归一化坐标系）均完整保留 `crop`、`flipH`/`flipV` 与 `clipPath`。
- **不支持组合明确拒绝**：图片母版占位符（`picturePlaceholder`）或含 EXIF 相机旋转方向（`orientation !== 1`）的图片若叠加 `clipPath`，在导出时明确抛出 `UNSUPPORTED_IMAGE_MASK` 错误，绝不静默丢失遮罩。

---

## 3. 受权素材体系、开放许可图库与可选 AI 专属插图

在 `apps/web/src/AgentPanel.tsx` 新增折叠式 **「素材」** 入口（`apps/web/src/AssetPanel.tsx`，不改动 `TaskPanel` 及其他工作流），配合 `apps/api/src/asset-library.ts` 统一管理文稿受权图片与来源边界：

### 3.1 本稿可复用原图收集、定位与本地上传复用

- **接口**：
  - `GET /api/decks/:id/assets`（需文稿 `read` 权限）：返回当前文稿关联的受权图片目录（区分可复用原生原图 `isReusableOriginal: true` 与 `officeFallback` 兼容预览）、所在页面/对象位置、页面来源推断文本、已记录的 `AssetProvenance` 及 AI 专属插图可用状态（不含任何密钥）。
  - `POST /api/decks/:id/assets/provenance`（需文稿 `edit` 用户权限，拒绝 Agent 调用）：为受权 `assetId` 记录结构化来源（`deck` / `upload` / `wikimedia` / `ai`）。
- **前端能力**：
  - 直接扫描当前 `Deck`（各页 `image` 与整稿 `logo`）并与服务端受权素材目录合并，支持一键在画布定位页面与对象（`onLocate`）、一键复制 `assetId`、复制规范出处或复制带出处/边界提示的 Agent 引用指令。
  - 上传本地 PNG/JPEG（`<= 5 MB`）直接复用既有 `imageUpload`（`apps/web/src/clipboard.ts`）与 `POST /api/assets` 受权存储流程。

### 3.2 Wikimedia Commons 开放许可检索与浏览器明确选用导入

- **隐私与外发边界**：仅在用户手动输入关键词并点击“搜索”后，浏览器才向固定地址 `https://commons.wikimedia.org/w/api.php` 发起位图检索；**严禁自动外发当前文稿标题、正文或备注**。
- **许可过滤与署名展示**：仅保留明确开放许可图片（`CC0`、`Public Domain` / `PD`、`CC BY`、`CC BY-SA`、`GFDL`、`FAL`、`Attribution`；自动剔除 `NonFree`、`CC BY-NC`、`CC BY-ND`、合理使用或缺省许可条目），清晰展示作者、许可协议、原始详情链接（`https://commons.wikimedia.org/wiki/...`）及可一键复制的规范出处文字。
- **选用后下载入库**：仅当用户在浏览器明确点击某张结果的“选用并导入本稿”后，才从固定域名 `https://upload.wikimedia.org` 下载 PNG/JPEG（校验文件头魔数与 `<= 5 MB`），转为 `File` 送入既有 `imageUpload` -> `POST /api/assets` 受权上传管道并记录 `wikimedia` 来源元数据。

### 3.3 可选 AI 专属插图（独立 `SUSLIDE_IMAGE_API_KEY` 与本人确认门禁）

- **接口**：`POST /api/decks/:id/assets/ai-generate`（体参数 `{ prompt: string, size?: '1024x1024' | '1536x1024' | '1024x1536', confirmed: boolean }`）。
- **凭证隔离与默认禁用**：
  - 仅读取本机管理员显式配置的独立环境变量 `SUSLIDE_IMAGE_API_KEY`；**默认未配置时清晰提示不可用并返回 `503 AI_IMAGE_DISABLED`**。
  - **严禁套用** Codex、`OPENAI_API_KEY`、`SUSLIDE_AGENT_TOKEN`、`SUSLIDE_EDITOR_TOKEN` 或其他任何凭证；前端永不读取或接触密钥；上游报错自动脱敏 `sk-*`。
- **权限、本人确认与单张受权存储**：
  - 仅限对当前文稿具备 `edit` 权限的登录用户本人发起（拒绝只读账号与任何 Agent 身份自动调用，`403 FORBIDDEN`）。
  - 必须经前端二次确认框勾选并传入 `confirmed: true`（否则返回 `422 CONFIRMATION_REQUIRED`，不发起任何网络请求），仅发送用户输入提示词至固定接口 `https://api.openai.com/v1/images/generations`（`model: 'gpt-image-1'`, `n: 1`），仅接受内联 `b64_json` PNG/JPEG 数据（拒绝跟随外部临时 URL），直接调用既有 `uploadImageAsset` 存入本地受权素材库。
- **图像来源与使用边界**：自动写入 `kind: 'ai'` 来源标注与使用边界说明（`仅用于概念示意或版面视觉插图，须保留 AI 生成来源标注，严禁冒充真实摄影、实验观测或第三方权威数据图`）。
