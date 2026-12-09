<p align="center">
  <img src="src-tauri/icons/app-icon.svg" width="64" alt="Blue Editor">
</p>

<h1 align="center">Blue Editor</h1>

<p align="center">
  极轻、极快、完全本地的所见即所得 Markdown 写作与发布台<br>
  Tauri 2 + ProseMirror · 安装包约 3.5 MB · Windows & macOS
</p>

<p align="center">
  <a href="https://github.com/betterblueblue/blue-editor/releases/latest"><img src="https://img.shields.io/github/v/release/betterblueblue/blue-editor?style=flat-square&label=Latest%20Release&color=2f5bd6" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-2f5bd6?style=flat-square" alt="Windows and macOS">
  <img src="https://img.shields.io/github/license/betterblueblue/blue-editor?style=flat-square&color=2f5bd6" alt="MIT License">
</p>

<div align="center">

简体中文 · [English](README.en.md)

</div>

<p align="center">
  <a href="#核心特性">核心特性</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#下载与安装">下载安装</a> ·
  <a href="#常用快捷键">快捷键</a> ·
  <a href="#开发构建">开发构建</a>
</p>

![Blue Editor 实机演示：无边框单层顶栏、调色盘换肤、排版浮层与所见即所得写作](docs/screenshots/demo.gif)

## 核心特性

- **极致轻量，秒开**：约 3.5 MB 安装包，Rust + ProseMirror，完全离线、零遥测，不重复打包浏览器内核。
- **现代所见即所得**：`/` 斜杠块、表格与选区浮条、原位实时预览数学公式浮层、选区气泡内联插链、`Ctrl+K` 命令面板、`F1` 速查；`Ctrl+滚轮` 独立缩放字号（不破坏已选版心）。
- **自由宽幅与全宽阅读**：侧栏（`180~520px`）支持拖拽调宽与双击复位，文件树支持右键原地新建 / 重命名 / 删除；底栏合并版心（标准 / 宽幅 / 铺满全宽与滑动微调）、字号及三档行距（紧凑 / 标准 / 宽松）调节浮层，正文两侧零遮挡、划选文字不误触。
- **书刊级中文排版**：专注 / 打字机模式；一键中文排版且可 `Ctrl+Z` 整批撤回；莫兰迪细框提示块，**青瓷 / 笺纸 / 刊物 / 深靛 / 玄石 / 松烟六套皮肤**，支持底栏调色盘悬停实时预览、`Ctrl+Shift+D` 一键切换明暗、跟随系统深浅色自动切换，以及 Windows 无边框一体化单层顶栏（macOS 原生 Overlay 融合）。
- **轻量设置中心与自定义 CSS 主题**：`Ctrl+,` 一键开关顶栏按钮、导入外部 `.css` 主题、实时编写内联 CSS，写坏了按 `Ctrl+Alt+Shift+0` 急救还原。
- **一稿多发与金句卡片**：微信公众号（外链转脚注）/ 知乎 / 掘金一键复制，支持公众号 / 知乎 **375px 手机屏宽实时预览**；2× 高清、**6 种风格**（与 6 套皮肤同步）的金句分享卡片。
- **零依赖专业导出**：无需 Pandoc / Office，直出 Word `.docx`、单文件 HTML 与无页眉页脚静默 PDF。
- **本地安全与版本时光机**：Rust 毫秒级全文搜索、自动草稿、最多 100 份历史快照红绿 Diff 恢复、应用内在线更新、外部文件变更自动监听与无感同步（冲突时支持红绿 Diff 对比）。

## 界面预览

<table>
  <tr>
    <td colspan="2" align="center"><img src="docs/screenshots/hero-editor.png" alt="青瓷浅色 · 无边框单层顶栏与所见即所得"><br><sub>青瓷浅色 · 无边框单层顶栏与所见即所得</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/screenshots/dark-split.png" alt="深靛暗色 · 左右实时对照分屏"><br><sub>深靛暗色 · 左右实时对照分屏</sub></td>
    <td width="50%" align="center"><img src="docs/screenshots/publish-workbench.png" alt="一稿多发 · 手机 375px 预览与导出"><br><sub>一稿多发 · 手机 375px 预览与导出</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/screenshots/quote-card.png" alt="2× 高清 · 6 种风格金句分享卡片"><br><sub>2× 高清 · 6 种风格金句分享卡片</sub></td>
    <td width="50%" align="center"><img src="docs/screenshots/help-guide.png" alt="F1 · 交互式功能速查"><br><sub><code>F1</code> · 交互式功能速查</sub></td>
  </tr>
