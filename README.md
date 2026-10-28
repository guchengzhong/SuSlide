# Mappt 本地原型

通用 PPT 编辑器，首轮通过 Codex＋MCP 实现可视化改稿。源码在此目录独立实现。

## 打开与启动

本机访问：<http://localhost:5173>。
运行环境为 Node.js 24 或更新版本、npm，以及可用的 Podman。

```bash
cd ~/code/mappt/code
npm ci
npm run start:local
```

`start:local` 生成私有本地配置，启动 PostgreSQL 容器，再在后台启动网页和 API。
首次需要网络下载 npm 依赖及 `postgres:17-alpine` 镜像。本机已完成这些准备。

```bash
npm run stop:local          # 停网页与 API，数据库和文档保留
npm run start:local         # 再次启动
npm run dev                # 前台开发模式；先停止已有后台服务
```

- 网页：`127.0.0.1:5173`，Windows 浏览器可通过 localhost 访问。
- API：`127.0.0.1:3001`；健康检查：`/health`。
- MCP：`http://127.0.0.1:3001/mcp`，Streamable HTTP。
- PostgreSQL：`127.0.0.1:5433`，容器 `mappt-postgres`，数据卷 `mappt-postgres-data`。
- 服务日志：`.local/dev.log`，后台进程记录：`.local/dev.pid`。
- `.env` 与 Codex 配置包含本地凭证，已忽略并以私有权限保存。

## 使用 Codex

服务启动后，在另一个终端运行：

```bash
cd ~/code/mappt/code
./scripts/codex.sh
```

该命令选择只增加 Mappt 连接的 `mappt-local` CLI profile，并使用现有 Codex 账号。
在网页切到“Agent”，点击“复制当前文稿的 Codex 指令”，粘贴到 Codex 中。
也可以直接要求它通过 Mappt MCP 读取某份文稿并提交局部修改。

网页会显示实际工具操作、修改前后内容及草稿。打开“跟随 Agent”可在画布查看目标
页面及对象，点击具体修改可定位。默认由网页用户批准或拒绝，Agent 无批准工具。
进行手工编辑时会停止自动跟随，正式稿与草稿明确区分。

本机 `codex` 命令是定制启动器，实际使用 `.codex-research` 配置目录，并带独立
模型转发。该启动器的模型调用在本次验收中超时；同版本标准 Codex CLI 已真实完成
读取、校验、提交提案及正式稿复查。本机 `.env` 的 `MAPPT_CODEX_BIN` 已指向通过
验收的标准 CLI，`scripts/codex.sh` 会使用它；没有替换全局 `codex` 命令。

其他机器通常不需要 `MAPPT_CODEX_BIN`。使用自定义配置目录的启动器时，可在 `.env`
设置 `MAPPT_CODEX_PROFILE_DIR`，再执行 `npm run setup`。此命令同时创建项目级
`.codex/config.toml`；项目级配置需要 Codex 信任项目后才加载，命名 profile 可显式选用。
官方配置参考：<https://developers.openai.com/codex/mcp>。

MCP 工具：

| 工具 | 用途 |
| --- | --- |
| `presentation_list` | 文稿列表 |
| `presentation_create` | 新建空白文稿 |
| `image_upload` | 上传 PNG/JPEG 原图资源；填入文稿仍需提案 |
| `presentation_inspect` | 分页读取页面及对象摘要、ID、版本 |
| `object_get` | 获取指定对象及字段版本 |
| `slide_preview` | 获取正式页或草稿页的 PNG 预览 |
| `proposal_validate` | 检查结构、依赖版本和越界情况 |
| `proposal_create` | 提交待审阅修改并实时通知网页 |
| `proposal_status` | 查询待审阅、已应用、拒绝或冲突状态 |

MCP 连接提供工具调用入口；平台自动唤醒 Codex 和后台任务编排尚未实现。

## 已实现

