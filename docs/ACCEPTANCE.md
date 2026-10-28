# 当前五阶段实现与验收核对

核对日期：2026-10-29。范围保持原持续 Goal；本表区分功能实现、已有证据与尚缺的综合验收。
不能据“功能都已有入口”把尚缺的目标应用证据记为通过。

| 原目标 | 实现与行为证据 | 桌面/交付证据 | 本轮核对 |
| --- | --- | --- | --- |
| 持久化组合/解组、锁定、选择面板、批量排版 | `packages/document/src/groups.test.ts`、`object-state.test.ts`、`tests/integration.test.ts`；`scripts/check-groups.py`、`check-object-state.py`、`check-editing.py` | `scripts/check-native-office.py --apps wps`；原生 `p:grpSp`、可编辑组内文字/图片及保存重开，另有原生状态导出测试 | 实现及 WPS 证据已有；组合为单层 |
| 富文本/段落/列表/缩进/垂直对齐/溢出、图片裁剪替换、基础图形和连接线 | 文档和 PPTX 的 text/image/connectors 测试；浏览器 rich-text/images/connectors 记录 | `native-office/`、`native-connectors/result.json` 中实际 WPS 打开、移动/编辑、保存重开；原图/裁剪和连接关系检查 | 实现及 WPS 证据已有；连接线为直线 |
| 整稿主题、受控版式/占位符、页码页脚与 Logo | themes/layouts/picture-placeholders/data-layouts/footers/logo 浏览器记录及模型/导出测试 | `native-theme/`、`native-layouts/`、`native-picture-placeholders/`、`native-footer/`、`native-logo/`、`native-data-layouts/` | 实现及已记录的 WPS 能力通过；Office 内再次换主题的图表配色联动没有验收 |
| 原生表格及柱/线/饼图、单元格/系列数据编辑 | `packages/document/src/table.test.ts`、`chart.test.ts`，对应 PPTX 测试及真实 MCP 集成；tables/charts 浏览器记录 | `native-tables/result.json`、`native-charts/result.json`：真实原生表格、内嵌 XLSX、编辑及保存重开 | 当前支持范围已验证；复杂合并/公式/组合图继续后置 |
| 版本/评论/身份权限、备注/演讲者视图、PDF/固定分享、网页 Codex 局部任务 | `tests/access.test.ts`、`comments.test.ts`、`sharing.test.ts`、`tasks.test.ts`、`task-worker.test.ts`、`codex-runner.test.ts`；versions/members/comments/notes/delivery/tasks 浏览器记录 | `native-versions/`、`native-comments/`、`native-notes/`、`tasks/native/`；PDFium 实际打开并渲染 PDF | 功能已落地并完成所列本地验证；下列综合验收仍需闭合 |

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
- `npm run test:integration`：64 项接口、MCP、权限及进程行为检查通过。其中进程故障协议使用受控测试程序；隔离 worker 测试建立临时数据库和独立 API，不重启用户的服务。
- 浏览器累计 665 项，包含新增真实 Codex 26 项与任务范围/失败记录重试 7 项。排版 41、图表 31、评论 25、备注/演讲者视图 35 项已回归。
- 真实模型完整验证了局部标题修改和从空白生成两页含原生表格的演示，另有按对象类型读取和失败记录重试的真实 Codex 调用；无终端调用。失败记录重试的初始失败状态为明确标注的测试夹具，未冒称上游实际故障。
- `scripts/check-native-tasks.py`：WPS 12 打开两份实际浏览器下载的 PPTX，修改原生标题/生成表格单元格并保存重开，原数据页及并发人工文字保留。
- 构建、类型检查与差异空白检查通过。服务维持 `http://localhost:5173`，API/MCP 位于 `127.0.0.1:3001`。

## 仍需补充的综合验收

1. **三类完整通用场景材料**：数据汇报已有真实模型生成与数据对象样例；仍需整理独立的教学/技术讲解、以图片为主的个人或项目介绍，与数据汇报一起完成统一演示和导出核对。局部对象测试不替代完整材料验收。
2. **Microsoft PowerPoint 实际打开/编辑/保存/重开**：本机 WPS 12 的结果已记录。先前 PowerPoint COM 返回 `0x80080005`；本次只读检查未检测到可调用的 `POWERPNT.EXE` 或 Microsoft Office 安装项，残留 ProgID 不等于可用客户端。未重试或冒称 PowerPoint 通过。竞品计划共同标准中写的双客户端验收尚未满足。

因此完整 Goal 保持 active，不能以当前功能里程碑替代尚缺的综合验收。当前 PDF 为图像页面，文本不可选择/检索；已有 PPTX 导入、DOCX/PDF 输入解析、复杂母版、动画音视频、支付市场沿用已确认的后置范围。
