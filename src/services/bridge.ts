// 桥接层：统一封装 Tauri 2 Rust 命令与系统对话框；纯浏览器调试时自动降级为本地演示存储

import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';

export interface ReadFileResp {
  path: string;
  name: string;
  content: string;
  encoding: string;
  eol: 'LF' | 'CRLF';
}

export interface DirEntryItem {
  name: string;
  path: string;
}

export interface ListDirResp {
  path: string;
  dirs: DirEntryItem[];
  files: DirEntryItem[];
}

export interface SearchHit {
  path: string;
  name: string;
  relPath: string;
  line: number;
  snippet: string;
}

export interface HistorySnapMeta {
  ts: number;
  size: number;
}

export interface DraftRecord {
  id: string;
  path: string | null;
  content: string;
  savedAt: number;
}

export interface CustomThemeMeta {
  id: string;
  name: string;
  path: string;
  size: number;
}

export interface AppSettings {
  skin?: 'nordic' | 'zen' | 'graphite' | 'swiss';
  sidebar?: boolean;
  focusMode?: boolean;
  typewriterMode?: boolean;
  /** 当前启用的 themes/*.css 主题 ID，空字符串表示仅用内置皮肤 */
  customThemeId?: string;
  /** 设置中心内联编写的附加自定义 CSS */
  customCss?: string;
  /** 是否在顶栏显示「发布 / 导出」按钮，默认 true */
  showPublishButton?: boolean;
  /** 编辑区正文字号（px，默认 15.5，支持 Ctrl+滚轮调节） */
  editorFontSize?: number;
  /** 左侧目录 / 大纲栏宽度（px，默认 248，范围 180 ~ 520） */
  sidebarWidth?: number;
  /** 正文版心宽度（px，默认 780，范围 560 ~ 1600） */
  editorWidth?: number;
  /** 正文是否铺满可用宽度，默认 false */
  editorFullWidth?: boolean;
  /** 启动后是否自动静默检查在线更新，默认 true */
  autoCheckUpdate?: boolean;
  /** 用户选择跳过的版本号，启动时不再打扰 */
  skipUpdateVersion?: string;
  recentDir?: string;
  ai?: {
    endpoint: string;
    apiKey: string;
    model: string;
  };
}

export const isTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** 纯浏览器演示模式下的主题存储（id → { name, css }） */
const LS_THEMES = 'blue-editor-v1-themes';
const MAX_THEME_CSS_BYTES = 512 * 1024;

function readLocalThemes(): Record<string, { name: string; css: string }> {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_THEMES) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function writeLocalThemes(map: Record<string, { name: string; css: string }>): void {
  localStorage.setItem(LS_THEMES, JSON.stringify(map));
}