- 文稿创建、命名与切换；页面新增、复制、删除及排序。
- 中文多行文本、PNG/JPEG 图片、矩形、圆角矩形、三角形、椭圆、直线和箭头。
- 局部文字片段的字体、字号、颜色与粗体/斜体/下划线；段落对齐、行距、项目符号、多级编号、缩进、垂直对齐及溢出提示。
- 对象单选、多选、框选、整体拖动/等比缩放/旋转、位置与尺寸设置，文字粗体/斜体/下划线/行距及颜色/透明度。
- 文件菜单和开始、插入、设计、排列、放映、视图、Agent 分组功能区。
- 对象批量剪切/复制/粘贴/删除、层级调整、页面或对象间对齐、水平/垂直等距分布。
- 持久化单层组合/解组；组内文字编辑、整组变换/复制/删除、组合页面复制与原生 PPTX 组合导出。
- 选择面板按对象或整组锁定/解锁、隐藏/显示；状态持久化、可撤销，并保留原生导出标记。
- 图片可视化裁剪、重新框选、保留图框替换、适应/填充/拉伸；保留原图，支持组内编辑和原生裁剪导出。
- 原生连接线：自由端点或附着到对象四边，拖动中实时跟随；支持端点拖动吸附、属性编辑、组合变换、复制/删除关系处理及 MCP 审阅。
- 受控版式与占位符：空白、标题页、标题正文、双栏、目录、章节、图文介绍、结束页；文字与图片角色绑定、已有页切换/重置、内容保留、页面复制及原生 PPTX 占位符。
- 空图片图框可上传填入、替换、裁剪、清空、撤销；保留 ID/几何/角色，支持 MCP 原图上传与草稿审阅。
- 统一 Logo：上传/替换、位置/尺寸/透明度、首页显示规则、整稿继承、独立版本与撤销，导出各页原生图片。
- 整稿主题：四种预设、自定义五种颜色和标题/正文字体，保留手工覆盖与锁定对象；新建内容继承、恢复主题样式、原子撤销及 MCP 审阅，导出保留原生主题引用。
- 整稿页码与单行页脚：首页隐藏/显示、字号/颜色、随页序编号、保存/撤销及 MCP 审阅；PPTX 页码为原生字段。
- 拖动智能吸附到页面及其他对象的边缘/中心线，方向键微调；标题/正文/双栏新建版式及当前页配色。
- 编辑视图缩放、滚动、网格、中心参考线、像素标尺和面板显示开关。
- PostgreSQL 自动保存，刷新与服务重启后恢复。
- WebSocket 同步，两会话可共同编辑；按字段校验版本。
- 幂等提交、原子修改组、过期提案冲突保护。
- 浏览器保留未确认修改，重连后重试；冲突候选保留供查看与复制。
- 本会话撤销/重做；撤销会检查后续字段修改，不整稿覆盖他人内容。
- Codex MCP 提案、实时草稿预览、逐项定位、批准/拒绝和操作记录。
- 原生文本框、形状及图片的 PPTX 导出；图片透明度保留。
- 站内演示、翻页和退出。

## 菜单与功能区

- **文件**：新建演示、打开工作区已有文稿、重命名、保存、导出 PPTX。
- **开始**：对象剪贴板、页面与版式切换/重置、字体、段落、形状与编辑工具。
- **插入**：文本、图片、基础形状、直线/箭头、连接所选对象、页码与页脚；更多版式菜单含全部 8 种版式。
- **设计**：整稿主题、统一 Logo、当前页配色与背景；页面可恢复主题背景。
- **排列**：全选、组合/解组、批量置顶/置底和前后移动，对齐参照切换、等距分布；单对象旋转、精确位置与尺寸。
- **放映**：从头开始、从当前页开始，以及导出。
- **视图**：适应窗口、25%—200% 缩放、网格/参考线/像素标尺、智能吸附与面板开关。
- **Agent**：复制创作指令、操作记录、修改审阅、跟随与返回正式稿。
- **图片格式**：选中图片时显示裁剪、替换、恢复完整原图及图框显示方式。

