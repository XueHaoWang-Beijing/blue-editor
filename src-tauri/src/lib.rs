// Blue Editor v1.0 Rust 后端：文件系统、毫秒全文检索、版本时光机、草稿、资源、配置与可选 AI 代理

use base64::Engine;
use encoding_rs::{GBK, UTF_16BE, UTF_16LE};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::cmp::Ordering;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use walkdir::WalkDir;

const MD_EXTS: &[&str] = &["md", "markdown", "mdown", "txt"];
const IMG_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"];
const HIST_KEEP: usize = 100;
const HIST_MAX_AGE_MS: u64 = 90 * 24 * 3600 * 1000;
/// 单个自定义 CSS 主题的体积上限（512 KB），防止误导入巨型文件拖垮渲染
const THEME_CSS_MAX_BYTES: u64 = 512 * 1024;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn has_ext(p: &Path, exts: &[&str]) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| exts.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

fn path_sha1(s: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(s.to_lowercase().as_bytes());
    format!("{:x}", hasher.finalize())
}

fn assets_dir_of(doc_path: &Path) -> PathBuf {
    let stem = doc_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    doc_path.with_file_name(format!("{stem}.assets"))
}

fn app_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
    Ok(dir)
}

fn history_dir(app: &tauri::AppHandle, doc_path: &str) -> Result<PathBuf, String> {
    let base = app_data_dir(app)?;
    let norm = Path::new(doc_path).to_string_lossy().to_string();
    Ok(base.join("history").join(path_sha1(&norm)))
}

fn drafts_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app_data_dir(app)?.join("drafts");
    fs::create_dir_all(&dir).map_err(|e| format!("创建草稿目录失败: {e}"))?;
    Ok(dir)
}

fn settings_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_dir(app)?.join("settings.json"))
}

fn themes_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app_data_dir(app)?.join("themes");
    fs::create_dir_all(&dir).map_err(|e| format!("创建主题目录失败: {e}"))?;
    Ok(dir)
}

