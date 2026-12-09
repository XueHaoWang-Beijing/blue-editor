<p align="center">
  <img src="src-tauri/icons/app-icon.svg" width="64" alt="Blue Editor">
</p>

<h1 align="center">Blue Editor</h1>

<p align="center">
  A lightweight, fast, fully local WYSIWYG Markdown writing and publishing workspace<br>
  Tauri 2 + Rust + ProseMirror · ~3.5 MB installer · Windows &amp; macOS
</p>

<p align="center">
  <a href="https://github.com/betterblueblue/blue-editor/releases/latest"><img src="https://img.shields.io/github/v/release/betterblueblue/blue-editor?style=flat-square&label=Latest%20Release&color=2f5bd6" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-2f5bd6?style=flat-square" alt="Windows and macOS">
  <img src="https://img.shields.io/github/license/betterblueblue/blue-editor?style=flat-square&color=2f5bd6" alt="MIT License">
</p>

<div align="center">

[简体中文](README.md) · English

</div>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#download-and-installation">Install</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="#development-and-build">Development</a>
</p>

![Blue Editor demo: frameless single-layer titlebar, palette themes, typography overlays, and WYSIWYG writing](docs/screenshots/demo.gif)

## Features

- **Lightweight and instant**: a ~3.5 MB installer built with Rust and ProseMirror. **100% local and offline-first**, with **zero telemetry** and no bundled browser engine.
- **Modern WYSIWYG editing**: `/` slash blocks, tables and a selection toolbar, in-place math popovers with live preview, a selection bubble for inline links, a `Ctrl+K` command palette, and `F1` quick reference. `Ctrl+scroll` zooms text independently without changing the chosen page width.
- **Flexible widths and full-width reading**: drag the sidebar between `180–520px` or double-click to reset. Right-click the file tree to create, rename, or delete files in place. The bottom bar gathers page width (Standard / Wide / Full with fine-tuning slider), font size, and three line-spacing presets (Compact / Standard / Relaxed) in one popover, keeping text edges clear and selection free from accidental UI triggers.
- **Book-quality Chinese typography**: focus and typewriter modes, one-click Chinese typography fixes with batch `Ctrl+Z` undo, and Morandi-style thin-border callouts. Six built-in themes—Celadon (青瓷) / Notepaper (笺纸) / Journal (刊物) / Deep Indigo (深靛) / Dark Stone (玄石) / Pine Soot (松烟)—support hover previews from the bottom palette, `Ctrl+Shift+D` light/dark switching, and automatic system-theme following. Windows gets a frameless, single-layer integrated titlebar; macOS uses native overlay integration.
- **Lightweight settings and custom CSS themes**: `Ctrl+,` opens a compact settings center for toggling titlebar buttons, importing external `.css` themes, and editing inline CSS live. If a theme breaks, `Ctrl+Alt+Shift+0` restores a working state.
- **Multi-platform Publishing (WeChat / Zhihu / Juejin) & 2x Quote Cards**: one-click copy for WeChat Official Accounts (external links become footnotes), Zhihu, and Juejin, with a `375px` mobile live preview for WeChat and Zhihu. Quote cards render at 2× resolution in six styles synchronized with the six built-in themes.
- **Professional exports with no dependencies**: no Pandoc or Office required. Export directly to Word `.docx`, single-file HTML, or clean headless PDF without headers or footers.
- **Local security and version history**: millisecond full-text search powered by Rust, automatic draft saving, up to 100 history snapshots with red/green diff restoration, in-app updates, and external file-change watching with silent reload and red/green conflict diff.

## Screenshots

<table>
  <tr>
    <td colspan="2" align="center"><img src="docs/screenshots/hero-editor.png" alt="Celadon light theme with a frameless single-layer titlebar and WYSIWYG editing"><br><sub>Celadon light · frameless single-layer titlebar and WYSIWYG editing</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/screenshots/dark-split.png" alt="Deep Indigo dark theme with a live side-by-side split view"><br><sub>Deep Indigo dark · live side-by-side split view</sub></td>
    <td width="50%" align="center"><img src="docs/screenshots/publish-workbench.png" alt="Multi-platform publishing with a 375px mobile preview and export"><br><sub>Multi-platform publishing · 375px mobile preview and export</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/screenshots/quote-card.png" alt="2× quote cards in six styles"><br><sub>2× resolution · six quote-card styles</sub></td>
    <td width="50%" align="center"><img src="docs/screenshots/help-guide.png" alt="F1 interactive feature guide"><br><sub><code>F1</code> · interactive feature guide</sub></td>
  </tr>