对象剪贴板限当前浏览器会话，输入框继续使用原生文字剪贴板。选中文本框时，文字
格式作用于整框；双击进入编辑后，功能区作用于文字选区或所在段落。配色作用于当前页。
网格、标尺和参考线仅用于编辑视图，不进入导出文件。
文字编辑使用 Ctrl/Command＋Enter 提交，Escape 放弃。编辑中“撤销/重做”操作本地文字，
提交后进入正式操作栈；直接导出会先保存当前文字。支持项目符号、数字编号和 0—4 级
列表层级，普通段落按 18 pt 增减缩进。超出文本框时属性面板提醒，垂直溢出可适应文字高度。
包含局部格式的对象在属性面板提供只读内容预览，请在画布编辑，以保留文字片段样式。
图片裁剪可拖动边角、移动区域、重新框选或输入百分比。取消不改正式文稿；应用只改
图片内容字段，图框位置、尺寸、旋转及透明度保留。适应完整显示所选区域，填充按图框
比例居中裁边，拉伸直接铺满图框；“恢复完整原图”清除裁剪并切回适应。
替换保留对象 ID、名称和图框，同时清除旧图片的裁剪并保留显示方式。双击组内图片
可单独裁剪，无需解组。属性区和对象列表分别滚动，选择对象时列表位置保持稳定。
“开始/插入 → 更改版式”可将标题/正文角色绑定到现有未锁定且未组合的文本框，也可新建
空占位符。预览确认后会调整这些对象的位置、字号、粗体和段落对齐，保留文字、局部
格式、手工颜色/字体与其他对象；减少角色时，多余内容保留为普通文本框，并在预览中
说明。可手工移动或格式化占位符，“重置版式”恢复受控位置与基础字号/对齐。
图片占位符双击或点击“添加图片”可填入原图；填入、替换和清空都保留图框 ID、位置、
角色与连接。空框也可复制，编辑提示不进入正式预览与导出。适应留白、填充、拉伸和
裁剪沿用图片工具，重置版式只恢复图框位置/尺寸/角度，保留图片内容与裁剪。清空可以撤销。
MCP 可用 `image_upload` 上传原图（纯 base64，PNG/JPEG，5 MB/4000 万像素以内），返回
资源 ID 与尺寸；上传只创建资源，填图仍须 `setImage` 提案。`assetId:null` 清空，新增空
图框须显式 `emptyImage:true`。图片占位符适应留白导出为原生图片及几何裁剪，保留原图
和四个外框连接点；WPS 已验证裁剪区域不泄露、旋转/透明度、移动/缩放跟随及保存重开。
占位符不能组合；属性面板可转为普通文本框或普通图片，之后可自由组合，也可通过版式对话框
重新绑定。删除和页面复制会同步更新角色，撤销恢复原 ID 与绑定。空占位符显示编辑提示，
双击即可填写；提示文字不进入正式稿、缩略图、演示或导出。已有旧版式中的文字原样保留。
MCP 使用 `applyLayout` 与页面 `layoutDependencies`，按返回的 `layoutSlots` 为各角色提供
已有文本框 ID 或新 ID，可同批填写新增占位符。`setLayout` 只改角色绑定，依赖页面版式、
组合状态与相关对象状态；删除或组合占位符前先移除绑定。PPTX 有独立的原生版式定义、
母版/页面关系与 `p:ph`，WPS 已实测其占位符类型、编辑、保存和重开。
撤销/重做等待服务端确认时，编辑暂时停用，保存状态显示处理中；依赖前一步的功能区
和快捷键命令等待当前修改完成，不用旧页面状态执行。
“设计 → 整稿 Logo”统一设置共享 Logo，可上传/替换原图、调整图框位置/尺寸/透明度和
首页显示规则；原图完整适应图框。Logo 不混入正文对象，新增页自动继承，排序后重新
判断首页；移除和修改均可撤销。MCP 使用 `setLogo` 与 `logoDependency`，修改须经提案
批准，其他正文更新不受影响。导出为各页可编辑的原生图片，完整母版编辑继续后置。
撤销/删除当前页面后会显示相邻存续页面，避免多页操作无故跳回第一页。
“设计 → 整稿主题”统一更改使用主题样式的文字、形状与背景，提供四种预设与颜色/字体
自定义。手工设置的颜色或字体退出对应字段的主题继承，后续主题继续保留这些设置，
其他字段仍可继承；锁定对象保持当前外观。属性面板可“恢复主题样式”，设计功能区可
“使用主题背景”。旧内容中原始默认颜色/字体可首次采用主题，其他自定义值保留。
新页面和新插入的内容继承当前主题，复制内容保留主题角色及手工覆盖；局部文字的显式
颜色/字体继续覆盖文本框主题。未安装的字体按目标设备字体回退，PPTX 不嵌入字体。
主题操作基于整稿版本，等待期间文稿变化会拒绝旧提案；撤销按实际修改字段恢复，保留
后续正文内容，后续同字段样式会阻止旧撤销。MCP 使用 `setTheme` 和 `themeDependency`；
`applyToContent=false` 仅供服务端历史恢复。`style.theme` 声明颜色/字体角色，显式声明角色
时会采用当前主题实际值。PPTX 保留调色板、标题/正文字体和主题引用；生成器拆分的特殊
富文本段保留当前外观与可编辑文字，这些段暂不转换主题引用。
按住 Shift、Ctrl 或 Command 点击画布对象或右侧对象列表可增减选择；从画布空白处
拖动可框选完整落在区域内的对象。Ctrl/Command+A 全选，Escape 清空选择，也可取消
尚未提交的鼠标拖动/变换。方向键移动 1 px，Shift＋方向键移动 10 px。
多选时拖动任一对象整体移动，拖动角点等比缩放，通过上方手柄整体旋转；
一次鼠标操作只保存一个原子修改组，可以一次撤销。多选仍是当前用户的临时选择，
可用 Ctrl/Command＋G 保存为组合，用 Ctrl/Command＋Shift＋G 解组；组合关系在刷新、
复制、页面复制和 PPTX 导出后保留。当前支持单层组合；将多个已有组合再次组合会先
解组，再合为一个新组合。双击组内文字可编辑内容，组与其他对象对齐时保持内部排版。
右键提供剪贴板、组合、层级、对齐、分布、全选和删除菜单。
选择面板每行的锁与眼睛按钮控制对象状态；组合行控制全部成员。锁定后禁止修改
内容/位置/样式、删除或解组，服务端同样校验；含锁定对象的页面也不能直接删除。
Agent 不能自行解锁，用户在 Agent 提案生成后锁定对象会阻止旧提案应用。
锁定对象可复制，粘贴副本默认解锁；复制页面保留锁定状态。未改动的新建锁定对象或
页面可以撤销创建，后续修改仍受版本检查保护。隐藏对象不显示在画布、缩略图和演示
中，原始内容仍保留，可在选择面板恢复显示。PPTX 保留隐藏对象及原生隐藏/几何锁定
标记；桌面 PowerPoint/WPS 对锁定标记的具体响应仍待实际应用验收。
选中两个图形、图片或文本框后，可从“插入 → 连接所选对象”建立连接箭头。选择线条后，
拖动两端圆点可脱离或吸附到对象的上/左/下/右连接点；属性面板可更改目标、连接边、自由
端点坐标及箭头。当前为直线连接，不自动绕开障碍。附着端随目标移动；组合变换只对自由
端点施加变换。锁定线条禁止修改连接关系，但仍跟随目标。删除目标会先把保留线条断开
在当前位置；若该线已锁定，需先解锁。复制整组关系会重映射目标，单独复制线条会断开
未复制目标。MCP 线条使用 `setConnector` 和 `connectorDependencies`，不能用 `setGeometry`。
“插入 → 页码与页脚”统一设置整稿底部内容，支持单行文字、页码、首页显示、颜色和 8～24 pt
字号。隐藏首页时第二页仍编号 2，页面排序后自动更新。页脚独立于正文对象，不出现在
对象列表中；可从同一入口修改或关闭。过长文字会提示缩短或减小字号。MCP 使用
`setFooter` 与整稿 `footerDependency`，旧设置不会覆盖人工新配置。导出后页脚为可编辑
文本框，页码为原生 `slidenum` 字段；WPS 重排、保存并重开已验证编号自动更新。
默认启用智能吸附；按住 Alt 拖动可临时绕过，也可在“视图”中关闭。
多个对象默认对齐到所选范围，也可切换到页面；等距分布按可见边缘计算并固定两端，
至少选择三个对象。对齐与分布均考虑对象旋转后的可见边界。
预览 Agent 草稿时，文稿修改工具禁用，仍可调整视图和审阅提案。
文件菜单支持方向键和 Escape，功能区选项卡支持方向键及 Home/End。

