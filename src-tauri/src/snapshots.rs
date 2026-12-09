// 版本时光机（历史快照）与草稿箱

use std::fs;

use crate::common::{
    drafts_dir, history_dir, now_ms, DraftRecord, HistoryIndex, HistorySnapMeta, HIST_KEEP,
    HIST_MAX_AGE_MS,
};

/// 为一份文档追加一次快照：内容与上一份相同则跳过，超期 / 超量自动清理
pub fn save_history_snapshot(app: &tauri::AppHandle, doc_path: &str, content: &str) {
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

#[tauri::command]
pub async fn history_list(
    app: tauri::AppHandle,
    doc_path: String,
) -> Result<Vec<HistorySnapMeta>, String> {
    let dir = history_dir(&app, &doc_path)?;
    // 索引读取与文件校验放到阻塞线程，避免历史记录较多时卡住界面
    tauri::async_runtime::spawn_blocking(move || {
        let idx_path = dir.join("index.json");
        let Ok(raw) = fs::read_to_string(idx_path) else {
            return Vec::new();
        };
        let Ok(idx) = serde_json::from_str::<HistoryIndex>(&raw) else {
            return Vec::new();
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
        out
    })
    .await
    .map_err(|e| format!("读取历史任务异常: {e}"))
}

#[tauri::command]
pub fn history_read(app: tauri::AppHandle, doc_path: String, ts: u64) -> Result<String, String> {
    let dir = history_dir(&app, &doc_path)?;
    fs::read_to_string(dir.join(format!("{ts}.md"))).map_err(|e| format!("读取快照失败: {e}"))
}

#[tauri::command]
pub fn history_snap(app: tauri::AppHandle, doc_path: String, content: String) {
    save_history_snapshot(&app, &doc_path, &content);
}

#[tauri::command]
pub fn history_clear(app: tauri::AppHandle, doc_path: String) -> Result<(), String> {
    let dir = history_dir(&app, &doc_path)?;
    if dir.exists() {
        fs::remove_dir_all(dir).map_err(|e| format!("清空历史失败: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn draft_save(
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
pub fn draft_clear(app: tauri::AppHandle, id: String) {
    if let Ok(dir) = drafts_dir(&app) {
        let safe_id: String = id.chars().filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_').collect();
        let _ = fs::remove_file(dir.join(format!("{safe_id}.json")));
    }
}

#[tauri::command]
pub fn draft_list(app: tauri::AppHandle) -> Result<Vec<DraftRecord>, String> {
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
