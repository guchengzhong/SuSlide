# 逐组实时草稿与统一提交

2026-11-04。网页任务与外部 MCP Agent 已接入增量草稿：每组修改完成后推送实际草稿状态，完成后统一审阅、提交和撤销。

## 网页使用

1. 在 Agent 工作区发起任务。新任务会按 PPT Skill 分组生成，并自动跟随本次任务。
2. 观察“分析与规划 → 逐组调整 → 预览检查 → 生成完成”，以及已更新组数和当前组对象高亮。外部 Agent 的草稿可点击“观察实时草稿”，或开启“跟随实时草稿”。
3. 生成中正式文稿保持原状态，自动合入也会等待整份草稿完成。
4. 用户可随时停止生成。已经完成的组保留，可以显式应用已完成部分或拒绝；应用后整批修改可一次撤销。
5. “返回正式稿”退出跟随并允许人工编辑。不同字段的同期编辑会合并进实时草稿；重叠字段的变化会使草稿进入冲突状态，需要基于最新正式稿重新生成。

切换页面、编辑内容或打开编辑弹窗时不会强制跳回 Agent 页面。重新开启跟随可继续观察。任务结束、超时、失败或服务重启时，尚未完成的网页任务草稿变为停止状态，不会把半成品自动应用。

## MCP 协议

| 工具 | 职责 |
| --- | --- |
| `draft_begin` | `deckId`、`title`、`idempotencyKey`，可带 `contextId`；返回 `draftId` 和初始 `version` |
| `draft_get` | 读取最新草稿版本、阶段、组数、状态和布局提醒 |
| `draft_update` | `expectedVersion`、唯一 `idempotencyKey`、`label`，可带 `phase`、`ops`、`readSet`；追加一个真实操作组 |
| `draft_finish` | 检查结束后，携带最新版本与请求编号，使整份草稿进入待审 |
| `draft_stop` | 停止当前草稿，保留已完成部分；后续增量拒绝写入 |

`presentation_inspect`、`object_get`、`table_cells_get`、`chart_data_get`、`slide_notes_get`、`selection_plan`、`slide_preview` 和 `proposal_validate` 均支持可选 `draftId`。省略它时沿用正式稿读取；指定后读取或检查当前草稿，包括前一组刚创建的对象。

典型流程：

```text
task_context → draft_begin(contextId)
  → object_get(draftId) → draft_update(标题组)
  → object_get(draftId) → draft_update(图片或正文组)
  → draft_update(phase=checking) → slide_preview(draftId)
  → 必要的局部修复 → draft_finish
  → 网页人工或自动合入 → 一次正式操作 / 一次撤销
```

两种版本各有用途：`expectedVersion` 是草稿状态版本，`readSet` 是当前草稿内对象 / 字段版本。同一对象被前一组修改后应重读；遇到 `DRAFT_VERSION_CONFLICT` 时先 `draft_get`，再重读相关字段。

每组最多 60 个操作，一份草稿最多 600 个操作、100 次增量请求。空 `ops/readSet` 可以报告真实规划或检查阶段，不增加已完成组数。空草稿完成时不产生正式修改。原 `proposal_create` 保持单批提案兼容语义。

## 一致性与恢复

- **每组真实提交**：一个 `draft_update` 事务校验并保存成功后才产生进度事件。前端没有定时播放已经完成的结果。
- **单次正式提交**：服务端保留完整操作序列，将中间读取归一到正式稿字段基线，最终仍由现有 `applyBatch`、权限与撤销协议提交。
- **持久化**：`proposal_streams` 保存当前正式基线；`proposal_stream_requests` 保存幂等请求，提案记录保存最新草稿及进度。
- **并发人工编辑**：正式操作事务内重新检查生成中的草稿。无冲突时合并人工内容并推进草稿版本；冲突时立即停止追加，保留候选与原因。
- **事件顺序**：WebSocket 每组推送带版本的实际草稿快照，前端按版本合并。过期 HTTP 响应或重复事件不会覆盖较新的状态。重连直接读取最新持久化状态，不回放漏掉的中间帧。
- **停止竞态**：停止已就绪但尚未应用的实时草稿，也会转为需手动决定的停止状态。停止和正式应用通过文稿事务锁确定先后；已经成功应用的内容使用正常撤销。
- **应用版本校验**：实时草稿的人工应用接口携带 `expectedVersion`。停止前发出的旧自动应用请求会被拒绝，用户采纳部分结果时使用停止后的新版本。
- **两类执行器**：停止网页任务会关闭执行凭证并终止 CLI 进程；停止外部 Agent 草稿会关闭该草稿的后续写入口。外部程序的进程生命周期仍由它的客户端管理。
- **来源与范围**：草稿只能由原 Agent 追加；每组重新检查授权，页面 / 对象范围及原有锁定规则继续生效。技能上下文随整份提案关联，供经验学习追溯。

目前逐组展示由 Agent 按语义组织操作，组内相关对象可以一起更新。首批 Skills 已升级为 `1.1.0`，旧版本和旧任务上下文继续保留。

## 验证

```bash
node --env-file=.env --import tsx --test tests/streaming.test.ts
conda run -n mappt python scripts/check-streaming.py
conda run -n mappt python scripts/check-streaming.py --live
```

`streaming.test.ts` 使用临时数据库、独立 API、真实 MCP 与 WebSocket，覆盖逐组到达、正式稿隔离、一次撤销、同字段多步 / 新对象编辑、幂等和并发版本、人工编辑合并与冲突、授权、停止竞态、断线状态恢复、网页执行器以及硬重启。

本轮通过 10 项实时草稿检查、8 项技能 / 经验检查、82 项既有接口与执行器检查、196 项文档 / PPTX 检查，共 296 项自动测试；标准类型检查、生产构建和差异空白检查通过。构建保留既有的主包体积提示。

浏览器检查已验证：第一组只改变标题像素而正文像素不变；断线期间第二组持久化并在重连后恢复；生成中自动合入等待，完成后整批应用并一次撤销；中途停止保留部分草稿且拒绝后续写入。证据在 `.local/streaming/browser-result.json`、`group-one.png`、`group-two-recovered.png` 和 `stopped.png`。

`--live` 使用本机真实 Codex，记录首组在任务运行期间的可见时间、实际组数、完整任务耗时及最终提案状态，结果位于 `.local/streaming/live-result.json`。协议夹具只用于故障与调用链路测试。

本机真实 Codex 已完成两组文字修改：首组可见时间 38,995 ms，完整任务 83,656 ms，标题先更新、正文后更新，最后统一进入待审，原位置和样式保留。这是一次实际样例，时间包含模型调用及工具执行；截图为 `live-first-group.png` 和 `live-finished.png`。