界面采用 PowerPoint 桌面版方向的紧凑布局：橙色标题栏、连续功能区、矩形控件、
平面属性标签和中性灰工作台。常规编辑使用橙色强调，Agent 草稿与审阅保留紫色区分。
界面样式与文稿中的主题、字体和颜色独立，调整界面不修改 PPT 内容。
当前视觉截图为 `.local/office-desktop-style.png`、`office-desktop-file.png` 和
`office-desktop-laptop.png`，已检查 1440×1000 和 1280×800 窗口。

## 当前边界

- 这是 localhost 单工作区原型；网页用户与 Agent 使用两种本地凭证。正式登录、
  邀请、多租户隔离、每个 Agent 的页面授权和完整账号系统尚未实现。
- 首轮接入 Codex；平台内置模型、多 Agent 后台编排、任务预算和计费尚未实现。
- 版式已覆盖八种内容类型加空白，文字/图片/数据占位符与统一 Logo 已实现。数据页绑定真实
  表格或图表；原生表格及柱/线/饼图已实现，嵌套组合、折线/曲线连接和
  复杂模板尚待扩展。
- 已有 PPTX 导入、DOCX/PDF 解析、PDF 导出、分享及完整版本管理尚未实现。
- 撤销按钮的会话栈在刷新后重置；数据库中的操作记录仍保留。
- 新操作支持通过内容快照及撤销来源校验的连续撤销/重做；旧记录继续使用原有字段版本检查，无法证明安全时不会强制覆盖。
- 浏览器断线恢复保存已验证，不提供完整离线编辑应用；同一文本字段不逐字符合并。
- 服务端 PNG 预览使用独立渲染适配器，文字换行与浏览器可能存在偏差。
- 局部文字编辑使用浏览器原生选区和格式命令，目前在 Chromium 验收；其他浏览器仍需单独验证。
- 导出已检查原生 OOXML、文字与图片格式。本机 WPS（COM Version 12.0）已完成图片、
  原生组合和普通文字的打开、编辑、保存、重开与 PNG 像素核对，覆盖裁剪、适应留白、
  填充、旋转和透明度。原生连接线已验证连接点、图形/图片框移动跟随及保存重开。该样例不等于全部文稿能力的目标软件验收。
