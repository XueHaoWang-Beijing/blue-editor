// Blue Editor v1.0 主控入口：多标签页、分屏、工作区全搜、命令面板、一稿多发、时光机与 AI 副驾

import 'katex/dist/katex.min.css';
import './styles/themes.css';
import './styles/app.css';

import DiffMatchPatch from 'diff-match-patch';
import { createBlueEditor } from './editor/createEditor';
import {
  bridge,
  isMac,
  isTauri,
  isWindows,
  type AppSettings,
  type CustomThemeMeta,
  type DirEntryItem,
} from './services/bridge';
import {
  DEFAULT_DARK_SKIN,
  DEFAULT_LIGHT_SKIN,
  SKINS,
  getSkinMeta,
  migrateSkinId,
  type SkinId,
  type ThemeMode,
} from './styles/skins';
import { iconSvg, type IconName } from './utils/icons';
import { editorJsonToMarkdown, markdownToCleanHtml } from './services/markdown';
import {
  buildPlatformHtml,
  buildPrintHtml,
  buildStandaloneHtml,
  copyRichHtml,
  exportDocxBytes,
  renderQuoteCard,
  type PublishPlatform,
  type PublishThemeKey,
} from './services/publish';
import { applyCnTypographyToEditor, countDocumentWords } from './services/typography';
import {
  checkForUpdates,
  checkGithubOnly,
  installAutoUpdate,
  relaunchApp,
  onManualDownloadProgress,
  formatAssetSize,
  type UpdateInfo,
  type UpdateProgress,
} from './services/updater';

interface DocTab {
  id: string;
  title: string;
  path: string | null;
  content: string;
  dirty: boolean;
  eol: 'LF' | 'CRLF';
  scrollTop?: number;
}

const WELCOME_MD = `# 欢迎使用 Blue Editor v1.0

极轻、极快、完全本地的**所见即所得**中文 Markdown 写作与发布台。

> [!TIP]
> 直接在任意空行输入 \`/\` 唤出斜杠块菜单；按 \`Ctrl+K\` 打开万能命令面板；选中一段文字即可一键生成「金句卡片」。

## 为什么你会离不开它

- **真·所见即所得内核**：大文档毫秒级打开，打字跟手零卡顿
- **专业多格式剪贴板**：代码块一键复制纯代码，选区复制绝不乱套反引号
- **一稿多发直出**：公众号 / 知乎 / 掘金一键复制、小红书金句卡片、免依赖直出 Word 与无页眉页脚 PDF
- **中文隐形管家**：\`Ctrl+Shift+T\` 一键修正中英文空格与标点，且原生支持 \`Ctrl+Z\` 撤回

## 今日写作清单（点击方框勾选）

- [ ] 试试在下方空行敲 \`/\` 唤出斜杠块菜单
- [ ] 按 \`Ctrl+K\` 打开万能命令面板一键切皮肤
- [x] 安装包瘦身至几 MB，启动眨眼秒开

## 代码块体验（右上角一键纯代码复制）

\`\`\`typescript
const greet = (name: string) => \`Hello, \${name}!\`;
console.log(greet('Blue Editor v1.0'));
\`\`\`

## 所见即所得表格（点击表格任意单元格浮出操作条）

| 能力 | 老版本 (Electron + Vditor) | 新架构 (v1.0) |
| --- | --- | --- |
| 安装包体积 | 111 MB | ~3 MB |
| 大文档打开 | ~5000 ms | 几十毫秒 |
| 中文排版撤销 | 需菜单还原 | 原生 Ctrl+Z |

## 数学公式（点击公式原地编辑）

质能方程：$E = mc^2$

$$
\\int_{-\\infty}^{+\\infty} e^{-x^2} dx = \\sqrt{\\pi}
$$
`;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const basename = (p: string | null): string =>
  p ? p.replace(/\\/g, '/').split('/').pop() || '未命名.md' : '未命名.md';

const dirname = (p: string): string => p.replace(/[\\/][^\\/]+$/, '');

// ---------- 全局状态 ----------
let settings: AppSettings = {};
let tabs: DocTab[] = [];
let activeTabId = '';
let sourceMode = false;
let splitOpen = false;
let focusMode = false;
let typewriterMode = false;
let workspaceDir: string | null = null;
const expandedDirs = new Set<string>();
const dirCache = new Map<string, { dirs: DirEntryItem[]; files: DirEntryItem[] }>();
let workspaceFilesFlat: DirEntryItem[] = [];
let draftTimer: number | undefined;
let toastTimer: number | undefined;

// 查找状态
let findHits: Array<{ from: number; to: number }> = [];
let findIdx = -1;

// 版本历史状态
let histSelectedTs: number | null = null;

// AI 副驾状态
let aiSelectionRange: { from: number; to: number } | null = null;
let aiOriginalText = '';
let aiResultText = '';

// 在线更新状态
let pendingUpdate: UpdateInfo | null = null;
let updBusy = false;

// 自定义 CSS 主题与皮肤模式状态
let customThemes: CustomThemeMeta[] = [];
let customCssTimer: number | null = null;
let currentAppVersion = '';
let currentThemeMode: ThemeMode = 'light';
let currentLightSkin: SkinId = DEFAULT_LIGHT_SKIN;
let currentDarkSkin: SkinId = DEFAULT_DARK_SKIN;
const customThemeCssCache = new Map<string, string>();
const systemDarkMq = window.matchMedia('(prefers-color-scheme: dark)');

// 文件树选中与右键菜单状态
let selectedTreePath: string | null = null;
let selectedTreeKind: 'file' | 'dir' | null = null;
let treeMenuTargetDir = '';
let treeMenuItemPath: string | null = null;
let treeMenuItemKind: 'file' | 'dir' | null = null;

// 专注模式打字退隐状态
let typingFadeTimer: number | null = null;
let lastTypingPointer: { x: number; y: number } | null = null;

// ---------- 自定义 CSS 语法校验 ----------
type CssCheckLevel = 'ok' | 'warn' | 'error';
interface CssCheck {
  level: CssCheckLevel;
  message: string;
}

const DEFAULT_CSS_STATUS = '输入后防抖 220ms 实时生效并保存；写坏了可按 Ctrl+Alt+Shift+0 一键重置';
const DEFAULT_THEME_HINT = '主题叠加在当前基础皮肤之上，可随时切回内置皮肤。';
const SAMPLE_CUSTOM_CSS = `/* 示例：主色、背景与正文行高，可随手改数值 */
:root {
  --ui-accent: #1f7a5c;
  --ui-bg: #fbfcfd;
}
.ProseMirror {
  line-height: 1.9;
}
`;
const CSS_SNIPPETS: Record<string, string> = {
  accent: `/* 自定义强调色 */
:root {
  --ui-accent: #1f7a5c;
  --ui-accent-soft: rgba(31, 122, 92, 0.12);
}`,
  'line-height': `/* 调整正文行距与字距 */
.ProseMirror {
  line-height: 1.92;
  letter-spacing: 0.015em;
}`,
  bg: `/* 修改画布底色 */
:root {
  --ui-bg: #f6f8fb;
}`,
  'minimal-chrome': `/* 隐藏顶栏非高频按钮（仍可通过快捷键或 Ctrl+K 呼出） */
#btn-split,
#btn-source,
#btn-help {
  display: none;
}`,
};

/** 纯函数：轻量 CSS 语法体检，跳过字符串字面量与注释，避免误报 */
export function validateCustomCss(css: string): CssCheck {
  let inComment = false;
  let commentLine = 1;
  let quote = '';
  let escaped = false;
  let line = 1;
  let segmentStart = 0;
  let extraCloseLine = 0;
  const braceLines: number[] = [];
  const rules: Array<{ selector: string; bodyStart: number }> = [];
  let dangerous = false;

  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '\n') line += 1;
    if (inComment) {
      if (ch === '*' && css[i + 1] === '/') {
        inComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      inComment = true;
      commentLine = line;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      rules.push({ selector: css.slice(segmentStart, i), bodyStart: i + 1 });
      braceLines.push(line);
      continue;
    }
    if (ch === '}') {
      if (!braceLines.length) {
        if (!extraCloseLine) extraCloseLine = line;
        continue;
      }
      braceLines.pop();
      const rule = rules.pop();
      if (
        rule &&
        matchesShellSelector(rule.selector) &&
        hasDangerousDecl(css.slice(rule.bodyStart, i))
      ) {
        dangerous = true;
      }
      segmentStart = i + 1;
    }
  }

  if (inComment) {
    return { level: 'error', message: `第 ${commentLine} 行存在未闭合的注释 /*，本次未应用` };
  }
  if (extraCloseLine) {
    return {
      level: 'error',
      message: `第 ${extraCloseLine} 行花括号不匹配，请检查 { } 后自动生效`,
    };
  }
  if (braceLines.length) {
    return {
      level: 'error',
      message: `第 ${braceLines[braceLines.length - 1]} 行花括号不匹配，请检查 { } 后自动生效`,
    };
  }
  if (dangerous) {
    return {
      level: 'warn',
      message: '检测到可能隐藏主界面的规则；若误操作可随时按 Ctrl+Alt+Shift+0 一键重置',
    };
  }
  return { level: 'ok', message: '' };
}

function matchesShellSelector(selector: string): boolean {
  const cleaned = selector.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return cleaned.split(',').some((part) => {
    const trimmed = part.trim();
    // 仅当选择器末段直接作用于 html / body / #shell 时预警，避免误伤隐藏单个子按钮
    return /(?:^|[\s>+~])(?:html|body|#shell)(?:[.:#\[][^\s>+~]*)?$/i.test(trimmed);
  });
}

function hasDangerousDecl(body: string): boolean {
  return (
    /display\s*:\s*none(?=\s|;|}|!|$)/i.test(body) ||
    /visibility\s*:\s*hidden(?=\s|;|}|!|$)/i.test(body) ||
    /opacity\s*:\s*0(?:\.0+)?(?=\s|;|}|!|$)/i.test(body)
  );
}

function showToast(msg: string): void {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.add('hidden'), 2400);
}

function getActiveTab(): DocTab {
  return tabs.find((t) => t.id === activeTabId) || tabs[0];
}

// ---------- 初始化编辑器 ----------
const blueEd = createBlueEditor({
  element: $('editor-mount'),
  scrollContainer: $('wysiwyg-scroll'),
  slashMenuEl: $('slash-menu'),
  tableBarEl: $('table-bar'),
  bubbleBarEl: $('bubble-bar'),
  getDocPath: () => getActiveTab()?.path || null,
  isTypewriter: () => typewriterMode,
  isFocusMode: () => focusMode,
  onChange: () => {
    const tab = getActiveTab();
    if (!tab) return;
    tab.dirty = true;
    markTypingActivity();
    renderTabBar();
    scheduleMetaRefresh();
    scheduleDraftSave(tab);
    syncSplitPane();
  },
  onSelectionChange: () => {
    // 选区变化时按需刷新
  },
  onOpenAi: (text) => openAiDiffDialog(text),
  onOpenCard: (text) => openPublishDialog('card', text),
  onOpenLink: (href) => void handleOpenLink(href),
  onToast: showToast,
});

// ---------- 平台标识与无边框桌面窗口控制 ----------
function applyPlatformClasses(): void {
  const root = document.documentElement;
  if (isTauri()) root.classList.add('is-tauri');
  if (isMac()) root.classList.add('platform-macos');
  else if (isWindows()) root.classList.add('platform-windows');
}

async function refreshWindowMaximizeBtn(): Promise<void> {
  const btn = document.getElementById('win-max');
  if (!btn || !isTauri()) return;
  const maxed = await bridge.windowIsMaximized();
  btn.innerHTML = iconSvg(maxed ? 'winRestore' : 'winMax', 12);
  const label = maxed ? '向下还原' : '最大化';
  btn.title = label;
  btn.setAttribute('aria-label', label);
}

function bindWindowControls(): void {
  const minBtn = document.getElementById('win-min');
  const maxBtn = document.getElementById('win-max');
  const closeBtn = document.getElementById('win-close');
  minBtn?.addEventListener('click', () => void bridge.windowMinimize());
  maxBtn?.addEventListener('click', async () => {
    await bridge.windowToggleMaximize();
    void refreshWindowMaximizeBtn();
  });
  closeBtn?.addEventListener('click', () => {
    flushEditorFontSizeSave();
    flushEditorLineHeightSave();
    void bridge.windowClose();
  });

  // Tauri 自带 drag.js 会在双击 data-tauri-drag-region 时调用 internal_toggle_maximize，
  // 这里只在未触发原生双击最大化时兜底，防止同一动作连续翻转两次
  let lastNativeDragDblAt = 0;
  const topbar = $('topbar');
  topbar.addEventListener(
    'mousedown',
    (e) => {
      if (!isTauri() || e.button !== 0 || e.detail !== 2) return;
      const target = e.target as HTMLElement | null;
      const attr = target?.getAttribute('data-tauri-drag-region');
      if (attr !== null && attr !== undefined && attr !== 'false') {
        lastNativeDragDblAt = Date.now();
      }
    },
    true
  );
  topbar.addEventListener('dblclick', async (e) => {
    if (!isTauri()) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('button, a, input, select, .tab-item, .win-controls, [role="tab"]')) return;
    if (
      target === topbar ||
      target.classList.contains('topbar-drag') ||
      target.classList.contains('topbar-left') ||
      target.classList.contains('topbar-right') ||
      target.id === 'tabbar'
    ) {
      if (Date.now() - lastNativeDragDblAt < 500) {
        window.setTimeout(() => void refreshWindowMaximizeBtn(), 50);
        return;
      }
      await bridge.windowToggleMaximize();
      void refreshWindowMaximizeBtn();
    }
  });

  if (isTauri()) {
    void refreshWindowMaximizeBtn();
    let resizeTimer: number | undefined;
    void bridge.onWindowResized(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => void refreshWindowMaximizeBtn(), 40);
    });
  }
}

// ---------- 皮肤、明暗快切与调色盘 ----------
interface AppearanceSnapshot {
  skin: SkinId;
  themeMode: ThemeMode;
  lightSkin: SkinId;
  darkSkin: SkinId;
  customThemeId: string;
}

let activePreviewToken = 0;
let isSkinPreviewing = false;
let skinPopoverCommittedSnap: AppearanceSnapshot | null = null;
let skinPopoverOpen = false;
let closeSkinPopoverFn: (() => void) | null = null;

function getSystemTone(): 'light' | 'dark' {
  return systemDarkMq.matches ? 'dark' : 'light';
}

function normalizeLightSkin(id?: string | null): SkinId {
  const m = migrateSkinId(id || DEFAULT_LIGHT_SKIN);
  return getSkinMeta(m).tone === 'light' ? m : DEFAULT_LIGHT_SKIN;
}

function normalizeDarkSkin(id?: string | null): SkinId {
  const m = id ? migrateSkinId(id) : DEFAULT_DARK_SKIN;
  return getSkinMeta(m).tone === 'dark' ? m : DEFAULT_DARK_SKIN;
}

function captureAppearanceSnapshot(): AppearanceSnapshot {
  return {
    skin: migrateSkinId(settings.skin),
    themeMode: currentThemeMode,
    lightSkin: currentLightSkin,
    darkSkin: currentDarkSkin,
    customThemeId: settings.customThemeId || '',
  };
}

function syncThemeToggleBtn(isDarkOverride?: boolean): void {
  const btn = document.getElementById('btn-theme-toggle');
  if (!btn) return;
  const activeSkin = migrateSkinId(document.documentElement.dataset.skin || settings.skin);
  const isDark =
    isDarkOverride !== undefined
      ? isDarkOverride
      : settings.customThemeId
        ? sampleWindowChrome().isDark
        : getSkinMeta(activeSkin).tone === 'dark';
  btn.innerHTML = iconSvg(isDark ? 'sun' : 'moon', 13);
  const label = isDark ? '切换到浅色模式 (Ctrl+Shift+D)' : '切换到深色模式 (Ctrl+Shift+D)';
  btn.title = label;
  btn.setAttribute('aria-label', label);
}

function syncSettingsSkinCards(): void {
  const activeSkin = migrateSkinId(document.documentElement.dataset.skin || settings.skin);
  document.querySelectorAll<HTMLElement>('.skin-card').forEach((btn) => {
    btn.classList.toggle('active', !settings.customThemeId && btn.dataset.skinCard === activeSkin);
  });
}

function syncSkinUi(): void {
  const activeSkin = migrateSkinId(document.documentElement.dataset.skin || settings.skin);
  const meta = getSkinMeta(activeSkin);
  const activeCustom = customThemes.find((t) => t.id === settings.customThemeId);

  const labelEl = document.getElementById('skin-label');
  if (labelEl) labelEl.textContent = activeCustom ? activeCustom.name : meta.name;

  const pillBtn = document.getElementById('btn-skin-popover');
  if (pillBtn) {
    pillBtn.title = `当前皮肤：${activeCustom ? activeCustom.name : `${meta.name} (${meta.enName})`} · 点击打开调色盘`;
  }

  document.querySelectorAll<HTMLElement>('#skin-popover [data-theme-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeMode === currentThemeMode);
  });
  document.querySelectorAll<HTMLElement>('#skin-popover-grid .skin-opt').forEach((btn) => {
    btn.classList.toggle('active', !settings.customThemeId && btn.dataset.skinOpt === activeSkin);
  });
  document.querySelectorAll<HTMLElement>('#skin-popover-custom .skin-custom-item').forEach((btn) => {
    const isCur = btn.dataset.customTheme === (settings.customThemeId || '');
    btn.classList.toggle('active', isCur);
    btn.querySelector('.skin-custom-check')?.classList.toggle('hidden', !isCur);
  });

  syncSettingsSkinCards();
  const followBox = document.getElementById('set-theme-follow-system') as HTMLInputElement | null;
  if (followBox) followBox.checked = currentThemeMode === 'system';
  const lightSel = document.getElementById('set-light-skin') as HTMLSelectElement | null;
  if (lightSel) lightSel.value = currentLightSkin;
  const darkSel = document.getElementById('set-dark-skin') as HTMLSelectElement | null;
  if (darkSel) darkSel.value = currentDarkSkin;

  if (!activeCustom) syncThemeToggleBtn(meta.tone === 'dark');
}

function previewBuiltInSkin(skinId: SkinId): void {
  activePreviewToken += 1;
  isSkinPreviewing = true;
  const valid = migrateSkinId(skinId);
  const meta = getSkinMeta(valid);
  document.documentElement.dataset.skin = valid;
  removeStyleById('blue-custom-theme-style');
  const labelEl = document.getElementById('skin-label');
  if (labelEl) labelEl.textContent = meta.name;
  syncThemeToggleBtn(meta.tone === 'dark');
  scheduleSyncWindowChrome();
}

async function readCustomThemeCached(id: string): Promise<string> {
  if (customThemeCssCache.has(id)) return customThemeCssCache.get(id)!;
  const css = await bridge.themesRead(id);
  customThemeCssCache.set(id, css);
  return css;
}

async function previewCustomTheme(id: string): Promise<void> {
  const token = ++activePreviewToken;
  try {
    const css = await readCustomThemeCached(id);
    if (token !== activePreviewToken) return;
    if (validateCustomCss(css).level === 'error') return;
    isSkinPreviewing = true;
    document.documentElement.dataset.skin = migrateSkinId(settings.skin);
    setCustomThemeCss(css);
    const theme = customThemes.find((t) => t.id === id);
    const labelEl = document.getElementById('skin-label');
    if (labelEl) labelEl.textContent = theme?.name || id;
  } catch {
    // 悬停预览失败时静默忽略，不弹窗打扰
  }
}

async function restoreAppearanceSnapshot(snap: AppearanceSnapshot): Promise<void> {
  const token = ++activePreviewToken;
  isSkinPreviewing = false;
  document.documentElement.dataset.skin = snap.skin;
  settings.skin = snap.skin;
  settings.customThemeId = snap.customThemeId;
  currentThemeMode = snap.themeMode;
  currentLightSkin = snap.lightSkin;
  currentDarkSkin = snap.darkSkin;

  if (snap.customThemeId) {
    try {
      const css = await readCustomThemeCached(snap.customThemeId);
      if (token !== activePreviewToken) return;
      setCustomThemeCss(css);
    } catch {
      removeStyleById('blue-custom-theme-style');
    }
  } else {
    removeStyleById('blue-custom-theme-style');
  }
  syncSkinUi();
  scheduleSyncWindowChrome();
}

// ---------- 原生窗口标题栏实时同步 ----------
// 1×1 离屏画布复用，按真实图层顺序合成出 #topbar 肉眼所见的颜色
const chromeCanvas = document.createElement('canvas');
chromeCanvas.width = 1;
chromeCanvas.height = 1;
const chromeCtx = chromeCanvas.getContext('2d', { willReadFrequently: true });
let lastChromeSig = '';
let chromeFrame = 0;

