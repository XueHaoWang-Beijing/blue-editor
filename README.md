# <img src="src-tauri/icons/app-icon.svg" width="36" align="absmiddle" alt="Blue Editor"> Blue Editor v1.0

极轻、极快、完全本地的**所见即所得（WYSIWYG）**中文 Markdown 写作与发布台。

> **Tauri 2 (Rust) + TipTap / ProseMirror** 全新架构重写 —— 安装包仅 **3.35 MB**，无账号、零遥测、离线优先，内置免外部依赖的 Word / 无页眉页脚 PDF 导出与多平台一键发布。

---

## 新老版本核心提升（v1.0 vs v0.5.6）

`v1.0` 从桌面外壳、编辑内核到产品工作流全部重写，一目了然看真实差距：

![Blue Editor v1.0 vs v0.5.6 实测性能与体积对比](docs/benchmark-compare.svg)

![Blue Editor 架构与核心体验跃迁对比](docs/capability-upgrade.svg)

<details>
<summary>展开查看完整 15 项参数明细表</summary>

| 对比维度 | 老版本 v0.5.x（`Electron + Vditor`） | 新版本 v1.0（`Tauri 2 + ProseMirror`） | 提升 / 变化说明 |
| --- | --- | --- | --- |
| **桌面架构** | Electron 44（捆绑完整 Chromium + Node.js） | Tauri 2（Rust 后端 + 系统原生 WebView2） | 不再重复打包浏览器内核 |
| **Windows 安装包体积** | ~111 MB | **3.35 MB** | 缩小 **约 33 倍**，秒级下载安装 |
| **免安装主程序** | 需携带整套解压目录（~250 MB+） | 单文件 `blue-editor.exe` **6.60 MB** | 拷走单个 exe 即可直接运行 |
| **编辑器内核** | Vditor 4（GopherJS 版 `lute` + 整棵 DOM 重建） | TipTap 2 / ProseMirror（增量虚拟文档树 + 局部事务更新） | 彻底告别大文档卡顿与模式重建掉状态 |
| **大文档性能（175 KB 实测）** | 载入约 5000 ms 级，输入偶发掉帧 | 载入 **~283–435 ms**、单键延迟 **~4.0 ms**、序列化 **~1.6 ms** | 响应速度提升一个数量级以上 |
| **多文档与视图** | 多窗口（每文档一个独立 Electron 进程） | **单窗多标签页 + 左右分屏对照**（实时源码 / 纯净预览） | 内存成倍下降，长文对照更顺手 |
| **快捷交互** | 传统顶部菜单为主 | **`/` 斜杠插入块 + `Ctrl+K` 万能命令面板 + 表格悬浮条 + 选区浮条** | 键盘流写作，双手无需离开主键盘区 |
| **中文排版修正** | 全文替换，需经「编辑 → 撤销排版修正」还原 | 基于 ProseMirror 单事务修正，**原生 `Ctrl+Z` 一步整批撤回** | 排版体验丝滑、不破坏原有撤销历史 |
| **沉浸写作体验** | 基础编辑区 | **专注模式**（只高亮当前段）+ **打字机模式**（当前行始终屏幕居中） | 长文写作不低头盯底边、专注度拉满 |
| **图片处理** | 粘贴原图落 `.assets/` | **粘贴自动 WebP 压缩落盘 + 右下角拖拽实时调宽** | 体积更省，排版尺寸所见即所得 |
| **发布与分享** | 仅支持公众号富文本复制 | **一稿多发**（公众号含外链脚注 / 知乎 / 掘金）+ **2× 高清金句分享卡片**（4 种风格） | 写完即直出小红书 / 朋友圈 / 公众号 |
| **文档导出依赖** | 导出 Word 依赖外部安装 Pandoc；PDF 走 Electron 打印 | **零依赖直出 Word (`.docx`)** + **WebView2 原生离屏静默导出无页眉页脚 A4 PDF** + 单文件 HTML | 无需安装 WPS / Microsoft Word / Pandoc |
| **工作区检索** | 仅页内查找 | **Rust 原生全文件夹毫秒级全文搜索**（`Ctrl+Shift+F`）+ 文件树 + 大纲 | 跨几十篇笔记瞬间定位行号跳转 |
| **在线更新机制** | 仅安装版走 `electron-updater` | **双保险通道**：Tauri 官方签名自动更新优先，失效无缝降级至 GitHub Releases 手动下载与发布页兜底 | 网络/签名/绿色版任意环境都能顺畅升级 |
| **上手引导与图标** | 传统菜单探索 + 简易文档图标 | **顶部 `?` / `F1` 交互式速查指南**（22 张卡片 + 关键词秒搜 +「试一下」直达）+ 全新**靛墨双切面羽锋**高精图标 | 新用户 30 秒摸清全部核心能力 |