- 本机 PowerPoint COM 启动失败（`0x80080005`），实际 PowerPoint 验收仍未完成。
- 字体未嵌入 PPTX。默认导出字体为 Noto Sans SC，目标机器可安装附带的 OFL 字体。

## 检查与验收

```bash
npm test                   # 文档操作行为测试
npm run test:integration    # 已启动 API/数据库下的 HTTP、MCP、WebSocket 与原生导出检查
npm run build              # TypeScript 检查与网页生产构建
```

浏览器验收使用已有 Conda `mappt` 环境：

```bash
conda activate mappt
python scripts/check-browser.py
python scripts/check-ribbon.py
python scripts/check-editing.py
python scripts/check-groups.py
python scripts/check-object-state.py
python scripts/check-rich-text.py
python scripts/check-images.py
python scripts/check-connectors.py
python scripts/check-footers.py
python scripts/check-themes.py
python scripts/check-layouts.py
python scripts/check-picture-placeholders.py
python scripts/check-logo.py
```

当前 WSL 可选运行本机已安装 WPS 的桌面验收：

```bash
python scripts/check-native-office.py --apps wps
python scripts/check-native-connectors.py
python scripts/check-native-footer.py
python scripts/check-native-theme.py
python scripts/check-native-layouts.py
python scripts/check-native-picture-placeholders.py
python scripts/check-native-logo.py
```

脚本生成独立测试副本，只关闭自己打开的演示，不退出可能同时包含用户文稿的应用实例。
记录位于 `.local/native-office/result-wps.json`，实际渲染、编辑后文稿位于其 `wps/` 子目录。
`--apps powerpoint` 可检查 PowerPoint；启动失败会记录错误并返回失败。

其他环境可安装 `requirements-dev.txt`，并运行 `python -m playwright install chromium`。

需要 Playwright 和 Chromium。脚本优先使用本机已有的 Playwright 浏览器缓存。
本轮浏览器验收覆盖中文编辑、真实拖动、图片像素与原生导出、透明度、页面管理、
撤销重做、断网恢复、双会话冲突、实时提案、批准、下载和演示。