/** 把任意 CSS 颜色画进复用画布，返回该颜色自身的 alpha（0~255） */
function chromeColorAlpha(color: string): number {
  if (!chromeCtx) return 0;
  chromeCtx.clearRect(0, 0, 1, 1);
  chromeCtx.fillStyle = '#000000';
  chromeCtx.fillStyle = color;
  chromeCtx.fillRect(0, 0, 1, 1);
  return chromeCtx.getImageData(0, 0, 1, 1).data[3];
}

/** 画一层颜色并读回精确 RGB，用于文字色等单层采样 */
function chromeColorToRgb(color: string, fallback: [number, number, number]): [number, number, number] {
  if (!chromeCtx) return fallback;
  chromeCtx.clearRect(0, 0, 1, 1);
  chromeCtx.fillStyle = '#000000';
  chromeCtx.fillStyle = color;
  chromeCtx.fillRect(0, 0, 1, 1);
  const d = chromeCtx.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2]];
}

/**
 * 运行时真实采样顶栏颜色：不认皮肤名，六套内置皮肤、外部 themes/*.css
 * 与内联自定义 CSS 改出来的颜色都能被如实读回。
 */
function sampleWindowChrome(): {
  bg: [number, number, number];
  text: [number, number, number];
  isDark: boolean;
} {
  const rootStyle = getComputedStyle(document.documentElement);
  const topbar = $('topbar');
  const topbarStyle = topbar ? getComputedStyle(topbar) : null;
  const panelVar = rootStyle.getPropertyValue('--ui-panel').trim();
  const textVar = rootStyle.getPropertyValue('--ui-text').trim();
  let topbarColor = topbarStyle ? topbarStyle.backgroundColor : '';

  // 渐变会令 backgroundColor 完全透明，此时退回 --ui-panel；纯透明仍按图层自然合成
  const hasGradient = !!topbarStyle && topbarStyle.backgroundImage !== 'none';
  if (!topbarColor || (hasGradient && chromeColorAlpha(topbarColor) === 0)) {
    topbarColor = panelVar || topbarColor;
  }

  let bg: [number, number, number] = [241, 245, 251];
  if (chromeCtx) {
    chromeCtx.clearRect(0, 0, 1, 1);
    // 最底层兜底纯色 → body → #topbar，半透明层自然与下层合成
    chromeCtx.fillStyle = rootStyle.getPropertyValue('--ui-bg').trim() || '#ffffff';
    chromeCtx.fillRect(0, 0, 1, 1);
    chromeCtx.fillStyle = getComputedStyle(document.body).backgroundColor;
    chromeCtx.fillRect(0, 0, 1, 1);
    if (topbarColor) {
      chromeCtx.fillStyle = topbarColor;
      chromeCtx.fillRect(0, 0, 1, 1);
    }
    const d = chromeCtx.getImageData(0, 0, 1, 1).data;
    bg = [d[0], d[1], d[2]];
  }

  let textColor = topbarStyle ? topbarStyle.color : '';
  if (!textColor || chromeColorAlpha(textColor) === 0) textColor = textVar || textColor;
  const text: [number, number, number] = chromeColorToRgb(textColor, [19, 27, 46]);

  const isDark = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2] < 140;
  return { bg, text, isDark };
}

/** 合并同一帧内的多次样式变更，颜色签名不变则不重复 IPC */
function scheduleSyncWindowChrome(): void {
  if (chromeFrame) return;
  chromeFrame = requestAnimationFrame(() => {
    chromeFrame = 0;
    const { bg, text, isDark } = sampleWindowChrome();
    if (settings.customThemeId || settings.customCss?.trim()) {
      syncThemeToggleBtn(isDark);
    }
    const sig = `${bg.join(',')}|${text.join(',')}|${isDark}`;
    if (sig === lastChromeSig) return;
    lastChromeSig = sig;
    void bridge.syncWindowChrome(bg, text, isDark);
  });
}

function hasDarkCustomBg(css: string): boolean {
  const matches = [...css.matchAll(/--ui-bg\s*:\s*([^;}\n]+)/gi)];
  const last = matches.length ? matches[matches.length - 1][1].trim() : '';
  if (!last || /^(var\(|transparent|inherit|initial|unset)/i.test(last)) return false;
  if (chromeColorAlpha(last) < 80) return false;
  const [r, g, b] = chromeColorToRgb(last, [255, 255, 255]);
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
}

function evaluateCustomCssStatus(css: string): CssCheck {
  const check = validateCustomCss(css);
  if (check.level !== 'ok') return check;
  if (!css.trim()) return check;
  const hasColorSchemeDark = /color-scheme\s*:\s*dark/i.test(css);
  if (!hasColorSchemeDark && (getSkinMeta(settings.skin).tone === 'dark' || hasDarkCustomBg(css))) {
    return {
      level: 'warn',
      message: '提示：深色底座或深背景自定义 CSS 中建议加上 color-scheme: dark;，滚动条与系统控件才会同步呈暗色',
    };
  }
  return check;
}

function applySkin(
  skin?: string | null,
  opts: { persist?: boolean; clearCustom?: boolean; preserveMode?: boolean } = {}
): void {
  activePreviewToken += 1;
  isSkinPreviewing = false;
  const valid = migrateSkinId(skin);
  const meta = getSkinMeta(valid);
  document.documentElement.dataset.skin = valid;
  settings.skin = valid;

  if (meta.tone === 'light') {
    currentLightSkin = valid;
    settings.lightSkin = valid;
  } else {
    currentDarkSkin = valid;
    settings.darkSkin = valid;
  }

  if (!opts.preserveMode) {
    if (currentThemeMode === 'system') {
      if (meta.tone !== getSystemTone()) currentThemeMode = meta.tone;
    } else {
      currentThemeMode = meta.tone;
    }
  }
  settings.themeMode = currentThemeMode;

  const clearCustom = opts.clearCustom !== false;
  if (clearCustom) {
    settings.customThemeId = '';
    removeStyleById('blue-custom-theme-style');
    setThemeHint(DEFAULT_THEME_HINT, 'ok');
    const sel = document.getElementById('set-theme-select') as HTMLSelectElement | null;
    if (sel) sel.value = '';
  }

  if (opts.persist !== false) {
    void bridge.settingsSet({
      skin: valid,
      themeMode: currentThemeMode,
      lightSkin: currentLightSkin,
      darkSkin: currentDarkSkin,
      ...(clearCustom ? { customThemeId: '' } : {}),
    });
  }
  if (skinPopoverOpen) skinPopoverCommittedSnap = captureAppearanceSnapshot();
  syncSkinUi();
  if (settings.customCss?.trim()) setCssStatus(evaluateCustomCssStatus(settings.customCss));
  scheduleSyncWindowChrome();
}

function setThemeMode(mode: ThemeMode, persist = true): void {
  currentThemeMode = mode;
  settings.themeMode = mode;
  const targetSkin =
    mode === 'system'
      ? getSystemTone() === 'dark'
        ? currentDarkSkin
        : currentLightSkin
      : mode === 'dark'
        ? currentDarkSkin
        : currentLightSkin;
  applySkin(targetSkin, { persist, clearCustom: true, preserveMode: true });
}

function toggleLightDarkSkin(): void {
  const currentlyDark = settings.customThemeId
    ? sampleWindowChrome().isDark
    : getSkinMeta(document.documentElement.dataset.skin || settings.skin).tone === 'dark';
  const nextMode: ThemeMode = currentlyDark ? 'light' : 'dark';
  setThemeMode(nextMode);
  const nextMeta = getSkinMeta(nextMode === 'dark' ? currentDarkSkin : currentLightSkin);
  showToast(`已切换到${nextMode === 'dark' ? '深色' : '浅色'}皮肤：${nextMeta.name}`);
}

// ---------- 自定义 CSS 主题注入 ----------
function ensureStyleById(id: string): HTMLStyleElement {
  const exists = document.getElementById(id) as HTMLStyleElement | null;
  if (exists) return exists;
  const el = document.createElement('style');
  el.id = id;
  document.head.appendChild(el);
  return el;
}

function removeStyleById(id: string): void {
  document.getElementById(id)?.remove();
}

function setCssStatus(check: CssCheck): void {
  const el = document.getElementById('set-custom-css-status');
  if (!el) return;
  el.classList.remove('ok', 'warn', 'error');
  el.textContent = check.level === 'ok' ? DEFAULT_CSS_STATUS : check.message;
  el.classList.add(check.level);
}

function setThemeHint(message: string, level: CssCheckLevel = 'ok'): void {
  const el = document.getElementById('set-theme-hint');
  if (!el) return;
  el.classList.remove('ok', 'warn', 'error');
  el.textContent = message;
  el.classList.add(level);
}

function setCustomThemeCss(css: string): void {
  if (!css.trim()) {
    removeStyleById('blue-custom-theme-style');
    scheduleSyncWindowChrome();
    return;
  }
  const el = ensureStyleById('blue-custom-theme-style');
  // 保证外部主题始终位于内联附加 CSS 之前，确保「基础皮肤 → 外部主题 → 内联微调」层级恒定
  const inlineCssEl = document.getElementById('blue-custom-css-style');
  if (inlineCssEl && el.compareDocumentPosition(inlineCssEl) & Node.DOCUMENT_POSITION_PRECEDING) {
    document.head.insertBefore(el, inlineCssEl);
  }
  el.textContent = css;
  scheduleSyncWindowChrome();
}

function applyCustomCss(css: string, persist = true): void {
  settings.customCss = css;
  const check = evaluateCustomCssStatus(css);
  setCssStatus(check);
  // 语法残缺时保留用户输入但暂不注入，避免把界面写坏；补全后自动热生效
  if (check.level === 'error') {
    if (persist) void bridge.settingsSet({ customCss: css });
    return;
  }
  if (!css.trim()) {
    removeStyleById('blue-custom-css-style');
  } else {
    ensureStyleById('blue-custom-css-style').textContent = css;
  }
  scheduleSyncWindowChrome();
  if (persist) void bridge.settingsSet({ customCss: css });
}

function clearCustomTheme(persist = true): void {
  activePreviewToken += 1;
  isSkinPreviewing = false;
  settings.customThemeId = '';
  removeStyleById('blue-custom-theme-style');
  setThemeHint(DEFAULT_THEME_HINT, 'ok');
  if (persist) void bridge.settingsSet({ customThemeId: '' });
  const sel = document.getElementById('set-theme-select') as HTMLSelectElement | null;
  if (sel) sel.value = '';
  if (skinPopoverOpen) skinPopoverCommittedSnap = captureAppearanceSnapshot();
  syncSkinUi();
  scheduleSyncWindowChrome();
}

async function activateCustomTheme(id: string, persist = true): Promise<boolean> {
  activePreviewToken += 1;
  isSkinPreviewing = false;
  try {
    const css = await bridge.themesRead(id);
    customThemeCssCache.set(id, css);
    const check = validateCustomCss(css);
    if (check.level === 'error') {
      clearCustomTheme(persist);
      const msg = `主题「${id}」存在 CSS 语法错误：${check.message}，已跳过注入`;
      setThemeHint(`${msg}。请修正文件后重新选择。`, 'error');
      showToast(msg);
      return false;
    }
    setThemeHint(check.level === 'warn' ? check.message : DEFAULT_THEME_HINT, check.level);
    document.documentElement.dataset.skin = migrateSkinId(settings.skin);
    setCustomThemeCss(css);
    settings.customThemeId = id;
    if (persist) await bridge.settingsSet({ customThemeId: id });
    const sel = document.getElementById('set-theme-select') as HTMLSelectElement | null;
    if (sel) sel.value = id;
    if (skinPopoverOpen) skinPopoverCommittedSnap = captureAppearanceSnapshot();
    syncSkinUi();
    return true;
  } catch (err) {
    showToast(`启用主题失败：${err}`);
    clearCustomTheme(persist);
    return false;
  }
}

/** 重置全部自定义外观，作为写坏 CSS 的救命入口 */
function resetCustomAppearance(): void {
  activePreviewToken += 1;
  settings.customThemeId = '';
  settings.customCss = '';
  removeStyleById('blue-custom-theme-style');
  removeStyleById('blue-custom-css-style');
  const ta = document.getElementById('set-custom-css') as HTMLTextAreaElement | null;
  if (ta) ta.value = '';
  const sel = document.getElementById('set-theme-select') as HTMLSelectElement | null;
  if (sel) sel.value = '';
  if (customCssTimer !== null) window.clearTimeout(customCssTimer);
  customCssTimer = null;
  setCssStatus({ level: 'ok', message: '' });
  setThemeHint(DEFAULT_THEME_HINT, 'ok');
  void bridge.settingsSet({ customThemeId: '', customCss: '' });
  if (skinPopoverOpen) skinPopoverCommittedSnap = captureAppearanceSnapshot();
  syncSkinUi();
  scheduleSyncWindowChrome();
  showToast('已重置自定义 CSS，恢复默认外观');
}

function renderSkinPopoverContents(): void {
  const grid = document.getElementById('skin-popover-grid');
  if (grid) {
    grid.innerHTML = '';
    const activeSkin = migrateSkinId(document.documentElement.dataset.skin || settings.skin);
    for (const s of SKINS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `skin-opt${!settings.customThemeId && activeSkin === s.id ? ' active' : ''}`;
      btn.dataset.skinOpt = s.id;
      btn.title = `${s.name} · ${s.desc}`;
      btn.innerHTML = `
        <span class="skin-thumb" data-skin="${s.id}" aria-hidden="true"></span>
        <span class="skin-opt-meta">
          <span class="skin-opt-name">${s.name}</span>
          <span class="skin-opt-sub">${s.enName}</span>
        </span>`;
      btn.addEventListener('mouseenter', () => {
        if (!skinPopoverCommittedSnap) skinPopoverCommittedSnap = captureAppearanceSnapshot();
        previewBuiltInSkin(s.id);
      });
      btn.addEventListener('focus', () => {
        if (!skinPopoverCommittedSnap) skinPopoverCommittedSnap = captureAppearanceSnapshot();
        previewBuiltInSkin(s.id);
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        isSkinPreviewing = false;
        applySkin(s.id);
        skinPopoverCommittedSnap = captureAppearanceSnapshot();
        syncSkinUi();
      });
      grid.appendChild(btn);
    }
  }

  const customEl = document.getElementById('skin-popover-custom');
  if (customEl) {
    customEl.innerHTML = '';
    customEl.classList.toggle('hidden', !customThemes.length);
    for (const theme of customThemes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isCur = settings.customThemeId === theme.id;
      btn.className = `skin-custom-item${isCur ? ' active' : ''}`;
      btn.dataset.customTheme = theme.id;
      btn.title = `外部主题：${theme.name}`;
      const nameSpan = document.createElement('span');
      nameSpan.textContent = theme.name;
      const ico = document.createElement('span');
      ico.className = `skin-custom-check${isCur ? '' : ' hidden'}`;
      ico.innerHTML = iconSvg('check', 12);
      btn.append(nameSpan, ico);
      btn.addEventListener('mouseenter', () => {
        if (!skinPopoverCommittedSnap) skinPopoverCommittedSnap = captureAppearanceSnapshot();
        void previewCustomTheme(theme.id);
      });
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const ok = await activateCustomTheme(theme.id);
        if (ok) {
          isSkinPreviewing = false;
          skinPopoverCommittedSnap = captureAppearanceSnapshot();
          syncSkinUi();
        }
      });
      customEl.appendChild(btn);
    }
  }
  syncSkinUi();
}

function renderSettingsThemeOptions(): void {
  const sel = $<HTMLSelectElement>('set-theme-select');
  if (!sel) return;
  sel.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '不使用外部主题';
  sel.appendChild(none);
  for (const theme of customThemes) {
    const opt = document.createElement('option');
    opt.value = theme.id;
    opt.textContent = theme.name;
    sel.appendChild(opt);
  }
  sel.value = settings.customThemeId || '';
}

async function refreshCustomThemes(): Promise<void> {
  customThemeCssCache.clear();
  try {
    customThemes = await bridge.themesList();
  } catch (err) {
    customThemes = [];
    showToast(`读取主题列表失败：${err}`);
  }
  renderSkinPopoverContents();
  renderSettingsThemeOptions();
}

function bindSkinControls(): void {
  const btn = $('btn-skin-popover');
  const pop = $('skin-popover');
  const grid = $('skin-popover-grid');
  const customBox = $('skin-popover-custom');

  const restoreIfPreviewing = () => {
    if (!skinPopoverCommittedSnap || !isSkinPreviewing) return;
    void restoreAppearanceSnapshot(skinPopoverCommittedSnap);
  };

  const setOpen = (open: boolean) => {
    if (open === skinPopoverOpen) return;
    skinPopoverOpen = open;
    if (open) {
      skinPopoverCommittedSnap = captureAppearanceSnapshot();
      isSkinPreviewing = false;
      renderSkinPopoverContents();
    } else {
      restoreIfPreviewing();
      skinPopoverCommittedSnap = null;
      isSkinPreviewing = false;
    }
    pop.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', String(open));
  };
  closeSkinPopoverFn = () => setOpen(false);

  btn.addEventListener('click', () => setOpen(pop.classList.contains('hidden')));

  pop.querySelectorAll<HTMLElement>('[data-theme-mode]').forEach((modeBtn) => {
    modeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const mode = modeBtn.dataset.themeMode as ThemeMode;
      isSkinPreviewing = false;
      setThemeMode(mode);
      skinPopoverCommittedSnap = captureAppearanceSnapshot();
      syncSkinUi();
    });
  });

  grid.addEventListener('mouseleave', restoreIfPreviewing);
  customBox.addEventListener('mouseleave', restoreIfPreviewing);
  pop.addEventListener('mouseleave', restoreIfPreviewing);

  $('btn-theme-toggle').addEventListener('click', toggleLightDarkSkin);

  document.addEventListener('click', (e) => {
    if (!skinPopoverOpen) return;
    const target = e.target as Node;
    if (!pop.contains(target) && !btn.contains(target)) setOpen(false);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && skinPopoverOpen) setOpen(false);
  });

  const onSystemThemeChange = (e: MediaQueryListEvent) => {
    if (currentThemeMode !== 'system') return;
    const nextSkin = e.matches ? currentDarkSkin : currentLightSkin;
    applySkin(nextSkin, { persist: true, clearCustom: !settings.customThemeId, preserveMode: true });
    if (skinPopoverOpen) {
      skinPopoverCommittedSnap = captureAppearanceSnapshot();
      syncSkinUi();
    }
  };
  if (typeof systemDarkMq.addEventListener === 'function') {
    systemDarkMq.addEventListener('change', onSystemThemeChange);
  }
}

/** 顶栏「发布 / 导出」按钮显隐：隐藏只影响入口，快捷键与命令面板照常可用 */
function applyShowPublishButton(show: boolean, persist = true): void {
  settings.showPublishButton = show;
  $('btn-publish').classList.toggle('hidden', !show);
  const box = $<HTMLInputElement>('set-show-publish');
  if (box) box.checked = show;
  if (persist) void bridge.settingsSet({ showPublishButton: show });
}

function clearTypingState(): void {
  if (typingFadeTimer !== null) {
    window.clearTimeout(typingFadeTimer);
    typingFadeTimer = null;
  }
  lastTypingPointer = null;
  document.body.classList.remove('is-typing');
}

function markTypingActivity(): void {
  if (!focusMode) return;
  document.body.classList.add('is-typing');
  lastTypingPointer = null;
  if (typingFadeTimer !== null) window.clearTimeout(typingFadeTimer);
  typingFadeTimer = window.setTimeout(() => {
    typingFadeTimer = null;
    document.body.classList.remove('is-typing');
  }, 1800);
}

function setFocusMode(on: boolean): void {
  focusMode = on;
  document.body.classList.toggle('focus-mode', on);
  if (!on) clearTypingState();
  $('btn-focus').classList.toggle('active', on);
  const box = $<HTMLInputElement>('set-focus-mode');
  if (box) box.checked = on;
  blueEd.refreshFocusBlock();
  void bridge.settingsSet({ focusMode: on });
}

function setTypewriterMode(on: boolean): void {
  typewriterMode = on;
  document.body.classList.toggle('typewriter-mode', on);
  $('btn-typewriter').classList.toggle('active', on);
  const box = $<HTMLInputElement>('set-typewriter-mode');
  if (box) box.checked = on;
  blueEd.refreshFocusBlock();
  void bridge.settingsSet({ typewriterMode: on });
}

// ---------- 编辑区字号缩放（Ctrl+滚轮 / Ctrl+=/-/0，仅缩放文档内容不动外壳） ----------
const DEFAULT_EDITOR_FONT_SIZE = 15.5;
const MIN_EDITOR_FONT_SIZE = 11;
const MAX_EDITOR_FONT_SIZE = 32;
const EDITOR_FONT_STEP = 1;
const WHEEL_ZOOM_THRESHOLD = 36;
const DEFAULT_EDITOR_LINE_HEIGHT = 1.82;