</table>

## 下载与安装

### 包管理器一键安装（推荐）

**macOS（Homebrew）**

```bash
brew tap betterblueblue/tap
brew install --cask --no-quarantine blue-editor
```

**Windows（Scoop）**

```powershell
scoop bucket add betterblueblue https://github.com/betterblueblue/scoop-bucket
scoop install betterblueblue/blue-editor
```

### 手动下载安装包

前往 [GitHub Releases](https://github.com/betterblueblue/blue-editor/releases/latest) 下载最新版本：

| 平台 | 安装包 |
| --- | --- |
| Windows x64 | NSIS 安装包 · 免安装绿色版 `.exe` |
| macOS | Apple Silicon `.dmg` · Intel `.dmg` |

> macOS 手动安装首次打开若提示「已损坏」或「无法验证开发者」，在终端执行 `xattr -cr "/Applications/Blue Editor.app"` 即可；通过上方 `brew --no-quarantine` 安装可直接跳过该步骤。

## 常用快捷键

| 快捷键 | 功能 |
| --- | --- |
| `/` | 斜杠插入块菜单 |
| `Ctrl+K` | 万能命令面板 |
| `F1` | 功能说明与快捷键速查 |
| `Ctrl+Shift+C` | 发布 / 导出工作台 |
| `Ctrl+Shift+T` | 中文排版一键修正（可 `Ctrl+Z` 撤回） |
| `Ctrl+/` | 所见即所得 ↔ Markdown 源码 |
| `Ctrl+\` | 左右分屏对照 |
| `Ctrl+Shift+F` | 全文件夹毫秒级搜索 |
| `Ctrl+Shift+D` | 一键切换浅色 / 深色模式 |
| `Ctrl+滚轮` | 独立放大 / 缩小正文字号（`Ctrl+0` 恢复默认） |
| `Ctrl+N` / `Ctrl+W` | 新建 / 关闭标签页 |

更多快捷键与「试一下」演示，软件内按 `F1` 随时查看。

<a id="开发构建"></a>
<details>
<summary><b>本地开发、构建与云端 CI</b></summary>

环境要求：Node.js 20+、Rust 工具链、Windows 10/11（自带 WebView2）或 macOS 11+。`src-tauri/rust-toolchain.toml` 使用通用 `stable` 通道以兼容多平台 CI。

```powershell
npm install
npm run dev                 # 纯前端预览
npx.cmd tauri dev           # 桌面端开发
npm test                    # 前端回归测试
npm run build               # 类型检查 + 生产构建
Set-Location src-tauri; cargo test
npx.cmd tauri build         # Windows NSIS / 绿色版
npm run tauri:build:macos   # macOS dmg + app（需在 macOS 执行）
npm run tauri:release       # 签名发布构建
```

正式发布与自动更新签名配置见 [RELEASE_UPDATER.md](RELEASE_UPDATER.md)。GitHub Actions 支持手动构建 Artifacts，也会在推送 `v*` 标签时自动发布 Windows / macOS 安装包。

</details>
<details>
<summary><b>v1.0 vs v0.5.6：架构升级与性能对比</b></summary>

从 `Electron + Vditor` 迁移到 `Tauri 2 + ProseMirror`：安装包由约 111 MB 降至约 3.5 MB；175 KB 文档载入从约 5000 ms 降至 283–435 ms，单键延迟约 4 ms。

![性能与体积对比](docs/benchmark-compare.svg)

![架构与核心体验跃迁](docs/capability-upgrade.svg)

旧版仍保留 Mermaid / ECharts / Pandoc 学术格式导入导出等重能力；当前版本聚焦核心写作速度、现代交互与轻量分发。

</details>
<details>
<summary><b>安全设计与本地数据目录</b></summary>

- 最小权限与严格 CSP：仅开放必要 Tauri 能力，禁用 `object-src` 与 `frame-src`，外部链接交给系统浏览器。
- 下载安全：仅允许 `https://` 与 GitHub 官方域名，校验文件名防路径穿越，先写 `.part` 再原子落盘。
- 完全本地：无账号、无云端同步、无埋点遥测；配置、草稿与版本快照保存在 `%APPDATA%\blue.editor.v1\`（macOS 为 `~/Library/Application Support/blue.editor.v1/`）。

</details>

## License

MIT © betterblue
