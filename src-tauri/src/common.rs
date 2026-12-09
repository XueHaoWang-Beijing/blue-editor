// 共享基础工具：时间、路径、目录定位与跨模块结构体

use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

pub const MD_EXTS: &[&str] = &["md", "markdown", "mdown", "txt"];
pub const IMG_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"];
pub const HIST_KEEP: usize = 100;
pub const HIST_MAX_AGE_MS: u64 = 90 * 24 * 3600 * 1000;
/// 单个自定义 CSS 主题的体积上限（512 KB），防止误导入巨型文件拖垮渲染
pub const THEME_CSS_MAX_BYTES: u64 = 512 * 1024;

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn has_ext(p: &Path, exts: &[&str]) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| exts.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn path_sha1(s: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(s.to_lowercase().as_bytes());
    format!("{:x}", hasher.finalize())
}

pub fn assets_dir_of(doc_path: &Path) -> PathBuf {
    let stem = doc_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    doc_path.with_file_name(format!("{stem}.assets"))
}

pub fn app_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
    Ok(dir)
}

pub fn history_dir(app: &tauri::AppHandle, doc_path: &str) -> Result<PathBuf, String> {
    let base = app_data_dir(app)?;
    let norm = Path::new(doc_path).to_string_lossy().to_string();
    Ok(base.join("history").join(path_sha1(&norm)))
}

pub fn drafts_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app_data_dir(app)?.join("drafts");
    fs::create_dir_all(&dir).map_err(|e| format!("创建草稿目录失败: {e}"))?;
    Ok(dir)
}

pub fn settings_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_dir(app)?.join("settings.json"))
}

pub fn themes_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app_data_dir(app)?.join("themes");
    fs::create_dir_all(&dir).map_err(|e| format!("创建主题目录失败: {e}"))?;
    Ok(dir)
}

// ---------- 数据结构 ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadFileResp {
    pub path: String,
    pub name: String,
    pub content: String,
    pub encoding: String,
    pub eol: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryItem {
    pub name: String,
    pub path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListDirResp {
    pub path: String,
    pub dirs: Vec<DirEntryItem>,
    pub files: Vec<DirEntryItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub name: String,
    pub rel_path: String,
    pub line: usize,
    pub snippet: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HistoryIndex {
    pub path: String,
    pub snaps: Vec<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySnapMeta {
    pub ts: u64,
    pub size: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftRecord {
    pub id: String,
    pub path: Option<String>,
    pub content: String,
    pub saved_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageBase64Resp {
    pub mime: String,
    pub base64: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CustomThemeMeta {
    pub id: String,
    pub name: String,
    pub path: String,
    pub size: u64,
}

/// GitHub Releases 最新发行版信息（camelCase 交给前端）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubReleaseInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub release_notes: String,
    pub published_at: String,
    pub html_url: String,
    pub download_url: Option<String>,
    pub asset_name: Option<String>,
    pub asset_size: Option<u64>,
}

/// macOS 冷启动时 Finder 双击传入、但前端尚未就绪的文件路径暂存区
#[derive(Default)]
pub struct OpenedFilesInner {
    pub pending: Vec<String>,
    pub ready: bool,
}

#[derive(Default)]
pub struct OpenedFilesState(pub std::sync::Mutex<OpenedFilesInner>);

// ---------- 启动文件 ----------

/// 把命令行 / Finder 事件传入的参数规整为真实存在的 Markdown 文件路径
fn canonical_md_file(arg: &str) -> Option<String> {
    let p = PathBuf::from(arg);
    if p.is_file() && has_ext(&p, MD_EXTS) {
        fs::canonicalize(&p)
            .ok()
            .map(|c| {
                let s = c.to_string_lossy().to_string();
                s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
            })
            .or_else(|| Some(arg.to_string()))
    } else {
        None
    }
}

#[tauri::command]
pub fn get_startup_files(state: tauri::State<'_, OpenedFilesState>) -> Vec<String> {
    let mut files: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter_map(|a| canonical_md_file(&a))
        .collect();
    // Finder 冷启动事件可能早于前端就绪：同一把锁内标记就绪并取出清空，消除竞态与重复打开
    if let Ok(mut inner) = state.0.lock() {
        inner.ready = true;
        files.extend(inner.pending.drain(..).filter_map(|a| canonical_md_file(&a)));
    }
    let mut seen = std::collections::HashSet::new();
    files.retain(|f| seen.insert(f.clone()));
    files
}