// ---------- 数据结构 ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReadFileResp {
    path: String,
    name: String,
    content: String,
    encoding: String,
    eol: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirEntryItem {
    name: String,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ListDirResp {
    path: String,
    dirs: Vec<DirEntryItem>,
    files: Vec<DirEntryItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchHit {
    path: String,
    name: String,
    rel_path: String,
    line: usize,
    snippet: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HistoryIndex {
    path: String,
    snaps: Vec<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistorySnapMeta {
    ts: u64,
    size: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftRecord {
    id: String,
    path: Option<String>,
    content: String,
    saved_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImageBase64Resp {
    mime: String,
    base64: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CustomThemeMeta {
    id: String,
    name: String,
    path: String,
    size: u64,
}

/// GitHub Releases 最新发行版信息（camelCase 交给前端）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GithubReleaseInfo {
    current_version: String,
    latest_version: String,
    has_update: bool,
    release_name: String,
    release_notes: String,
    published_at: String,
    html_url: String,
    download_url: Option<String>,
    asset_name: Option<String>,
    asset_size: Option<u64>,
}

/// macOS 冷启动时 Finder 双击传入、但前端尚未就绪的文件路径暂存区
#[derive(Default)]
struct OpenedFilesInner {
    pending: Vec<String>,
    ready: bool,
}

#[derive(Default)]
struct OpenedFilesState(std::sync::Mutex<OpenedFilesInner>);

// ---------- 解码辅助 ----------

fn decode_bytes(buf: &[u8]) -> (String, &'static str) {
    if buf.len() >= 2 && buf[0] == 0xFF && buf[1] == 0xFE {
        let (cow, _, _) = UTF_16LE.decode(&buf[2..]);
        return (cow.into_owned(), "utf-16le");
    }
    if buf.len() >= 2 && buf[0] == 0xFE && buf[1] == 0xFF {
        let (cow, _, _) = UTF_16BE.decode(&buf[2..]);
        return (cow.into_owned(), "utf-16be");
    }
    if buf.len() >= 3 && buf[0] == 0xEF && buf[1] == 0xBB && buf[2] == 0xBF {
        return (String::from_utf8_lossy(&buf[3..]).into_owned(), "utf8");
    }
    match std::str::from_utf8(buf) {
        Ok(s) => (s.to_string(), "utf8"),
        Err(_) => {
            let (cow, _, _) = GBK.decode(buf);
            (cow.into_owned(), "gbk")
        }
    }
}

// ---------- SemVer 版本比较 ----------

/// 拆解版本段：数字段与预发布段分开，预发布按 SemVer 规则逐段比较
/// 支持 v 前缀、多位数（1.10.0 > 1.2.0）、-alpha.1 低于正式版
fn parse_version(v: &str) -> Option<(Vec<u64>, Vec<String>)> {
    let s = v.trim();
    let s = s.strip_prefix('v').or_else(|| s.strip_prefix('V')).unwrap_or(s);
    let s = s.split('+').next().unwrap_or(s); // 忽略构建元数据
    if s.is_empty() { return None; }
    let (core, pre) = match s.split_once('-') {
        Some((c, p)) => (c, p),
        None => (s, ""),
    };
    let nums: Vec<u64> = core.split('.').map(|p| p.parse::<u64>().ok()).collect::<Option<Vec<_>>>()?;
    if nums.is_empty() { return None; }
    let pre_ids: Vec<String> = if pre.is_empty() {
        Vec::new()
    } else {
        pre.split('.').map(|p| p.to_string()).collect()
    };
    Some((nums, pre_ids))
}

/// 比较两个版本字符串：a > b 返回 Greater，相等返回 Equal
fn compare_versions(a: &str, b: &str) -> Ordering {
    let (Some((an, ap)), Some((bn, bp))) = (parse_version(a), parse_version(b)) else {
        // 解析失败时退化为普通字符串比较，避免误判
        return a.trim().cmp(b.trim());
    };
    let n = an.len().max(bn.len());
    for i in 0..n {
        let av = *an.get(i).unwrap_or(&0);
        let bv = *bn.get(i).unwrap_or(&0);
        match av.cmp(&bv) {
            Ordering::Equal => continue,
            o => return o,
        }
    }
    // 无预发布 > 有预发布（正式版 > 预发布）
    if ap.is_empty() && bp.is_empty() { return Ordering::Equal; }
    if ap.is_empty() { return Ordering::Greater; }
    if bp.is_empty() { return Ordering::Less; }
    // 逐段比较预发布：数字 < 非数字，数字按数值，非数字按字典序
    let m = ap.len().max(bp.len());
    for i in 0..m {
        let (Some(av), Some(bv)) = (ap.get(i), bp.get(i)) else {
            return ap.len().cmp(&bp.len());
        };
        let anum = av.parse::<u64>();
        let bnum = bv.parse::<u64>();
        let ord = match (anum, bnum) {
            (Ok(x), Ok(y)) => x.cmp(&y),
            (Ok(_), Err(_)) => Ordering::Less,
            (Err(_), Ok(_)) => Ordering::Greater,
            (Err(_), Err(_)) => av.cmp(bv),
        };
        if ord != Ordering::Equal { return ord; }
    }
    Ordering::Equal
}

#[cfg(test)]
mod semver_tests {
    use super::*;

    #[test]
    fn equal_versions() {
        assert_eq!(compare_versions("1.0.0", "1.0.0"), Ordering::Equal);
        assert_eq!(compare_versions("v1.2.3", "1.2.3"), Ordering::Equal);
        assert_eq!(compare_versions("1.2.3+build.5", "1.2.3+build.9"), Ordering::Equal);
    }

    #[test]
    fn numeric_multi_digit() {
        assert_eq!(compare_versions("1.10.0", "1.2.0"), Ordering::Greater);
        assert_eq!(compare_versions("1.2.0", "1.10.0"), Ordering::Less);
        assert_eq!(compare_versions("2.0.0", "1.99.99"), Ordering::Greater);
        assert_eq!(compare_versions("1.0.10", "1.0.9"), Ordering::Greater);
    }

    #[test]
    fn prerelease_lower_than_release() {
        assert_eq!(compare_versions("1.0.0-alpha.1", "1.0.0"), Ordering::Less);
        assert_eq!(compare_versions("1.0.0", "1.0.0-alpha.1"), Ordering::Greater);
        assert_eq!(compare_versions("v2.0.0-beta", "2.0.0"), Ordering::Less);
    }

    #[test]
    fn prerelease_ordering() {
        assert_eq!(compare_versions("1.0.0-alpha.1", "1.0.0-alpha.2"), Ordering::Less);
        assert_eq!(compare_versions("1.0.0-alpha.10", "1.0.0-alpha.2"), Ordering::Greater);
        assert_eq!(compare_versions("1.0.0-alpha", "1.0.0-beta"), Ordering::Less);
        assert_eq!(compare_versions("1.0.0-alpha.1", "1.0.0-alpha.1.1"), Ordering::Less);
        assert_eq!(compare_versions("1.0.0-1", "1.0.0-alpha"), Ordering::Less);
    }

    #[test]
    fn v_prefix_and_patch() {
        assert_eq!(compare_versions("v1.0.1", "1.0.0"), Ordering::Greater);
        assert_eq!(compare_versions("V3.1.0", "v3.0.9"), Ordering::Greater);
    }

    #[test]
    fn missing_patch_component() {
        assert_eq!(compare_versions("1.2", "1.2.0"), Ordering::Equal);
        assert_eq!(compare_versions("1.3", "1.2.9"), Ordering::Greater);
    }

    #[test]
    fn installer_url_whitelist() {
        assert!(safe_installer_url("https://github.com/betterblueblue/blue-editor/releases/download/v1.0.1/setup.exe").is_ok());
        assert!(safe_installer_url("https://objects.githubusercontent.com/github-production-release-asset/1.exe").is_ok());
        assert!(safe_installer_url("https://release-assets.githubusercontent.com/a.exe").is_ok());
        assert!(safe_installer_url("http://github.com/betterblueblue/blue-editor/setup.exe").is_err());
        assert!(safe_installer_url("https://github.com.evil.com/setup.exe").is_err());
        assert!(safe_installer_url("https://github.com@evil.com/setup.exe").is_err());
        assert!(safe_installer_url("https://github.com\\@evil.com/setup.exe").is_err());
    }
}

#[cfg(test)]
mod window_chrome_tests {
    use super::{chrome_border_color, resolve_startup_skin, rgb_to_colorref, skin_default_chrome};
    use serde_json::json;

    #[test]
    fn colorref_keeps_bgr_byte_order() {
        // COLORREF = 0x00BBGGRR：R 在最低字节，绝不与 B 颠倒
        assert_eq!(rgb_to_colorref(0x12, 0x34, 0x56), 0x0056_3412);
        assert_eq!(rgb_to_colorref(255, 0, 0), 0x0000_00FF);
        assert_eq!(rgb_to_colorref(0, 255, 0), 0x0000_FF00);
        assert_eq!(rgb_to_colorref(0, 0, 255), 0x00FF_0000);
    }

    #[test]
    fn skin_chrome_matches_builtin_themes() {
        // 新版 6 套皮肤
        assert_eq!(
            skin_default_chrome("porcelain"),
            ([0xf1, 0xf5, 0xfb], [0x13, 0x1b, 0x2e], false)
        );
        assert_eq!(
            skin_default_chrome("paper"),
            ([0xf1, 0xec, 0xe0], [0x26, 0x22, 0x1e], false)
        );
        assert_eq!(
            skin_default_chrome("editorial"),
            ([0xf2, 0xf1, 0xec], [0x11, 0x13, 0x18], false)
        );
        assert_eq!(
            skin_default_chrome("midnight"),
            ([0x10, 0x17, 0x28], [0xe7, 0xee, 0xfc], true)
        );
        assert_eq!(
            skin_default_chrome("obsidian"),
            ([0x1b, 0x1b, 0x1e], [0xe7, 0xe7, 0xeb], true)
        );
        assert_eq!(
            skin_default_chrome("dusk"),
            ([0x21, 0x1d, 0x19], [0xea, 0xe0, 0xd2], true)
        );
        // 旧版 4 套皮肤兼容映射
        assert_eq!(skin_default_chrome("nordic"), skin_default_chrome("porcelain"));
        assert_eq!(skin_default_chrome("zen"), skin_default_chrome("paper"));
        assert_eq!(skin_default_chrome("swiss"), skin_default_chrome("editorial"));
        assert_eq!(skin_default_chrome("graphite"), skin_default_chrome("obsidian"));
        // 未知皮肤回退青瓷
        assert_eq!(skin_default_chrome("unknown"), skin_default_chrome("porcelain"));
    }

    #[test]
    fn border_color_mixes_bg_and_text() {
        // 亮色按 12% 混合，暗色按 16% 混合，并输出 COLORREF 字节序
        assert_eq!(
            chrome_border_color([200, 200, 200], [100, 100, 100], false),
            rgb_to_colorref(188, 188, 188)
        );
        assert_eq!(
            chrome_border_color([0, 0, 0], [100, 200, 50], true),
            rgb_to_colorref(16, 32, 8)
        );
    }

    #[test]
    fn startup_skin_respects_theme_mode_and_defaults() {
        assert_eq!(resolve_startup_skin(&json!({}), Some(true)), "porcelain");
        assert_eq!(
            resolve_startup_skin(&json!({ "skin": "paper" }), Some(true)),
            "paper"
        );
        // 跟随系统深浅色时分别启用对应首选皮肤
        assert_eq!(
            resolve_startup_skin(&json!({ "themeMode": "system" }), Some(false)),
            "porcelain"
        );
        assert_eq!(
            resolve_startup_skin(&json!({ "themeMode": "system" }), Some(true)),
            "midnight"
        );
        assert_eq!(
            resolve_startup_skin(
                &json!({ "themeMode": "system", "lightSkin": "editorial", "darkSkin": "dusk" }),
                Some(false)
            ),
            "editorial"
        );
        assert_eq!(
            resolve_startup_skin(
                &json!({ "themeMode": "system", "lightSkin": "editorial", "darkSkin": "dusk" }),
                Some(true)
            ),
            "dusk"
        );
        // 读取不到系统深浅色时安全回退亮色首选
        assert_eq!(
            resolve_startup_skin(
                &json!({ "themeMode": "system", "lightSkin": "paper" }),
                None
            ),
            "paper"
        );
    }
}

// ---------- 版本快照内部逻辑 ----------

fn save_history_snapshot(app: &tauri::AppHandle, doc_path: &str, content: &str) {
    let Ok(dir) = history_dir(app, doc_path) else {
        return;
    };
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let idx_path = dir.join("index.json");
    let mut idx = fs::read_to_string(&idx_path)
        .ok()
        .and_then(|s| serde_json::from_str::<HistoryIndex>(&s).ok())
        .unwrap_or(HistoryIndex {
            path: doc_path.to_string(),
            snaps: Vec::new(),
        });

    if let Some(&last_ts) = idx.snaps.last() {
        if let Ok(prev) = fs::read_to_string(dir.join(format!("{last_ts}.md"))) {
            if prev == content {
                return;
            }
        }
    }

    let mut ts = now_ms();
    if let Some(&last) = idx.snaps.last() {
        if ts <= last {
            ts = last + 1;
        }
    }

    if fs::write(dir.join(format!("{ts}.md")), content).is_err() {
        return;
    }
    idx.path = doc_path.to_string();
    idx.snaps.push(ts);

    let now = now_ms();
    idx.snaps
        .retain(|&t| now.saturating_sub(t) < HIST_MAX_AGE_MS);
    if idx.snaps.len() > HIST_KEEP {
        let drop_n = idx.snaps.len() - HIST_KEEP;
        idx.snaps.drain(0..drop_n);
    }

    // 清理过期快照文件
    if let Ok(entries) = fs::read_dir(&dir) {
        for ent in entries.flatten() {
            let fname = ent.file_name().to_string_lossy().to_string();
            if let Some(stem) = fname.strip_suffix(".md") {
                if let Ok(t) = stem.parse::<u64>() {
                    if !idx.snaps.contains(&t) {
                        let _ = fs::remove_file(ent.path());
                    }
                }
            }
        }
    }
    if let Ok(json) = serde_json::to_string(&idx) {
        let _ = fs::write(idx_path, json);
    }
}

// ---------- Tauri Commands ----------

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
fn get_startup_files(state: tauri::State<'_, OpenedFilesState>) -> Vec<String> {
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

#[tauri::command]
fn read_text_file(path: String) -> Result<ReadFileResp, String> {
    let p = PathBuf::from(&path);
    if !has_ext(&p, MD_EXTS) {
        return Err("仅支持打开 Markdown / 文本文件".to_string());
    }
    let buf = fs::read(&p).map_err(|e| format!("读取文件失败: {e}"))?;
    let (raw, encoding) = decode_bytes(&buf);
    let eol = if raw.contains("\r\n") { "CRLF" } else { "LF" };
    let content = raw.replace("\r\n", "\n");
    let name = p
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("untitled.md")
        .to_string();
    Ok(ReadFileResp {
        path,
        name,
        content,
        encoding: encoding.to_string(),
        eol: eol.to_string(),
    })
}

#[tauri::command]
fn write_text_file(
    app: tauri::AppHandle,
    path: String,
    content: String,
    eol: Option<String>,
) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !has_ext(&p, MD_EXTS) {
        return Err("仅支持保存 Markdown / 文本文件".to_string());
    }
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    // 保存前为旧磁盘内容留档
    if let Ok(old) = fs::read_to_string(&p) {
        save_history_snapshot(&app, &path, &old.replace("\r\n", "\n"));
    }
    let out = if eol.as_deref() == Some("CRLF") {
        content.replace('\n', "\r\n")
    } else {
        content.clone()
    };
    fs::write(&p, out.as_bytes()).map_err(|e| format!("写入文件失败: {e}"))?;
    save_history_snapshot(&app, &path, &content);
    Ok(())
}

#[tauri::command]
fn write_binary_file(path: String, bytes: Vec<u8>) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    fs::write(&p, bytes).map_err(|e| format!("写入文件失败: {e}"))
}

#[tauri::command]
fn list_dir(dir: String) -> Result<ListDirResp, String> {
    let p = PathBuf::from(&dir);
    let mut dirs = Vec::new();
    let mut files = Vec::new();
    let entries = fs::read_dir(&p).map_err(|e| format!("读取目录失败: {e}"))?;
    for ent in entries.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" || name == "target" || name == "dist" {
            continue;
        }
        let full = ent.path();
        let full_str = full.to_string_lossy().to_string();
        if let Ok(ft) = ent.file_type() {
            if ft.is_dir() && !name.ends_with(".assets") {
                dirs.push(DirEntryItem {
                    name,
                    path: full_str,
                });
            } else if ft.is_file() && has_ext(&full, MD_EXTS) {
                files.push(DirEntryItem {
                    name,
                    path: full_str,
                });
            }
        }
    }
    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(ListDirResp {
        path: dir,
        dirs,
        files,
    })
}

#[tauri::command]
fn create_file(dir: String, name: String) -> Result<String, String> {
    let safe_name = if name.contains('.') {
        name
    } else {
        format!("{name}.md")
    };
    let p = PathBuf::from(&dir).join(&safe_name);
    if p.exists() {
        return Err("已存在同名文件".to_string());
    }
    fs::write(&p, "").map_err(|e| format!("创建文件失败: {e}"))?;
    Ok(p.to_string_lossy().to_string())
}

#[tauri::command]
fn create_dir(dir: String, name: String) -> Result<String, String> {
    let p = PathBuf::from(&dir).join(&name);
    if p.exists() {
        return Err("已存在同名文件夹".to_string());
    }
    fs::create_dir_all(&p).map_err(|e| format!("创建文件夹失败: {e}"))?;
    Ok(p.to_string_lossy().to_string())
}

#[tauri::command]
fn rename_item(app: tauri::AppHandle, from: String, new_name: String) -> Result<String, String> {
    let src = PathBuf::from(&from);
    let Some(parent) = src.parent() else {
        return Err("无效路径".to_string());
    };
    let dst = parent.join(&new_name);
    if dst.exists() {
        return Err("目标名称已存在".to_string());
    }
    fs::rename(&src, &dst).map_err(|e| format!("重命名失败: {e}"))?;
    if has_ext(&src, MD_EXTS) {
        let old_assets = assets_dir_of(&src);
        if old_assets.exists() {
            let _ = fs::rename(old_assets, assets_dir_of(&dst));
        }
        let dst_str = dst.to_string_lossy().to_string();
        if let (Ok(a), Ok(b)) = (history_dir(&app, &from), history_dir(&app, &dst_str)) {
            if a.exists() {
                let _ = fs::rename(a, b);
            }
        }
    }
    Ok(dst.to_string_lossy().to_string())
}

#[tauri::command]
fn delete_item(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if p.is_dir() {
        fs::remove_dir_all(&p).map_err(|e| format!("删除目录失败: {e}"))
    } else {
        fs::remove_file(&p).map_err(|e| format!("删除文件失败: {e}"))
    }
}

/// Rust 原生毫秒级全文件夹全文搜索
#[tauri::command]
fn search_workspace(root: String, query: String, limit: Option<usize>) -> Result<Vec<SearchHit>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let q_lower = q.to_lowercase();
    let max_hits = limit.unwrap_or(120).min(500);
    let root_path = PathBuf::from(&root);
    let mut hits = Vec::new();

    for entry in WalkDir::new(&root_path)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            !name.starts_with('.')
                && name != "node_modules"
                && name != "target"
                && name != "dist"
                && !name.ends_with(".assets")
        })
        .flatten()
    {
        if hits.len() >= max_hits {
            break;
        }
        if !entry.file_type().is_file() || !has_ext(entry.path(), MD_EXTS) {
            continue;
        }
        if entry.metadata().map(|m| m.len()).unwrap_or(0) > 2 * 1024 * 1024 {
            continue;
        }
        let Ok(buf) = fs::read(entry.path()) else {
            continue;
        };
        let (text, _) = decode_bytes(&buf);
        let full_str = entry.path().to_string_lossy().to_string();
        let name = entry.file_name().to_string_lossy().to_string();
        let rel_path = entry
            .path()
            .strip_prefix(&root_path)
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|_| name.clone());

        for (idx, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&q_lower) {
                let snippet: String = line.trim().chars().take(120).collect();
                hits.push(SearchHit {
                    path: full_str.clone(),
                    name: name.clone(),
                    rel_path: rel_path.clone(),
                    line: idx + 1,
                    snippet,
                });
                if hits.len() >= max_hits {
                    break;
                }
            }
        }
    }
    Ok(hits)
}