</details>

### 诚实的边界取舍：什么时候还用老版本？

- **选 `v1.0`（绝大多数写作场景推荐）**：日常中文 Markdown 写作、技术博客/公众号/知乎/小红书多平台分发、长文档编辑、无依赖导出 Word 与纯净 PDF、追求秒开低内存与现代交互体验。
- **暂留老版 `v0.5.6` 的特定场景**：如果你重度依赖 Vditor 内置的 **Mermaid / ECharts / Markmap / Graphviz / ABC 乐谱** 图表渲染，或者需要通过 **Pandoc 导入/导出 EPUB / LaTeX / Org / RST** 等学术格式，老版 `v0.5.6` 仍完整保留这些能力（`v1.0` 优先保证核心写作极速与 3 MB 极致轻量化，后续按需以懒加载扩展方式补齐）。

---

## v1.0 核心能力一览

- **真·所见即所得与专业剪贴板**：输入即排版；代码块右上角一键复制纯代码，选区支持 `Ctrl+Alt+C` 复制精确 Markdown 源码。
- **高效编辑套件**：空行敲 `/` 唤出斜杠块菜单（标题 / 表格 / 代码块 / KaTeX 公式 / Callout 提示框等）；点进表格浮出增删行列操作条；选中文字浮出格式与金句卡片工具条。
- **一稿多发与免依赖导出**：
  - 一键复制适配 **微信公众号**（全内联样式 + 外链转文末脚注）、**知乎专栏**、**掘金 / CSDN**；
  - 2× 高清 **金句分享卡片**（宣墨 / 北欧 / 石墨 / 硬蓝 4 套风格，可直接复制图片或保存 PNG）；
  - 纯原生生成 **Word (`.docx`)**、**单文件 HTML**（内嵌本地图片）以及 **离屏静默无页眉页脚 A4 PDF**（自动白底排版、内联 KaTeX 字体与本地图片、不弹系统打印框）。
- **四套灵魂皮肤**：北欧（留白靛蓝）、宣墨（宣纸朱砂）、石墨（深邃哑光暗色）、硬蓝（瑞士包豪斯），全弹窗与进度条自适应跟随。
- **版本时光机与自动草稿**：每次保存自动留档（最多 100 份 / 90 天），支持红绿逐行 Diff 对比与一键恢复（恢复后可 `Ctrl+Z`）；异常退出自动保留草稿。
- **双保险在线更新**：启动 3 秒后后台纯静默检查（零弹窗打扰，可在更新弹窗内开关），发现新版仅点亮底部版本号徽章并轻提示；点击底部版本号或 `Ctrl+K` 随时核验，自动更新不可用时自动切换至应用内下载安装包 / 打开 GitHub 发布页。

---

## 常用快捷键速查