</table>

## Download and Installation

### One-line install with a package manager (recommended)

**macOS (Homebrew)**

```bash
brew tap betterblueblue/tap
brew install --cask --no-quarantine blue-editor
```

**Windows (Scoop)**

```powershell
scoop bucket add betterblueblue https://github.com/betterblueblue/scoop-bucket
scoop install betterblueblue/blue-editor
```

### Download manually

Get the latest build from [GitHub Releases](https://github.com/betterblueblue/blue-editor/releases/latest):

| Platform | Installer |
| --- | --- |
| Windows x64 | NSIS installer · portable `.exe` |
| macOS | Apple Silicon `.dmg` · Intel `.dmg` |

> If macOS reports that the app is damaged or that the developer cannot be verified when you first open a manually installed build, run `xattr -cr "/Applications/Blue Editor.app"` in Terminal. Installing with `brew --no-quarantine` above skips this step.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `/` | Open the slash block menu |
| `Ctrl+K` | Open the command palette |
| `F1` | Open the feature and shortcut guide |
| `Ctrl+Shift+C` | Open the publishing / export workspace |
| `Ctrl+Shift+T` | Apply Chinese typography fixes (undo with `Ctrl+Z`) |
| `Ctrl+/` | Toggle WYSIWYG ↔ Markdown source |
| `Ctrl+\` | Toggle the side-by-side split view |
| `Ctrl+Shift+F` | Search all folders in milliseconds |
| `Ctrl+Shift+D` | Toggle light / dark mode |
| `Ctrl+scroll` | Zoom document text (`Ctrl+0` resets to default) |
| `Ctrl+N` / `Ctrl+W` | New / close tab |

Press `F1` in the app for the full shortcut list and interactive demos.

<a id="development-and-build"></a>
<details>
<summary><b>Local development, builds, and cloud CI</b></summary>

Requirements: Node.js 22+, a Rust toolchain, Windows 10/11 (WebView2 included), or macOS 11+. `src-tauri/rust-toolchain.toml` uses the generic `stable` channel for cross-platform CI compatibility.

```powershell
npm install
npm run dev                 # Frontend-only preview
npx.cmd tauri dev           # Desktop development
npm test                    # Frontend regression tests
npm run build               # Type check + production build
Set-Location src-tauri; cargo test
npx.cmd tauri build         # Windows NSIS / portable build
npm run tauri:build:macos   # macOS dmg + app (run on macOS)
npm run tauri:release       # Signed release build
```

See [RELEASE_UPDATER.md](RELEASE_UPDATER.md) for release signing and updater configuration. GitHub Actions supports manual artifact builds and automatically publishes Windows / macOS installers when a `v*` tag is pushed.

</details>
<details>
<summary><b>v1.0 vs v0.5.6: architecture upgrade and performance comparison</b></summary>

Migrated from `Electron + Vditor` to `Tauri 2 + ProseMirror`: the installer shrank from about 111 MB to about 3.5 MB, a 175 KB document now loads in 283–435 ms instead of about 5000 ms, and per-key latency is about 4 ms.

![Performance and size comparison](docs/benchmark-compare.svg)

![Architecture and core experience upgrade](docs/capability-upgrade.svg)

The older version retains heavier features such as Mermaid / ECharts and Pandoc-based academic import/export. The current version focuses on core writing speed, modern interactions, and lightweight distribution.

</details>
<details>
<summary><b>Security design and local data directory</b></summary>

- Least privilege and strict CSP: only the necessary Tauri capabilities are enabled, `object-src` and `frame-src` are disabled, and external links open in the system browser.
- Download safety: only `https://` and official GitHub domains are allowed, filenames are validated against path traversal, and downloads are written to `.part` before an atomic save.
- Fully local: no account, cloud sync, or telemetry. Settings, drafts, and version snapshots live in `%APPDATA%\blue.editor.v1\` (or `~/Library/Application Support/blue.editor.v1/` on macOS).

</details>

## License

MIT © betterblue
