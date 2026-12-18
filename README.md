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
  <a href="#接入-agent">agy 接入图解</a> ·
  <a href="docs/REFERENCE.md">使用手册</a> ·
  <a href="https://github.com/guchengzhong/SuSlide/issues">反馈问题</a>
</p>

![SuSlide 编辑器。左侧浏览六页缩略图，中间编辑《城市骑行观察报告》的封面，右侧向 Agent 描述修改要求。](docs/images/editor.png)

**SuSlide 是一款在本机运行的协作式 PPT 编辑器。** 你可以从空白页开始，也可以导入已有的 PowerPoint 文稿。用鼠标选中标题、图表或几张不连续的幻灯片，让正在使用的 **Codex CLI、OpenCode 或 agy** 帮你改稿。在画布上查看草稿，决定采纳哪些修改，再导出 PPTX 或 PDF。

## 快速启动

在 Linux 或 Windows 的 WSL2 中准备好 Git、[Node.js 24+](https://nodejs.org/) 和 npm。启动脚本使用 Bash、`flock` 和 Linux 的 `/proc`。在终端执行以下命令，已克隆仓库的用户可直接进入项目目录执行 `npm ci`。

```bash
git clone https://github.com/guchengzhong/SuSlide.git
cd SuSlide
npm ci
```

### 选择一种方式启动数据库和编辑器

SuSlide 用 **PostgreSQL** 保存文稿、版本和协作记录。**Podman 只负责在默认安装方式下启动数据库**。Codex CLI、OpenCode 和 agy 都可以直接在本机运行，手动编辑 PPT 也无需安装任何 AI 客户端。

**方式 A · 用 Podman 自动启动数据库**

安装 [Podman](https://podman.io/docs/installation)，确认 `podman info` 能正常运行，再执行以下命令。

```bash
npm run start:local
```

首次启动会下载 PostgreSQL 17 镜像并生成配置。看到 `SuSlide 已就绪` 后，网页和 API 会在后台运行。使用 `npm run stop:local` 可以停止这两个服务，数据库和文稿会保留。

**方式 B · 连接已有的 PostgreSQL，免装 Podman**

1. 准备一个专用空数据库和有建表权限的账号。已用 PostgreSQL 17 验证。
2. 在仓库根目录执行 `npm run setup`，生成本地配置和初始登录信息。
3. 编辑根目录的 `.env`，只替换 `DATABASE_URL`。将下方示例中的用户名、密码、主机、端口和库名换成实际值。密码含特殊字符时需要 URL 编码。
4. 运行 `npm run dev`，保持终端开启。按 `Ctrl+C` 停止。后续仍用 `npm run dev` 启动，`start:local` 会调用 Podman。

```dotenv
DATABASE_URL=postgresql://USERNAME:PASSWORD@127.0.0.1:5432/suslide
```

### 打开第一份 PPT

1. 打开 **[localhost:5173](http://localhost:5173)**，注册账号，或用 `.local/owner-login.txt` 里的 `local-owner` 账号和密码登录。
2. 把仓库里的 [examples/city-cycling.pptx](examples/city-cycling.pptx) **直接拖进编辑器**。出现“松开即可导入 PPTX”时松手，示例会作为新文稿打开，原稿保持不变。也可用 **文件 → 导入 PPT（.pptx）**。每次支持一份 25 MB 以内的 `.pptx`，旧版 `.ppt` 请先另存为 `.pptx`。
3. 双击封面标题改字。选中左侧缩略图，按 `Enter` 新建空白页，按 `Ctrl+D` 复制，按 `Ctrl+Z` 撤销。按 `?` 查看快捷键。

<details>
<summary>查看拖放导入示例</summary>

![从文件管理器拖入六页骑行报告，界面提示松开后新建文稿](docs/images/pptx-drop.png)

</details>

<details>
<summary>排查启动问题与保护本机配置</summary>

- 默认网页端口为 `5173`，API 端口为 `3001`。访问 [健康检查](http://127.0.0.1:3001/health) 查看 API 和数据库是否连通。
- 方式 A 使用本机端口 `5433`，日志位于 `.local/dev.log`。方式 B 使用连接串中的数据库端口，日志直接显示在终端。
- 初始化会创建 `.env`、项目 MCP 配置及本机 Codex 的 `suslide-local` 配置文件。请妥善保管这些文件和 `.local/` 下的登录信息。请勿将开发服务直接暴露到公网。

</details>

## 接入 Agent

### 用 agy CLI 接入当前文稿

**先打开 agy。** 在运行 SuSlide 的同一 Linux 或 WSL2 环境中，另开终端，进入刚才克隆的 `SuSlide` 目录。如果你已经在这里和 agy 聊天，可以直接复用该会话。

<details>
<summary>第一次用 agy？展开查看安装和登录命令</summary>

以下是 Google [Antigravity CLI 官方安装指南](https://antigravity.google/docs/getting-started/?tab=cli) 的 Linux 安装方式。请先核对[安装脚本](https://antigravity.google/cli/install.sh)及来源。

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
export PATH="$HOME/.local/bin:$PATH"
agy --version
agy login
agy login --status
```

按浏览器提示完成登录。如果浏览器没有自动打开，使用 `agy login --no-browser`。每次新开终端都找不到 `agy` 时，请把 `~/.local/bin` 加入 shell 的 PATH。

</details>

在仓库根目录执行 `agy`，等待聊天输入框出现。下图使用 agy CLI 1.6.0，账号、文稿 ID 和票据均已隐藏。

**①–② 在网页复制命令。** 打开文稿，点击顶部 **Agent → 接入 Agent → 一键复制**。保留这个弹窗，稍后回到这里确认。

![在 Agent 功能区点击接入 Agent，再点击一次性命令旁的一键复制](docs/images/agy-connect.png)

**③ 发给当前聊天。** 把刚复制的整行命令粘贴到 **agy 的聊天输入框**，按 Enter 发送。请使用网页实时生成的命令，直接在普通 Shell 里运行无法绑定当前聊天。如果 agy 询问执行权限，核对脚本名和参数后选择本次允许（Yes, run command）。

![agy 聊天输入框中粘贴接入命令的示意，按真实终端内容重排，敏感字段用占位符替代](docs/images/agy-terminal.png)

**④–⑤ 回到原网页确认。** 核对请求中的 Agent 名称和文稿名，点击 **确认接入**。看到“Agent 已接入成功”后关闭弹窗，查看对话框底部的在线状态。保留 agy 终端和原会话，让接入命令继续等待任务。

![确认来自 AGY 的接入请求，连接成功后在对话框底部检查在线状态](docs/images/agy-confirm.png)

<details>
<summary>没有出现确认按钮，或已接入但收不到回复？</summary>

- **等待接入**　先检查 agy 是否正在等你授权执行命令。若票据过期，点击“刷新命令”并重新复制。
- **连接目录**　新建的 agy 直连默认使用仓库内的 `.local/suslide-connect/`。需要在同一项目里接单和回复。显式的 `SUSLIDE_CONNECT_DIR` 设置仍然有效。该目录含私有凭据，请勿分享。
- **停等 · 请执行 next**　让原来的 agy 聊天执行 `node scripts/direct-session.mjs next`，保持会话开启。
- **回复未确认**　先查看网页任务状态。如果 agy 无法送达最终文字，已配对的本轮心跳进程会尝试补交。若仍未确认，请检查终端能否访问 `http://127.0.0.1:3001/health`，按提示允许本次命令访问本机服务。在预算内重试原来的 `reply` 命令，避免重新执行改稿操作。已经超时的任务需重新发起。[连接与恢复说明](docs/REFERENCE.md#在网页用本机-agent-改稿)

</details>

使用 Codex CLI 或 OpenCode 时，同样把网页生成的命令发到对应的聊天会话。只需接入一个客户端。

### 发出第一条改稿任务

选中封面，在右侧输入“只把封面主标题改为「骑行改变城市」，保留插画、配色和年份”，按 `Ctrl+Enter` 发送。右侧出现“正在执行”后，可以在画布查看草稿，审阅后选择应用或拒绝。

要同时改两页，打开 **视图 → 幻灯片浏览**，按住 `Ctrl` 依次点击第 2、4 页，点击 **交给 Agent**。确认输入框上方勾选的是这两页，再发送下面的要求。也可以直接粘贴参考图。

> 统一第 2、4 页的图表配色。用橙色突出早晚高峰和上下班通勤，其余数据用深绿色。保留所有数值、单位和来源。

![幻灯片浏览视图中，第 2、4 页以紫色边框标出，右侧 Agent 任务范围同步显示这两页。](docs/images/slide-overview.png)

最后打开 **审阅 → 兼容性检查**，根据提示定位风险页，再导出 PPTX 或 PDF。复杂动画、母版和字体仍需在目标软件中确认，详见 [PPTX 往返说明](docs/PPTX-ROUNDTRIP.md)。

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

```bash
npm test          # 运行文档操作和 PPTX 测试
npm run build     # 类型检查和生产构建
```

## Star History

[![SuSlide 在 GitHub 上的 Star 增长曲线](https://api.star-history.com/chart?repos=guchengzhong/SuSlide&type=date&legend=top-left)](https://www.star-history.com/#guchengzhong/SuSlide&Date)