let editorFontSize = DEFAULT_EDITOR_FONT_SIZE;
let editorLineHeight = DEFAULT_EDITOR_LINE_HEIGHT;
let fontSizeSaveTimer: number | null = null;
let lineHeightSaveTimer: number | null = null;
let wheelZoomAccum = 0;

function flushEditorLineHeightSave(): void {
  if (lineHeightSaveTimer !== null) {
    window.clearTimeout(lineHeightSaveTimer);
    lineHeightSaveTimer = null;
    void bridge.settingsSet({ editorLineHeight });
  }
}

function applyEditorLineHeight(
  lh: number,
  opts: { persist?: boolean; toast?: boolean } = {}
): void {
  const { persist = true, toast = false } = opts;
  const safe = Number.isFinite(lh) ? lh : DEFAULT_EDITOR_LINE_HEIGHT;
  const clamped = Math.round(Math.min(2.6, Math.max(1.2, safe)) * 100) / 100;
  editorLineHeight = clamped;
  settings.editorLineHeight = clamped;
  document.documentElement.style.setProperty('--editor-line-height', String(clamped));

  document.querySelectorAll<HTMLElement>('#width-popover [data-line-height]').forEach((btn) => {
    btn.classList.toggle('active', Math.abs(Number(btn.dataset.lineHeight) - clamped) < 0.005);
  });
  document.querySelectorAll<HTMLElement>('[data-set-lh]').forEach((btn) => {
    btn.classList.toggle('active', Math.abs(Number(btn.dataset.setLh) - clamped) < 0.005);
  });

  if (persist) {
    if (lineHeightSaveTimer !== null) window.clearTimeout(lineHeightSaveTimer);
    lineHeightSaveTimer = window.setTimeout(() => {
      lineHeightSaveTimer = null;
      void bridge.settingsSet({ editorLineHeight: clamped });
    }, 150);
  }
  if (toast) {
    showToast(`正文行距已调整为 ${clamped}`);
  }
}

function clampEditorFontSize(size: number): number {
  const safe = Number.isFinite(size) ? size : DEFAULT_EDITOR_FONT_SIZE;
  const clamped = Math.min(MAX_EDITOR_FONT_SIZE, Math.max(MIN_EDITOR_FONT_SIZE, safe));
  return Math.round(clamped * 10) / 10;
}

function formatFontSizeLabel(size: number): string {
  return Number.isInteger(size) ? String(size) : size.toFixed(1);
}

function flushEditorFontSizeSave(): void {
  if (fontSizeSaveTimer !== null) {
    window.clearTimeout(fontSizeSaveTimer);
    fontSizeSaveTimer = null;
    void bridge.settingsSet({ editorFontSize });
  }
}

function applyEditorFontSize(
  size: number,
  opts: { persist?: boolean; toast?: boolean; isReset?: boolean } = {}
): void {
  const { persist = true, toast = true, isReset = false } = opts;
  const next = clampEditorFontSize(size);
  const changed = next !== editorFontSize;
  editorFontSize = next;
  document.documentElement.style.setProperty('--editor-font-size', `${next}px`);
  settings.editorFontSize = next;
  const range = document.getElementById('set-font-size') as HTMLInputElement | null;
  if (range) range.value = String(next);
  const labelText = `${formatFontSizeLabel(next)} px`;
  const labelEl = document.getElementById('set-font-size-val');
  if (labelEl) labelEl.textContent = labelText;
  const popFontVal = document.getElementById('pop-font-val');
  if (popFontVal) popFontVal.textContent = labelText;

  if (persist && changed) {
    if (fontSizeSaveTimer !== null) window.clearTimeout(fontSizeSaveTimer);
    fontSizeSaveTimer = window.setTimeout(() => {
      fontSizeSaveTimer = null;
      void bridge.settingsSet({ editorFontSize: next });
    }, 300);
  }

  if (toast) {
    const label = formatFontSizeLabel(next);
    if (isReset) {
      showToast(`正文字号已恢复默认（${label} px）`);
    } else {
      const pct = Math.round((next / DEFAULT_EDITOR_FONT_SIZE) * 100);
      const edge = !changed
        ? next >= MAX_EDITOR_FONT_SIZE
          ? ' · 已最大'
          : next <= MIN_EDITOR_FONT_SIZE
            ? ' · 已最小'
            : ''
        : '';
      showToast(`正文字号：${label} px（${pct}%${edge}）`);
    }
  }
}

function stepEditorFontSize(deltaSteps: number): void {
  if (!deltaSteps) return;
  applyEditorFontSize(editorFontSize + deltaSteps * EDITOR_FONT_STEP);
}

function resetEditorFontSize(): void {
  applyEditorFontSize(DEFAULT_EDITOR_FONT_SIZE, { persist: true, toast: true, isReset: true });
}

// ---------- 侧栏宽度与正文版心宽度（拖拽 / 设置中心 / 全宽模式） ----------
const DEFAULT_SIDEBAR_WIDTH = 248;
const MIN_SIDEBAR_WIDTH = 180;
const MAX_SIDEBAR_WIDTH = 520;
const DEFAULT_EDITOR_WIDTH = 780;
const MIN_EDITOR_WIDTH = 560;
const MAX_EDITOR_WIDTH = 1600;

let sidebarWidth = DEFAULT_SIDEBAR_WIDTH;
let editorWidth = DEFAULT_EDITOR_WIDTH;

function clampSidebarWidth(px: number): number {
  const safe = Number.isFinite(px) ? px : DEFAULT_SIDEBAR_WIDTH;
  const viewportMax = Math.max(
    MIN_SIDEBAR_WIDTH,
    Math.min(MAX_SIDEBAR_WIDTH, Math.floor(window.innerWidth * 0.45))
  );
  return Math.round(Math.min(viewportMax, Math.max(MIN_SIDEBAR_WIDTH, safe)));
}

function applySidebarWidth(px: number, persist = true): void {
  const next = clampSidebarWidth(px);
  sidebarWidth = next;
  settings.sidebarWidth = next;
  document.documentElement.style.setProperty('--sidebar-width', `${next}px`);
  if (persist) void bridge.settingsSet({ sidebarWidth: next });
}

function applyEditorWidth(
  px: number,
  opts: { persist?: boolean; fullWidth?: boolean } = {}
): void {
  const { persist = true, fullWidth = document.body.classList.contains('editor-full-width') } = opts;
  const safe = Number.isFinite(px) ? px : DEFAULT_EDITOR_WIDTH;
  const next = Math.round(Math.min(MAX_EDITOR_WIDTH, Math.max(MIN_EDITOR_WIDTH, safe)));
  editorWidth = next;
  settings.editorWidth = next;
  settings.editorFullWidth = fullWidth;
  document.documentElement.style.setProperty('--editor-max-width', `${next}px`);
  document.body.classList.toggle('editor-full-width', fullWidth);

  const range = document.getElementById('set-editor-width') as HTMLInputElement | null;
  if (range) {
    range.value = String(next);
    range.disabled = fullWidth;
  }
  const labelEl = document.getElementById('set-editor-width-val');
  if (labelEl) labelEl.textContent = fullWidth ? '全宽' : `${next} px`;
  const box = document.getElementById('set-editor-full-width') as HTMLInputElement | null;
  if (box) box.checked = fullWidth;

  // 状态栏宽幅胶囊与上弹浮层同步（只改 #btn-width-label，保留按钮内 SVG 图标）
  const statusBtn = document.getElementById('btn-width-popover');
  const statusLabel = document.getElementById('btn-width-label');
  if (statusLabel) statusLabel.textContent = fullWidth ? '全宽' : `${next}px`;
  if (statusBtn) statusBtn.classList.toggle('active', fullWidth || next !== DEFAULT_EDITOR_WIDTH);
  const popVal = document.getElementById('pop-editor-width-val');
  if (popVal) popVal.textContent = fullWidth ? '全宽' : `${next} px`;
  const popRange = document.getElementById('pop-editor-width') as HTMLInputElement | null;
  if (popRange) popRange.value = String(next);
  const activePreset = fullWidth ? 'full' : next === 780 ? '780' : next === 1080 ? '1080' : '';
  document.querySelectorAll<HTMLElement>('.width-preset[data-width-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.widthPreset === activePreset);
  });

  if (persist) void bridge.settingsSet({ editorWidth: next, editorFullWidth: fullWidth });
}

function toggleEditorFullWidth(force?: boolean): void {
  const next = force !== undefined ? force : !document.body.classList.contains('editor-full-width');
  applyEditorWidth(editorWidth, { fullWidth: next });
  showToast(next ? '正文已铺满全宽' : `已恢复自定义版心（${editorWidth} px）`);
}

function resetSidebarAndEditorWidths(): void {
  applySidebarWidth(DEFAULT_SIDEBAR_WIDTH);
  applyEditorWidth(DEFAULT_EDITOR_WIDTH, { fullWidth: false });
  showToast('侧栏与正文宽度已恢复默认');
}

function bindWidthResizers(): void {
  const sidebarHandle = $('sidebar-resizer');
  sidebarHandle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = $('sidebar').getBoundingClientRect().width;
    let moved = false;
    let settled = false;
    document.body.classList.add('is-resizing-col');
    sidebarHandle.classList.add('dragging');

    const onMove = (ev: MouseEvent) => {
      // 忽略 2px 内微抖动，避免双击重置前误触发拖拽持久化
      if (!moved && Math.abs(ev.clientX - startX) < 2) return;
      moved = true;
      applySidebarWidth(startW + ev.clientX - startX, false);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', finish);
      window.removeEventListener('blur', finish);
      document.body.classList.remove('is-resizing-col');
      sidebarHandle.classList.remove('dragging');
      if (moved) void bridge.settingsSet({ sidebarWidth });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', finish);
    window.addEventListener('blur', finish);
  });
  sidebarHandle.addEventListener('dblclick', () => {
    applySidebarWidth(DEFAULT_SIDEBAR_WIDTH);
    showToast(`侧栏宽度已重置为 ${DEFAULT_SIDEBAR_WIDTH} px`);
  });

}

/** 状态栏版面排版三合一浮层：版心宽幅、字号、行距 */
function bindWidthPopover(): void {
  const btn = $('btn-width-popover');
  const pop = $('width-popover');
  const setOpen = (open: boolean) => {
    pop.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', String(open));
  };

  btn.addEventListener('click', () => setOpen(pop.classList.contains('hidden')));

  pop.querySelectorAll<HTMLElement>('[data-width-preset]').forEach((presetBtn) => {
    presetBtn.addEventListener('click', () => {
      const preset = presetBtn.dataset.widthPreset;
      if (preset === 'full') applyEditorWidth(editorWidth, { fullWidth: true });
      else applyEditorWidth(Number(preset), { fullWidth: false });
    });
  });

  const range = $<HTMLInputElement>('pop-editor-width');
  range.addEventListener('input', () => {
    // 全宽模式下拖动滑块也要立即退出全宽，实时预览目标宽度
    applyEditorWidth(Number(range.value), { persist: false, fullWidth: false });
  });
  range.addEventListener('change', () => {
    applyEditorWidth(Number(range.value), { fullWidth: false });
  });

  $('pop-font-dec').addEventListener('click', () => stepEditorFontSize(-1));
  $('pop-font-inc').addEventListener('click', () => stepEditorFontSize(1));
  $('pop-font-reset').addEventListener('click', resetEditorFontSize);

  pop.querySelectorAll<HTMLElement>('[data-line-height]').forEach((lhBtn) => {
    lhBtn.addEventListener('click', () => {
      applyEditorLineHeight(Number(lhBtn.dataset.lineHeight), { persist: true, toast: false });
    });
  });

  document.addEventListener('click', (e) => {
    if (pop.classList.contains('hidden')) return;
    const target = e.target as Node;
    if (!pop.contains(target) && !btn.contains(target)) setOpen(false);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.classList.contains('hidden')) setOpen(false);
  });
}

function toggleSidebar(force?: boolean): void {
  const sb = $('sidebar');
  const next = force !== undefined ? force : sb.classList.contains('hidden');
  sb.classList.toggle('hidden', !next);
  $('btn-sidebar').classList.toggle('active', next);
  const box = $<HTMLInputElement>('set-sidebar');
  if (box) box.checked = next;
  void bridge.settingsSet({ sidebar: next });
}