#[tauri::command]
fn save_asset(doc_path: String, file_name: String, bytes: Vec<u8>) -> Result<String, String> {
    let doc = PathBuf::from(&doc_path);
    let dir = assets_dir_of(&doc);
    fs::create_dir_all(&dir).map_err(|e| format!("创建图片目录失败: {e}"))?;
    let safe: String = file_name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '.' || c == '-' || c == '_' || ('\u{4e00}'..='\u{9fff}').contains(&c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let final_name = format!("{}-{}", now_ms(), if safe.is_empty() { "img.png".to_string() } else { safe });
    let dest = dir.join(&final_name);
    fs::write(&dest, bytes).map_err(|e| format!("保存图片失败: {e}"))?;
    let dir_name = dir
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("assets");
    Ok(format!("{dir_name}/{final_name}"))
}

#[tauri::command]
fn read_image_base64(path: String) -> Result<ImageBase64Resp, String> {
    let p = PathBuf::from(&path);
    if !has_ext(&p, IMG_EXTS) {
        return Err("仅允许读取图片文件".to_string());
    }
    let buf = fs::read(&p).map_err(|e| format!("读取图片失败: {e}"))?;
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => "image/png",
    };
    Ok(ImageBase64Resp {
        mime: mime.to_string(),
        base64: base64::engine::general_purpose::STANDARD.encode(buf),
    })
}

#[tauri::command]
fn history_list(app: tauri::AppHandle, doc_path: String) -> Result<Vec<HistorySnapMeta>, String> {
    let dir = history_dir(&app, &doc_path)?;
    let idx_path = dir.join("index.json");
    let Ok(raw) = fs::read_to_string(idx_path) else {
        return Ok(Vec::new());
    };
    let Ok(idx) = serde_json::from_str::<HistoryIndex>(&raw) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for ts in idx.snaps.into_iter().rev() {
        if let Ok(meta) = fs::metadata(dir.join(format!("{ts}.md"))) {
            out.push(HistorySnapMeta {
                ts,
                size: meta.len(),
            });
        }
    }
    Ok(out)
}

#[tauri::command]
fn history_read(app: tauri::AppHandle, doc_path: String, ts: u64) -> Result<String, String> {
    let dir = history_dir(&app, &doc_path)?;
    fs::read_to_string(dir.join(format!("{ts}.md"))).map_err(|e| format!("读取快照失败: {e}"))
}

#[tauri::command]
fn history_snap(app: tauri::AppHandle, doc_path: String, content: String) {
    save_history_snapshot(&app, &doc_path, &content);
}

#[tauri::command]
fn history_clear(app: tauri::AppHandle, doc_path: String) -> Result<(), String> {
    let dir = history_dir(&app, &doc_path)?;
    if dir.exists() {
        fs::remove_dir_all(dir).map_err(|e| format!("清空历史失败: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn draft_save(
    app: tauri::AppHandle,
    id: String,
    path: Option<String>,
    content: String,
) -> Result<(), String> {
    let dir = drafts_dir(&app)?;
    let safe_id: String = id.chars().filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_').collect();
    let rec = DraftRecord {
        id: safe_id.clone(),
        path,
        content,
        saved_at: now_ms(),
    };
    let json = serde_json::to_string(&rec).map_err(|e| e.to_string())?;
    fs::write(dir.join(format!("{safe_id}.json")), json).map_err(|e| e.to_string())
}

#[tauri::command]
fn draft_clear(app: tauri::AppHandle, id: String) {
    if let Ok(dir) = drafts_dir(&app) {
        let safe_id: String = id.chars().filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_').collect();
        let _ = fs::remove_file(dir.join(format!("{safe_id}.json")));
    }
}

#[tauri::command]
fn draft_list(app: tauri::AppHandle) -> Result<Vec<DraftRecord>, String> {
    let dir = drafts_dir(&app)?;
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for ent in entries.flatten() {
            if ent.path().extension().and_then(|s| s.to_str()) == Some("json") {
                if let Ok(raw) = fs::read_to_string(ent.path()) {
                    if let Ok(rec) = serde_json::from_str::<DraftRecord>(&raw) {
                        out.push(rec);
                    }
                }
            }
        }
    }
    out.sort_by_key(|d| d.saved_at);
    Ok(out)
}

#[tauri::command]
fn settings_get(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let f = settings_file(&app)?;
    match fs::read_to_string(f) {
        Ok(raw) => Ok(serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}))),
        Err(_) => Ok(serde_json::json!({})),
    }
}

