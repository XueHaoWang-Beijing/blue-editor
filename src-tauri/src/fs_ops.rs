// 文件读写、目录浏览与图片资源

use base64::Engine;
use encoding_rs::{GBK, UTF_16BE, UTF_16LE};
use std::fs;
use std::path::PathBuf;
use tauri::Manager;

use crate::common::{
    assets_dir_of, has_ext, history_dir, now_ms, DirEntryItem, ImageBase64Resp, ListDirResp,
    ReadFileResp, IMG_EXTS, MD_EXTS,
};
use crate::snapshots::save_history_snapshot;
use crate::watcher::FileWatcherState;

/// 按 BOM 与编码特征探测并解码：UTF-8 / UTF-16 / GBK(GB18030 兼容子集)
pub fn decode_bytes(buf: &[u8]) -> (String, &'static str) {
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

#[tauri::command]
pub fn read_text_file(path: String) -> Result<ReadFileResp, String> {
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
pub fn write_text_file(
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
    // 写盘前后都登记内部写入，避免自己的保存触发外部变更提示
    if let Some(watcher) = app.try_state::<FileWatcherState>() {
        watcher.mark_internal_write(&p);
    }
    fs::write(&p, out.as_bytes()).map_err(|e| format!("写入文件失败: {e}"))?;
    if let Some(watcher) = app.try_state::<FileWatcherState>() {
        watcher.mark_internal_write(&p);
    }
    save_history_snapshot(&app, &path, &content);
    Ok(())
}

#[tauri::command]
pub fn write_binary_file(path: String, bytes: Vec<u8>) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    fs::write(&p, bytes).map_err(|e| format!("写入文件失败: {e}"))
}

#[tauri::command]
pub fn list_dir(dir: String) -> Result<ListDirResp, String> {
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
pub fn create_file(dir: String, name: String) -> Result<String, String> {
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
pub fn create_dir(dir: String, name: String) -> Result<String, String> {
    let p = PathBuf::from(&dir).join(&name);
    if p.exists() {
        return Err("已存在同名文件夹".to_string());
    }
    fs::create_dir_all(&p).map_err(|e| format!("创建文件夹失败: {e}"))?;
    Ok(p.to_string_lossy().to_string())
}

#[tauri::command]
pub fn rename_item(app: tauri::AppHandle, from: String, new_name: String) -> Result<String, String> {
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
pub fn delete_item(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if p.is_dir() {
        fs::remove_dir_all(&p).map_err(|e| format!("删除目录失败: {e}"))
    } else {
        fs::remove_file(&p).map_err(|e| format!("删除文件失败: {e}"))
    }
}

#[tauri::command]
pub fn save_asset(doc_path: String, file_name: String, bytes: Vec<u8>) -> Result<String, String> {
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
pub async fn read_image_base64(path: String) -> Result<ImageBase64Resp, String> {
    let p = PathBuf::from(&path);
    if !has_ext(&p, IMG_EXTS) {
        return Err("仅允许读取图片文件".to_string());
    }
    // 大图读取与编码放到阻塞线程，避免卡住界面
    tauri::async_runtime::spawn_blocking(move || -> Result<ImageBase64Resp, String> {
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
    })
    .await
    .map_err(|e| format!("读取图片任务异常: {e}"))?
}