function switchSidebarPane(pane: 'files' | 'outline' | 'search'): void {
  document.querySelectorAll('.stab').forEach((btn) => {
    const active = (btn as HTMLElement).dataset.pane === pane;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('pane-files').classList.toggle('hidden', pane !== 'files');
  $('pane-outline').classList.toggle('hidden', pane !== 'outline');
  $('pane-search').classList.toggle('hidden', pane !== 'search');
  if (pane === 'outline') renderOutline();
  if (pane === 'search') $<HTMLInputElement>('ws-search-input').focus();
}

// ---------- 标签页管理 ----------
function getCurrentMarkdown(): string {
  if (sourceMode) return $<HTMLTextAreaElement>('source-editor').value;
  return blueEd.getMarkdown();
}

function syncActiveTabContent(): void {
  const tab = getActiveTab();
  if (!tab) return;
  tab.content = getCurrentMarkdown();
  tab.scrollTop = sourceMode
    ? $<HTMLTextAreaElement>('source-editor').scrollTop
    : $('wysiwyg-scroll').scrollTop;
}

function renderTabBar(): void {
  const bar = $('tabbar');
  bar.innerHTML = '';
  for (const tab of tabs) {
    const item = document.createElement('div');
    item.className = `tab-item${tab.id === activeTabId ? ' active' : ''}`;
    item.setAttribute('role', 'tab');
    item.setAttribute('aria-selected', String(tab.id === activeTabId));
    item.title = tab.path || tab.title;

    const titleSpan = document.createElement('span');
    titleSpan.className = 'tab-title';
    titleSpan.textContent = tab.title;
    item.appendChild(titleSpan);

    if (tab.dirty) {
      const dot = document.createElement('span');
      dot.className = 'tab-dirty';
      item.appendChild(dot);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tab-close';
    closeBtn.innerHTML = iconSvg('close', 11);
    closeBtn.title = '关闭标签页';
    closeBtn.setAttribute('aria-label', '关闭标签页');
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void closeTab(tab.id);
    });
    item.appendChild(closeBtn);

    item.addEventListener('click', () => activateTab(tab.id));
    item.addEventListener('auxclick', (e) => {
      if (e.button === 1) void closeTab(tab.id);
    });
    bar.appendChild(item);
  }
  const active = getActiveTab();
  if (active) {
    document.title = `${active.title}${active.dirty ? ' •' : ''} — Blue Editor`;
  }
}

function activateTab(id: string): void {
  if (activeTabId === id) return;
  syncActiveTabContent();
  activeTabId = id;
  const tab = getActiveTab();
  if (!tab) return;
  const targetScroll = tab.scrollTop ?? 0;

  if (sourceMode) {
    const srcEl = $<HTMLTextAreaElement>('source-editor');
    srcEl.value = tab.content;
    srcEl.scrollTop = targetScroll;
    $('stat-perf').textContent = '源码模式';
  } else {
    const ms = blueEd.setMarkdown(tab.content, targetScroll);
    $('stat-perf').textContent = `渲染 ${ms} ms`;
  }
  renderTabBar();
  refreshWordsAndOutline();
  syncSplitPane();
  if (tab.path) {
    const dir = dirname(tab.path);
    if (!workspaceDir) void setWorkspaceDir(dir);
    else highlightCurrentInTree();
  }
}

function createTab(opts: { title?: string; path?: string | null; content?: string; dirty?: boolean; eol?: 'LF' | 'CRLF' }): DocTab {
  if (opts.path) {
    const existing = tabs.find((t) => t.path && t.path.toLowerCase() === opts.path!.toLowerCase());
    if (existing) {
      activateTab(existing.id);
      return existing;
    }
  }
  syncActiveTabContent();
  const tab: DocTab = {
    id: `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: opts.title || basename(opts.path || null),
    path: opts.path || null,
    content: opts.content ?? '',
    dirty: Boolean(opts.dirty),
    eol: opts.eol || 'LF',
    scrollTop: 0,
  };
  tabs.push(tab);
  activeTabId = tab.id;
  if (sourceMode) {
    const srcEl = $<HTMLTextAreaElement>('source-editor');
    srcEl.value = tab.content;
    srcEl.scrollTop = 0;
  } else {
    const ms = blueEd.setMarkdown(tab.content, 0);
    $('stat-perf').textContent = `渲染 ${ms} ms`;
  }
  renderTabBar();
  refreshWordsAndOutline();
  syncSplitPane();
  return tab;
}

// ---------- 通用皮肤化确认弹窗与输入弹窗 ----------
interface ConfirmDialogOptions {
  title: string;
  message: string;
  primaryText: string;
  secondaryText?: string;
  cancelText?: string;
  danger?: boolean;
}

function showConfirmDialog(opts: ConfirmDialogOptions): Promise<'primary' | 'secondary' | 'cancel'> {
  const dlg = $<HTMLDialogElement>('confirm-dialog');
  const titleEl = $('confirm-title');
  const msgEl = $('confirm-message');
  const cancelBtn = $<HTMLButtonElement>('confirm-btn-cancel');
  const secondaryBtn = $<HTMLButtonElement>('confirm-btn-secondary');
  const primaryBtn = $<HTMLButtonElement>('confirm-btn-primary');

  titleEl.textContent = opts.title;
  msgEl.textContent = opts.message;
  cancelBtn.textContent = opts.cancelText || '取消';
  primaryBtn.textContent = opts.primaryText;

  if (opts.secondaryText) {
    secondaryBtn.textContent = opts.secondaryText;
    secondaryBtn.classList.remove('hidden');
  } else {
    secondaryBtn.classList.add('hidden');
  }

  if (opts.danger) {
    primaryBtn.style.background = 'var(--ui-danger)';
    primaryBtn.style.borderColor = 'var(--ui-danger)';
  } else {
    primaryBtn.style.background = '';
    primaryBtn.style.borderColor = '';
  }

  return new Promise((resolve) => {
    let settled = false;
    const cleanup = () => {
      cancelBtn.removeEventListener('click', onCancel);
      secondaryBtn.removeEventListener('click', onSecondary);
      primaryBtn.removeEventListener('click', onPrimary);
      dlg.removeEventListener('close', onClose);
    };
    const finish = (choice: 'primary' | 'secondary' | 'cancel') => {
      if (settled) return;
      settled = true;
      cleanup();
      if (dlg.open) dlg.close();
      resolve(choice);
    };
    const onPrimary = () => finish('primary');
    const onSecondary = () => finish('secondary');
    const onCancel = () => finish('cancel');
    const onClose = () => finish('cancel');

    cancelBtn.addEventListener('click', onCancel);
    secondaryBtn.addEventListener('click', onSecondary);
    primaryBtn.addEventListener('click', onPrimary);
    dlg.addEventListener('close', onClose);

    dlg.showModal();
    (opts.danger ? cancelBtn : primaryBtn).focus();
  });
}

interface InputDialogOptions {
  title: string;
  label: string;
  value: string;
  placeholder?: string;
  validate?: (val: string) => string | null;
}

function showInputDialog(opts: InputDialogOptions): Promise<string | null> {
  const dlg = $<HTMLDialogElement>('input-dialog');
  const titleEl = $('input-title');
  const labelEl = $('input-label');
  const field = $<HTMLInputElement>('input-field');
  const errorEl = $('input-error');
  const cancelBtn = $<HTMLButtonElement>('input-btn-cancel');
  const okBtn = $<HTMLButtonElement>('input-btn-ok');

  titleEl.textContent = opts.title;
  labelEl.textContent = opts.label;
  field.value = opts.value;
  field.placeholder = opts.placeholder || '';
  errorEl.textContent = '';
  errorEl.classList.add('hidden');

  return new Promise((resolve) => {
    let settled = false;
    const cleanup = () => {
      cancelBtn.removeEventListener('click', onCancel);
      okBtn.removeEventListener('click', onOk);
      field.removeEventListener('keydown', onKey);
      field.removeEventListener('input', onInput);
      dlg.removeEventListener('close', onClose);
    };
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (dlg.open) dlg.close();
      resolve(val);
    };
    const submit = () => {
      const val = field.value;
      const err = opts.validate ? opts.validate(val) : null;
      if (err) {
        errorEl.textContent = err;
        errorEl.classList.remove('hidden');
        field.focus();
        return;
      }
      finish(val);
    };
    const onOk = () => submit();
    const onCancel = () => finish(null);
    const onClose = () => finish(null);
    const onInput = () => {
      if (!errorEl.classList.contains('hidden')) {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    };

    cancelBtn.addEventListener('click', onCancel);
    okBtn.addEventListener('click', onOk);
    field.addEventListener('keydown', onKey);
    field.addEventListener('input', onInput);
    dlg.addEventListener('close', onClose);

    dlg.showModal();
    field.focus();
    const dot = field.value.lastIndexOf('.');
    if (dot > 0) field.setSelectionRange(0, dot);
    else field.select();
  });
}

async function closeTab(id: string): Promise<void> {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const tab = tabs[idx];
  if (tab.dirty) {
    const choice = await showConfirmDialog({
      title: '保存未完成的修改？',
      message: `文档「${tab.title}」还有未保存的改动，关闭前要保存吗？`,
      primaryText: '保存并关闭',
      secondaryText: '不保存直接关闭',
      cancelText: '取消',
    });
    if (choice === 'cancel') return;
    if (choice === 'primary') {
      if (activeTabId !== tab.id) activateTab(tab.id);
      const saved = await saveActiveTab(false);
      if (!saved) return;
    }
  }
  const curIdx = tabs.findIndex((t) => t.id === id);
  if (curIdx === -1) return;
  void bridge.draftClear(tab.id);
  tabs.splice(curIdx, 1);
  if (!tabs.length) {
    createTab({ title: '未命名.md', content: '' });
    return;
  }
  if (activeTabId === id) {
    const next = tabs[Math.max(0, curIdx - 1)];
    activeTabId = '';
    activateTab(next.id);
  } else {
    renderTabBar();
  }
}

// ---------- 文件读写与草稿 ----------
async function openFileByPath(filePath: string): Promise<DocTab | null> {
  try {
    const res = await bridge.readTextFile(filePath);
    const tab = createTab({
      title: res.name,
      path: res.path,
      content: res.content,
      dirty: false,
      eol: res.eol,
    });
    if (!workspaceDir) {
      void setWorkspaceDir(dirname(res.path));
    } else {
      highlightCurrentInTree();
    }
    if (res.encoding !== 'utf8') {
      showToast(`已按 ${res.encoding.toUpperCase()} 解码打开，保存将转为 UTF-8`);
    }
    return tab;
  } catch (err) {
    showToast(`打开失败: ${err}`);
    return null;
  }
}

async function saveActiveTab(saveAs = false): Promise<boolean> {
  const tab = getActiveTab();
  if (!tab) return false;
  syncActiveTabContent();
  let targetPath = saveAs ? null : tab.path;
  if (!targetPath) {
    const picked = await bridge.pickSaveFile(tab.path || tab.title || 'untitled.md', 'Markdown', ['md']);
    if (!picked) return false;
    targetPath = picked;
  }
  try {
    await bridge.writeTextFile(targetPath, tab.content, tab.eol);
    tab.path = targetPath;
    tab.title = basename(targetPath);
    tab.dirty = false;
    void bridge.draftClear(tab.id);
    renderTabBar();
    showToast(`已保存 ${tab.title}`);
    if (!workspaceDir) void setWorkspaceDir(dirname(targetPath));
    else void refreshFileTree();
    return true;
  } catch (err) {
    showToast(`保存失败: ${err}`);
    return false;
  }
}

function scheduleDraftSave(tab: DocTab): void {
  window.clearTimeout(draftTimer);
  draftTimer = window.setTimeout(() => {
    if (!tab.dirty) return;
    void bridge.draftSave(tab.id, tab.path, getCurrentMarkdown());
  }, 1500);
}

async function handleOpenLink(href: string): Promise<void> {
  if (/^(https?:|mailto:)/i.test(href)) {
    await bridge.openExternal(href);
    return;
  }
  const tab = getActiveTab();
  if (!tab?.path) return;
  const target = `${dirname(tab.path)}/${href.split('#')[0]}`.replace(/\//g, '\\');
  if (/\.(md|markdown|mdown|txt)$/i.test(target)) {
    await openFileByPath(target);
  }
}

// ---------- 源码模式与左右分屏 ----------
function toggleSourceMode(): void {
  const tab = getActiveTab();
  if (!tab) return;
  syncActiveTabContent();
  sourceMode = !sourceMode;
  $('btn-source').classList.toggle('active', sourceMode);
  $('wysiwyg-scroll').classList.toggle('hidden', sourceMode);
  const srcEl = $<HTMLTextAreaElement>('source-editor');
  srcEl.classList.toggle('hidden', !sourceMode);
  if (sourceMode) {
    srcEl.value = tab.content;
    srcEl.scrollTop = tab.scrollTop ?? 0;
    srcEl.focus();
  } else {
    const ms = blueEd.setMarkdown(tab.content, tab.scrollTop ?? 0);
    $('stat-perf').textContent = `渲染 ${ms} ms`;
    blueEd.editor.commands.focus(null, { scrollIntoView: false });
  }
}

function toggleSplitPane(force?: boolean): void {
  splitOpen = force !== undefined ? force : !splitOpen;
  $('split-pane').classList.toggle('hidden', !splitOpen);
  $('btn-split').classList.toggle('active', splitOpen);
  syncSplitPane();
}

function syncSplitPane(): void {
  if (!splitOpen) return;
  const md = getCurrentMarkdown();
  const mode = $<HTMLSelectElement>('split-mode').value;
  const src = $<HTMLTextAreaElement>('split-source');
  const prev = $('split-preview');
  if (mode === 'source') {
    src.classList.remove('hidden');
    prev.classList.add('hidden');
    if (document.activeElement !== src) src.value = md;
  } else {
    src.classList.add('hidden');
    prev.classList.remove('hidden');
    prev.innerHTML = markdownToCleanHtml(md);
  }
}

// ---------- 侧栏：文件树 / 大纲 / Rust 全文件夹毫秒搜索 ----------
const normPath = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

function isSamePath(a?: string | null, b?: string | null): boolean {
  return Boolean(a && b && normPath(a) === normPath(b));
}

function isPathInside(childPath: string, parentDir: string): boolean {
  const c = normPath(childPath);
  const p = normPath(parentDir);
  return c === p || c.startsWith(`${p}/`);
}

function replacePathPrefix(fullPath: string, oldDir: string, newDir: string): string {
  const normFull = fullPath.replace(/\\/g, '/');
  const normOld = oldDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const normNew = newDir.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normFull.toLowerCase().startsWith(normOld.toLowerCase())) return fullPath;
  const rest = normFull.slice(normOld.length);
  const sep = newDir.includes('\\') ? '\\' : '/';
  return `${normNew}${rest}`.replace(/[\\/]/g, sep);
}

function validateFileName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return '名称不能为空';
  if (name === '.' || name === '..') return '名称不合法';
  if (/[\/\\:*?"<>|\u0000-\u001f]/.test(name)) return '名称不能包含 / \\ : * ? " < > | 等字符';
  return null;
}

function getNewItemTargetDir(): string | null {
  if (!workspaceDir) return null;
  if (selectedTreePath && selectedTreeKind === 'dir') return selectedTreePath;
  if (selectedTreePath && selectedTreeKind === 'file') return dirname(selectedTreePath);
  return workspaceDir;
}

function setTreeSelection(path: string | null, kind: 'file' | 'dir' | null): void {
  selectedTreePath = path;
  selectedTreeKind = kind;
  $('file-tree').querySelectorAll<HTMLElement>('li[data-path]').forEach((li) => {
    li.setAttribute('aria-selected', String(Boolean(path && isSamePath(li.dataset.path, path))));
  });
}

function findTreeLiByPath(targetPath: string): HTMLElement | null {
  const items = $('file-tree').querySelectorAll<HTMLElement>('li[data-path]');
  for (const li of items) {
    if (isSamePath(li.dataset.path, targetPath)) return li;
  }
  return null;
}

async function setWorkspaceDir(dir: string): Promise<void> {
  workspaceDir = dir;
  selectedTreePath = null;
  selectedTreeKind = null;
  dirCache.clear();
  $('workspace-dir').textContent = basename(dir) || dir;
  $('workspace-dir').title = dir;
  void bridge.settingsSet({ recentDir: dir });
  await refreshFileTree();
}

async function loadDirEntries(dir: string) {
  if (dirCache.has(dir)) return dirCache.get(dir)!;
  const res = await bridge.listDir(dir);
  const val = { dirs: res.dirs, files: res.files };
  dirCache.set(dir, val);
  return val;
}

async function refreshFileTree(): Promise<void> {
  const ul = $('file-tree');
  ul.innerHTML = '';
  workspaceFilesFlat = [];
  if (!workspaceDir) {
    ul.innerHTML = '<li class="empty-tip">点击上方「打开」或「目录」载入本地笔记文件夹</li>';
    return;
  }
  await appendTreeNodes(ul, workspaceDir, 0);
  if (!ul.children.length) {
    ul.innerHTML = '<li class="empty-tip">该目录下暂无 Markdown 文件</li>';
  }
  highlightCurrentInTree();
  if (selectedTreePath) setTreeSelection(selectedTreePath, selectedTreeKind);
}

async function appendTreeNodes(ul: HTMLElement, dir: string, depth: number): Promise<void> {
  const { dirs, files } = await loadDirEntries(dir);
  for (const d of dirs) {
    const expanded = expandedDirs.has(d.path);
    const li = document.createElement('li');
    li.tabIndex = -1;
    li.dataset.path = d.path;
    li.dataset.kind = 'dir';
    li.dataset.dir = dir;
    li.dataset.depth = String(depth);
    li.style.setProperty('--tree-depth', String(depth));
    li.style.paddingLeft = `${6 + depth * 14}px`;
    li.title = d.path;
    li.innerHTML = `<span class="tw">${iconSvg(expanded ? 'chevronDown' : 'chevronRight', 13)}</span><span class="tree-ico">${iconSvg(expanded ? 'folderOpen' : 'folder', 14)}</span><span class="tree-name"></span>`;
    li.querySelector('.tree-name')!.textContent = d.name;

    li.addEventListener('click', (e) => {
      if ((e.target as HTMLElement | null)?.closest('.tree-inline-input')) return;
      setTreeSelection(d.path, 'dir');
      if (expandedDirs.has(d.path)) expandedDirs.delete(d.path);
      else expandedDirs.add(d.path);
      void refreshFileTree();
    });
    li.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setTreeSelection(d.path, 'dir');
      openTreeContextMenu(e.clientX, e.clientY, d.path, d.path, 'dir');
    });
    ul.appendChild(li);
    if (expanded) await appendTreeNodes(ul, d.path, depth + 1);
  }
  for (const f of files) {
    workspaceFilesFlat.push(f);
    const li = document.createElement('li');
    li.tabIndex = -1;
    li.dataset.path = f.path;
    li.dataset.kind = 'file';
    li.dataset.dir = dir;
    li.dataset.depth = String(depth);
    li.style.setProperty('--tree-depth', String(depth));
    li.style.paddingLeft = `${26 + depth * 14}px`;
    li.title = f.path;
    li.innerHTML = `<span class="tree-ico">${iconSvg('file', 14)}</span><span class="tree-name"></span>`;
    li.querySelector('.tree-name')!.textContent = f.name;

    li.addEventListener('click', (e) => {
      if ((e.target as HTMLElement | null)?.closest('.tree-inline-input')) return;
      setTreeSelection(f.path, 'file');
      li.focus({ preventScroll: true });
      void openFileByPath(f.path);
    });
    li.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setTreeSelection(f.path, 'file');
      openTreeContextMenu(e.clientX, e.clientY, dirname(f.path), f.path, 'file');
    });
    ul.appendChild(li);
  }
}

function highlightCurrentInTree(): void {
  const curPath = getActiveTab()?.path;
  $('file-tree').querySelectorAll('li[data-path]').forEach((li) => {
    const el = li as HTMLElement;
    el.classList.toggle('current', Boolean(el.dataset.kind === 'file' && isSamePath(el.dataset.path, curPath)));
  });
}

function closeTreeContextMenu(): void {
  $('tree-context-menu').classList.add('hidden');
}

function openTreeContextMenu(
  x: number,
  y: number,
  targetDir: string,
  itemPath: string | null,
  itemKind: 'file' | 'dir' | null
): void {
  treeMenuTargetDir = targetDir;
  treeMenuItemPath = itemPath;
  treeMenuItemKind = itemKind;

  const menu = $('tree-context-menu');
  const hasItem = Boolean(itemPath && itemKind);
  menu.querySelectorAll<HTMLElement>('[data-tree-act="rename"], [data-tree-act="delete"]').forEach((btn) => {
    btn.classList.toggle('hidden', !hasItem);
  });
  const seps = menu.querySelectorAll<HTMLElement>('.ctx-sep');
  if (seps[1]) seps[1].classList.toggle('hidden', !hasItem);

  menu.style.visibility = 'hidden';
  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.visibility = '';
}

async function startInlineTreeCreate(kind: 'file' | 'dir', targetDir: string): Promise<void> {
  if (!workspaceDir) return;
  if ($('sidebar').classList.contains('hidden')) toggleSidebar(true);
  switchSidebarPane('files');

  if (!isSamePath(targetDir, workspaceDir)) {
    expandedDirs.add(targetDir);
  }
  dirCache.delete(targetDir);
  await refreshFileTree();

  const ul = $('file-tree');
  ul.querySelector('.empty-tip')?.remove();
  ul.querySelector('.tree-inline-row')?.remove();

  let depth = 0;
  let anchor: HTMLElement | null = null;
  if (!isSamePath(targetDir, workspaceDir)) {
    anchor = findTreeLiByPath(targetDir);
    if (anchor) depth = Number(anchor.dataset.depth || 0) + 1;
  }

  const row = document.createElement('li');
  row.className = 'tree-inline-row';
  row.dataset.depth = String(depth);
  row.style.setProperty('--tree-depth', String(depth));
  row.style.paddingLeft = `${(kind === 'dir' ? 6 : 26) + depth * 14}px`;

  if (kind === 'dir') {
    const tw = document.createElement('span');
    tw.className = 'tw';
    tw.innerHTML = iconSvg('chevronRight', 13);
    row.appendChild(tw);
  }
  const ico = document.createElement('span');
  ico.className = 'tree-ico';
  ico.innerHTML = iconSvg(kind === 'dir' ? 'folder' : 'file', 14);
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'tree-inline-input';
  input.value = kind === 'file' ? '新笔记.md' : '新建文件夹';
  input.placeholder = kind === 'file' ? '输入文件名，回车创建…' : '输入文件夹名，回车创建…';
  row.append(ico, input);

  if (anchor && anchor.parentElement === ul) {
    anchor.insertAdjacentElement('afterend', row);
  } else {
    ul.prepend(row);
  }

  let settled = false;
  const cancel = () => {
    if (settled) return;
    settled = true;
    row.remove();
    if (!ul.children.length) void refreshFileTree();
  };
  const commit = async () => {
    if (settled) return;
    const raw = input.value.trim();
    const err = validateFileName(raw);
    if (err) {
      settled = true;
      row.remove();
      showToast(err);
      if (!ul.children.length) void refreshFileTree();
      return;
    }
    settled = true;
    try {
      if (kind === 'file') {
        const created = await bridge.createFile(targetDir, raw);
        dirCache.delete(targetDir);
        setTreeSelection(created, 'file');
        await refreshFileTree();
        if (/\.(md|markdown|mdown|txt)$/i.test(created)) {
          await openFileByPath(created);
        }
      } else {
        const created = await bridge.createDir(targetDir, raw);
        dirCache.delete(targetDir);
        expandedDirs.add(created);
        setTreeSelection(created, 'dir');
        await refreshFileTree();
      }
    } catch (createErr) {
      row.remove();
      showToast(`新建失败: ${createErr}`);
      await refreshFileTree();
    }
  };

  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    }
  });
  input.addEventListener('blur', () => {
    if (!settled) cancel();
  });

  input.focus();
  if (kind === 'file') {
    const dot = input.value.lastIndexOf('.');
    if (dot > 0) input.setSelectionRange(0, dot);
    else input.select();
  } else {
    input.select();
  }
}

function startInlineTreeRename(itemPath: string, kind: 'file' | 'dir'): void {
  const li = findTreeLiByPath(itemPath);
  if (!li) return;
  const nameSpan = li.querySelector<HTMLElement>('.tree-name');
  if (!nameSpan) return;

  const oldName = nameSpan.textContent || basename(itemPath);
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'tree-inline-input';
  input.value = oldName;
  nameSpan.replaceWith(input);

  let settled = false;
  const restore = () => {
    if (settled) return;
    settled = true;
    input.replaceWith(nameSpan);
  };
  const commit = async () => {
    if (settled) return;
    const nextName = input.value.trim();
    if (!nextName || nextName === oldName) {
      restore();
      return;
    }
    const err = validateFileName(nextName);
    if (err) {
      showToast(err);
      restore();
      return;
    }
    settled = true;
    try {
      const newPath = await bridge.renameItem(itemPath, nextName);
      if (kind === 'file') {
        for (const tab of tabs) {
          if (isSamePath(tab.path, itemPath)) {
            tab.path = newPath;
            tab.title = basename(newPath);
          }
        }
      } else {
        const nextExpanded = new Set<string>();
        for (const p of expandedDirs) {
          nextExpanded.add(isPathInside(p, itemPath) ? replacePathPrefix(p, itemPath, newPath) : p);
        }
        expandedDirs.clear();
        nextExpanded.forEach((p) => expandedDirs.add(p));
        for (const tab of tabs) {
          if (tab.path && isPathInside(tab.path, itemPath)) {
            tab.path = replacePathPrefix(tab.path, itemPath, newPath);
          }
        }
      }
      dirCache.clear();
      setTreeSelection(newPath, kind);
      renderTabBar();
      await refreshFileTree();
      showToast(`已重命名为 ${basename(newPath)}`);
    } catch (renameErr) {
      input.replaceWith(nameSpan);
      showToast(`重命名失败: ${renameErr}`);
    }
  };

  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      restore();
    }
  });
  input.addEventListener('blur', () => {
    if (!settled) void commit();
  });

  input.focus();
  if (kind === 'file') {
    const dot = oldName.lastIndexOf('.');
    if (dot > 0) input.setSelectionRange(0, dot);
    else input.select();
  } else {
    input.select();
  }
}

async function deleteTreeItem(itemPath: string, kind: 'file' | 'dir'): Promise<void> {
  const itemName = basename(itemPath);
  const choice = await showConfirmDialog({
    title: kind === 'dir' ? '删除文件夹' : '删除文档',
    message:
      kind === 'dir'
        ? `确定永久删除文件夹「${itemName}」及其中的全部内容吗？此操作无法撤销。`
        : `确定永久删除文档「${itemName}」吗？此操作无法撤销。`,
    primaryText: '确认删除',
    cancelText: '取消',
    danger: true,
  });
  if (choice !== 'primary') return;

  try {
    await bridge.deleteItem(itemPath);
    if (kind === 'dir') {
      for (const p of [...expandedDirs]) {
        if (isPathInside(p, itemPath)) expandedDirs.delete(p);
      }
      dirCache.clear();
    } else {
      dirCache.delete(dirname(itemPath));
    }

    const toCloseIds: string[] = [];
    for (const tab of tabs) {
      if (!tab.path) continue;
      const hit = kind === 'dir' ? isPathInside(tab.path, itemPath) : isSamePath(tab.path, itemPath);
      if (!hit) continue;
      if (!tab.dirty) {
        toCloseIds.push(tab.id);
      } else {
        tab.path = null;
      }
    }
    for (const id of toCloseIds) {
      const idx = tabs.findIndex((t) => t.id === id);
      if (idx !== -1) {
        void bridge.draftClear(id);
        tabs.splice(idx, 1);
      }
    }
    if (!tabs.length) {
      createTab({ title: '未命名.md', content: '' });
    } else if (!tabs.some((t) => t.id === activeTabId)) {
      const next = tabs[0];
      activeTabId = '';
      activateTab(next.id);
    } else {
      renderTabBar();
    }

    if (selectedTreePath && isPathInside(selectedTreePath, itemPath)) {
      selectedTreePath = null;
      selectedTreeKind = null;
    }
    await refreshFileTree();
    showToast(`已删除 ${itemName}`);
  } catch (err) {
    showToast(`删除失败: ${err}`);
  }
}

let metaTimer: number | undefined;
function scheduleMetaRefresh(): void {
  window.clearTimeout(metaTimer);
  metaTimer = window.setTimeout(refreshWordsAndOutline, 220);
}

function refreshWordsAndOutline(): void {
  const plain = sourceMode ? $<HTMLTextAreaElement>('source-editor').value : blueEd.editor.getText();
  const { chars, minutes } = countDocumentWords(plain);
  $('stat-words').textContent = `${chars.toLocaleString()} 字`;
  $('stat-read').textContent = `预计阅读 ${minutes} 分钟`;
  if (!$('pane-outline').classList.contains('hidden')) {
    renderOutline();
  }
}

function renderOutline(): void {
  const ul = $('outline-list');
  ul.innerHTML = '';
  const heads = blueEd.getHeadings();
  if (!heads.length) {
    ul.innerHTML = '<li class="empty-tip">当前文档暂无标题</li>';
    return;
  }
  for (const h of heads) {
    const li = document.createElement('li');
    li.className = `lv${Math.min(4, h.level)}`;
    li.textContent = h.text;
    li.title = h.text;
    li.addEventListener('click', () => blueEd.scrollToPos(h.pos));
    ul.appendChild(li);
  }
}

async function runWorkspaceSearch(): Promise<void> {
  const q = $<HTMLInputElement>('ws-search-input').value.trim();
  const list = $('ws-search-results');
  const meta = $('ws-search-meta');
  list.innerHTML = '';
  if (!workspaceDir) {
    meta.textContent = '请先在「文件」页打开一个文件夹';
    return;
  }
  if (!q) {
    meta.textContent = '输入关键词检索整个目录';
    return;
  }
  const t0 = performance.now();
  try {
    const hits = await bridge.searchWorkspace(workspaceDir, q, 150);
    const cost = Math.round((performance.now() - t0) * 10) / 10;
    meta.textContent = `命中 ${hits.length} 处 · ${cost} ms`;
    if (!hits.length) {
      list.innerHTML = '<li class="empty-tip">未找到匹配内容</li>';
      return;
    }
    for (const hit of hits) {
      const li = document.createElement('li');
      li.className = 'search-hit';
      li.innerHTML = `
        <div class="search-hit-file"><span>${hit.relPath}</span><span>:${hit.line}</span></div>
        <div class="search-hit-line"></div>`;
      li.querySelector('.search-hit-line')!.textContent = hit.snippet;
      li.addEventListener('click', async () => {
        await openFileByPath(hit.path);
        // 自动定位到该行关键词
        $<HTMLInputElement>('find-input').value = q;
        rebuildFindHits(q);
        jumpFind(1);
      });
      list.appendChild(li);
    }
  } catch (err) {
    meta.textContent = `搜索出错: ${err}`;
  }
}

// ---------- 页内查找替换 ----------
function openFindBar(): void {
  $('findbar').classList.remove('hidden');
  const inp = $<HTMLInputElement>('find-input');
  inp.focus();
  inp.select();
  if (inp.value) {
    rebuildFindHits(inp.value);
    jumpFind(1);
  }
}

function closeFindBar(): void {
  $('findbar').classList.add('hidden');
  findHits = [];
  findIdx = -1;
  blueEd.showFindMatch(null);
}

function rebuildFindHits(term: string): void {
  findHits = [];
  findIdx = -1;
  const q = term.toLowerCase();
  if (!q) {
    $('find-count').textContent = '0/0';
    blueEd.showFindMatch(null);
    return;
  }
  blueEd.editor.state.doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return true;
    const low = node.text.toLowerCase();
    for (let i = low.indexOf(q); i !== -1; i = low.indexOf(q, i + 1)) {
      findHits.push({ from: pos + i, to: pos + i + q.length });
    }
    return true;
  });
  $('find-count').textContent = findHits.length ? `0/${findHits.length}` : '0/0';
  if (!findHits.length) blueEd.showFindMatch(null);
}

function jumpFind(step: number): void {
  const term = $<HTMLInputElement>('find-input').value;
  if (!term) return;
  if (!findHits.length) rebuildFindHits(term);
  if (!findHits.length) return;
  findIdx = ((findIdx + step) % findHits.length + findHits.length) % findHits.length;
  blueEd.showFindMatch(findHits[findIdx]);
  $('find-count').textContent = `${findIdx + 1}/${findHits.length}`;
}

function replaceCurrentHit(): void {
  if (findIdx < 0 || findIdx >= findHits.length) return;
  const rep = $<HTMLInputElement>('replace-input').value;
  const hit = findHits[findIdx];
  blueEd.editor.chain().focus().insertContentAt(hit, rep).run();
  rebuildFindHits($<HTMLInputElement>('find-input').value);
  jumpFind(1);
}

function replaceAllHits(): void {
  const term = $<HTMLInputElement>('find-input').value;
  const rep = $<HTMLInputElement>('replace-input').value;
  if (!term) return;
  rebuildFindHits(term);
  if (!findHits.length) {
    showToast('未找到匹配项');
    return;
  }
  const { state, view } = blueEd.editor;
  const tr = state.tr;
  for (let i = findHits.length - 1; i >= 0; i--) {
    tr.insertText(rep, findHits[i].from, findHits[i].to);
  }
  view.dispatch(tr);
  showToast(`已替换 ${findHits.length} 处（可按 Ctrl+Z 撤销）`);
  rebuildFindHits(term);
}

// ---------- Ctrl+K 万能命令面板 ----------
interface CmdEntry {
  title: string;
  sub: string;
  kbd?: string;
  swatch?: string;
  preview?: () => void;
  run: () => void;
}

let cmdFiltered: CmdEntry[] = [];
let cmdSel = 0;
let cmdOriginSnap: AppearanceSnapshot | null = null;
let cmdPreviewActive = false;
let cmdExecuted = false;

function syncCmdPreviewAtSelection(): void {
  const entry = cmdFiltered[cmdSel];
  if (entry?.preview) {
    cmdPreviewActive = true;
    entry.preview();
  } else if (cmdPreviewActive && cmdOriginSnap) {
    cmdPreviewActive = false;
    void restoreAppearanceSnapshot(cmdOriginSnap);
  }
}

function updateCmdSelection(nextIdx: number): void {
  if (!cmdFiltered.length) return;
  cmdSel = ((nextIdx % cmdFiltered.length) + cmdFiltered.length) % cmdFiltered.length;
  const items = $('cmd-list').querySelectorAll<HTMLElement>('.cmd-item');
  items.forEach((el, idx) => {
    const active = idx === cmdSel;
    el.classList.toggle('sel', active);
    if (active) el.scrollIntoView({ block: 'nearest' });
  });
  syncCmdPreviewAtSelection();
}

function collectCommands(): CmdEntry[] {
  const base: CmdEntry[] = [
    { title: '一稿多发：公众号 / 知乎 / 掘金', sub: '全内联样式一键复制', kbd: 'Ctrl+Shift+C', run: () => openPublishDialog('wechat') },
    { title: '小红书 / 朋友圈金句卡片', sub: '2x 高清分享图生成器', run: () => openPublishDialog('card') },
    { title: '导出 Word 文档 (.docx)', sub: '内置生成，无需安装 Pandoc', run: () => void handleExportDocx() },
    { title: '导出单文件 HTML', sub: '本地图片内嵌为单文件', run: () => void handleExportHtml() },
    { title: '导出无页眉页脚 PDF (.pdf)', sub: '离屏静默直出，无需 WPS / Word / Pandoc', run: () => void handleExportPdf() },
    { title: '打开设置中心', sub: '皮肤、字号、自定义 CSS 与界面偏好', kbd: 'Ctrl+,', run: () => void openSettingsDialog() },
    {
      title: '隐藏 / 显示顶部「发布 / 导出」按钮',
      sub: '隐藏后仍可用 Ctrl+Shift+C 或本面板打开发布台',
      run: () => {
        const show = settings.showPublishButton === false;
        applyShowPublishButton(show);
        showToast(show ? '已显示顶栏「发布 / 导出」按钮' : '已隐藏顶栏「发布 / 导出」按钮');
      },
    },
    { title: '重置自定义 CSS（恢复默认外观）', sub: '清除外部主题与内联 CSS，防止写坏无法恢复', run: () => resetCustomAppearance() },
    { title: '中文排版一键修正', sub: '自动加空格/全角标点，支持 Ctrl+Z 撤回', kbd: 'Ctrl+Shift+T', run: () => runCnTypography() },
    { title: '全文件夹毫秒搜索', sub: 'Rust 原生全文检索整个目录', kbd: 'Ctrl+Shift+F', run: () => { toggleSidebar(true); switchSidebarPane('search'); } },
    { title: '版本时光机', sub: '查看历史快照与红绿对比', run: () => void openHistoryDialog() },
    // 暂隐藏 AI 写作副驾命令入口，后续优化后再开放
    // { title: 'AI 写作副驾', sub: '润色 / 精简 / 翻译 / 起标题（默认离线）', kbd: 'Alt+A', run: () => openAiDiffDialog() },
    { title: '切换左右分屏对照', sub: '实时 Markdown 源码或阅读预览', kbd: 'Ctrl+\\', run: () => toggleSplitPane() },
    { title: '切换源码视图', sub: '所见即所得 ↔ 纯净源码', kbd: 'Ctrl+/', run: () => toggleSourceMode() },
    { title: '切换专注模式', sub: '高亮当前段落，其余柔化淡出', run: () => setFocusMode(!focusMode) },
    { title: '切换打字机模式', sub: '当前输入行保持屏幕居中', run: () => setTypewriterMode(!typewriterMode) },
    { title: '放大正文字号', sub: '也可按住 Ctrl 向上滚动鼠标滚轮', kbd: 'Ctrl++', run: () => stepEditorFontSize(1) },
    { title: '缩小正文字号', sub: '也可按住 Ctrl 向下滚动鼠标滚轮', kbd: 'Ctrl+-', run: () => stepEditorFontSize(-1) },
    { title: '重置正文字号为默认', sub: '恢复默认 15.5 px 阅读字号', kbd: 'Ctrl+0', run: () => resetEditorFontSize() },
    { title: '切换正文全宽 / 标准版心', sub: '看宽表格或大屏阅读时铺满可用宽度', run: () => toggleEditorFullWidth() },
    { title: '重置侧栏与正文宽度', sub: '侧栏 248 px · 正文 780 px · 退出全宽', run: () => resetSidebarAndEditorWidths() },
    { title: '检查在线更新', sub: '点击底部版本号也可随时检查', run: () => void openUpdateDialog(true) },
    { title: '使用说明与快捷键速查 (F1)', sub: '4 类核心功能大白话说明，关键词秒查', kbd: 'F1', run: () => openHelpDialog() },
    { title: '复制选区为 Markdown', sub: '输出选区的精确 Markdown 源码', kbd: 'Ctrl+Alt+C', run: () => void copySelectionAsMarkdown() },
    {
      title: '一键切换浅色 / 深色',
      sub: `当前偏好：${getSkinMeta(currentLightSkin).name} ↔ ${getSkinMeta(currentDarkSkin).name}`,
      kbd: 'Ctrl+Shift+D',
      run: () => toggleLightDarkSkin(),
    },
    {
      title: '切换跟随系统明暗',
      sub: currentThemeMode === 'system' ? '当前已开启跟随系统，点击切为固定模式' : '开启后随系统深浅外观自动切换皮肤',
      run: () => {
        if (currentThemeMode === 'system') {
          const tone = getSkinMeta(document.documentElement.dataset.skin || settings.skin).tone;
          setThemeMode(tone);
          showToast('已取消跟随系统，保持当前皮肤');
        } else {
          setThemeMode('system');
          showToast('已开启跟随系统深浅色自动切换');
        }
      },
    },
  ];

  // 追加 6 套新版内置皮肤（支持悬停 / 键盘实时预览）
  for (const s of SKINS) {
    base.push({
      title: `皮肤：${s.name}（${s.enName}）`,
      sub: `${s.tone === 'dark' ? '深色' : '浅色'} · ${s.desc}`,
      swatch: `linear-gradient(135deg, ${s.preview.bg} 50%, ${s.preview.accent} 50%)`,
      preview: () => previewBuiltInSkin(s.id),
      run: () => applySkin(s.id),
    });
  }

  // 追加已加载的外部自定义主题
  for (const theme of customThemes) {
    base.push({
      title: `自定义主题：${theme.name}`,
      sub: `外部 CSS 主题 (${theme.id}.css)`,
      swatch: 'var(--ui-accent)',
      preview: () => void previewCustomTheme(theme.id),
      run: () => void activateCustomTheme(theme.id),
    });
  }

  // 追加当前文档标题快速跳转
  for (const h of blueEd.getHeadings()) {
    base.push({
      title: `跳转到：${h.text}`,
      sub: `大纲 H${h.level}`,
      run: () => blueEd.scrollToPos(h.pos),
    });
  }

  // 追加当前工作区文件快速打开
  for (const f of workspaceFilesFlat) {
    base.push({
      title: `打开文件：${f.name}`,
      sub: f.path,
      run: () => void openFileByPath(f.path),
    });
  }

  return base;
}

function openCmdPalette(initialQuery = ''): void {
  closeSkinPopoverFn?.();
  closeTreeContextMenu();
  const dlg = $<HTMLDialogElement>('cmd-dialog');
  const inp = $<HTMLInputElement>('cmd-input');
  cmdOriginSnap = captureAppearanceSnapshot();
  cmdPreviewActive = false;
  cmdExecuted = false;
  inp.value = initialQuery;
  cmdSel = 0;
  renderCmdList(initialQuery);
  dlg.showModal();
  inp.focus();
}

function renderCmdList(query: string): void {
  const all = collectCommands();
  const q = query.trim().toLowerCase();
  cmdFiltered = q
    ? all.filter((c) => c.title.toLowerCase().includes(q) || c.sub.toLowerCase().includes(q))
    : all.slice(0, 32);
  cmdSel = Math.min(cmdSel, Math.max(0, cmdFiltered.length - 1));

  const ul = $('cmd-list');
  ul.innerHTML = '';
  if (!cmdFiltered.length) {
    ul.innerHTML = '<li class="empty-tip">无匹配命令或文件</li>';
    if (cmdPreviewActive && cmdOriginSnap) {
      cmdPreviewActive = false;
      void restoreAppearanceSnapshot(cmdOriginSnap);
    }
    return;
  }
  cmdFiltered.forEach((c, idx) => {
    const li = document.createElement('li');
    li.className = `cmd-item${idx === cmdSel ? ' sel' : ''}`;
    const main = document.createElement('span');
    main.className = 'cmd-item-main';
    main.style.flex = '1';

    const titleRow = document.createElement('span');
    titleRow.className = 'cmd-item-title';
    titleRow.style.display = 'inline-flex';
    titleRow.style.alignItems = 'center';
    titleRow.style.gap = '7px';
    if (c.swatch) {
      const dot = document.createElement('span');
      dot.style.cssText = `display:inline-block;width:11px;height:11px;border-radius:50%;border:1px solid var(--ui-border2);flex-shrink:0;background:${c.swatch}`;
      titleRow.appendChild(dot);
    }
    const titleTxt = document.createElement('span');
    titleTxt.textContent = c.title;
    titleRow.appendChild(titleTxt);

    const sub = document.createElement('span');
    sub.className = 'cmd-item-sub';
    sub.textContent = c.sub;
    main.append(titleRow, sub);
    li.appendChild(main);

    if (c.kbd) {
      const kbd = document.createElement('span');
      kbd.className = 'cmd-item-kbd';
      kbd.textContent = c.kbd;
      li.appendChild(kbd);
    }

    li.addEventListener('mouseenter', () => {
      if (cmdSel !== idx) updateCmdSelection(idx);
    });
    li.addEventListener('click', () => {
      cmdExecuted = true;
      $<HTMLDialogElement>('cmd-dialog').close();
      c.run();
    });
    ul.appendChild(li);
  });

  syncCmdPreviewAtSelection();
}

// ---------- 一稿多发 / 金句卡片 / 免 Pandoc Word 导出 ----------
function renderCardSkinPicker(activeCardSkin: SkinId): void {
  const picker = $('card-skin-picker');
  const hidden = $<HTMLInputElement>('card-skin');
  const safeSkin = migrateSkinId(activeCardSkin);
  hidden.value = safeSkin;
  picker.innerHTML = '';
  for (const s of SKINS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const on = s.id === safeSkin;
    btn.className = `card-skin-opt${on ? ' active' : ''}`;
    btn.dataset.cardSkin = s.id;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(on));
    btn.title = `${s.name} · ${s.desc}`;
    btn.innerHTML = `<span class="card-skin-swatch" style="background:linear-gradient(135deg, ${s.preview.bg} 50%, ${s.preview.accent} 50%)"></span><span>${s.name}</span>`;
    btn.addEventListener('click', () => {
      hidden.value = s.id;
      picker.querySelectorAll<HTMLElement>('.card-skin-opt').forEach((b) => {
        const active = b.dataset.cardSkin === s.id;
        b.classList.toggle('active', active);
        b.setAttribute('aria-checked', String(active));
      });
      refreshCardCanvas();
    });
    picker.appendChild(btn);
  }
}

function openPublishDialog(initialTab: 'wechat' | 'card' | 'export' = 'wechat', seedText?: string): void {
  const dlg = $<HTMLDialogElement>('publish-dialog');
  switchPublishTab(initialTab);
  refreshPublishPreview();

  const cardTextEl = $<HTMLTextAreaElement>('card-text');
  const cardAuthorEl = $<HTMLInputElement>('card-author');
  const { from, to, empty } = blueEd.editor.state.selection;
  const selected = seedText || (!empty ? blueEd.editor.state.doc.textBetween(from, to, '\n') : '');
  const fallback = blueEd.editor.getText().split('\n').find((l) => l.trim().length > 8) || '';
  cardTextEl.value = (selected || fallback).trim().slice(0, 300);
  cardAuthorEl.value = `《${getActiveTab().title.replace(/\.[^.]+$/, '')}》`;
  renderCardSkinPicker(migrateSkinId(document.documentElement.dataset.skin || settings.skin));
  refreshCardCanvas();

  dlg.showModal();
}

function switchPublishTab(name: 'wechat' | 'card' | 'export'): void {
  document.querySelectorAll('.ptab').forEach((btn) => {
    const active = (btn as HTMLElement).dataset.pub === name;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('pub-pane-wechat').classList.toggle('hidden', name !== 'wechat');
  $('pub-pane-card').classList.toggle('hidden', name !== 'card');
  $('pub-pane-export').classList.toggle('hidden', name !== 'export');
}

function refreshPublishPreview(): void {
  const platform = $<HTMLSelectElement>('pub-platform').value as PublishPlatform;
  const themeKey = $<HTMLSelectElement>('pub-theme').value as PublishThemeKey;
  const { html } = buildPlatformHtml(getCurrentMarkdown(), platform, themeKey);
  $('pub-preview').innerHTML = html;
}

function refreshCardCanvas(): void {
  renderQuoteCard(
    $<HTMLCanvasElement>('card-canvas'),
    $<HTMLTextAreaElement>('card-text').value,
    $<HTMLInputElement>('card-author').value,
    $<HTMLInputElement>('card-skin').value
  );
}

async function handleExportDocx(): Promise<void> {
  const tab = getActiveTab();
  const defName = tab.title.replace(/\.[^.]+$/, '') + '.docx';
  const picked = await bridge.pickSaveFile(defName, 'Word 文档', ['docx']);
  if (!picked && '__TAURI_INTERNALS__' in window) return;
  try {
    const bytes = await exportDocxBytes(blueEd.editor.getJSON());
    await bridge.writeBinaryFile(picked || defName, bytes);
    showToast('Word (.docx) 导出完成，无需 Pandoc！');
  } catch (err) {
    showToast(`导出 Word 失败: ${err}`);
  }
}

function showExportProgress(title: string, percent: number, text: string): void {
  const dlg = $<HTMLDialogElement>('progress-dialog');
  $('prog-title').textContent = title;
  $('prog-text').textContent = text;
  const pct = Math.max(0, Math.min(100, Math.round(percent)));
  $('prog-fill').style.width = `${pct}%`;
  $('prog-pct').textContent = `${pct}%`;
  if (!dlg.open) dlg.showModal();
}

function hideExportProgress(): void {
  const dlg = $<HTMLDialogElement>('progress-dialog');
  if (dlg.open) dlg.close();
}

async function handleExportPdf(): Promise<void> {
  const pubDlg = $<HTMLDialogElement>('publish-dialog');
  if (pubDlg.open) pubDlg.close();

  // macOS 无 Windows 专属的离屏 WebView2 打印能力，改走系统打印面板另存 PDF
  if (isMac()) {
    showToast('请在打印窗口左下角选择「PDF → 存储为 PDF」（建议取消页眉页脚）');
    window.setTimeout(() => window.print(), 80);
    return;
  }

  const tab = getActiveTab();
  const defName = tab.title.replace(/\.[^.]+$/, '') + '.pdf';
  // 先选保存路径，再开进度框：取消时不闪进度条，保存框也不遮挡进度框
  const picked = await bridge.pickSaveFile(defName, 'PDF 文档', ['pdf']);
  if (!picked && '__TAURI_INTERNALS__' in window) return;

  showExportProgress('正在导出 PDF', 12, '正在整理正文、代码高亮与公式…');
  const unlisten = await bridge.onExportProgress((p) => {
    showExportProgress('正在导出 PDF', p.percent, p.text);
  });
  try {
    await new Promise((r) => setTimeout(r, 40));
    const editorDom = sourceMode ? null : (blueEd.editor.view.dom as HTMLElement);
    const html = await buildPrintHtml(tab.title, getCurrentMarkdown(), tab.path, editorDom);
    await bridge.exportPdf(html, picked || defName);
    showExportProgress('正在导出 PDF', 100, 'PDF 导出完成');
    await new Promise((r) => setTimeout(r, 260));
    hideExportProgress();
    showToast(`无页眉页脚 PDF 已保存：${basename(picked || defName)}`);
  } catch (err) {
    hideExportProgress();
    showToast(`PDF 导出失败: ${err}`);
  } finally {
    unlisten();
  }
}

async function handleExportHtml(): Promise<void> {
  const tab = getActiveTab();
  const defName = tab.title.replace(/\.[^.]+$/, '') + '.html';
  const picked = await bridge.pickSaveFile(defName, 'HTML 网页', ['html']);
  if (!picked && '__TAURI_INTERNALS__' in window) return;
  try {
    const html = await buildStandaloneHtml(tab.title, getCurrentMarkdown(), tab.path);
    await bridge.writeBinaryFile(picked || defName, new TextEncoder().encode(html));
    showToast('单文件 HTML 导出完成');
  } catch (err) {
    showToast(`导出 HTML 失败: ${err}`);
  }
}

// ---------- 版本时光机 ----------
async function openHistoryDialog(): Promise<void> {
  const tab = getActiveTab();
  if (!tab?.path) {
    showToast('未命名文档暂无版本时光机（保存后自动开始记录）');
    return;
  }
  const dlg = $<HTMLDialogElement>('history-dialog');
  const listEl = $('hist-list');
  const diffEl = $('hist-diff');
  listEl.innerHTML = '';
  diffEl.innerHTML = '';
  histSelectedTs = null;

  const snaps = await bridge.historyList(tab.path);
  if (!snaps.length) {
    diffEl.innerHTML = '<div class="empty-tip">暂无历史快照。每次保存时会自动留档。</div>';
  } else {
    snaps.forEach((s, idx) => {
      const div = document.createElement('div');
      div.className = 'hist-item';
      div.innerHTML = `<div>${new Date(s.ts).toLocaleString()}</div><div class="muted-tip">${(s.size / 1024).toFixed(1)} KB${idx === 0 ? ' · 最新' : ''}</div>`;
      div.addEventListener('click', () => void selectHistorySnap(tab.path!, s.ts, div));
      listEl.appendChild(div);
    });
    const first = listEl.firstElementChild as HTMLElement | null;
    if (first) void selectHistorySnap(tab.path, snaps[0].ts, first);
  }
  dlg.showModal();
}

function renderDiffHtml(container: HTMLElement, oldText: string, newText: string): void {
  const dmp = new DiffMatchPatch();
  const { chars1, chars2, lineArray } = dmp.diff_linesToChars_(oldText, newText);
  const diffs = dmp.diff_main(chars1, chars2, false);
  dmp.diff_charsToLines_(diffs, lineArray);
  container.innerHTML = '';
  let hasRows = false;
  for (const [op, text] of diffs) {
    for (const line of text.split('\n')) {
      if (!line) continue;
      hasRows = true;
      const row = document.createElement('div');
      row.className = `dl ${op === 1 ? 'add' : op === -1 ? 'del' : 'same'}`;
      row.textContent = `${op === 1 ? '+ ' : op === -1 ? '- ' : '  '}${line}`;
      container.appendChild(row);
    }
  }
  if (!hasRows) {
    container.innerHTML = '<div class="empty-tip">与当前文档内容完全一致</div>';
  }
}

async function selectHistorySnap(docPath: string, ts: number, itemEl: HTMLElement): Promise<void> {
  histSelectedTs = ts;
  $('hist-list').querySelectorAll('.hist-item').forEach((el) => el.classList.remove('sel'));
  itemEl.classList.add('sel');
  try {
    const snapText = await bridge.historyRead(docPath, ts);
    renderDiffHtml($('hist-diff'), snapText, getCurrentMarkdown());
  } catch (err) {
    $('hist-diff').innerHTML = `<div class="empty-tip">读取快照失败: ${err}</div>`;
  }
}

// ---------- AI 写作副驾（可选、默认关闭、红绿 Diff 审阅） ----------
const AI_PROMPTS: Record<string, string> = {
  polish: '你是资深中文编辑。请润色以下文字，使其更流畅、精准、有表现力，保留原意和格式，直接输出改写后的文本，不要额外解释。',
  concise: '请精简以下文字，去除冗余与套话，保留核心信息，直接输出精简后的文本。',
  titles: '请根据以下内容构思 5 个有吸引力的中文标题，每行一个，简洁有力。',
  en: 'Translate the following text into natural, idiomatic English. Output only the translation.',
  zh: '请将以下内容翻译为自然流畅的中文，直接输出译文。',
};

function openAiSettingsDialog(): void {
  const dlg = $<HTMLDialogElement>('ai-dialog');
  $('ai-config-view').classList.remove('hidden');
  $('ai-diff-view').classList.add('hidden');
  $<HTMLInputElement>('ai-endpoint').value = settings.ai?.endpoint || 'http://127.0.0.1:11434/v1';
  $<HTMLInputElement>('ai-key').value = settings.ai?.apiKey || '';
  $<HTMLInputElement>('ai-model').value = settings.ai?.model || 'qwen2.5:7b';
  dlg.showModal();
}

function openAiDiffDialog(seedText?: string): void {
  if (!settings.ai?.endpoint || !settings.ai?.model) {
    openAiSettingsDialog();
    showToast('请先配置本地 Ollama 或自有 API 接口');
    return;
  }
  const { from, to, empty } = blueEd.editor.state.selection;
  const text = (seedText ?? (!empty ? blueEd.editor.state.doc.textBetween(from, to, '\n') : '')).trim();
  if (!text) {
    showToast('请先选中需要 AI 辅助处理的段落');
    return;
  }
  aiSelectionRange = { from, to };
  aiOriginalText = text;
  aiResultText = '';

  const dlg = $<HTMLDialogElement>('ai-dialog');
  $('ai-config-view').classList.add('hidden');
  $('ai-diff-view').classList.remove('hidden');
  $('ai-status').textContent = `已选中 ${text.length} 字 · 接口：${settings.ai.model}`;
  $('ai-diff-box').innerHTML = `<div class="dl same">${text.replace(/</g, '&lt;')}</div>`;
  $<HTMLButtonElement>('btn-ai-accept').disabled = true;
  dlg.showModal();
}

async function runAiGenerate(): Promise<void> {
  if (!settings.ai?.endpoint || !settings.ai?.model) return;
  const task = $<HTMLSelectElement>('ai-task').value;
  const status = $('ai-status');
  const acceptBtn = $<HTMLButtonElement>('btn-ai-accept');
  status.textContent = '正在请求你配置的模型生成建议…';
  acceptBtn.disabled = true;
  try {
    const out = await bridge.aiComplete(
      settings.ai.endpoint,
      settings.ai.apiKey || '',
      settings.ai.model,
      AI_PROMPTS[task] || AI_PROMPTS.polish,
      aiOriginalText
    );
    aiResultText = out;
    renderDiffHtml($('ai-diff-box'), aiOriginalText, aiResultText);
    status.textContent = '生成完成，审阅红绿对比后可一键接受（接受后支持 Ctrl+Z 撤回）';
    acceptBtn.disabled = false;
  } catch (err) {
    status.textContent = `生成失败：${err}`;
  }
}

// ---------- 在线更新：双保险通道弹窗 ----------
/** 去掉可能重复的前导 v/V，统一用于比较与持久化 */
function normalizeVer(v?: string | null): string {
  return (v || '').trim().replace(/^[vV]+/, '');
}

/** 统一展示为单个前导 v 的版本号，避免出现 vv0.5.6 */
function fmtVer(v?: string | null): string {
  const clean = normalizeVer(v);
  return clean ? `v${clean}` : '—';
}

/** 下载或安装进行中锁定弹窗防误关闭 */
function setUpdateDialogLocked(locked: boolean): void {
  const dlg = $<HTMLDialogElement>('update-dialog');
  dlg.setAttribute('closedby', locked ? 'none' : 'any');
  ['upd-primary', 'upd-manual', 'upd-recheck', 'upd-skip', 'upd-later'].forEach((id) => {
    $<HTMLButtonElement>(id).disabled = locked;
  });
  const closeBtn = dlg.querySelector<HTMLButtonElement>('[data-close-dialog="update-dialog"]');
  if (closeBtn) closeBtn.disabled = locked;
}

function setUpdateProgress(p: UpdateProgress): void {
  $('upd-progress').classList.remove('hidden');
  const pct = Math.max(0, Math.min(100, Math.round(p.percent)));
  $<HTMLElement>('upd-prog-fill').style.width = `${pct}%`;
  $('upd-prog-text').textContent = p.text || '正在处理…';
  $('upd-prog-pct').textContent = `${pct}%`;
}

function hideUpdateProgress(): void {
  $('upd-progress').classList.add('hidden');
  $<HTMLElement>('upd-prog-fill').style.width = '0%';
}

/** 渲染更新弹窗内容（两种通道共用） */
function renderUpdateDialog(info: UpdateInfo, checking = false): void {
  pendingUpdate = info;
  const curText = fmtVer(info.currentVersion);
  const latestText = fmtVer(info.latestVersion);
  $('upd-current').textContent = curText;
  $('upd-latest').textContent = latestText;

  const isUpToDate = !checking && !info.hasUpdate && Boolean(normalizeVer(info.latestVersion));
  $('upd-title').textContent = checking
    ? '正在检查在线更新'
    : info.hasUpdate
      ? '发现新版本'
      : isUpToDate
        ? '当前已是最新版本'
        : '更新检查';

  // 已是最新版本时不展示更旧版本的发布日志，避免误导
  const notesHtml = checking
    ? '<p>正在检查自动更新与 GitHub Releases…</p>'
    : info.hasUpdate || !isUpToDate
      ? markdownToCleanHtml(info.releaseNotes || '')
      : '';
  $('upd-notes').innerHTML = notesHtml;

  const channel = $('upd-channel');
  channel.classList.toggle('hidden', !info.hasUpdate);
  channel.textContent = info.mode === 'auto' ? '自动更新' : '手动更新兜底';

  const reason = $('upd-reason');
  const reasonText = info.hasUpdate
    ? info.downgradeReason || ''
    : isUpToDate
      ? `当前版本 ${curText} 已是最新（远端最新正式版 ${latestText}），无需更新。`
      : '';
  reason.classList.toggle('hidden', !reasonText);
  reason.textContent = reasonText;

  $<HTMLInputElement>('upd-auto-check').checked = settings.autoCheckUpdate !== false;

  const show = (id: string, on: boolean) => $(id).classList.toggle('hidden', !on);
  const skip = $('upd-skip');
  const site = $('upd-site');
  const manual = $('upd-manual');
  const recheck = $('upd-recheck');
  const primary = $<HTMLButtonElement>('upd-primary');
  const later = $('upd-later');

  if (checking) {
    show('upd-primary', false);
    show('upd-skip', false);
    show('upd-manual', false);
    show('upd-recheck', false);
    show('upd-site', false);
    show('upd-later', true);
  } else if (info.hasUpdate) {
    show('upd-later', true);
    show('upd-site', true);
    show('upd-recheck', false);
    show('upd-skip', true);
    skip.textContent = `跳过 ${latestText}`;
    if (info.mode === 'auto') {
      primary.textContent = '立即自动更新';
      primary.onclick = () => void runAutoUpdate();
      show('upd-primary', true);
      show('upd-manual', true);
      manual.textContent = '改用手动下载更新';
      manual.onclick = () => {
        if (updBusy) return;
        // 强制只走方案 2，避免再次回到自动通道；自动安装失败时也能一键切到这里
        void checkGithubOnly('已按你的选择切换至手动更新通道').then((res) => renderUpdateDialog(res));
      };
    } else {
      show('upd-primary', Boolean(info.downloadUrl));
      if (info.downloadUrl) {
        primary.textContent = `应用内下载并运行安装包${info.assetSize ? ` (${formatAssetSize(info.assetSize)})` : ''}`;
        primary.onclick = () => void runManualDownload(info);
      }
      show('upd-manual', false);
    }
    site.onclick = () => void bridge.openExternal(info.htmlUrl);
    skip.onclick = () => {
      const normLatest = normalizeVer(info.latestVersion);
      settings.skipUpdateVersion = normLatest;
      void bridge.settingsSet({ skipUpdateVersion: normLatest });
      $('btn-version').classList.remove('has-update');
      $<HTMLDialogElement>('update-dialog').close();
      showToast(`已跳过 ${latestText}，下次不再提醒`);
    };
  } else {
    // 已是最新 / 离线：清爽状态，仍提供发布页与重新检查
    show('upd-primary', false);
    show('upd-skip', false);
    show('upd-manual', false);
    show('upd-recheck', true);
    show('upd-site', true);
    show('upd-later', true);
    site.onclick = () => void bridge.openExternal(info.htmlUrl);
    recheck.onclick = () => void openUpdateDialog(true);
  }
  later.onclick = () => {
    if (!updBusy) $<HTMLDialogElement>('update-dialog').close();
  };
  hideUpdateProgress();
}

/** 启动后纯后台静默检查更新：绝不自动弹出模态框打断写作 */
async function checkUpdatesSilently(): Promise<void> {
  if (updBusy) return;
  try {
    const info = await checkForUpdates();
    const normLatest = normalizeVer(info.latestVersion);
    const normSkip = normalizeVer(settings.skipUpdateVersion);
    const shouldNotify = info.hasUpdate && (!normSkip || normLatest !== normSkip);
    $('btn-version').classList.toggle('has-update', shouldNotify);
    if (shouldNotify) {
      pendingUpdate = info;
      showToast(`发现新版本 ${fmtVer(info.latestVersion)}，点击底部版本号查看`);
    }
  } catch {
    // 后台静默检查失败时不打扰用户
  }
}

/** 手动打开更新弹窗检查（无视跳过版本） */
async function openUpdateDialog(force = true): Promise<void> {
  const dlg = $<HTMLDialogElement>('update-dialog');
  if (updBusy) return;
  updBusy = true;
  const curVer = await bridge.getAppVersion().catch(() => '1.0.1');
  renderUpdateDialog(
    {
      mode: 'manual',
      currentVersion: curVer,
      latestVersion: '',
      hasUpdate: false,
      releaseName: '',
      releaseNotes: '',
      publishedAt: '',
      htmlUrl: 'https://github.com/betterblueblue/blue-editor/releases',
    },
    true
  );
  if (!dlg.open) dlg.showModal();
  try {
    let info = await checkForUpdates();
    const normLatest = normalizeVer(info.latestVersion);
    const normSkip = normalizeVer(settings.skipUpdateVersion);
    if (!force && info.hasUpdate && normSkip && normLatest === normSkip) {
      info = { ...info, hasUpdate: false, releaseNotes: `已跳过 ${fmtVer(info.latestVersion)}，你可随时点击版本号重新检查。` };
    }
    renderUpdateDialog(info);
    $('btn-version').classList.toggle('has-update', info.hasUpdate && (!normSkip || normLatest !== normSkip));
  } catch {
    // checkForUpdates 内部已做友好降级，这里只兜底
    renderUpdateDialog({
      mode: 'manual',
      currentVersion: curVer,
      latestVersion: '',
      hasUpdate: false,
      releaseName: '',
      releaseNotes: '检查更新时出现问题，请稍后重试。',
      publishedAt: '',
      htmlUrl: 'https://github.com/betterblueblue/blue-editor/releases',
    });
  } finally {
    updBusy = false;
  }
}

/** 自动更新通道：下载安装 + 重启 */
async function runAutoUpdate(): Promise<void> {
  if (!pendingUpdate?.autoUpdate || updBusy) return;
  updBusy = true;
  setUpdateDialogLocked(true);
  try {
    await installAutoUpdate(pendingUpdate.autoUpdate, setUpdateProgress);
    setUpdateProgress({ percent: 100, text: '安装完成，正在重启应用…' });
    await new Promise((r) => setTimeout(r, 500));
    await relaunchApp();
  } catch (err) {
    // 安装失败：保留弹窗并自动切到方案 2 手动兜底
    setUpdateProgress({ percent: 0, text: '自动更新安装失败' });
    showToast(`自动更新失败：${err}`);
    const fallback = await checkGithubOnly('自动更新安装失败，已为你切换至手动更新通道');
    renderUpdateDialog(fallback);
  } finally {
    updBusy = false;
    setUpdateDialogLocked(false);
  }
}

/** 手动更新通道：应用内下载并拉起安装包 */
async function runManualDownload(info: UpdateInfo): Promise<void> {
  if (!info.downloadUrl || !info.assetName || updBusy) return;
  updBusy = true;
  setUpdateDialogLocked(true);
  setUpdateProgress({ percent: 0, text: '正在准备下载…' });
  const unlisten = await onManualDownloadProgress(setUpdateProgress);
  try {
    const result = await bridge.downloadAndLaunchInstaller(info.downloadUrl, info.assetName);
    setUpdateProgress({ percent: 100, text: '安装包已就绪，请按提示完成安装' });
    showToast(`安装包已保存：${result.split('\n')[0].split(/[\\/]/).pop()}`);
  } catch (err) {
    setUpdateProgress({ percent: 0, text: '下载失败' });
    showToast(`下载失败：${err}`);
  } finally {
    unlisten();
    updBusy = false;
    setUpdateDialogLocked(false);
  }
}

// ---------- 设置中心 ----------
type SettingsTab = 'appearance' | 'writing' | 'about';

function switchSettingsTab(name: SettingsTab): void {
  document.querySelectorAll<HTMLElement>('.settab').forEach((btn) => {
    const active = btn.dataset.set === name;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('set-pane-appearance').classList.toggle('hidden', name !== 'appearance');
  $('set-pane-writing').classList.toggle('hidden', name !== 'writing');
  $('set-pane-about').classList.toggle('hidden', name !== 'about');
}

function syncSettingsDialog(): void {
  syncSkinUi();
  $<HTMLInputElement>('set-font-size').value = String(editorFontSize);
  $('set-font-size-val').textContent = `${formatFontSizeLabel(editorFontSize)} px`;
  document.querySelectorAll<HTMLElement>('[data-set-lh]').forEach((btn) => {
    btn.classList.toggle('active', Math.abs(Number(btn.dataset.setLh) - editorLineHeight) < 0.005);
  });
  const fullWidth = document.body.classList.contains('editor-full-width');
  $<HTMLInputElement>('set-editor-width').value = String(editorWidth);
  $<HTMLInputElement>('set-editor-width').disabled = fullWidth;
  $('set-editor-width-val').textContent = fullWidth ? '全宽' : `${editorWidth} px`;
  $<HTMLInputElement>('set-editor-full-width').checked = fullWidth;
  renderSettingsThemeOptions();
  $<HTMLTextAreaElement>('set-custom-css').value = settings.customCss || '';
  setCssStatus(evaluateCustomCssStatus(settings.customCss || ''));
  $<HTMLInputElement>('set-show-publish').checked = settings.showPublishButton !== false;
  $<HTMLInputElement>('set-focus-mode').checked = focusMode;
  $<HTMLInputElement>('set-typewriter-mode').checked = typewriterMode;
  $<HTMLInputElement>('set-sidebar').checked = !$('sidebar').classList.contains('hidden');
  $<HTMLInputElement>('set-auto-update').checked = settings.autoCheckUpdate !== false;
  $('set-version').textContent = currentAppVersion ? fmtVer(currentAppVersion) : '—';
}

async function openSettingsDialog(tab: SettingsTab = 'appearance'): Promise<void> {
  switchSettingsTab(tab);
  syncSettingsDialog();
  const dlg = $<HTMLDialogElement>('settings-dialog');
  if (!dlg.open) dlg.showModal();
  if (!currentAppVersion) {
    currentAppVersion = await bridge.getAppVersion();
    $('set-version').textContent = fmtVer(currentAppVersion);
  }
}

async function refreshThemesAndToast(): Promise<void> {
  await refreshCustomThemes();
  showToast(customThemes.length ? `已加载 ${customThemes.length} 个自定义主题` : '暂无自定义主题');
}

// ---------- 使用说明 / 快捷键速查弹窗 ----------
interface HelpCard {
  icon: IconName;
  name: string;
  desc: string;
  kbd?: string;
  /** 一键直达动作 */
  try?: () => void;
  tryLabel?: string;
}

const HELP_GROUPS: Record<'write' | 'focus' | 'publish' | 'efficiency', HelpCard[]> = {
  write: [
    { icon: 'edit', name: '真·所见即所得', desc: '直接在页面上打字就是最终排版效果，大文档秒开、输入零卡顿，不用切来切去预览。' },
    { icon: 'plus', name: '斜杠插入块', desc: '在任意空行敲 / 弹出菜单，可插入标题、表格、代码块、公式、提示框等丰富内容。', kbd: '/' },
    { icon: 'bold', name: '选中文字快捷浮条', desc: '选中一段文字会浮出小工具条，一键加粗、斜体、删除线、行内代码、插链接或生成金句卡片。' },
    { icon: 'table', name: '表格悬浮操作条', desc: '鼠标点进表格任意单元格，上方浮现操作条，可增删行列、删表格，编辑就像表格软件一样顺手。' },
    { icon: 'image', name: '图片粘贴与缩放', desc: '直接 Ctrl+V 粘贴截图会自动压缩存本地；点中图片拖动右下角手柄即可缩放宽度。' },
    { icon: 'code', name: '源码视图', desc: '在所见即所得和纯 Markdown 源码之间切换，改完切回来立刻渲染。', kbd: 'Ctrl+/', try: () => { $<HTMLDialogElement>('help-dialog').close(); toggleSourceMode(); }, tryLabel: '试一下' },
    { icon: 'split', name: '左右分屏对照', desc: '一边写正文一边对照实时源码或纯净阅读视图，长文校对很顺手。', kbd: 'Ctrl+\\', try: () => { $<HTMLDialogElement>('help-dialog').close(); toggleSplitPane(true); }, tryLabel: '试一下' },
    { icon: 'search', name: '页内查找替换', desc: '在当前文档里查找关键词，逐个或全部替换为新词。', kbd: 'Ctrl+F', try: () => { $<HTMLDialogElement>('help-dialog').close(); openFindBar(); }, tryLabel: '试一下' },
  ],
  focus: [
    { icon: 'focus', name: '专注模式', desc: '只高亮你正在写的那一段，其余内容柔化淡出，连续打字时顶底栏自动调暗，减少干扰。', try: () => { $<HTMLDialogElement>('help-dialog').close(); setFocusMode(!focusMode); }, tryLabel: '试一下' },
    { icon: 'typewriter', name: '打字机模式', desc: '打字时光标所在行始终保持在屏幕中央并轻度高亮，写长文不用低头盯着屏幕最底边。', try: () => { $<HTMLDialogElement>('help-dialog').close(); setTypewriterMode(!typewriterMode); }, tryLabel: '试一下' },
    { icon: 'typography', name: '自由缩放字号', desc: '按住 Ctrl 滚动鼠标滚轮，或按 Ctrl++ / Ctrl+- 实时调节阅读字号，Ctrl+0 一键恢复默认。', kbd: 'Ctrl+滚轮', try: () => { $<HTMLDialogElement>('help-dialog').close(); stepEditorFontSize(1); }, tryLabel: '放大试试' },
    { icon: 'check', name: '中文排版管家', desc: '一键自动修正中英文空格与标点（如「中文English」→「中文 English」），支持 Ctrl+Z 整批撤回。', kbd: 'Ctrl+Shift+T', try: () => { $<HTMLDialogElement>('help-dialog').close(); runCnTypography(); }, tryLabel: '试一下' },
    { icon: 'sidebar', name: '侧栏 / 大纲', desc: '左侧文件树浏览与管理本地笔记，大纲页按标题快速跳转到文档任意位置。', kbd: 'Ctrl+B', try: () => { $<HTMLDialogElement>('help-dialog').close(); toggleSidebar(); }, tryLabel: '打开' },
    { icon: 'layout', name: '侧栏拖拽与版面排版', desc: '拖动侧栏右缘调宽，双击手柄复位；底部状态栏「版面排版」浮层可随时调节版心宽度、字号与三档行距。', try: () => { $<HTMLDialogElement>('help-dialog').close(); toggleEditorFullWidth(); }, tryLabel: '试全宽' },
  ],
  publish: [
    { icon: 'publish', name: '一稿多发', desc: '同一篇文章一键复制成公众号（内联样式+外链脚注）、知乎、掘金的格式，到目标平台直接粘贴。', kbd: 'Ctrl+Shift+C', try: () => { $<HTMLDialogElement>('help-dialog').close(); openPublishDialog('wechat'); }, tryLabel: '打开' },
    { icon: 'card', name: '金句分享卡片', desc: '选中一段金句一键生成 2× 高清分享图，6 套精品皮肤风格适配小红书 / 朋友圈。', try: () => { $<HTMLDialogElement>('help-dialog').close(); openPublishDialog('card'); }, tryLabel: '打开' },
    { icon: 'file', name: '免依赖导出', desc: '不用装 Pandoc / WPS / Word，直接导出 Word (.docx)、无页眉页脚 A4 PDF (.pdf)、单文件 HTML。', try: () => { $<HTMLDialogElement>('help-dialog').close(); openPublishDialog('export'); }, tryLabel: '打开' },
    { icon: 'copy', name: '专业复制', desc: '代码块右上角一键复制纯代码；选中任意文字按 Ctrl+Alt+C 复制为精确 Markdown。', kbd: 'Ctrl+Alt+C' },
  ],
  efficiency: [
    { icon: 'settings', name: '设置中心', desc: '一个地方管理皮肤、跟随系统深浅色、字号行距、自定义 CSS 主题与更新偏好，随时按 Ctrl+, 打开。', kbd: 'Ctrl+,', try: () => { $<HTMLDialogElement>('help-dialog').close(); void openSettingsDialog(); }, tryLabel: '打开' },
    { icon: 'code', name: '自定义 CSS 主题', desc: '把 .css 放进本机 themes 目录，或直接在设置中心插入代码片段微调外观；写坏了可用命令面板一键重置。', try: () => { $<HTMLDialogElement>('help-dialog').close(); void openSettingsDialog('appearance'); }, tryLabel: '去设置' },
    { icon: 'refresh', name: 'CSS 急救重置', desc: '自定义 CSS 写坏导致界面不可用时，按 Windows Ctrl+Alt+Shift+0 或 macOS ⌘⌥⇧0，无需进设置即可清空外部主题与内联 CSS。', kbd: 'Ctrl+Alt+Shift+0' },
    { icon: 'filePlus', name: '多标签页', desc: '顶部可以同时打开多篇文档，点标签切换，标签上的小圆点表示有未保存修改。', kbd: 'Ctrl+N', try: () => { $<HTMLDialogElement>('help-dialog').close(); createTab({ title: '未命名.md', content: '' }); }, tryLabel: '新建' },
    { icon: 'search', name: '全文件夹毫秒搜索', desc: 'Rust 原生遍历整个笔记目录，输入关键词秒出命中位置，点结果直接跳转。', kbd: 'Ctrl+Shift+F', try: () => { $<HTMLDialogElement>('help-dialog').close(); toggleSidebar(true); switchSidebarPane('search'); }, tryLabel: '试一下' },
    { icon: 'command', name: '万能命令面板', desc: '所有功能都在这一个框里：输入命令名、文件名或皮肤名（支持实时预览），回车即可执行。', kbd: 'Ctrl+K', try: () => { $<HTMLDialogElement>('help-dialog').close(); openCmdPalette(); }, tryLabel: '打开' },
    { icon: 'history', name: '版本时光机', desc: '每次保存自动留档，随时红绿 Diff 对比并一键恢复，恢复后还能 Ctrl+Z 撤回。', try: () => { $<HTMLDialogElement>('help-dialog').close(); void openHistoryDialog(); }, tryLabel: '打开' },
    { icon: 'palette', name: '6 套精品皮肤切换', desc: '青瓷 / 笺纸 / 刊物 / 深靛 / 玄石 / 松烟，支持右下角调色盘悬停预览、一键明暗切换与跟随系统深浅色。', kbd: 'Ctrl+Shift+D', try: () => { $<HTMLDialogElement>('help-dialog').close(); openCmdPalette('皮肤'); }, tryLabel: '切皮肤' },
    { icon: 'external', name: '在线更新 + 手动兜底', desc: '点击底部版本号或按 Ctrl+K 搜「检查更新」随时核验；自动更新失效时无缝切换至手动下载安装。', try: () => { $<HTMLDialogElement>('help-dialog').close(); void openUpdateDialog(true); }, tryLabel: '检查更新' },
  ],
};

let helpActiveGroup: 'write' | 'focus' | 'publish' | 'efficiency' = 'write';

function renderHelpCards(): void {
  const filter = $<HTMLInputElement>('help-filter').value.trim().toLowerCase();
  let total = 0;
  (Object.keys(HELP_GROUPS) as Array<keyof typeof HELP_GROUPS>).forEach((key) => {
    const pane = $(`help-pane-${key}`);
    pane.innerHTML = '';
    const grid = document.createElement('div');
    grid.className = 'help-grid';
    const cards = HELP_GROUPS[key].filter((c) =>
      !filter || `${c.name} ${c.desc} ${c.kbd || ''}`.toLowerCase().includes(filter)
    );
    for (const card of cards) {
      total += 1;
      const el = document.createElement('div');
      el.className = 'help-card';
      const top = document.createElement('div');
      top.className = 'help-card-top';
      const iconEl = document.createElement('span');
      iconEl.className = 'help-card-icon';
      iconEl.innerHTML = iconSvg(card.icon, 15);
      const nameEl = document.createElement('span');
      nameEl.className = 'help-card-name';
      nameEl.textContent = card.name;
      top.append(iconEl, nameEl);
      const desc = document.createElement('p');
      desc.className = 'help-card-desc';
      desc.textContent = card.desc;
      const bottom = document.createElement('div');
      bottom.className = 'help-card-bottom';
      if (card.kbd) {
        const kbd = document.createElement('kbd');
        kbd.textContent = card.kbd;
        bottom.appendChild(kbd);
      }
      if (card.try) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'help-try';
        btn.textContent = card.tryLabel || '试一下';
        btn.addEventListener('click', card.try!);
        bottom.appendChild(btn);
      }
      el.append(top, desc, bottom);
      grid.appendChild(el);
    }
    pane.appendChild(grid);
    pane.classList.toggle('hidden', filter ? cards.length === 0 : key !== helpActiveGroup);
  });
  $('help-empty').classList.toggle('hidden', total > 0);
}

function openHelpDialog(): void {
  const dlg = $<HTMLDialogElement>('help-dialog');
  $<HTMLInputElement>('help-filter').value = '';
  helpActiveGroup = 'write';
  switchHelpTab('write');
  renderHelpCards();
  dlg.showModal();
  $<HTMLInputElement>('help-filter').focus();
}

function switchHelpTab(name: 'write' | 'focus' | 'publish' | 'efficiency'): void {
  helpActiveGroup = name;
  document.querySelectorAll('.htab').forEach((btn) => {
    const active = (btn as HTMLElement).dataset.help === name;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  renderHelpCards();
}

// ---------- 其他高频动作 ----------
function runCnTypography(): void {
  if (sourceMode) {
    showToast('请切回所见即所得模式执行可撤销排版修正');
    return;
  }
  const count = applyCnTypographyToEditor(blueEd.editor);
  showToast(count ? `中文排版修正完成：${count} 处（可按 Ctrl+Z 撤销）` : '当前排版已很规范，无需修正');
}

async function copySelectionAsMarkdown(): Promise<void> {
  const { from, to, empty } = blueEd.editor.state.selection;
  if (empty) return;
  const slice = blueEd.editor.state.doc.slice(from, to);
  const md = editorJsonToMarkdown({ type: 'doc', content: slice.content.toJSON() as never });
  if (md.trim()) {
    await navigator.clipboard.writeText(md.trimEnd());
    showToast('已复制选区为 Markdown 源码');
  }
}

async function pickAndOpenFile(): Promise<void> {
  const p = await bridge.pickOpenFile();
  if (p) await openFileByPath(p);
}

async function pickAndOpenFolder(): Promise<void> {
  const dir = await bridge.pickFolder();
  if (dir) {
    await setWorkspaceDir(dir);
    toggleSidebar(true);
    switchSidebarPane('files');
  }
}

// ---------- 绑定全部 UI 事件与快捷键 ----------
function bindEvents(): void {
  bindWindowControls();
  bindWidthResizers();
  bindWidthPopover();
  bindSkinControls();

  // 对话框关闭按钮与 closedby 低版本兼容兜底
  document.querySelectorAll<HTMLElement>('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.closeDialog!;
      $<HTMLDialogElement>(id).close();
    });
  });

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    document.querySelectorAll<HTMLDialogElement>('dialog[closedby="any"]').forEach((dialog) => {
      let pressedOutside = false;
      const isOut = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOut(e);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOut(e)) dialog.close();
      });
    });
  }

  $('btn-sidebar').addEventListener('click', () => toggleSidebar());
  $('btn-new-tab').addEventListener('click', () => createTab({ title: '未命名.md', content: '' }));
  $('btn-cmd').addEventListener('click', () => openCmdPalette());
  $('btn-split').addEventListener('click', () => toggleSplitPane());
  $('btn-close-split').addEventListener('click', () => toggleSplitPane(false));
  $('btn-source').addEventListener('click', toggleSourceMode);
  $('btn-publish').addEventListener('click', () => openPublishDialog('wechat'));
  $('btn-settings').addEventListener('click', () => void openSettingsDialog());
  $('btn-help').addEventListener('click', openHelpDialog);
  $('btn-version').addEventListener('click', () => void openUpdateDialog(true));

  // 设置中心：3 个 Tab 与全部控件
  document.querySelectorAll<HTMLElement>('.settab').forEach((btn) => {
    btn.addEventListener('click', () => switchSettingsTab(btn.dataset.set as SettingsTab));
  });
  document.querySelectorAll<HTMLElement>('.skin-card').forEach((btn) => {
    btn.addEventListener('click', () => applySkin(btn.dataset.skinCard as SkinId));
  });
  $<HTMLInputElement>('set-theme-follow-system').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    if (on) {
      setThemeMode('system');
    } else {
      const tone = getSkinMeta(document.documentElement.dataset.skin || settings.skin).tone;
      setThemeMode(tone);
    }
  });
  $<HTMLSelectElement>('set-light-skin').addEventListener('change', (e) => {
    const next = normalizeLightSkin((e.target as HTMLSelectElement).value);
    currentLightSkin = next;
    settings.lightSkin = next;
    void bridge.settingsSet({ lightSkin: next });
    if (currentThemeMode === 'light' || (currentThemeMode === 'system' && getSystemTone() === 'light')) {
      applySkin(next, { persist: true, clearCustom: true, preserveMode: true });
    }
  });
  $<HTMLSelectElement>('set-dark-skin').addEventListener('change', (e) => {
    const next = normalizeDarkSkin((e.target as HTMLSelectElement).value);
    currentDarkSkin = next;
    settings.darkSkin = next;
    void bridge.settingsSet({ darkSkin: next });
    if (currentThemeMode === 'dark' || (currentThemeMode === 'system' && getSystemTone() === 'dark')) {
      applySkin(next, { persist: true, clearCustom: true, preserveMode: true });
    }
  });
  $<HTMLInputElement>('set-font-size').addEventListener('input', (e) => {
    applyEditorFontSize(Number((e.target as HTMLInputElement).value), { toast: false });
  });
  $('btn-font-size-reset').addEventListener('click', resetEditorFontSize);
  document.querySelectorAll<HTMLElement>('[data-set-lh]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyEditorLineHeight(Number(btn.dataset.setLh), { persist: true, toast: false });
    });
  });
  $<HTMLInputElement>('set-editor-width').addEventListener('input', (e) => {
    applyEditorWidth(Number((e.target as HTMLInputElement).value), { persist: false });
  });
  $<HTMLInputElement>('set-editor-width').addEventListener('change', (e) => {
    applyEditorWidth(Number((e.target as HTMLInputElement).value));
  });
  $('btn-editor-width-reset').addEventListener('click', () => {
    applyEditorWidth(DEFAULT_EDITOR_WIDTH, { fullWidth: false });
    showToast(`正文版心已重置为 ${DEFAULT_EDITOR_WIDTH} px`);
  });
  $<HTMLInputElement>('set-editor-full-width').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    applyEditorWidth(editorWidth, { fullWidth: on });
    showToast(on ? '正文已铺满全宽' : `已恢复自定义版心（${editorWidth} px）`);
  });
  $<HTMLSelectElement>('set-theme-select').addEventListener('change', (e) => {
    const id = (e.target as HTMLSelectElement).value;
    if (id) void activateCustomTheme(id);
    else clearCustomTheme();
  });
  $('btn-theme-import').addEventListener('click', async () => {
    try {
      const meta = await bridge.themesImport();
      if (!meta) return;
      await refreshCustomThemes();
      await activateCustomTheme(meta.id);
      showToast(`已导入主题：${meta.name}`);
    } catch (err) {
      showToast(`导入主题失败：${err}`);
    }
  });
  $('btn-theme-template').addEventListener('click', async () => {
    try {
      const meta = await bridge.themesCreateTemplate();
      await refreshCustomThemes();
      await activateCustomTheme(meta.id);
      showToast(`示例主题已就绪：${meta.name}`);
    } catch (err) {
      showToast(`创建示例主题失败：${err}`);
    }
  });
  $('btn-theme-open').addEventListener('click', async () => {
    const dir = await bridge.themesOpenDir();
    showToast(dir);
  });
  $('btn-theme-refresh').addEventListener('click', () => void refreshThemesAndToast());
  document.querySelectorAll<HTMLElement>('.css-snippets [data-css-snippet]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.cssSnippet || '';
      const snippet = CSS_SNIPPETS[key];
      if (!snippet) return;
      const ta = $<HTMLTextAreaElement>('set-custom-css');
      const prev = ta.value.trimEnd();
      ta.value = prev ? `${prev}\n\n${snippet}\n` : `${snippet}\n`;
      if (customCssTimer !== null) {
        window.clearTimeout(customCssTimer);
        customCssTimer = null;
      }
      applyCustomCss(ta.value);
      ta.focus();
      ta.scrollTop = ta.scrollHeight;
      showToast('已追加 CSS 片段并生效');
    });
  });
  $<HTMLTextAreaElement>('set-custom-css').addEventListener('input', (e) => {
    const css = (e.target as HTMLTextAreaElement).value;
    if (customCssTimer !== null) window.clearTimeout(customCssTimer);
    customCssTimer = window.setTimeout(() => {
      customCssTimer = null;
      applyCustomCss(css);
    }, 220);
  });
  $('btn-custom-css-sample').addEventListener('click', () => {
    const ta = $<HTMLTextAreaElement>('set-custom-css');
    if (ta.value.trim()) {
      showToast('当前已有自定义 CSS，请先清空后再填入示例');
      return;
    }
    if (customCssTimer !== null) window.clearTimeout(customCssTimer);
    customCssTimer = null;
    ta.value = SAMPLE_CUSTOM_CSS;
    applyCustomCss(SAMPLE_CUSTOM_CSS);
  });
  $('btn-custom-css-clear').addEventListener('click', () => {
    if (customCssTimer !== null) window.clearTimeout(customCssTimer);
    customCssTimer = null;
    $<HTMLTextAreaElement>('set-custom-css').value = '';
    applyCustomCss('');
    setCssStatus({ level: 'ok', message: '' });
    showToast('已清空附加自定义 CSS');
  });
  $<HTMLInputElement>('set-show-publish').addEventListener('change', (e) => {
    const show = (e.target as HTMLInputElement).checked;
    applyShowPublishButton(show);
    showToast(show ? '已显示顶栏「发布 / 导出」按钮' : '已隐藏顶栏「发布 / 导出」按钮');
  });
  $<HTMLInputElement>('set-focus-mode').addEventListener('change', (e) =>
    setFocusMode((e.target as HTMLInputElement).checked)
  );
  $<HTMLInputElement>('set-typewriter-mode').addEventListener('change', (e) =>
    setTypewriterMode((e.target as HTMLInputElement).checked)
  );
  $<HTMLInputElement>('set-sidebar').addEventListener('change', (e) =>
    toggleSidebar((e.target as HTMLInputElement).checked)
  );
  $<HTMLInputElement>('set-auto-update').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    settings.autoCheckUpdate = on;
    $<HTMLInputElement>('upd-auto-check').checked = on;
    void bridge.settingsSet({ autoCheckUpdate: on });
  });
  $('btn-check-update').addEventListener('click', () => {
    $<HTMLDialogElement>('settings-dialog').close();
    void openUpdateDialog(true);
  });
  $('btn-about-open-themes').addEventListener('click', async () => {
    const dir = await bridge.themesOpenDir();
    showToast(dir);
  });
  $('btn-about-github-star').addEventListener('click', () => {
    void bridge.openExternal('https://github.com/betterblueblue/blue-editor');
  });
  $('btn-about-github-issue').addEventListener('click', () => {
    void bridge.openExternal('https://github.com/betterblueblue/blue-editor/issues');
  });

  // 使用说明弹窗：关键词过滤 + 分类标签
  $<HTMLInputElement>('help-filter').addEventListener('input', renderHelpCards);
  document.querySelectorAll<HTMLElement>('.htab').forEach((btn) => {
    btn.addEventListener('click', () => switchHelpTab(btn.dataset.help as 'write' | 'focus' | 'publish' | 'efficiency'));
  });

  // 更新弹窗：自动检查开关持久化
  $<HTMLInputElement>('upd-auto-check').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    settings.autoCheckUpdate = on;
    const box = document.getElementById('set-auto-update') as HTMLInputElement | null;
    if (box) box.checked = on;
    void bridge.settingsSet({ autoCheckUpdate: on });
  });

  $('btn-open-file').addEventListener('click', () => void pickAndOpenFile());
  $('btn-open-folder').addEventListener('click', () => void pickAndOpenFolder());
  $('btn-new-file').addEventListener('click', async () => {
    if (!workspaceDir) {
      createTab({ title: '未命名.md', content: '' });
      return;
    }
    const targetDir = getNewItemTargetDir() || workspaceDir;
    await startInlineTreeCreate('file', targetDir);
  });
  $('btn-new-folder').addEventListener('click', async () => {
    if (!workspaceDir) {
      showToast('请先打开一个本地文件夹，再新建子文件夹');
      return;
    }
    const targetDir = getNewItemTargetDir() || workspaceDir;
    await startInlineTreeCreate('dir', targetDir);
  });

  // 侧栏文件树空白处右键菜单 + 右键菜单动作绑定
  const fileTreeEl = $('file-tree');
  const paneFilesEl = $('pane-files');
  paneFilesEl.addEventListener('contextmenu', (e) => {
    if ((e.target as HTMLElement | null)?.closest('#file-tree li[data-path], .pane-head')) return;
    if (!workspaceDir) return;
    e.preventDefault();
    openTreeContextMenu(e.clientX, e.clientY, workspaceDir, null, null);
  });
  paneFilesEl.addEventListener('scroll', closeTreeContextMenu);

  const treeCtxMenu = $('tree-context-menu');
  treeCtxMenu.querySelectorAll<HTMLElement>('[data-tree-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.treeAct;
      const targetDir = treeMenuTargetDir || workspaceDir || '';
      const itemPath = treeMenuItemPath;
      const itemKind = treeMenuItemKind;
      closeTreeContextMenu();
      if (act === 'new-file') {
        if (targetDir) await startInlineTreeCreate('file', targetDir);
      } else if (act === 'new-dir') {
        if (targetDir) await startInlineTreeCreate('dir', targetDir);
      } else if (act === 'rename') {
        if (itemPath && itemKind) startInlineTreeRename(itemPath, itemKind);
      } else if (act === 'reveal') {
        const revealTarget = itemPath || targetDir;
        if (!revealTarget) return;
        if (!isTauri()) {
          showToast('浏览器预览模式不支持打开系统文件夹');
          return;
        }
        try {
          await bridge.revealItemInDir(revealTarget);
        } catch (err) {
          showToast(`打开系统文件夹失败: ${err}`);
        }
      } else if (act === 'delete') {
        if (itemPath && itemKind) await deleteTreeItem(itemPath, itemKind);
      }
    });
  });

  document.addEventListener('click', (e) => {
    if (treeCtxMenu.classList.contains('hidden')) return;
    if (!treeCtxMenu.contains(e.target as Node)) closeTreeContextMenu();
  });
  window.addEventListener('blur', closeTreeContextMenu);
  fileTreeEl.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement | null)?.closest('.tree-inline-input')) return;
    if (!selectedTreePath || !selectedTreeKind) return;
    if (e.key === 'F2') {
      e.preventDefault();
      e.stopPropagation();
      startInlineTreeRename(selectedTreePath, selectedTreeKind);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      e.stopPropagation();
      void deleteTreeItem(selectedTreePath, selectedTreeKind);
    }
  });

  document.querySelectorAll<HTMLElement>('.stab').forEach((btn) => {
    btn.addEventListener('click', () => switchSidebarPane(btn.dataset.pane as 'files' | 'outline' | 'search'));
  });

  $<HTMLInputElement>('ws-search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void runWorkspaceSearch();
  });

  $<HTMLTextAreaElement>('source-editor').addEventListener('input', () => {
    const tab = getActiveTab();
    if (!tab) return;
    tab.dirty = true;
    markTypingActivity();
    renderTabBar();
    scheduleMetaRefresh();
    scheduleDraftSave(tab);
    syncSplitPane();
  });

  // 专注模式打字退隐：编辑器按键即触发淡出，移动鼠标超过阈值或移入顶底栏复原
  $('editor-mount').addEventListener('keydown', (e) => {
    if (!focusMode || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Enter' || e.key === 'Delete') {
      markTypingActivity();
    }
  });
  $('topbar').addEventListener('mouseenter', clearTypingState);
  $('topbar').addEventListener('focusin', clearTypingState);
  $('statusbar').addEventListener('mouseenter', clearTypingState);
  $('statusbar').addEventListener('focusin', clearTypingState);
  window.addEventListener('mousemove', (e) => {
    if (!document.body.classList.contains('is-typing')) {
      lastTypingPointer = null;
      return;
    }
    if (!lastTypingPointer) {
      lastTypingPointer = { x: e.clientX, y: e.clientY };
      return;
    }
    if (Math.hypot(e.clientX - lastTypingPointer.x, e.clientY - lastTypingPointer.y) > 24) {
      clearTypingState();
    }
  });

  $<HTMLSelectElement>('split-mode').addEventListener('change', syncSplitPane);
  $<HTMLTextAreaElement>('split-source').addEventListener('input', (e) => {
    const val = (e.target as HTMLTextAreaElement).value;
    if (!sourceMode) blueEd.setMarkdown(val, $('wysiwyg-scroll').scrollTop);
    const tab = getActiveTab();
    if (tab) {
      tab.dirty = true;
      markTypingActivity();
      renderTabBar();
    }
  });

  // 状态栏按钮
  $('btn-cn-fix').addEventListener('click', runCnTypography);
  $('btn-focus').addEventListener('click', () => setFocusMode(!focusMode));
  $('btn-typewriter').addEventListener('click', () => setTypewriterMode(!typewriterMode));
  $('btn-history').addEventListener('click', () => void openHistoryDialog());
  // 暂隐藏 AI 副驾按钮入口，后续优化后再开放
  // $('btn-ai-settings').addEventListener('click', openAiSettingsDialog);

  // 页内查找
  $<HTMLInputElement>('find-input').addEventListener('input', (e) => {
    rebuildFindHits((e.target as HTMLInputElement).value);
    jumpFind(1);
  });
  $<HTMLInputElement>('find-input').addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      jumpFind(e.shiftKey ? -1 : 1);
    }
    if (e.key === 'Escape') closeFindBar();
  });
  $('find-prev').addEventListener('click', () => jumpFind(-1));
  $('find-next').addEventListener('click', () => jumpFind(1));
  $('replace-one').addEventListener('click', replaceCurrentHit);
  $('replace-all').addEventListener('click', replaceAllHits);
  $('find-close').addEventListener('click', closeFindBar);

  // 命令面板键盘导航与关闭自动还原预览
  const cmdDlg = $<HTMLDialogElement>('cmd-dialog');
  const cmdInput = $<HTMLInputElement>('cmd-input');
  cmdDlg.addEventListener('close', () => {
    if (!cmdExecuted && cmdPreviewActive && cmdOriginSnap) {
      void restoreAppearanceSnapshot(cmdOriginSnap);
    }
    cmdPreviewActive = false;
    cmdExecuted = false;
    cmdOriginSnap = null;
  });
  cmdInput.addEventListener('input', () => {
    cmdSel = 0;
    renderCmdList(cmdInput.value);
  });
  cmdInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      updateCmdSelection(cmdSel + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      updateCmdSelection(cmdSel - 1);
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      const target = cmdFiltered[cmdSel];
      if (target) {
        cmdExecuted = true;
        cmdDlg.close();
        target.run();
      }
    } else if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      cmdDlg.close();
    }
  });

  // 一稿多发事件
  document.querySelectorAll<HTMLElement>('.ptab').forEach((btn) => {
    btn.addEventListener('click', () => switchPublishTab(btn.dataset.pub as 'wechat' | 'card' | 'export'));
  });
  document.querySelectorAll<HTMLElement>('[data-pub-width]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.pubWidth === 'mobile' ? 'mobile' : 'desktop';
      document.querySelectorAll<HTMLElement>('[data-pub-width]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      $('pub-preview').classList.toggle('is-mobile', mode === 'mobile');
    });
  });
  $<HTMLSelectElement>('pub-platform').addEventListener('change', refreshPublishPreview);
  $<HTMLSelectElement>('pub-theme').addEventListener('change', refreshPublishPreview);
  $('btn-pub-copy').addEventListener('click', async () => {
    const platform = $<HTMLSelectElement>('pub-platform').value as PublishPlatform;
    const themeKey = $<HTMLSelectElement>('pub-theme').value as PublishThemeKey;
    const res = buildPlatformHtml(getCurrentMarkdown(), platform, themeKey);
    const ok = await copyRichHtml(res.html, res.plain);
    if (!ok) {
      showToast('复制失败，请重试');
      return;
    }
    const extra = res.refCount ? `（含 ${res.refCount} 个文末外链脚注）` : '';
    showToast(`已复制，可直接到目标平台粘贴${extra}`);
  });

  // 金句卡片实时绘制与导出
  ['card-text', 'card-author', 'card-skin'].forEach((id) => {
    $(id).addEventListener('input', refreshCardCanvas);
    $(id).addEventListener('change', refreshCardCanvas);
  });
  $('btn-card-copy').addEventListener('click', async () => {
    const canvas = $<HTMLCanvasElement>('card-canvas');
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
    if (!blob) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showToast('高清金句卡片已复制到剪贴板！');
    } catch {
      showToast('当前环境不支持剪贴板写图，请点「保存 PNG」');
    }
  });
  $('btn-card-save').addEventListener('click', async () => {
    const canvas = $<HTMLCanvasElement>('card-canvas');
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
    if (!blob) return;
    const defName = `${getActiveTab().title.replace(/\.[^.]+$/, '')}-金句卡片.png`;
    const picked = await bridge.pickSaveFile(defName, 'PNG 图片', ['png']);
    if (!picked && '__TAURI_INTERNALS__' in window) return;
    await bridge.writeBinaryFile(picked || defName, new Uint8Array(await blob.arrayBuffer()));
    showToast('高清金句卡片 PNG 已保存');
  });

  $('btn-export-docx').addEventListener('click', () => void handleExportDocx());
  $('btn-export-html').addEventListener('click', () => void handleExportHtml());
  $('btn-export-pdf').addEventListener('click', () => void handleExportPdf());

  // 版本时光机操作
  $('btn-hist-restore').addEventListener('click', async () => {
    const tab = getActiveTab();
    if (!tab?.path || histSelectedTs === null) return;
    try {
      await bridge.historySnap(tab.path, getCurrentMarkdown());
      const content = await bridge.historyRead(tab.path, histSelectedTs);
      blueEd.setMarkdown(content);
      tab.content = content;
      tab.dirty = true;
      renderTabBar();
      $<HTMLDialogElement>('history-dialog').close();
      showToast('已恢复到所选历史版本');
    } catch (err) {
      showToast(`恢复失败: ${err}`);
    }
  });
  $('btn-hist-clear').addEventListener('click', async () => {
    const tab = getActiveTab();
    if (!tab?.path) return;
    const choice = await showConfirmDialog({
      title: '清空版本历史',
      message: `确定清空「${tab.title}」的全部历史快照吗？清空后无法恢复。`,
      primaryText: '确认清空',
      cancelText: '取消',
      danger: true,
    });
    if (choice !== 'primary') return;
    await bridge.historyClear(tab.path);
    $<HTMLDialogElement>('history-dialog').close();
    showToast('已清空版本历史');
  });

  // AI 副驾操作
  $('btn-ai-save').addEventListener('click', async () => {
    const endpoint = $<HTMLInputElement>('ai-endpoint').value.trim();
    const apiKey = $<HTMLInputElement>('ai-key').value.trim();
    const model = $<HTMLInputElement>('ai-model').value.trim();
    settings.ai = { endpoint, apiKey, model };
    await bridge.settingsSet({ ai: settings.ai });
    $<HTMLDialogElement>('ai-dialog').close();
    showToast('AI 副驾配置已保存到本机');
  });
  $('btn-ai-to-cfg').addEventListener('click', openAiSettingsDialog);
  $('btn-ai-run').addEventListener('click', () => void runAiGenerate());
  $('btn-ai-accept').addEventListener('click', () => {
    if (!aiSelectionRange || !aiResultText) return;
    blueEd.editor.chain().focus().insertContentAt(aiSelectionRange, aiResultText).run();
    $<HTMLDialogElement>('ai-dialog').close();
    showToast('已应用 AI 建议（可按 Ctrl+Z 撤销）');
  });

  // Ctrl/Cmd + 鼠标滚轮调节文档显示字号（拦截 WebView2 默认整页缩放）
  window.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      // 模态弹窗打开时只拦默认页面缩放，避免误改正文大小
      if (document.querySelector('dialog[open]')) {
        wheelZoomAccum = 0;
        return;
      }
      let dy = e.deltaY;
      if (e.deltaMode === WheelEvent.DOM_DELTA_LINE) dy *= 16;
      else if (e.deltaMode === WheelEvent.DOM_DELTA_PAGE) dy *= 100;
      if (!dy) return;

      // 普通鼠标滚轮单格（通常 |dy| >= 40）直接稳步进 1px；触控板小增量累加到阈值再步进
      if (Math.abs(dy) >= 40) {
        wheelZoomAccum = 0;
        stepEditorFontSize(dy < 0 ? 1 : -1);
      } else {
        if ((wheelZoomAccum > 0 && dy < 0) || (wheelZoomAccum < 0 && dy > 0)) {
          wheelZoomAccum = 0;
        }
        wheelZoomAccum += dy;
        if (Math.abs(wheelZoomAccum) >= WHEEL_ZOOM_THRESHOLD) {
          const dir = wheelZoomAccum < 0 ? 1 : -1;
          wheelZoomAccum = 0;
          stepEditorFontSize(dir);
        }
      }
    },
    { passive: false }
  );

  // 关闭窗口前立即刷盘防抖中的字号与行距设置
  window.addEventListener('beforeunload', () => {
    flushEditorFontSizeSave();
    flushEditorLineHeightSave();
  });

  // 全局快捷键
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.altKey && e.shiftKey && (e.key === '0' || e.code === 'Digit0')) {
      // 盲操急救：无视弹窗与样式状态，直接清空外部主题和内联 CSS
      e.preventDefault();
      resetCustomAppearance();
    } else if (e.key === 'F1') {
      e.preventDefault();
      openHelpDialog();
    } else if (mod && !e.shiftKey && !e.altKey && e.key === ',') {
      e.preventDefault();
      void openSettingsDialog();
    } else if (mod && !e.altKey && (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd')) {
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) stepEditorFontSize(1);
    } else if (mod && !e.altKey && (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract')) {
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) stepEditorFontSize(-1);
    } else if (mod && !e.shiftKey && !e.altKey && (e.key === '0' || e.code === 'Numpad0')) {
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) resetEditorFontSize();
    } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCmdPalette();
    } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void saveActiveTab(false);
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void saveActiveTab(true);
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      void pickAndOpenFile();
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      createTab({ title: '未命名.md', content: '' });
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'w') {
      e.preventDefault();
      void closeTab(activeTabId);
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openFindBar();
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      toggleSidebar(true);
      switchSidebarPane('search');
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') {
      // 编辑区外 Ctrl+B 切换侧栏（编辑区内留给加粗）
      if (!document.activeElement?.closest('.ProseMirror')) {
        e.preventDefault();
        toggleSidebar();
      }
    } else if (mod && e.key === '\\') {
      e.preventDefault();
      toggleSplitPane();
    } else if (mod && e.key === '/') {
      e.preventDefault();
      toggleSourceMode();
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 't') {
      e.preventDefault();
      runCnTypography();
    } else if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      toggleLightDarkSkin();
    } else if (
      (e.key === 'F2' || e.key === 'Delete') &&
      !mod &&
      !e.shiftKey &&
      !e.altKey &&
      !document.querySelector('dialog[open]') &&
      !document.activeElement?.closest('.ProseMirror, input, textarea, select, [contenteditable="true"]') &&
      !$('sidebar').classList.contains('hidden') &&
      !$('pane-files').classList.contains('hidden') &&
      selectedTreePath &&
      selectedTreeKind
    ) {
      e.preventDefault();
      if (e.key === 'F2') startInlineTreeRename(selectedTreePath, selectedTreeKind);
      else void deleteTreeItem(selectedTreePath, selectedTreeKind);
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      openPublishDialog('wechat');
    } else if (mod && e.altKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      void copySelectionAsMarkdown();
    }
    /* 暂隐藏 AI 快捷键入口
    else if (e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      openAiDiffDialog();
    }
    */
  });
}

// ---------- 启动引导 ----------
async function bootstrap(): Promise<void> {
  applyPlatformClasses();
  bindEvents();

  // macOS 上用系统习惯的 ⌘K 展示命令面板快捷键
  if (isMac()) {
    const btn = $('btn-cmd');
    const kbd = btn.querySelector('kbd');
    if (kbd) kbd.textContent = '⌘ K';
    btn.title = '万能命令面板 (⌘K)';
    $('btn-settings').title = '设置中心 (⌘,)';
  }

  settings = await bridge.settingsGet();
  const migratedSkin = migrateSkinId(settings.skin);
  currentLightSkin = normalizeLightSkin(settings.lightSkin);
  currentDarkSkin = normalizeDarkSkin(settings.darkSkin);
  currentThemeMode =
    settings.themeMode === 'system' || settings.themeMode === 'light' || settings.themeMode === 'dark'
      ? settings.themeMode
      : getSkinMeta(migratedSkin).tone;
  const initialSkin =
    currentThemeMode === 'system'
      ? getSystemTone() === 'dark'
        ? currentDarkSkin
        : currentLightSkin
      : migratedSkin;

  await refreshCustomThemes();
  applySkin(initialSkin, { persist: false, clearCustom: false, preserveMode: true });
  applyShowPublishButton(settings.showPublishButton !== false, false);
  applyCustomCss(settings.customCss || '', false);
  if (settings.customThemeId) {
    const ok = await activateCustomTheme(settings.customThemeId, false);
    if (!ok) void bridge.settingsSet({ customThemeId: '' });
  }
  // 主题恢复完成后再兜底同步一次，覆盖外部主题与内联 CSS 的组合结果
  scheduleSyncWindowChrome();
  if (settings.sidebar === false) toggleSidebar(false);
  if (settings.focusMode) setFocusMode(true);
  if (settings.typewriterMode) setTypewriterMode(true);
  applyEditorFontSize(
    typeof settings.editorFontSize === 'number' ? settings.editorFontSize : DEFAULT_EDITOR_FONT_SIZE,
    { persist: false, toast: false }
  );
  applyEditorLineHeight(
    typeof settings.editorLineHeight === 'number' ? settings.editorLineHeight : DEFAULT_EDITOR_LINE_HEIGHT,
    { persist: false, toast: false }
  );
  applySidebarWidth(
    typeof settings.sidebarWidth === 'number' ? settings.sidebarWidth : DEFAULT_SIDEBAR_WIDTH,
    false
  );
  applyEditorWidth(
    typeof settings.editorWidth === 'number' ? settings.editorWidth : DEFAULT_EDITOR_WIDTH,
    { persist: false, fullWidth: settings.editorFullWidth === true }
  );

  // 先注册 Finder 热打开监听，再拉取冷启动队列，彻底消除冷热切换竞态窗口
  await bridge.onOpenFiles(async (paths) => {
    for (const p of paths) {
      await openFileByPath(p);
    }
  });

  const startupFiles = await bridge.getStartupFiles();
  if (startupFiles.length) {
    for (const f of startupFiles) {
      await openFileByPath(f);
    }
  } else {
    createTab({ title: '欢迎体验 v1.0.md', content: WELCOME_MD, dirty: false });
    if (settings.recentDir) {
      void setWorkspaceDir(settings.recentDir);
    } else {
      await refreshFileTree();
    }
  }

  // 底部版本号显示当前版本；启动 3 秒后纯后台静默检查更新（绝不自动弹窗打断写作）
  void bridge.getAppVersion().then((v) => {
    currentAppVersion = v;
    const label = fmtVer(v);
    $('btn-version').textContent = label;
    $('btn-version').title = `当前版本 ${label} · 点击检查在线更新`;
  });
  if (settings.autoCheckUpdate !== false) {
    window.setTimeout(() => void checkUpdatesSilently(), 3000);
  }

  // 暴露便捷调试句柄用于性能测速与自动化回归验证
  (window as unknown as Record<string, unknown>).__blueV1 = {
    editor: blueEd,
    openFileByPath,
    setWorkspaceDir,
    applySkin,
    setThemeMode,
    toggleLightDarkSkin,
    applySidebarWidth,
    applyEditorWidth,
    applyEditorLineHeight,
    showConfirmDialog,
    showInputDialog,
    openSettingsDialog,
    applyShowPublishButton,
    openPublishDialog,
    openCmdPalette,
    openHelpDialog,
    openUpdateDialog,
    runCnTypography,
    sampleWindowChrome,
    getMarkdown: getCurrentMarkdown,
    benchmarkLoad: (md: string) => blueEd.setMarkdown(md),
    benchmarkSerialize: () => {
      const t0 = performance.now();
      const out = blueEd.getMarkdown();
      return { ms: Math.round((performance.now() - t0) * 10) / 10, bytes: out.length };
    },
  };
}

void bootstrap();
