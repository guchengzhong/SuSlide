# 当前五阶段实现与验收核对

核对日期：2026-10-29。范围保持原持续 Goal 的五阶段功能与共同约束。
用户最新确认：“首版以 WPS 12 为准，PowerPoint 验收后置”。本表按这一明确决定核对本轮完成状态，不把未进行的 PowerPoint 检查记作通过。

| 原目标 | 实现与行为证据 | 桌面/交付证据 | 本轮核对 |
| --- | --- | --- | --- |
| 持久化组合/解组、锁定、选择面板、批量排版 | `packages/document/src/groups.test.ts`、`object-state.test.ts`、`tests/integration.test.ts`；`scripts/check-groups.py`、`check-object-state.py`、`check-editing.py` | `scripts/check-native-office.py --apps wps`；原生 `p:grpSp`、可编辑组内文字/图片及保存重开，另有原生状态导出测试 | 实现及 WPS 证据已有；组合为单层 |
| 富文本/段落/列表/缩进/垂直对齐/溢出、图片裁剪替换、基础图形和连接线 | 文档和 PPTX 的 text/image/connectors 测试；浏览器 rich-text/images/connectors 记录 | `native-office/`、`native-connectors/result.json` 中实际 WPS 打开、移动/编辑、保存重开；原图/裁剪和连接关系检查 | 实现及 WPS 证据已有；连接线为直线 |
| 整稿主题、受控版式/占位符、页码页脚与 Logo | themes/layouts/picture-placeholders/data-layouts/footers/logo 浏览器记录及模型/导出测试 | `native-theme/`、`native-layouts/`、`native-picture-placeholders/`、`native-footer/`、`native-logo/`、`native-data-layouts/` | 实现及已记录的 WPS 能力通过；Office 内再次换主题的图表配色联动没有验收 |
| 原生表格及柱/线/饼图、单元格/系列数据编辑 | `packages/document/src/table.test.ts`、`chart.test.ts`，对应 PPTX 测试及真实 MCP 集成；tables/charts 浏览器记录 | `native-tables/result.json`、`native-charts/result.json`：真实原生表格、内嵌 XLSX、编辑及保存重开 | 当前支持范围已验证；复杂合并/公式/组合图继续后置 |
| 版本/评论/身份权限、备注/演讲者视图、PDF/固定分享、网页 Codex 局部任务 | `tests/access.test.ts`、`comments.test.ts`、`sharing.test.ts`、`tasks.test.ts`、`task-worker.test.ts`、`codex-runner.test.ts`；versions/members/comments/notes/delivery/tasks 浏览器记录 | `native-versions/`、`native-comments/`、`native-notes/`、`tasks/native/`；PDFium 实际打开并渲染 PDF | 功能及本地端到端验证通过；三类完整材料另有以下综合证据 |

以上 `.local/` 路径均相对仓库根目录，保留本机证据，不作为公开源码附件。单条结果只证明其脚本断言的能力，不能用一个样例证明全部 Office 功能兼容。

## 贯穿各阶段的约束

- 人的 HTTP 接口和 Agent 的 MCP 接口共用文档操作/字段依赖服务；Agent 无正式批准工具。
- 幂等请求、同字段过期拒绝、跨字段并发、连续撤销/重做、删除/恢复后旧基线拒绝、原子失败均在模型与真实接口测试覆盖。
- 用户已有文稿不作为自动化修改对象；测试使用独立文稿/工作空间。版本回填保留真实快照，不补造缺失历史；并发删除父文稿的回填竞态已复现并修复。
- 网页 Codex 使用现有本机登录与模型配置，执行器不提供模型密钥给浏览器。任务范围由后端检查；执行结束关闭新调用能力，已收到提案仍经当前权限/范围/版本检查后人工批准。
- 所选对象任务可读取所在页上下文，但写入只限指定对象内容/样式/几何/数据；指定页面与整稿任务分别校验。停止、超时、失权、重启中断不改正式稿。
- CLI 原始输出仅在私有目录，页面只显示任务状态、摘要、实际工具事件和提案差异。受控进程故障测试与真实模型验收分别记录。
- 现有运行环境为 WSL 本地实例，沿用本机 Codex 配置供有编辑权成员发起任务；公网多租户、个人模型凭证和计费隔离尚不在本轮实现范围。

## 当前验证记录