#[tauri::command]
fn settings_set(app: tauri::AppHandle, patch: serde_json::Value) -> Result<(), String> {
    let f = settings_file(&app)?;
    let mut cur = fs::read_to_string(&f)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if let (Some(dst), Some(src)) = (cur.as_object_mut(), patch.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    let json = serde_json::to_string_pretty(&cur).map_err(|e| e.to_string())?;
    fs::write(f, json).map_err(|e| e.to_string())
}

// ---------- 原生窗口标题栏与皮肤同步 ----------

/// sRGB 字节还原为 Windows GDI COLORREF（0x00BBGGRR），DWM 标题栏颜色必需该字节序
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn rgb_to_colorref(r: u8, g: u8, b: u8) -> u32 {
    (u32::from(b) << 16) | (u32::from(g) << 8) | u32::from(r)
}

/// 计算与当前皮肤协调的 1px 原生窗口边框颜色（GDI COLORREF）
/// 浅色皮肤向文字方向混入 12%，深色皮肤混入 16%，避免无边框窗口出现刺眼白边或死黑边
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn chrome_border_color(bg: [u8; 3], text: [u8; 3], is_dark: bool) -> u32 {
    let ratio: u32 = if is_dark { 16 } else { 12 };
    let mix = |a: u8, b: u8| -> u8 {
        ((u32::from(a) * (100 - ratio) + u32::from(b) * ratio + 50) / 100) as u8
    };
    rgb_to_colorref(mix(bg[0], text[0]), mix(bg[1], text[1]), mix(bg[2], text[2]))
}

/// 内置六套皮肤（含旧版名称兼容映射）的顶栏默认底色 / 文字色与深浅标记，需与 src/styles/themes.css 保持一致
fn skin_default_chrome(skin: &str) -> ([u8; 3], [u8; 3], bool) {
    match skin {
        // 笺纸 / 旧版宣墨：--ui-panel #f1ece0 / --ui-text #26221e
        "paper" | "zen" => ([0xf1, 0xec, 0xe0], [0x26, 0x22, 0x1e], false),
        // 刊物 / 旧版硬蓝：--ui-panel #f2f1ec / --ui-text #111318
        "editorial" | "swiss" => ([0xf2, 0xf1, 0xec], [0x11, 0x13, 0x18], false),
        // 深靛：--ui-panel #101728 / --ui-text #e7eefc
        "midnight" => ([0x10, 0x17, 0x28], [0xe7, 0xee, 0xfc], true),
        // 玄石 / 旧版石墨：--ui-panel #1b1b1e / --ui-text #e7e7eb
        "obsidian" | "graphite" => ([0x1b, 0x1b, 0x1e], [0xe7, 0xe7, 0xeb], true),
        // 松烟：--ui-panel #211d19 / --ui-text #eae0d2
        "dusk" => ([0x21, 0x1d, 0x19], [0xea, 0xe0, 0xd2], true),
        // 青瓷 / 旧版北欧及未知值默认兜底：--ui-panel #f1f5fb / --ui-text #131b2e
        _ => ([0xf1, 0xf5, 0xfb], [0x13, 0x1b, 0x2e], false),
    }
}

/// 按设置内容与当前系统深浅主题推算启动首帧应选用的皮肤名称
fn resolve_startup_skin(settings: &serde_json::Value, system_is_dark: Option<bool>) -> String {
    let str_field = |key: &str| -> Option<String> {
        settings
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let mode = str_field("themeMode");
    if mode.as_deref() == Some("system") {
        return if system_is_dark == Some(true) {
            str_field("darkSkin").unwrap_or_else(|| "midnight".to_string())
        } else {
            str_field("lightSkin").unwrap_or_else(|| "porcelain".to_string())
        };
    }
    str_field("skin").unwrap_or_else(|| match mode.as_deref() {
        Some("dark") => str_field("darkSkin").unwrap_or_else(|| "midnight".to_string()),
        Some("light") => str_field("lightSkin").unwrap_or_else(|| "porcelain".to_string()),
        _ => "porcelain".to_string(),
    })
}

#[cfg(target_os = "windows")]
#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(
        hwnd: *mut core::ffi::c_void,
        dwattribute: u32,
        pvattribute: *const core::ffi::c_void,
        cbattribute: u32,
    ) -> i32;
}

/// 把皮肤颜色刷到原生窗口：深浅主题标记、窗口兜底底色；Windows 同步圆角、边框色与标题栏颜色
fn apply_window_chrome(window: &tauri::WebviewWindow, bg: [u8; 3], text: [u8; 3], is_dark: bool) {
    // 跨平台：Windows 与 macOS 都能据此切换深/浅色原生控件与系统菜单色调
    let _ = window.set_theme(Some(if is_dark {
        tauri::Theme::Dark
    } else {
        tauri::Theme::Light
    }));
    // 防窗口缩放 / 启动瞬间露白
    let _ = window.set_background_color(Some(tauri::window::Color(bg[0], bg[1], bg[2], 255)));

    #[cfg(target_os = "windows")]
    {
        const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
        const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
        const DWMWCP_ROUND: u32 = 2;
        const DWMWA_BORDER_COLOR: u32 = 34;
        const DWMWA_CAPTION_COLOR: u32 = 35;
        const DWMWA_TEXT_COLOR: u32 = 36;
        if let Ok(hwnd) = window.hwnd() {
            let dark: i32 = if is_dark { 1 } else { 0 };
            let corner: u32 = DWMWCP_ROUND;
            let border = chrome_border_color(bg, text, is_dark);
            let caption = rgb_to_colorref(bg[0], bg[1], bg[2]);
            let text_color = rgb_to_colorref(text[0], text[1], text[2]);
            // Win10 不支持 33/34/35/36 时返回非 0 HRESULT，静默忽略，绝不打断启动或切肤
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_USE_IMMERSIVE_DARK_MODE,
                    &dark as *const i32 as *const core::ffi::c_void,
                    std::mem::size_of::<i32>() as u32,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    &corner as *const u32 as *const core::ffi::c_void,
                    std::mem::size_of::<u32>() as u32,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_BORDER_COLOR,
                    &border as *const u32 as *const core::ffi::c_void,
                    std::mem::size_of::<u32>() as u32,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_CAPTION_COLOR,
                    &caption as *const u32 as *const core::ffi::c_void,
                    std::mem::size_of::<u32>() as u32,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_TEXT_COLOR,
                    &text_color as *const u32 as *const core::ffi::c_void,
                    std::mem::size_of::<u32>() as u32,
                );
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = text;
}

/// 前端实时采样后回传，把标题栏与当前皮肤 / 自定义 CSS 对齐
#[tauri::command]
fn sync_window_chrome(
    window: tauri::WebviewWindow,
    bg: [u8; 3],
    text: [u8; 3],
    is_dark: bool,
) -> Result<(), String> {
    apply_window_chrome(&window, bg, text, is_dark);
    Ok(())
}

// ---------- 自定义 CSS 主题 ----------

/// 校验主题 id：只允许单个安全文件名，杜绝路径穿越与非法字符
fn sanitize_theme_id(raw: &str) -> Result<String, String> {
    let mut name = raw.trim();
    if name.to_lowercase().ends_with(".css") {
        name = &name[..name.len() - 4];
    }
    let name = name.trim();
    if name.is_empty() {
        return Err("主题名称不能为空".into());
    }
    if name == "." || name == ".." {
        return Err("主题名称不合法".into());
    }
    if name.chars().count() > 64 {
        return Err("主题名称不能超过 64 个字符".into());
    }
    if name.chars().any(|c| {
        c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
    }) {
        return Err("主题名称包含非法字符".into());
    }
    Ok(name.to_string())
}

fn theme_meta(id: &str, path: &Path) -> CustomThemeMeta {
    CustomThemeMeta {
        id: id.to_string(),
        name: id.to_string(),
        path: path.to_string_lossy().to_string(),
        size: fs::metadata(path).map(|m| m.len()).unwrap_or(0),
    }
}

/// 取出主题文件路径，同时保证 id 合法且不会逃出主题目录
fn theme_file_in_dir(dir: &Path, id: &str) -> Result<PathBuf, String> {
    let safe = sanitize_theme_id(id)?;
    Ok(dir.join(format!("{safe}.css")))
}

fn themes_list_in_dir(dir: &Path) -> Result<Vec<CustomThemeMeta>, String> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for ent in entries.flatten() {
            let path = ent.path();
            if !path.is_file() || !has_ext(&path, &["css"]) {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let Ok(safe) = sanitize_theme_id(stem) else {
                continue;
            };
            out.push(theme_meta(&safe, &path));
        }
    }
    out.sort_by_key(|m| m.name.to_lowercase());
    Ok(out)
}

fn themes_read_in_dir(dir: &Path, id: &str) -> Result<String, String> {
    let path = theme_file_in_dir(dir, id)?;
    let meta = fs::metadata(&path).map_err(|_| "主题文件不存在".to_string())?;
    if meta.len() > THEME_CSS_MAX_BYTES {
        return Err("主题文件超过 512 KB 上限".into());
    }
    fs::read_to_string(&path).map_err(|e| format!("读取主题失败: {e}"))
}

