<h1 align="center">
  <img src="apps/web/public/suslide.svg" width="38" alt=""> SuSlide
</h1>

<p align="center"><strong>在浏览器里做 PPT，把选中的内容交给你常用的 AI 助手。</strong><br>
Less effort. Better slides.</p>

<p align="center">
  <a href="package.json"><img alt="SuSlide 0.17.0" src="https://img.shields.io/badge/SuSlide-v0.17.0-bc4628"></a>
  <a href="https://nodejs.org/"><img alt="Node.js 24+" src="https://img.shields.io/badge/Node.js-24%2B-087f69"></a>
  <a href="https://github.com/guchengzhong/SuSlide/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/guchengzhong/SuSlide?style=flat&amp;color=cc542d"></a>
</p>

<p align="center">
  <a href="#快速启动">快速启动</a> ·
  <a href="https://github.com/guchengzhong/SuSlide/raw/refs/heads/main/examples/city-cycling.pptx">下载示例 PPTX</a> ·
  <a href="#接入-agent">接入 Agent</a> ·
  <a href="docs/REFERENCE.md">使用手册</a> ·
  <a href="https://github.com/guchengzhong/SuSlide/issues">反馈问题</a>
</p>

![SuSlide 编辑器。左侧浏览六页缩略图，中间编辑《城市骑行观察报告》的封面，右侧向 Agent 描述修改要求。](docs/images/editor.png)

**SuSlide 是一款在本机运行的协作式 PPT 编辑器。** 你可以从空白页开始，也可以导入已有的 PowerPoint 文稿。用鼠标选中标题、图表或几张不连续的幻灯片，让正在使用的 **Codex CLI、OpenCode 或 agy** 帮你改稿。在画布上查看草稿，决定采纳哪些修改，再导出 PPTX 或 PDF。

## 快速启动

在 Linux 或 Windows 的 WSL2 中准备好 Git、[Node.js 24+](https://nodejs.org/)（含 npm）和 [Podman](https://podman.io/)。启动脚本使用 Bash、`flock` 和 Linux 的 `/proc`。手动编辑和导出无需安装 AI 客户端。

```bash
git clone https://github.com/guchengzhong/SuSlide.git
cd SuSlide
npm ci
npm run start:local
```

首次启动会下载 PostgreSQL 17 镜像、创建本地数据库并生成登录信息。打开 **[localhost:5173](http://localhost:5173)**，注册账号，或使用 `.local/owner-login.txt` 中的初始账号登录。

1. 打开 **文件 → 导入 PPT（.pptx）**，选择仓库里的 [城市骑行观察报告](examples/city-cycling.pptx)。这份六页示例使用模拟数据。
2. 双击封面标题改字。选中左侧缩略图，按 `Enter` 新建空白页，按 `Ctrl+D` 复制，按 `Ctrl+Z` 撤销。按 `?` 查看快捷键。
3. 打开 **视图 → 幻灯片浏览**，拖动页面调整顺序，双击一页回到画布。

<details>
<summary>启动、停止和本机配置</summary>

- `npm run stop:local` 停止网页和 API，保留数据库和文稿。再次运行 `npm run start:local` 即可继续。
- 默认使用本机端口 `5173`（网页）、`3001`（API）和 `5433`（PostgreSQL）。启动异常时检查 `podman info` 和 `.local/dev.log`。
- 初始化会创建 `.env`、项目 MCP 配置及本机 Codex 的 `suslide-local` 配置文件。请妥善保管这些文件和 `.local/` 中的登录信息。
- 当前启动方式适合本机使用。请勿将开发服务直接暴露到公网。

</details>

## 接入 Agent

以《城市骑行观察报告》为例，**只把第 2、4 页交给 Agent**，让它统一两张数据页的配色。

1. **接入当前会话。** 在项目目录打开常用的 CLI。在网页点击 **Agent → 接入 Agent**，复制页面生成的整行命令，发给该 CLI 中的助手执行。回到原网页确认连接。
2. **选定范围。** 在左栏按住 `Ctrl` 依次点击第 2、4 页，点 **交给 Agent**。连续选页用 `Shift`。确认右侧输入框上方显示的是这两页。
3. **描述修改。** 输入下面的要求，按 `Ctrl+Enter` 发送。也可以在对话中粘贴参考图。

> 统一第 2、4 页的图表配色。用橙色突出早晚高峰和上下班通勤，其余数据用深绿色。保留所有数值、单位和来源。

![幻灯片浏览视图中，第 2、4 页以紫色边框标出，右侧 Agent 任务范围同步显示这两页。](docs/images/slide-overview.png)

4. **审阅草稿。** 在画布查看修改过程。采用逐块创作时，可以中途停止，或在同一任务里继续调整。审阅提案后选择应用或拒绝。
5. **检查并导出。** 打开 **审阅 → 兼容性检查**，根据提示定位风险页。导入的 PPTX 默认优先保留原生结构。复杂动画、母版和字体仍需在目标软件中确认，详见 [PPTX 往返说明](docs/PPTX-ROUNDTRIP.md)。

> [!IMPORTANT]
> 接入命令含一次性票据，请只发给可信会话。选区限制的是 Agent 通过 SuSlide 工具读写文稿的范围。CLI 原有的本机权限仍然有效，模型服务也可能接收任务内容和图片。请按所用服务的数据政策处理敏感材料。

## 常用工作流

| 想做的事 | 操作 |
| --- | --- |
| 只改一个图文区域 | 框选对象后发起任务，可让 Agent 对齐元素、重排文字或调整留白。 |
| 统一多页样式 | 双击格式刷跨页连续使用，按 `Esc` 退出。用 `Ctrl+H` 批量替换正文、表格或备注，也可单独替换字体。 |
| 分开处理不同任务 | 从左侧任务列表新建对话。每条直连同时处理一个任务，并行处理可接入独立的 CLI 会话。 |
| 多人审稿 | 在工作空间邀请成员、设置权限和添加页面评论。遇到版本冲突时重新审阅，历史版本可恢复为副本。 |

## 文档与开发

- [使用手册与快捷键](docs/REFERENCE.md) · [Agent 连接与恢复](docs/REFERENCE.md#在网页用本机-agent-改稿) · [选区与权限](docs/AGENT-SEMANTICS.md)
- [内容块与实时预览](docs/DESIGN-BLOCKS.md) · [整稿质量检查](docs/PRESENTATION-QUALITY.md) · [编辑器内核](docs/EDITOR-KERNEL.md)
- [第三方依赖与字体许可](THIRD_PARTY_NOTICES.md) · [提交问题或建议](https://github.com/guchengzhong/SuSlide/issues)

完成首次启动后，如需前台开发，先运行 `npm run stop:local`，再运行 `npm run dev`。

```bash
npm test          # 运行文档操作和 PPTX 测试
npm run build     # 类型检查和生产构建
```

## Star History

[![SuSlide 在 GitHub 上的 Star 增长曲线](https://api.star-history.com/chart?repos=guchengzhong/SuSlide&type=date&legend=top-left)](https://www.star-history.com/#guchengzhong/SuSlide&Date)