- `npm test`：109 项文档模型/原生 PPTX 导出检查通过。
- `npm run test:integration`：65 项接口、MCP、权限及进程行为检查通过。其中进程故障协议使用受控测试程序；隔离 worker 测试建立临时数据库和独立 API，不重启用户的服务。
- 浏览器累计 688 项，包含真实 Codex 26 项、任务范围/失败记录重试 7 项及完整场景 23 项。排版 41、图表 31、评论 25、备注/演讲者视图 35 项已回归。
- 真实模型完整验证了局部标题修改和从空白生成两页含原生表格的演示，另有按对象类型读取和失败记录重试的真实 Codex 调用；无终端调用。失败记录重试的初始失败状态为明确标注的测试夹具，未冒称上游实际故障。
- `scripts/check-native-tasks.py`：WPS 12 打开两份实际浏览器下载的 PPTX，修改原生标题/生成表格单元格并保存重开，原数据页及并发人工文字保留。
- `scripts/check-scenarios.py`：数据汇报、教学讲解、图文项目介绍三套完整材料共九页，23 项浏览器/MCP 检查通过。固定版本复制到隔离验收空间，原图字节和全部页面像素一致；编辑只落在验收副本。累计浏览器检查更新为 688 项。
- `scripts/check-native-scenarios.py`：WPS 12 实际打开三份三页文件，核对并编辑封面/表格/曲线一致的数据、带连接线的教学组合，以及保留原图的图片裁剪；保存重开全部通过。组合移动后原生连接线宽由 55.5 pt 变为 73.5 pt，仍连接预期步骤。
- `scripts/check-scenario-pdf.py`：PDFium 打开三套九页 PDF，验证原生文字并按 1920×1080 渲染对照；只改变备注再次导出时，页面像素逐一相同。
- 构建、类型检查与差异空白检查通过。服务维持 `http://localhost:5173`，API/MCP 位于 `127.0.0.1:3001`。

## 用户确认的后续范围

1. **Microsoft PowerPoint 实际打开/编辑/保存/重开后置**：用户已明确首版本地验收以 WPS 12 为准。先前 PowerPoint COM 返回 `0x80080005`；只读检查未检测到可调用的 `POWERPNT.EXE` 或 Microsoft Office 安装项。后续有相应环境时单独验收，当前不宣称已通过。

按原五阶段功能、贯穿约束与用户最新 WPS 12 验收决定，本轮必需项已有以上实现和验证证据。PDF 以矢量图形和可检索文字导出。已有 PPTX 导入、DOCX/PDF 输入解析、复杂母版、动画音视频、支付市场沿用已确认的后置范围。此结论是约定首版本地目标的完成记录，不代表完整 Office 套件、全部历史 PPTX 或生产运营能力均已实现。

上述五阶段之后，受支持范围内的 PPTX 文件导入和保真往返已另行实现并验收，详见
[PPTX-ROUNDTRIP.md](PPTX-ROUNDTRIP.md)。其他后置项仍按各自边界处理。


## 追加的交互体验迭代

用户追加的系统剪贴板、缩略图双击放映、逐对象多选边框及精简/响应速度改进，
详见 [UX-ACCEPTANCE.md](UX-ACCEPTANCE.md)。新增 25 项浏览器/实际 WPS 剪贴板检查，
累计浏览器 713 项；排版、组合、图片、连接线与对象状态已回归。WPS 12 完成
复制→网页编辑→导出→WPS 再编辑/保存/重开的实际闭环，PowerPoint 仍后置。

### 彩色标签与粘贴延迟追加修复

用户明确反馈的是彩色形状内的文字。新增 11 项专项检查覆盖白字圆角标签、底色文本框、
内边距/居中/软换行、编辑时背景透出、撤销/重做，以及宿主并发隔离与中断恢复；另经 WPS 12
实际打开网页导出、修改文字、保存重开核对底色/白字。原有剪贴板 25、富文本 34 与接口 65 项已回归。
连续宿主读取约 8–25 ms，专项材料一次网页粘贴至保存约 111 ms；冷启动仍有初始化成本。
完整材料、原始耗时和限制见 `UX-ACCEPTANCE.md` 的追加记录。


## 2026-10-30 兼容性增量

普通表格、水平条形/同轴组合图、开放箭头和 WPS 两类表格剪贴板路径的最新实现、
真实保存重开、回归与交付位置见 [本轮验收](OVERNIGHT-2026-10-30.md)。
本页上方计数和后置范围为 2026-10-29 的历史记录。