fn themes_import_to_dir(dir: &Path, src: &Path) -> Result<CustomThemeMeta, String> {
    if !src.is_file() {
        return Err("源文件不存在".into());
    }
    if !has_ext(&src, &["css"]) {
        return Err("仅支持导入 .css 文件".into());
    }
    let meta = fs::metadata(&src).map_err(|e| format!("读取源文件失败: {e}"))?;
    if meta.len() > THEME_CSS_MAX_BYTES {
        return Err("主题文件超过 512 KB 上限".into());
    }
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "无法解析主题文件名".to_string())?;
    let id = sanitize_theme_id(stem)?;
    let dest = theme_file_in_dir(dir, &id)?;
    fs::copy(src, &dest).map_err(|e| format!("复制主题失败: {e}"))?;
    Ok(theme_meta(&id, &dest))
}

/// 新建示例模板；已存在时绝不覆盖用户修改
fn themes_create_template_in_dir(dir: &Path) -> Result<CustomThemeMeta, String> {
    let id = "custom-template";
    let path = theme_file_in_dir(dir, id)?;
    if !path.exists() {
        let template = r##"/* Blue Editor 自定义 CSS 主题示例（适配新版 Token 与向后兼容旧变量）
   保存到本机应用数据目录 themes/ 下即可在调色盘或设置中心选用。
   若做暗色主题，请加上 color-scheme: dark; ，界面滚动条与表单会自动切到暗色。 */
:root {
  color-scheme: light;

  /* 表面与边框 */
  --ui-bg: #fbfdff;
  --ui-panel: #f1f5fb;
  --ui-card: #ffffff;
  --ui-float: rgba(255, 255, 255, 0.88);
  --ui-border: rgba(25, 48, 94, 0.085);
  --ui-border2: rgba(25, 48, 94, 0.16);

  /* 文字与强调色 */
  --ui-text: #131b2e;
  --ui-text2: #4a5670;
  --ui-accent: #1f7a5c;
  --ui-accent-soft: rgba(31, 122, 92, 0.10);
  --ui-code-bg: #f4f7fc;

  /* 字体与圆角（同时保留 --font-body 以兼容旧版主题写法） */
  --font-ui: "Inter", "PingFang SC", "Microsoft YaHei", sans-serif;
  --font-body: var(--font-ui);
  --font-editor: var(--font-body);
  --editor-line-height: 1.85;
  --ui-radius: 8px;

  /* 可选：代码语法高亮色位（--hljs-comment / keyword / string / title / number / type / attr / punct） */
  /* --hljs-keyword: #c42b5b; */
}

/* 正文区排版：例如微调字距与行高 */
.ProseMirror {
  line-height: var(--editor-line-height, 1.85);
  letter-spacing: 0.01em;
}
"##;
        fs::write(&path, template).map_err(|e| format!("写入示例主题失败: {e}"))?;
    }
    Ok(theme_meta(id, &path))
}

#[tauri::command]
fn themes_list(app: tauri::AppHandle) -> Result<Vec<CustomThemeMeta>, String> {
    themes_list_in_dir(&themes_dir(&app)?)
}

#[tauri::command]
fn themes_read(app: tauri::AppHandle, id: String) -> Result<String, String> {
    themes_read_in_dir(&themes_dir(&app)?, &id)
}

#[tauri::command]
fn themes_import(app: tauri::AppHandle, src_path: String) -> Result<CustomThemeMeta, String> {
    themes_import_to_dir(&themes_dir(&app)?, &PathBuf::from(src_path))
}

#[tauri::command]
fn themes_create_template(app: tauri::AppHandle) -> Result<CustomThemeMeta, String> {
    themes_create_template_in_dir(&themes_dir(&app)?)
}

#[tauri::command]
fn themes_open_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = themes_dir(&app)?;
    let target = dir.to_string_lossy().to_string();
    app.opener()
        .open_path(target.clone(), None::<&str>)
        .map_err(|e| format!("打开主题目录失败: {e}"))?;
    Ok(target)
}

/// 可选 AI 写作副驾：仅在用户主动调用且已配置端点时发请求，默认完全离线
#[tauri::command]
fn ai_complete(
    endpoint: String,
    api_key: String,
    model: String,
    system_prompt: String,
    user_text: String,
) -> Result<String, String> {
    let base = endpoint.trim().trim_end_matches('/');
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err("AI 接口地址必须以 http:// 或 https:// 开头".to_string());
    }
    let url = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    };
    let body = serde_json::json!({
        "model": model,
        "temperature": 0.4,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_text }
        ]
    });

    let mut req = ureq::post(&url)
        .timeout(std::time::Duration::from_secs(45))
        .set("Content-Type", "application/json");
    if !api_key.trim().is_empty() {
        req = req.set("Authorization", &format!("Bearer {}", api_key.trim()));
    }

    let resp = req
        .send_json(body)
        .map_err(|e| format!("AI 请求失败: {e}"))?;
    let val: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 AI 返回失败: {e}"))?;
    val["choices"][0]["message"]["content"]
        .as_str()
        .map(|s| s.trim().to_string())
        .ok_or_else(|| "AI 返回内容为空".to_string())
}

/// 离屏静默导出 PDF：直接调用 Windows WebView2 原生 ICoreWebView2_7::PrintToPdf，
/// 无需 WPS/Word/Pandoc，自动关闭页眉页脚，支持 A4 与背景色保真，不弹系统打印框。
#[cfg(windows)]
async fn render_html_to_pdf(
    app: &tauri::AppHandle,
    html: String,
    output_path: String,
) -> Result<String, String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc};
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2_7,
    };
    use webview2_com::{take_pwstr, NavigationCompletedEventHandler, PrintToPdfCompletedHandler};
    use windows_core::{Interface, HSTRING, PWSTR};

    let emit_prog = |pct: u8, text: &str| {
        let _ = app.emit(
            "export:progress",
            serde_json::json!({ "percent": pct, "text": text }),
        );
    };

    emit_prog(25, "正在准备离线打印文档…");

    // 将打印版 HTML 写入临时文件，避免 NavigateToString 的 2MB 长度限制
    let stamp = now_ms();
    let tmp_name = format!("blue-editor-pdf-{stamp}.html");
    let tmp_html = std::env::temp_dir().join(&tmp_name);
    fs::write(&tmp_html, html.as_bytes()).map_err(|e| format!("写入临时打印页失败: {e}"))?;

    // 确保输出目录存在
    let out_p = PathBuf::from(&output_path);
    if let Some(parent) = out_p.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let file_url_str = format!(
        "file:///{}",
        tmp_html.to_string_lossy().replace('\\', "/")
    );
    let label = format!("pdf-worker-{stamp}");
    let blank_url: tauri::Url = "about:blank"
        .parse()
        .map_err(|e| format!("构造离屏地址失败: {e}"))?;

    emit_prog(45, "正在启动离屏排版引擎…");

    let off = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(blank_url))
        .title("Blue Editor PDF")
        .inner_size(794.0, 1123.0)
        .visible(false)
        .skip_taskbar(true)
        .decorations(false)
        .build()
        .map_err(|e| {
            let _ = fs::remove_file(&tmp_html);
            format!("创建离屏打印窗口失败: {e}")
        })?;

    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let printed = Arc::new(AtomicBool::new(false));
    let app_cb = app.clone();
    let tmp_marker = tmp_name.clone();
    let out_path_cb = output_path.clone();
    let file_url_nav = file_url_str.clone();

    let setup_res = off.with_webview(move |wv_platform| {
        let controller = wv_platform.controller();
        let env = wv_platform.environment();
        let Ok(webview) = (unsafe { controller.CoreWebView2() }) else {
            let _ = tx.send(Err("无法获取 WebView2 核心实例".to_string()));
            return;
        };

        let tx_nav = tx.clone();
        let printed_nav = printed.clone();
        let env_nav = env.clone();
        let app_nav = app_cb.clone();
        let marker = tmp_marker.clone();
        let out_for_print = out_path_cb.clone();

        let handler = NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
            let Some(wv) = sender else {
                return Ok(());
            };
            // 只响应临时打印页的加载完成，忽略 about:blank
            let mut uri_ptr = PWSTR::null();
            let cur_uri = unsafe {
                if wv.Source(&mut uri_ptr).is_ok() {
                    take_pwstr(uri_ptr)
                } else {
                    String::new()
                }
            };
            if !cur_uri.contains(&marker) {
                return Ok(());
            }
            if printed_nav.swap(true, Ordering::SeqCst) {
                return Ok(());
            }

            if let Some(a) = args {
                let mut ok_flag = windows_core::BOOL(0);
                if unsafe { a.IsSuccess(&mut ok_flag) }.is_ok() && !ok_flag.as_bool() {
                    let _ = tx_nav.send(Err("离屏打印页面加载失败".to_string()));
                    return Ok(());
                }
            }

            let _ = app_nav.emit(
                "export:progress",
                serde_json::json!({ "percent": 75, "text": "正在生成无页眉页脚 PDF…" }),
            );

            // 创建 A4 无页眉页脚打印配置
            let env6 = match env_nav.cast::<ICoreWebView2Environment6>() {
                Ok(e) => e,
                Err(e) => {
                    let _ = tx_nav.send(Err(format!("当前 WebView2 不支持打印设置: {e}")));
                    return Ok(());
                }
            };
            let settings = match unsafe { env6.CreatePrintSettings() } {
                Ok(s) => s,
                Err(e) => {
                    let _ = tx_nav.send(Err(format!("创建打印设置失败: {e}")));
                    return Ok(());
                }
            };

            unsafe {
                // 严格关闭页眉页脚，保留代码块与表格底色，标准 A4 (8.27 x 11.69 in) + 16mm 边距
                let _ = settings.SetShouldPrintHeaderAndFooter(false);
                let _ = settings.SetShouldPrintBackgrounds(true);
                let _ = settings.SetPageWidth(8.27);
                let _ = settings.SetPageHeight(11.69);
                let _ = settings.SetMarginTop(0.63);
                let _ = settings.SetMarginBottom(0.63);
                let _ = settings.SetMarginLeft(0.63);
                let _ = settings.SetMarginRight(0.63);
            }

            let wv7 = match wv.cast::<ICoreWebView2_7>() {
                Ok(w) => w,
                Err(e) => {
                    let _ = tx_nav.send(Err(format!("当前 WebView2 不支持 PrintToPdf: {e}")));
                    return Ok(());
                }
            };

            let tx_done = tx_nav.clone();
            let done_handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, is_ok| {
                match hr {
                    Ok(()) if is_ok => {
                        let _ = tx_done.send(Ok(()));
                    }
                    Ok(()) => {
                        let _ = tx_done.send(Err("PDF 写入未成功完成".to_string()));
                    }
                    Err(e) => {
                        let _ = tx_done.send(Err(format!("PDF 渲染失败: {e}")));
                    }
                }
                Ok(())
            }));

            let out_h = HSTRING::from(&out_for_print);
            if let Err(e) = unsafe { wv7.PrintToPdf(&out_h, &settings, &done_handler) } {
                let _ = tx_nav.send(Err(format!("调用 PrintToPdf 失败: {e}")));
            }
            Ok(())
        }));

        let mut token: i64 = 0;
        if let Err(e) = unsafe { webview.add_NavigationCompleted(&handler, &mut token) } {
            let _ = tx.send(Err(format!("注册打印加载回调失败: {e}")));
            return;
        }
        let url_h = HSTRING::from(&file_url_nav);
        if let Err(e) = unsafe { webview.Navigate(&url_h) } {
            let _ = tx.send(Err(format!("加载打印页面失败: {e}")));
        }
    });

    let wait_res = if let Err(e) = setup_res {
        Err(format!("访问离屏 WebView 失败: {e}"))
    } else {
        tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(Duration::from_secs(30))
                .unwrap_or_else(|_| Err("PDF 导出超时（30 秒）".to_string()))
        })
        .await
        .map_err(|e| format!("等待 PDF 导出线程异常: {e}"))?
    };

    // 无论成败立刻销毁隐藏窗口与临时文件
    let _ = off.destroy();
    let _ = fs::remove_file(&tmp_html);

    wait_res?;
    emit_prog(100, "PDF 导出完成");
    Ok(output_path)
}