| 快捷键 | 功能说明 |
| --- | --- |
| `/` | 在空行唤出斜杠插入块菜单 |
| `Ctrl+K` | 打开万能命令面板（搜命令 / 文件 / 皮肤） |
| `F1` | 打开功能说明与快捷键速查弹窗 |
| `Ctrl+Shift+C` | 打开一稿多发与导出工作台 |
| `Ctrl+Shift+T` | 中文排版一键修正（支持 `Ctrl+Z` 整批撤回） |
| `Ctrl+Alt+C` | 复制当前选区为精确 Markdown 源码 |
| `Ctrl+/` | 切换所见即所得 ↔ Markdown 源码视图 |
| `Ctrl+\` | 开启 / 关闭左右分屏对照 |
| `Ctrl+Shift+F` | 打开全文件夹毫秒级全文搜索 |
| `Ctrl+F` | 页内查找与替换 |
| `Ctrl+滚轮` / `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | 放大 / 缩小 / 重置编辑区显示字号（自动记忆，不拉伸外壳 UI） |
| `Ctrl+B` | 编辑区内加粗文字；编辑区外切换左侧栏 |
| `Ctrl+N` / `Ctrl+W` | 新建标签页 / 关闭当前标签页 |
| `Ctrl+O` / `Ctrl+S` / `Ctrl+Shift+S` | 打开文件 / 保存 / 另存为 |

---

## 本地开发与构建

### 环境要求
- Node.js 20+
- Rust 工具链（项目已通过 `src-tauri/rust-toolchain.toml` 锁定 Windows MSVC 工具链 `stable-x86_64-pc-windows-msvc`，需安装 Visual Studio C++ 生成工具）
- Windows 10/11 系统自带 Microsoft Edge WebView2 Runtime

### 常用命令

```powershell
# 安装前端依赖
npm install

# 纯前端开发预览（带本地降级存储，方便调试 UI）
npm run dev

# 启动 Tauri 2 桌面端开发模式
npx.cmd tauri dev

# 前端类型检查与生产构建
npm run build

# 运行 Rust 单元测试（SemVer 比较、下载域名白名单校验等）
Set-Location src-tauri; cargo test

# 本地打包 Windows 绿色版 exe 与 NSIS 安装包（无需签名私钥）
npx.cmd tauri build

# 正式发版签名构建（生成安装包和 .sig，更新清单另行生成）
npm run tauri:release

# macOS 本地打包（dmg + app，需在 macOS 上执行）
npm run tauri:build:macos
```

打包输出位置：
- 免安装绿色主程序：`src-tauri/target/release/blue-editor.exe`
- Windows NSIS 安装包：`src-tauri/target/release/bundle/nsis/Blue Editor_1.0.0_x64-setup.exe`
- macOS 安装包：`src-tauri/target/<target>/release/bundle/dmg/*.dmg`

正式发布与自动更新签名配置步骤请参见 [RELEASE_UPDATER.md](RELEASE_UPDATER.md)。

## macOS 安装说明

当前未购买苹果开发者签名，首次打开会提示「已损坏」或「无法验证开发者」，属正常现象：

```bash
xattr -cr "/Applications/Blue Editor.app"
```

执行后正常双击即可打开。Apple Silicon 与 Intel 分别下载对应 `.dmg`（aarch64 / x64）。

## GitHub Actions 云端自动构建

`.github/workflows/release.yml` 提供免费多平台云端构建（macOS Apple Silicon、macOS Intel、Windows x64）：

- 在 GitHub 仓库 Actions 页面手动点击「Run workflow」，只构建并上传 Actions Artifacts，不会创建 Release，适合首次验证；
- 推送 `v1.0.3` 这类 `v*` 标签时自动构建全部平台并发布 Release，同时汇总生成 `latest.json`。

如需开启自动更新签名，在仓库 Settings → Secrets and variables → Actions 中配置 `TAURI_SIGNING_PRIVATE_KEY` 与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`；未配置时 Workflow 会自动以无签名模式完成构建，不会失败。

---

## 安全设计与数据目录

- **最小权限与严格 CSP**：仅开放必要的 Tauri 2 `core` / `dialog` / `opener` / `updater` / `process` 能力；禁用 `object-src` 与 `frame-src`；外部链接统一交由系统默认浏览器打开。
- **安装下载安全校验**：手动兜底下载严格校验 `https://` 与 GitHub 官方域名白名单（拒绝 `userinfo` 与反斜杠歧义），文件名防路径穿越，先写 `.part` 临时文件再原子落盘，避免中断留下损坏文件。
- **完全本地数据**：无云端同步、无埋点遥测；配置、草稿与版本快照均存于本机 `%APPDATA%\blue.editor.v1\`（含 `settings.json`、`drafts/`、`history/`）。

## License

MIT © betterblue
