// 在线更新：版本比较、GitHub Releases 检查与安装包下载

use std::cmp::Ordering;
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::common::GithubReleaseInfo;

// ---------- SemVer 版本比较 ----------

/// 拆解版本段：数字段与预发布段分开，预发布按 SemVer 规则逐段比较
/// 支持 v 前缀、多位数（1.10.0 > 1.2.0）、-alpha.1 低于正式版
pub fn parse_version(v: &str) -> Option<(Vec<u64>, Vec<String>)> {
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
pub fn compare_versions(a: &str, b: &str) -> Ordering {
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

/// 返回当前应用版本（来自 Cargo.toml）
#[tauri::command]
pub fn get_app_version(app: tauri::AppHandle) -> String {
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
pub fn pick_release_asset(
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
pub async fn check_github_release(app: tauri::AppHandle) -> Result<GithubReleaseInfo, String> {
    let current = app.package_info().version.to_string();
    // 网络请求放到阻塞线程，避免检查更新时卡住 UI
    tauri::async_runtime::spawn_blocking(move || {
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
    })
    .await
    .map_err(|e| format!("检查更新任务异常: {e}"))?
}

/// 流式下载安装包并实时上报进度，完成后尝试拉起安装程序；拉起失败仍返回路径供用户手动双击
#[tauri::command]
pub async fn download_and_launch_installer(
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

#[cfg(test)]
mod semver_tests {
    use super::{compare_versions, safe_installer_url};
    use std::cmp::Ordering;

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