#[cfg(windows)]
#[tauri::command]
async fn export_pdf(
    app: tauri::AppHandle,
    html: String,
    output_path: String,
) -> Result<String, String> {
    render_html_to_pdf(&app, html, output_path).await
}

#[cfg(not(windows))]
#[tauri::command]
async fn export_pdf(_html: String, _output_path: String) -> Result<String, String> {
    Err("当前平台暂请使用系统打印另存为 PDF".to_string())
}

// ---------- 在线更新：版本号 / GitHub Releases 检查 / 安装包下载 ----------

/// 返回当前应用版本（来自 Cargo.toml）
#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

/// 运行时校验下载 URL：仅允许 https 与 GitHub 官方域名，防止被诱导下载任意文件
fn safe_installer_url(url: &str) -> Result<(), String> {
    let lower = url.trim().to_lowercase();
    if !lower.starts_with("https://") {
        return Err("下载地址必须使用 HTTPS 安全连接".to_string());
    }
    let Some(parsed) = reqwest_like_url_host(&lower) else {
        return Err("下载地址格式无效".to_string());
    };
    const ALLOWED: &[&str] = &[
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    ];
    if !ALLOWED.iter().any(|h| parsed == *h) {
        return Err("下载地址不在 GitHub 官方域名内，已阻止".to_string());
    }
    Ok(())
}

/// 极简 URL 主机提取（仅用于白名单校验，拒绝 userinfo 与反斜杠避免解析歧义）
fn reqwest_like_url_host(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://")?;
    let authority = rest.split(&['/', '?', '#'][..]).next()?;
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return None;
    }
    let host = authority.split(':').next()?;
    if host.is_empty() { None } else { Some(host) }
}

/// 清洗安装文件名：去掉路径分隔符与危险字符，仅保留中英文、数字、点、横线、下划线
fn safe_file_name(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '.' || c == '-' || c == '_' || ('\u{4e00}'..='\u{9fff}').contains(&c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cleaned = cleaned.trim_matches(|c| c == '.' || c == '_').to_string();
    if cleaned.is_empty() {
        // 兜底文件名按平台区分，避免 macOS 下载到 .exe
        if cfg!(target_os = "macos") {
            "blue-editor.dmg".to_string()
        } else {
            "blue-editor-setup.exe".to_string()
        }
    } else {
        cleaned
    }
}

/// 按当前平台挑选最合适的安装包：(资产名, 下载地址, 字节大小)
fn pick_release_asset(
    assets: &[serde_json::Value],
    target_os: &str,
    target_arch: &str,
) -> Option<(String, String, u64)> {
    let entries: Vec<(String, String, u64)> = assets
        .iter()
        .filter_map(|a| {
            let name = a["name"].as_str()?.to_string();
            let url = a["browser_download_url"].as_str()?.to_string();
            if url.is_empty() {
                return None;
            }
            Some((name, url, a["size"].as_u64().unwrap_or(0)))
        })
        .collect();

    if target_os == "windows" {
        // Windows：*setup*.exe > *.exe > *.msi，排除 32 位与 arm64
        let usable = |n: &str| {
            let l = n.to_lowercase();
            !l.contains("x86") && !l.contains("arm64") && !l.contains("aarch64")
        };
        let exes: Vec<(String, String, u64)> = entries
            .iter()
            .filter(|e| e.0.to_lowercase().ends_with(".exe") && usable(&e.0))
            .cloned()
            .collect();
        if let Some(hit) = exes
            .iter()
            .find(|e| e.0.to_lowercase().contains("setup"))
            .or_else(|| exes.first())
        {
            return Some(hit.clone());
        }
        let msis: Vec<(String, String, u64)> = entries
            .iter()
            .filter(|e| e.0.to_lowercase().ends_with(".msi") && usable(&e.0))
            .cloned()
            .collect();
        return msis.into_iter().next();
    }

    if target_os == "macos" {
        // macOS 只挑选 .dmg；arm64 与 x86_64 各按四级优先级兜底
        let dmgs: Vec<(String, String, u64)> = entries
            .iter()
            .filter(|e| e.0.to_lowercase().ends_with(".dmg"))
            .cloned()
            .collect();
        let picked = if target_arch == "aarch64" {
            dmgs.iter()
                .find(|e| {
                    let l = e.0.to_lowercase();
                    l.contains("aarch64") || l.contains("arm64")
                })
                .or_else(|| dmgs.iter().find(|e| e.0.to_lowercase().contains("universal")))
                .or_else(|| {
                    dmgs.iter().find(|e| {
                        let l = e.0.to_lowercase();
                        !l.contains("x64") && !l.contains("x86_64") && !l.contains("intel")
                    })
                })
                .or_else(|| dmgs.first())
        } else {
            dmgs.iter()
                .find(|e| {
                    let l = e.0.to_lowercase();
                    l.contains("x64") || l.contains("x86_64") || l.contains("intel")
                })
                .or_else(|| dmgs.iter().find(|e| e.0.to_lowercase().contains("universal")))
                .or_else(|| {
                    dmgs.iter().find(|e| {
                        let l = e.0.to_lowercase();
                        !l.contains("aarch64") && !l.contains("arm64")
                    })
                })
                .or_else(|| dmgs.first())
        };
        return picked.cloned();
    }

    None
}

/// 通过 Rust 原生 ureq 检查 GitHub Releases 最新版本并按当前平台挑选安装包
#[tauri::command]
fn check_github_release(app: tauri::AppHandle) -> Result<GithubReleaseInfo, String> {
    let current = app.package_info().version.to_string();
    let url = "https://api.github.com/repos/betterblueblue/blue-editor/releases/latest";
    let agent = format!("Blue-Editor/{current}");

    let resp = ureq::get(url)
        .timeout(Duration::from_secs(10))
        .set("User-Agent", &agent)
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("无法连接 GitHub Releases: {e}"))?;
    let data: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 GitHub 返回失败: {e}"))?;

    let tag = data["tag_name"].as_str().unwrap_or("");
    let latest = if tag.is_empty() {
        data["name"].as_str().unwrap_or("").to_string()
    } else {
        tag.to_string()
    };
    let has_update = compare_versions(&latest, &current) == Ordering::Greater;

    let assets = data["assets"].as_array().cloned().unwrap_or_default();
    let preferred = pick_release_asset(&assets, std::env::consts::OS, std::env::consts::ARCH);

    Ok(GithubReleaseInfo {
        current_version: current,
        latest_version: latest,
        has_update,
        release_name: data["name"].as_str().unwrap_or("").to_string(),
        release_notes: data["body"].as_str().unwrap_or("").to_string(),
        published_at: data["published_at"].as_str().unwrap_or("").to_string(),
        html_url: data["html_url"].as_str().unwrap_or("https://github.com/betterblueblue/blue-editor/releases").to_string(),
        download_url: preferred.as_ref().map(|(_, u, _)| u.clone()),
        asset_name: preferred.as_ref().map(|(n, _, _)| n.clone()),
        asset_size: preferred.as_ref().map(|(_, _, s)| *s),
    })
}