`.local/browser-check.json`、`.local/codex-roundtrip.json` 记录验收结果；
`.local/codex-live-preview.png`、`.local/codex-applied.png` 为真实 Codex 提案的界面截图。
开发检查会创建独立测试文稿，不使用用户现有文稿。
功能区验收记录在 `.local/ribbon-check.json`，覆盖真实的格式、剪贴板、层级、对齐、
配色、版式、缩放、文件菜单、原生导出和键盘操作。
多选排版验收记录在 `.local/editing-check.json`，覆盖真实鼠标框选、批量变换与撤销、
对齐分布、吸附与 Alt 绕过、右键菜单、连续方向键、双会话同步及 MCP 批量提案审阅。
截图为 `.local/editing-selection.png`、`editing-laptop.png` 和 `editing-agent.png`。
组合验收记录在 `.local/groups-check.json`，覆盖组合/解组及撤销、刷新、组内编辑、
复制/删除、页面复制、原生组合导出、MCP 分组审阅，以及另一会话解组后的旧提案冲突。
截图为 `.local/groups-selection.png` 和 `groups-laptop.png`。
状态验收记录在 `.local/object-state-check.json`，覆盖锁定、隐藏、真实画布像素、刷新
恢复、批量保护、独立副本、撤销和原生导出；截图为 `.local/object-state-*.png`。
文字验收记录在 `.local/rich-text-check.json`，覆盖真实 DOM 选区格式、段落/列表/缩进、
连续撤销、编辑中直接导出、溢出、组合内精确定位和 MCP 保留格式改词。
截图为 `.local/rich-text-selection.png`、`rich-text-laptop.png`，服务端 MCP 草稿 PNG 为
`.local/rich-text-agent-preview.png`。
图片验收记录在 `.local/images-check.json`，覆盖 PNG/JPEG 真实像素、可视化裁剪、替换、
原图字节保留、刷新/复制/撤销、组内编辑、MCP 预览及冲突。界面截图为
`.local/image-crop-dialog.png`、`image-editor-selection.png` 和 `image-editor-laptop.png`。

文本模型保留纯文本 `text` 供检索，并可附带 `paragraphs`，其中包含段落样式与局部
`runs`；不以 HTML 作为持久化格式。普通对象继续使用 `setText`；含 `paragraphs` 的对象
使用 `setRichText`，两者均依赖 `text` 字段版本。为避免静默丢失格式，`setText` 不直接
覆盖结构化文字。换行须拆为独立段落。上限为 200 个段落、合计 2000 个片段和 10000 个字符。
锁定规则同样适用于富文本。整框改格式保留未涉及的局部样式，改词应保留其他片段和段落。
图片在 `assetId` 引用之外可附带 `image.crop` 和 `image.fit`。裁剪采用原图 0～1 相对坐标，
由 `setImage` 更新，使用独立 `image` 字段版本，避免覆盖后续替换，同时允许独立的几何或
透明度修改。MCP `object_get` 返回原图尺寸及 `imageDependency`。导出保留原始媒体字节；
适应模式存在留白时，透明图框和图片组成原生组合，组内图片仍可继续裁剪。这避免了
WPS 忽略图片 `fillRect` 留白设置的问题；不将图片或组合截图后代替原生对象。

组合数据与原生对象分开保存，组内对象继续使用页面坐标及稳定 ID；组变换提交成员几何
修改并依赖组合版本。MCP `presentation_inspect` 返回每页的 `groups` 与 `groupsDependency`；
`object_get` 支持组合 ID，返回成员及整组移动所需依赖。`groupElements` 需要页面的
`groups` 和 `elements` 依赖；`ungroupElements` 需要 `groups` 和组合的 `all` 依赖。
删除组内对象应先解组，两步可以原子提交。导出在 PptxGenJS 生成的受支持原生对象外
加入标准 OOXML 组合结构，保持子对象与图片引用，不将组合转成图片。

## 工程结构

```text
apps/web/                React + Konva 编辑器和审阅界面
apps/api/                HTTP、WebSocket、MCP 与 PostgreSQL 服务
packages/document/       数据模型、schema、版本依赖、操作与反向操作
packages/pptx/           原生 PPTX 导出
scripts/                 本地启动、Codex 连接与验收脚本
tests/                   服务端集成测试
```

数据库事务锁协调同稿提交，JSONB 保存当前文稿；操作记录和待广播事件与文稿在同一
事务内写入。网页与 MCP 使用不同入口和身份，最终复用文档规则与提案服务。

## 字体和第三方依赖

已提供 Noto Sans SC 常用简体中文子集的常规/粗体字体，许可证位于
`apps/web/public/fonts/OFL.txt`，来源记录为 `SOURCE.json`。字体来自锁定的
`@fontsource/noto-sans-sc` 包。浏览器通过 CSS 别名使用该字体，导出使用实际字体名。

如需重新生成字体文件，需要 Python `fonttools` 和 `brotli`：