function safeThemeId(raw: string): string {
  const id = raw.trim().replace(/\.css$/i, '').trim();
  if (!id || id === '.' || id === '..' || id.length > 64) throw new Error('主题名称不合法');
  if (/[\/\\:*?"<>|\u0000-\u001f]/.test(id)) throw new Error('主题名称包含非法字符');
  return id;
}

function localThemeMetas(): CustomThemeMeta[] {
  const map = readLocalThemes();
  return Object.entries(map)
    .map(([id, t]) => ({
      id,
      name: t.name || id,
      path: `themes/${id}.css`,
      size: new TextEncoder().encode(t.css).length,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const THEME_TEMPLATE = `/* Blue Editor 自定义 CSS 主题示例 */
:root {
  --ui-bg: #ffffff;
  --ui-panel: #f7f8fa;
  --ui-card: #ffffff;
  --ui-border: #e8ecf1;
  --ui-text: #181d27;
  --ui-text2: #535862;
  --ui-accent: #1f7a5c;
  --ui-code-bg: #f6f8fb;
  --font-body: "PingFang SC", "Microsoft YaHei", sans-serif;
}

.ProseMirror {
  line-height: 1.85;
  letter-spacing: 0.01em;
}
`;

/** 当前是否为 macOS（菜单快捷键、打印导出等交互需要区分平台） */
export const isMac = (): boolean =>
  typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);

export function toAssetUrl(localPath: string): string {
  if (!isTauri()) return localPath;
  try {
    return convertFileSrc(localPath);
  } catch {
    return localPath;
  }
}

/**
 * 解析 file:// URL：
 * - file:///C:/a/b.png  → C:/a/b.png（Windows 盘符）
 * - file:///Users/a/b.png → /Users/a/b.png（POSIX 必须保留前导斜杠）
 */
function fileUrlToPath(src: string): string {
  const raw = decodeURIComponent(src.replace(/^file:\/\//i, ''));
  return /^\/[A-Za-z]:[\\/]/.test(raw) ? raw.slice(1) : raw;
}

export function resolveImageDisplaySrc(src: string, docPath: string | null): string {
  if (!src) return '';
  if (/^(https?:|data:|blob:|asset:)/i.test(src)) return src;
  if (/^file:\/\//i.test(src)) {
    return toAssetUrl(fileUrlToPath(src));
  }
  if (!docPath || !isTauri()) return src;
  const dir = docPath.replace(/[\\/][^\\/]+$/, '');
  const joined = `${dir}/${src}`.replace(/\\/g, '/');
  return toAssetUrl(joined);
}

export function resolveLocalFilePath(src: string, docPath: string | null): string | null {
  if (!src || /^(https?:|data:|blob:)/i.test(src)) return null;
  if (/^file:\/\//i.test(src)) {
    return fileUrlToPath(src);
  }
  if (!docPath) return null;
  const dir = docPath.replace(/[\\/][^\\/]+$/, '');
  // POSIX 文档路径用 / 拼接，Windows 盘符路径用 \ 拼接
  return docPath.startsWith('/') ? `${dir}/${src}` : `${dir}\\${src.replace(/\//g, '\\')}`;
}

export const bridge = {
  async getStartupFiles(): Promise<string[]> {
    if (!isTauri()) return [];
    return invoke<string[]>('get_startup_files');
  },

  async pickOpenFile(): Promise<string | null> {
    if (!isTauri()) return null;
    const picked = await openDialog({
      multiple: false,
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'txt'] }],
    });
    return typeof picked === 'string' ? picked : null;
  },

  async pickFolder(): Promise<string | null> {
    if (!isTauri()) return null;
    const picked = await openDialog({ directory: true, multiple: false });
    return typeof picked === 'string' ? picked : null;
  },

  async pickSaveFile(defaultPath: string, filterName: string, extensions: string[]): Promise<string | null> {
    if (!isTauri()) return null;
    const picked = await saveDialog({
      defaultPath,
      filters: [{ name: filterName, extensions }],
    });
    return typeof picked === 'string' ? picked : null;
  },

  async readTextFile(path: string): Promise<ReadFileResp> {
    return invoke<ReadFileResp>('read_text_file', { path });
  },

  async writeTextFile(path: string, content: string, eol: 'LF' | 'CRLF' = 'LF'): Promise<void> {
    if (!isTauri()) return;
    await invoke('write_text_file', { path, content, eol });
  },

  async writeBinaryFile(path: string, bytes: Uint8Array): Promise<void> {
    if (!isTauri()) {
      const blob = new Blob([bytes as unknown as BlobPart]);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = path.split(/[\\/]/).pop() || 'export';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    await invoke('write_binary_file', { path, bytes: Array.from(bytes) });
  },

  async listDir(dir: string): Promise<ListDirResp> {
    if (!isTauri()) return { path: dir, dirs: [], files: [] };
    return invoke<ListDirResp>('list_dir', { dir });
  },

  async createFile(dir: string, name: string): Promise<string> {
    return invoke<string>('create_file', { dir, name });
  },

  async createDir(dir: string, name: string): Promise<string> {
    return invoke<string>('create_dir', { dir, name });
  },

  async renameItem(from: string, newName: string): Promise<string> {
    return invoke<string>('rename_item', { from, newName });
  },

  async deleteItem(path: string): Promise<void> {
    return invoke('delete_item', { path });
  },

  async searchWorkspace(root: string, query: string, limit = 150): Promise<SearchHit[]> {
    if (!isTauri()) return [];
    return invoke<SearchHit[]>('search_workspace', { root, query, limit });
  },

  async saveAsset(docPath: string, fileName: string, bytes: Uint8Array): Promise<string> {
    return invoke<string>('save_asset', { docPath, fileName, bytes: Array.from(bytes) });
  },

  async readImageBase64(path: string): Promise<{ mime: string; base64: string }> {
    return invoke<{ mime: string; base64: string }>('read_image_base64', { path });
  },

  async historyList(docPath: string): Promise<HistorySnapMeta[]> {
    if (!isTauri()) return [];
    return invoke<HistorySnapMeta[]>('history_list', { docPath });
  },

  async historyRead(docPath: string, ts: number): Promise<string> {
    return invoke<string>('history_read', { docPath, ts });
  },

  async historySnap(docPath: string, content: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('history_snap', { docPath, content });
  },

  async historyClear(docPath: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('history_clear', { docPath });
  },

  async draftSave(id: string, path: string | null, content: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('draft_save', { id, path, content });
  },

  async draftClear(id: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('draft_clear', { id });
  },

  async draftList(): Promise<DraftRecord[]> {
    if (!isTauri()) return [];
    return invoke<DraftRecord[]>('draft_list');
  },

  async settingsGet(): Promise<AppSettings> {
    if (!isTauri()) {
      try {
        return JSON.parse(localStorage.getItem('blue-editor-v1-settings') || '{}');
      } catch {
        return {};
      }
    }
    return invoke<AppSettings>('settings_get');
  },

  async settingsSet(patch: Partial<AppSettings>): Promise<void> {
    if (!isTauri()) {
      const cur = await this.settingsGet();
      localStorage.setItem('blue-editor-v1-settings', JSON.stringify({ ...cur, ...patch }));
      return;
    }
    await invoke('settings_set', { patch });
  },

  /** 把实时采样到的顶栏底色 / 文字色同步到原生窗口；非 Tauri 环境静默跳过 */
  async syncWindowChrome(
    bg: [number, number, number],
    text: [number, number, number],
    isDark: boolean
  ): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke('sync_window_chrome', { bg, text, isDark });
    } catch {
      // 标题栏着色失败不影响编辑，吞掉非致命异常
    }
  },

  async themesList(): Promise<CustomThemeMeta[]> {
    if (!isTauri()) return localThemeMetas();
    return invoke<CustomThemeMeta[]>('themes_list');
  },

  async themesRead(id: string): Promise<string> {
    if (!isTauri()) {
      const theme = readLocalThemes()[safeThemeId(id)];
      if (!theme) throw new Error('主题文件不存在');
      return theme.css;
    }
    return invoke<string>('themes_read', { id });
  },

  /** 导入 .css 主题；用户取消选择时返回 null */
  async themesImport(): Promise<CustomThemeMeta | null> {
    if (!isTauri()) {
      const file = await new Promise<File | null>((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.css';
        input.addEventListener('change', () => resolve(input.files?.[0] || null), { once: true });
        input.addEventListener('cancel', () => resolve(null), { once: true });
        input.click();
      });
      if (!file) return null;
      if (file.size > MAX_THEME_CSS_BYTES) throw new Error('主题文件超过 512 KB 上限');
      const css = await file.text();
      const id = safeThemeId(file.name);
      const map = readLocalThemes();
      map[id] = { name: id, css };
      writeLocalThemes(map);
      return { id, name: id, path: `themes/${id}.css`, size: file.size };
    }
    const picked = await openDialog({
      multiple: false,
      filters: [{ name: 'CSS 主题', extensions: ['css'] }],
    });
    if (typeof picked !== 'string') return null;
    return invoke<CustomThemeMeta>('themes_import', { srcPath: picked });
  },

  async themesCreateTemplate(): Promise<CustomThemeMeta> {
    if (!isTauri()) {
      const id = 'custom-template';
      const map = readLocalThemes();
      if (!map[id]) {
        map[id] = { name: id, css: THEME_TEMPLATE };
        writeLocalThemes(map);
      }
      const css = map[id].css;
      return {
        id,
        name: id,
        path: `themes/${id}.css`,
        size: new TextEncoder().encode(css).length,
      };
    }
    return invoke<CustomThemeMeta>('themes_create_template');
  },

  async themesOpenDir(): Promise<string> {
    if (!isTauri()) return '浏览器演示模式：主题保存在 localStorage，无本地目录可打开';
    return invoke<string>('themes_open_dir');
  },

  async openExternal(url: string): Promise<void> {
    if (!/^(https?:|mailto:)/i.test(url)) return;
    if (isTauri()) {
      await openUrl(url);
    } else {
      window.open(url, '_blank', 'noopener');
    }
  },

  async exportPdf(html: string, outputPath: string): Promise<string> {
    if (!isTauri()) {
      window.print();
      return outputPath;
    }
    return invoke<string>('export_pdf', { html, outputPath });
  },

  async onExportProgress(cb: (p: { percent: number; text: string }) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<{ percent: number; text: string }>('export:progress', (ev) => cb(ev.payload));
  },

  /** 监听 macOS Finder 双击传入的文件路径（热运行期直接开新标签） */
  async onOpenFiles(cb: (paths: string[]) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<string[]>('app:open-files', (ev) => cb(ev.payload));
  },

  /** 当前应用版本（来自 Rust Cargo.toml） */
  async getAppVersion(): Promise<string> {
    if (!isTauri()) return '1.0.7';
    return invoke<string>('get_app_version');
  },

  /** Rust 原生核验 GitHub Releases 最新版本 */
  async checkGithubRelease() {
    return invoke<{
      currentVersion: string;
      latestVersion: string;
      hasUpdate: boolean;
      releaseName: string;
      releaseNotes: string;
      publishedAt: string;
      htmlUrl: string;
      downloadUrl: string | null;
      assetName: string | null;
      assetSize: number | null;
    }>('check_github_release');
  },

  /** 应用内下载并拉起安装包；进度通过 update:progress 事件上报 */
  async downloadAndLaunchInstaller(url: string, fileName: string): Promise<string> {
    return invoke<string>('download_and_launch_installer', { url, fileName });
  },

  async aiComplete(
    endpoint: string,
    apiKey: string,
    model: string,
    systemPrompt: string,
    userText: string
  ): Promise<string> {
    if (!isTauri()) {
      const base = endpoint.trim().replace(/\/+$/, '');
      const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {}),
        },
        body: JSON.stringify({
          model,
          temperature: 0.4,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userText },
          ],
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return data?.choices?.[0]?.message?.content?.trim() || '';
    }
    return invoke<string>('ai_complete', { endpoint, apiKey, model, systemPrompt, userText });
  },
};