/// 流式下载安装包并实时上报进度，完成后尝试拉起安装程序；拉起失败仍返回路径供用户手动双击
#[tauri::command]
async fn download_and_launch_installer(
    app: tauri::AppHandle,
    url: String,
    file_name: String,
) -> Result<String, String> {
    safe_installer_url(&url)?;
    let file_name = safe_file_name(&file_name);
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().home_dir())
        .unwrap_or_else(|_| std::env::temp_dir());
    let _ = fs::create_dir_all(&dir);
    let target = dir.join(&file_name);
    let part_path = dir.join(format!("{file_name}.part"));
    let agent = format!("Blue-Editor/{}", app.package_info().version);

    let progress_app = app.clone();
    let emit_progress = move |pct: u8, downloaded: u64, total: u64, text: &str| {
        let _ = progress_app.emit("update:progress", serde_json::json!({
            "percent": pct,
            "downloaded": downloaded,
            "total": total,
            "text": text,
        }));
    };

    // 放到阻塞线程执行网络与磁盘 IO，避免卡住 UI 主线程；先写 .part 原子落盘防残缺文件
    let url_bg = url.clone();
    let target_bg = target.clone();
    let part_bg = part_path.clone();
    let file_name_bg = file_name.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<u64, String> {
        emit_progress(0, 0, 0, "正在连接下载服务器…");
        let resp = ureq::get(&url_bg)
            .timeout(Duration::from_secs(120))
            .set("User-Agent", &agent)
            .call()
            .map_err(|e| format!("下载失败: {e}"))?;
        let total = resp.header("Content-Length").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
        let mut reader = resp.into_reader();
        let write_res = (|| -> Result<u64, String> {
            let mut file = fs::File::create(&part_bg).map_err(|e| format!("创建临时安装包失败: {e}"))?;
            let mut buf = [0u8; 64 * 1024];
            let mut downloaded: u64 = 0;
            let mut last_pct: u8 = 0;
            loop {
                let n = reader.read(&mut buf).map_err(|e| format!("读取下载数据失败: {e}"))?;
                if n == 0 { break; }
                file.write_all(&buf[..n]).map_err(|e| format!("写入安装包失败: {e}"))?;
                downloaded += n as u64;
                let pct = if total > 0 {
                    ((downloaded as f64 / total as f64) * 100.0).min(100.0) as u8
                } else {
                    0
                };
                // 每 1% 或每 512KB 上报一次，避免事件风暴
                if pct != last_pct || downloaded % (512 * 1024) < buf.len() as u64 {
                    last_pct = pct;
                    emit_progress(pct, downloaded, total, &format!("正在下载 {file_name_bg}…"));
                }
            }
            if downloaded == 0 {
                return Err("下载文件为空，请前往发布页手动下载".to_string());
            }
            file.flush().map_err(|e| format!("完成写入失败: {e}"))?;
            Ok(downloaded)
        })();

        let downloaded = match write_res {
            Ok(n) => n,
            Err(e) => {
                let _ = fs::remove_file(&part_bg);
                return Err(e);
            }
        };

        // Windows 下 rename 到已存在文件前先移除旧同名文件
        if target_bg.exists() {
            let _ = fs::remove_file(&target_bg);
        }
        if let Err(e) = fs::rename(&part_bg, &target_bg) {
            let _ = fs::remove_file(&part_bg);
            return Err(format!("保存安装包失败: {e}"));
        }
        emit_progress(100, downloaded, total, "下载完成，正在准备安装…");
        Ok(downloaded)
    })
    .await
    .map_err(|e| format!("下载任务异常: {e}"))??;

    // 尝试用系统默认程序拉起安装程序（NSIS 会弹出 UAC 授权）
    let launched = app.opener().open_path(target.to_string_lossy().to_string(), None::<&str>).is_ok();
    let path = target.to_string_lossy().to_string();
    if launched {
        Ok(path)
    } else {
        Ok(format!("{path}\n（已下载完成，请手动双击安装）"))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(OpenedFilesState::default())
        .setup(|app| {
            // macOS 原生菜单栏：让输入框的 Cmd+C/V/X/A/Z 与窗口操作走系统标准菜单
            #[cfg(target_os = "macos")]
            {
                use tauri::menu::{MenuBuilder, PredefinedMenuItem, SubmenuBuilder};

                let about =
                    PredefinedMenuItem::about(app, Some("关于 Blue Editor"), None)?;
                let app_menu = SubmenuBuilder::new(app, "Blue Editor")
                    .item(&about)
                    .separator()
                    .services()
                    .separator()
                    .hide()
                    .hide_others()
                    .show_all()
                    .separator()
                    .quit()
                    .build()?;
                let edit_menu = SubmenuBuilder::new(app, "编辑")
                    .undo()
                    .redo()
                    .separator()
                    .cut()
                    .copy()
                    .paste()
                    .select_all()
                    .build()?;
                let window_menu = SubmenuBuilder::new(app, "窗口")
                    .minimize()
                    .maximize()
                    .separator()
                    .close_window()
                    .build()?;
                let menu = MenuBuilder::new(app)
                    .items(&[&app_menu, &edit_menu, &window_menu])
                    .build()?;
                // 仅 macOS 挂载，Windows 保持无传统菜单栏的极简界面
                app.set_menu(menu)?;
            }

            // 分平台初始化原生窗口框架，并在启动首帧按已保存皮肤刷色避免闪白或露系统强调色
            if let Some(win) = app.get_webview_window("main") {
                // macOS 兜底确保保留原生红绿灯一体式顶栏（主配置亦在 tauri.macos.conf.json 中声明）
                #[cfg(target_os = "macos")]
                {
                    let _ = win.set_decorations(true);
                    let _ = win.set_title_bar_style(tauri::TitleBarStyle::Overlay);
                }
                // Windows 无边框窗口显式开启原生阴影与圆角（Win10 不支持圆角时由 DWM 静默忽略）
                #[cfg(target_os = "windows")]
                {
                    let _ = win.set_shadow(true);
                }

                // 注意：必须在 apply_window_chrome 覆盖窗口主题前先读取系统当前深浅模式
                let system_is_dark = win
                    .theme()
                    .ok()
                    .map(|t| matches!(t, tauri::Theme::Dark));
                let settings = settings_file(app.handle())
                    .ok()
                    .and_then(|f| fs::read_to_string(f).ok())
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
                    .unwrap_or_else(|| serde_json::json!({}));
                let skin = resolve_startup_skin(&settings, system_is_dark);
                let (bg, text, is_dark) = skin_default_chrome(&skin);
                apply_window_chrome(&win, bg, text, is_dark);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_startup_files,
            read_text_file,
            write_text_file,
            write_binary_file,
            list_dir,
            create_file,
            create_dir,
            rename_item,
            delete_item,
            search_workspace,
            save_asset,
            read_image_base64,
            history_list,
            history_read,
            history_snap,
            history_clear,
            draft_save,
            draft_clear,
            draft_list,
            settings_get,
            settings_set,
            sync_window_chrome,
            themes_list,
            themes_read,
            themes_import,
            themes_create_template,
            themes_open_dir,
            ai_complete,
            export_pdf,
            get_app_version,
            check_github_release,
            download_and_launch_installer,
        ])
        .build(tauri::generate_context!())
        .expect("启动 Blue Editor 失败");

    app.run(|app_handle, event| {
        // macOS Finder 双击 .md：冷启动阶段暂存供前端读取，前端就绪后直接事件推送不再堆积
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = event {
            let paths: Vec<String> = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .map(|p| p.to_string_lossy().to_string())
                .filter(|p| Path::new(p).is_file() && has_ext(Path::new(p), MD_EXTS))
                .collect();
            if !paths.is_empty() {
                let should_emit = if let Some(state) = app_handle.try_state::<OpenedFilesState>() {
                    if let Ok(mut inner) = state.0.lock() {
                        if inner.ready {
                            true
                        } else {
                            inner.pending.extend(paths.iter().cloned());
                            false
                        }
                    } else {
                        true
                    }
                } else {
                    true
                };
                if should_emit {
                    let _ = app_handle.emit("app:open-files", &paths);
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}

#[cfg(test)]
mod theme_tests {
    use super::{
        sanitize_theme_id, themes_create_template_in_dir, themes_import_to_dir,
        themes_list_in_dir, themes_read_in_dir, THEME_CSS_MAX_BYTES,
    };
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    /// 每个测试独占的临时目录，Drop 时自动删除，避免污染系统 tmp
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let n = SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "blue-editor-theme-test-{}-{}-{}",
                std::process::id(),
                super::now_ms(),
                n
            ));
            fs::create_dir_all(&path).unwrap();
            TempDir(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn rejects_traversal_and_illegal_names() {
        assert!(sanitize_theme_id("../etc/passwd").is_err());
        assert!(sanitize_theme_id("..\\evil").is_err());
        assert!(sanitize_theme_id("a:b").is_err());
        assert!(sanitize_theme_id("a*b?c").is_err());
        assert!(sanitize_theme_id("a|b").is_err());
        assert!(sanitize_theme_id("a<b>c").is_err());
    }

    #[test]
    fn rejects_empty_dot_and_control_chars() {
        assert!(sanitize_theme_id("").is_err());
        assert!(sanitize_theme_id("   ").is_err());
        assert!(sanitize_theme_id(".").is_err());
        assert!(sanitize_theme_id("..").is_err());
        assert!(sanitize_theme_id("a\u{0007}b").is_err());
    }

    #[test]
    fn trims_and_strips_css_suffix() {
        assert_eq!(sanitize_theme_id("  my-theme.css  ").unwrap(), "my-theme");
        assert_eq!(sanitize_theme_id("MY-THEME.CSS").unwrap(), "MY-THEME");
        assert_eq!(sanitize_theme_id("plain").unwrap(), "plain");
    }

    #[test]
    fn accepts_chinese_dash_underscore_and_limits_length() {
        assert_eq!(sanitize_theme_id("水墨_主题-01").unwrap(), "水墨_主题-01");
        assert!(sanitize_theme_id(&"字".repeat(64)).is_ok());
        assert!(sanitize_theme_id(&"字".repeat(65)).is_err());
    }

    #[test]
    fn create_template_keeps_user_edits() {
        let dir = TempDir::new();
        let meta = themes_create_template_in_dir(dir.path()).unwrap();
        assert_eq!(meta.id, "custom-template");
        assert!(meta.size > 0);

        let file = dir.path().join("custom-template.css");
        let template = fs::read_to_string(&file).unwrap();
        assert!(template.contains("--ui-accent"));
        assert!(template.contains(".ProseMirror"));

        let edited = ":root { --ui-accent: #123456; }\n";
        fs::write(&file, edited).unwrap();
        themes_create_template_in_dir(dir.path()).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), edited);
    }

    #[test]
    fn list_returns_only_css_files() {
        let dir = TempDir::new();
        fs::write(dir.path().join("alpha.css"), ":root {}").unwrap();
        fs::write(dir.path().join("beta.CSS"), ":root {}").unwrap();
        fs::write(dir.path().join("note.txt"), "ignored").unwrap();
        fs::create_dir_all(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("sub").join("nested.css"), ":root {}").unwrap();

        let list = themes_list_in_dir(dir.path()).unwrap();
        let ids: Vec<_> = list.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["alpha", "beta"]);
        assert!(list.iter().all(|m| m.size > 0));
    }

    #[test]
    fn read_returns_content_and_rejects_oversized_css() {
        let dir = TempDir::new();
        fs::write(dir.path().join("plain.css"), ":root { --ui-accent: #123456; }").unwrap();
        assert_eq!(
            themes_read_in_dir(dir.path(), "plain").unwrap(),
            ":root { --ui-accent: #123456; }"
        );

        let big = dir.path().join("big.css");
        fs::write(&big, vec![b'a'; (THEME_CSS_MAX_BYTES + 1) as usize]).unwrap();
        let err = themes_read_in_dir(dir.path(), "big").unwrap_err();
        assert!(err.contains("512 KB"), "unexpected error: {err}");
    }

    #[test]
    fn import_copies_css_and_rejects_invalid_sources() {
        let dir = TempDir::new();
        let incoming = dir.path().join("incoming");
        fs::create_dir_all(&incoming).unwrap();

        let src = incoming.join("imported.css");
        fs::write(&src, ":root { --ui-accent: #abcdef; }").unwrap();
        let meta = themes_import_to_dir(dir.path(), &src).unwrap();
        assert_eq!(meta.id, "imported");
        assert_eq!(
            fs::read_to_string(dir.path().join("imported.css")).unwrap(),
            ":root { --ui-accent: #abcdef; }"
        );

        let txt = incoming.join("note.txt");
        fs::write(&txt, "not css").unwrap();
        assert!(themes_import_to_dir(dir.path(), &txt).is_err());

        let big = incoming.join("huge.css");
        fs::write(&big, vec![b'a'; (THEME_CSS_MAX_BYTES + 1) as usize]).unwrap();
        let err = match themes_import_to_dir(dir.path(), &big) {
            Ok(_) => panic!("oversized theme should be rejected"),
            Err(err) => err,
        };
        assert!(err.contains("512 KB"), "unexpected error: {err}");

        assert!(themes_import_to_dir(dir.path(), &incoming.join("missing.css")).is_err());
    }
}

#[cfg(test)]
mod release_asset_tests {
    use super::pick_release_asset;
    use serde_json::json;

    fn assets(names: &[&str]) -> Vec<serde_json::Value> {
        names
            .iter()
            .map(|n| {
                json!({
                    "name": n,
                    "browser_download_url": format!(
                        "https://github.com/betterblueblue/blue-editor/releases/download/v1.0.3/{n}"
                    ),
                    "size": 1024,
                })
            })
            .collect()
    }

    #[test]
    fn windows_prefers_setup_exe() {
        let list = assets(&[
            "Blue-Editor_1.0.3_x64.msi",
            "Blue-Editor_1.0.3_x64.exe",
            "Blue-Editor_1.0.3_x64-setup.exe",
        ]);
        let picked = pick_release_asset(&list, "windows", "x86_64").unwrap();
        assert_eq!(picked.0, "Blue-Editor_1.0.3_x64-setup.exe");
        assert_eq!(picked.2, 1024);
    }

    #[test]
    fn windows_skips_x86_and_arm64() {
        let list = assets(&[
            "Blue-Editor_1.0.3_x86-setup.exe",
            "Blue-Editor_1.0.3_arm64-setup.exe",
            "Blue-Editor_1.0.3_x64.msi",
        ]);
        assert_eq!(
            pick_release_asset(&list, "windows", "x86_64").unwrap().0,
            "Blue-Editor_1.0.3_x64.msi"
        );
    }

    #[test]
    fn macos_arm64_prefers_apple_silicon() {
        let list = assets(&[
            "Blue-Editor_1.0.3_x64.dmg",
            "Blue-Editor_1.0.3_universal.dmg",
            "Blue-Editor_1.0.3_aarch64.dmg",
        ]);
        assert_eq!(
            pick_release_asset(&list, "macos", "aarch64").unwrap().0,
            "Blue-Editor_1.0.3_aarch64.dmg"
        );
    }

    #[test]
    fn macos_arm64_falls_back_to_universal() {
        let list = assets(&[
            "Blue-Editor_1.0.3_x64.dmg",
            "Blue-Editor_1.0.3_universal.dmg",
        ]);
        assert_eq!(
            pick_release_asset(&list, "macos", "aarch64").unwrap().0,
            "Blue-Editor_1.0.3_universal.dmg"
        );
    }

    #[test]
    fn macos_x64_prefers_intel_build() {
        let list = assets(&[
            "Blue-Editor_1.0.3_aarch64.dmg",
            "Blue-Editor_1.0.3_universal.dmg",
            "Blue-Editor_1.0.3_x64.dmg",
        ]);
        assert_eq!(
            pick_release_asset(&list, "macos", "x86_64").unwrap().0,
            "Blue-Editor_1.0.3_x64.dmg"
        );
    }

    #[test]
    fn macos_x64_falls_back_to_universal() {
        let list = assets(&[
            "Blue-Editor_1.0.3_aarch64.dmg",
            "Blue-Editor_1.0.3_universal.dmg",
        ]);
        assert_eq!(
            pick_release_asset(&list, "macos", "x86_64").unwrap().0,
            "Blue-Editor_1.0.3_universal.dmg"
        );
    }

    #[test]
    fn macos_ignores_non_dmg_assets() {
        let list = assets(&[
            "Blue-Editor_1.0.3_aarch64.app.tar.gz",
            "Blue-Editor_1.0.3_aarch64.dmg",
        ]);
        assert_eq!(
            pick_release_asset(&list, "macos", "aarch64").unwrap().0,
            "Blue-Editor_1.0.3_aarch64.dmg"
        );
    }

    #[test]
    fn unknown_platform_and_empty_assets_return_none() {
        assert!(pick_release_asset(&[], "linux", "x86_64").is_none());
        assert!(pick_release_asset(&[], "macos", "aarch64").is_none());
    }
}