```bash
python scripts/prepare_fonts.py
```

依赖版本由 `package-lock.json` 固定。第三方许可摘要和随附许可副本见
`THIRD_PARTY_NOTICES.md`、`third-party/`，它们不替代正式发布前的完整依赖审查。

本工程不编译或打包工作区中的 ONLYOFFICE 参考仓库及用户提供的 Skill；它们不属于
当前构建依赖。源码和本地凭证分开，发布时不应包含 `.env`、`.codex` 私有配置或 `.local`。

连接线检查记录在 `.local/connectors-check.json`（55 项），截图为 `connectors-editor.png` 和
`connectors-agent.png`；桌面连接线验收记录、实际渲染和保存文件位于 `.local/native-connectors/`。

页脚浏览器检查记录在 `.local/footers-check.json`（19 项），截图为 `footer-editor.png`；
实际 WPS 页脚编辑、原生页码随排序更新、保存重开的记录与文件位于 `.local/native-footer/`。

主题浏览器验收为 `.local/themes-check.json`（21 项），包括实际像素、预览/取消、整稿
撤销/重做、新建内容继承、手工覆盖、重新采用主题及 MCP 冲突；截图为 `theme-editor.png`。
`.local/native-theme/` 记录 WPS 实际打开、编辑并保存原生主题文稿，再仅修改导出包的
主题调色板并由 WPS 重开/渲染的结果：继承对象更新，手工与锁定颜色保留。WPS 12 未
暴露现代 `ThemeColorScheme` COM 对象，该检查没有将 COM 菜单改主题记为通过。

版式浏览器验收记录为 `.local/layouts-check.json`（37 项），包含预览/取消、保留内容、
绑定/转换/重置、页面复制、MCP 审阅/冲突，以及延迟网络下的撤销和顺序命令；截图为
`layouts-editor.png`。`.local/native-layouts/` 记录本机 WPS 12.0 识别四种原生版式、
2/2/3 个占位符的类型与角色、编辑/保存/重开，以及空占位符实际导出 PNG 没有提示文字。

图片占位符与更多版式验收为 `.local/picture-placeholders-check.json`（36 项），Logo 验收为
`.local/logo-check.json`（23 项），包括实际上传/像素、继承/清空/撤销、MCP 上传资源、
正式稿批准前不变及双会话旧提案冲突。截图为 `picture-placeholders-editor.png`、`logo-editor.png`。
WPS 实测记录在 `.local/native-picture-placeholders/` 与 `.local/native-logo/`，覆盖八种原生
版式、空/实图片占位符、裁剪适应不泄露原图、旋转/透明度、外框移动/缩放连接、Logo 原图
比例/留白/透明度与可编辑保存重开。PowerPoint 实际打开验收仍未完成。

原生表格可从“插入 → 表格”创建，双击表格可定位到对应单元格。支持 Excel TSV 粘贴、
行列增删、像素列宽/最小行高、均分、默认字体及每格文字/填充/字体/对齐、表头/交替行/
边框/内边距、恢复主题颜色。粘贴保留前导零、引号内 Tab 与换行；覆盖整表前可预览取消。
单次应用原子保存并可撤销；复制重建子 ID，删除/恢复保持单调版本，支持锁定和普通组合。
行高与表格高度保存最小值，文字会按字体及换行自动增高；撑高会更新可见几何版本，旧的
排版/连接读取随之过期。表格不旋转，避免目标软件旋转表格丢失文字；复杂合并和公式后置。
单表最多 50 行、20 列、每格 2,000 字、合计 10 万字，有效显示高度最多 1,440 px。
MCP 的 `table_cells_get` 可按范围/关键词读取稳定 cellId 与 text/style 依赖，使用
`setTableCell`/`setTableCells` 修改。结构/选项/尺寸权重使用 table 依赖，最小外框还需 geometry。
Agent 草稿精确高亮格子，批准前正式稿不变。同格过期写入拒绝，不同格可并发；结构撤销
保留其他格后来的文字，删除新填内容的撤销会冲突。一次支持 1,000 格批量写入和撤销/重做。
导出使用原生 `a:tbl`、可编辑文字、真实行列/主题引用，可与形状组成原生组并连接线条。
`scripts/check-tables.py` 的 43 项浏览器检查与 22 项集成测试均通过；90 项单元/导出检查
通过。`scripts/check-native-tables.py` 在 WPS 12.0 实际核对 60/89/60 px 三行高度、
多行/前导零/单格格式、实际像素、移动/缩放、组内编辑、连线和保存重开，记录在
`.local/native-tables/`；PowerPoint 实测仍未完成。

