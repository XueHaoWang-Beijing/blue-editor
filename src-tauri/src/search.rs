// 工作区全文检索

use std::fs;
use std::path::PathBuf;
use walkdir::WalkDir;

use crate::common::{has_ext, SearchHit, MD_EXTS};
use crate::fs_ops::decode_bytes;

/// Rust 原生毫秒级全文件夹全文搜索
#[tauri::command]
pub fn search_workspace(root: String, query: String, limit: Option<usize>) -> Result<Vec<SearchHit>, String> {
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
