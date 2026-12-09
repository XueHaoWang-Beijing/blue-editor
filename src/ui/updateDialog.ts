// 在线更新弹窗：自动更新通道、手动下载兜底与启动静默检查

import { bridge, type AppSettings } from '../services/bridge';
import { markdownToCleanHtml } from '../services/markdown';
import {
  checkForUpdates,
  checkGithubOnly,
  installAutoUpdate,
  onManualDownloadProgress,
  relaunchApp,
  formatAssetSize,
  type UpdateInfo,
  type UpdateProgress,
} from '../services/updater';

export interface UpdateDialogDeps {
  getSettings: () => AppSettings;
  /** main 负责同步内存中的 settings，模块负责持久化 */
  setSettings: (patch: Partial<AppSettings>) => void;
  showToast: (msg: string) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

let deps: UpdateDialogDeps | null = null;
let pendingUpdate: UpdateInfo | null = null;
let updBusy = false;

function d(): UpdateDialogDeps {
  if (!deps) throw new Error('更新弹窗尚未初始化');
  return deps;
}

export function initUpdateDialog(next: UpdateDialogDeps): void {
  deps = next;
}

/** 去掉可能重复的前导 v/V，统一用于比较与持久化 */
export function normalizeVer(v?: string | null): string {
  return (v || '').trim().replace(/^[vV]+/, '');
}

/** 统一展示为单个前导 v 的版本号，避免出现 vv0.5.6 */
export function fmtVer(v?: string | null): string {
  const clean = normalizeVer(v);
  return clean ? `v${clean}` : '—';
}

function markVersionBadge(hasUpdate: boolean): void {
  $('btn-version').classList.toggle('has-update', hasUpdate);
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

  $<HTMLInputElement>('upd-auto-check').checked = d().getSettings().autoCheckUpdate !== false;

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
      d().setSettings({ skipUpdateVersion: normLatest });
      void bridge.settingsSet({ skipUpdateVersion: normLatest });
      markVersionBadge(false);
      $<HTMLDialogElement>('update-dialog').close();
      d().showToast(`已跳过 ${latestText}，下次不再提醒`);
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
export async function checkUpdatesSilently(): Promise<void> {
  if (updBusy) return;
  try {
    const info = await checkForUpdates();
    const normLatest = normalizeVer(info.latestVersion);
    const normSkip = normalizeVer(d().getSettings().skipUpdateVersion);
    const shouldNotify = info.hasUpdate && (!normSkip || normLatest !== normSkip);
    markVersionBadge(shouldNotify);
    if (shouldNotify) {
      pendingUpdate = info;
      d().showToast(`发现新版本 ${fmtVer(info.latestVersion)}，点击底部版本号查看`);
    }
  } catch {
    // 后台静默检查失败时不打扰用户
  }
}

/** 手动打开更新弹窗检查（无视跳过版本） */
export async function openUpdateDialog(force = true): Promise<void> {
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
    const normSkip = normalizeVer(d().getSettings().skipUpdateVersion);
    if (!force && info.hasUpdate && normSkip && normLatest === normSkip) {
      info = { ...info, hasUpdate: false, releaseNotes: `已跳过 ${fmtVer(info.latestVersion)}，你可随时点击版本号重新检查。` };
    }
    renderUpdateDialog(info);
    markVersionBadge(info.hasUpdate && (!normSkip || normLatest !== normSkip));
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
    d().showToast(`自动更新失败：${err}`);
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
    d().showToast(`安装包已保存：${result.split('\n')[0].split(/[\\/]/).pop()}`);
  } catch (err) {
    setUpdateProgress({ percent: 0, text: '下载失败' });
    d().showToast(`下载失败：${err}`);
  } finally {
    unlisten();
    updBusy = false;
    setUpdateDialogLocked(false);
  }
}

/** 绑定更新弹窗的自动检查开关（main 的 bindEvents 调用一次） */
export function bindUpdateDialogEvents(): void {
  $<HTMLInputElement>('upd-auto-check').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    d().setSettings({ autoCheckUpdate: on });
    const box = document.getElementById('set-auto-update') as HTMLInputElement | null;
    if (box) box.checked = on;
    void bridge.settingsSet({ autoCheckUpdate: on });
  });
}