柱状、折线和饼图可从“插入 → 图表”创建，双击进入数据编辑器。支持 Excel TSV 粘贴、
增删分类/系列、系列名称和数值/颜色、类型切换、标题/图例/数据标签/网格、主题配色与
手工覆盖；候选预览可取消，应用可一次撤销，刷新、锁定、复制、页面复制及原生组合均接通。
每张图表最多 50 个分类、8 个系列，数值范围 ±10¹²；粘贴数值接受点号小数和科学记数法，
不猜测千位/百分号格式，不把空格自动当成零。柱/线支持负数、零；饼图须为一个非负系列且
至少有一个正数，类型切换不会静默删除不兼容的系列。图表暂不旋转或设透明度，至少 240×180 px。
过长标签/过密图例会提示，预览可省略文字，完整数据始终保留。普通图表背景与字体可在属性区修改。
MCP `chart_data_get` 返回稳定 seriesId 与独立 data 版本；`setChartSeries` 修改指定系列，
`setChartData` 替换分类/系列，`setChartOptions` 修改类型等选项。系列修改读取 chart 与
该系列 data 依赖，不同系列可并发；结构/选项变化需重新读取，同系列旧写入不能覆盖人工数据。
Agent 草稿展示系列前后值和图表变化，批准前正式稿不变；结构撤销不会删除后来填写的新系列。
PPTX 包含原生 `c:chart` 及真实内嵌 XLSX，保留中文、文字分类、负数/小数/零、配色与选项，
不使用截图代替图表。导出写入当前实际颜色；在 Office 内更换主题后的图表联动尚未验收。
`scripts/check-charts.py` 的 31 项浏览器检查通过，累计 97 项单元/导出及 24 项集成检查通过。
`scripts/check-native-charts.py` 在 WPS 12 实际验证三类图表、负数与标签像素、通过内嵌
工作簿修改数值/系列名、移动缩放、组合内数据编辑、连线及保存重开；同时检查缓存和 XLSX。
WPS 的 Series.Name getter 返回空值，名称改写通过保存文件和实际图例核对；没有把此 getter
记为通过。记录、源 PPTX、桌面编辑文件与渲染在 `.local/native-charts/`，网页截图为
`.local/chart-*-editor.png` 与 `chart-agent.png`。PowerPoint 实际打开验收仍未完成。

“插入 → 更多版式 → 数据汇报”新建标题、说明和可编辑示例柱状图。已有页面可在“更改版式”
中将数据角色绑定到现有表格/图表，或新建示例柱状图。预览取消不改正式稿，应用/新建均可
一次撤销，重置只恢复数据区域几何并保留数据与样式；切换/解绑保留原生对象。换绑时目标
移到上方，避免旧数据对象挡住新目标；撤销恢复原层级。复制页面重建系列/单元格 ID 并保持
角色关系，刷新恢复。现在共封面、正文、双栏、目录、章节、图文、结束、数据八类加空白。
Agent 的 `applyLayout` 支持 `{type:'data',slots:{title,body,data}}`；数据对象须为真实 table/
chart，新建时先同批 `addElement`，完整提供调用方生成的子 ID，再绑定角色。服务端纯操作
展开不生成随机 ID，预览、提交和重试使用同一对象；可同批修改系列/单元格。需要版式依赖
以及新增操作所需的数据依赖，正式稿仍经人工批准。
PPTX 保留原生数据版式与 `p:ph type="chart"/"tbl"`。WPS 12 实测每页三个占位符、chart=8/
table=12、真实数据编辑、标题编辑、保存重开；图表仍有内嵌数据表，表格仍有真实单元格。
脚本为 `check-data-layouts.py`（23 项）、`check-native-data-layouts.py`，记录位于
`.local/data-layouts-check.json` 与 `.local/native-data-layouts/`，截图为 `data-layout-editor.png`。
累计 101 项单元/导出、25 项集成及 501 项浏览器检查通过；基本版式 37 项和图片占位符 36 项
回归通过。复杂母版及 PowerPoint 实际打开验收继续保留边界，后续推进版本/评论/权限与交付。
