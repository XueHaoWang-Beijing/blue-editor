// 外部文件变更监听：按父目录引用计数注册，兼容编辑器“先写临时文件再改名”的保存方式

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::common::now_ms;

/// 外部工具一次保存往往连发多条事件，按路径合并的防抖窗口
const DEBOUNCE_MS: u64 = 250;
/// 自己写盘后抑制事件的时间窗口
const INTERNAL_WRITE_SUPPRESS_MS: u64 = 1500;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalFileChangedEvent {
    /// 前端调用 watch_file 时传入的原始路径，便于直接匹配已打开的标签页
    pub path: String,
    /// "modified" 或 "removed"
    pub kind: String,
    /// 毫秒时间戳
    pub timestamp: u64,
}

type Sink = Arc<dyn Fn(ExternalFileChangedEvent) + Send + Sync>;

#[derive(Clone)]
struct WatchedFile {
    /// 注册时前端传入的原始路径
    display: String,
    /// 用于判断文件当前是否存在的真实路径
    fs_path: PathBuf,
}

#[derive(Default)]
struct Shared {
    /// 父目录键 -> (真实父目录, 文件名键 -> 监听信息)
    dirs: HashMap<String, (PathBuf, HashMap<String, WatchedFile>)>,
    /// 文件键 -> 内部写入抑制截止时间
    suppress: HashMap<String, Instant>,
}

impl Shared {
    fn locate(&self, file_key: &str) -> Option<(String, String)> {
        for (dir_key, (_, files)) in self.dirs.iter() {
            let prefix = format!("{dir_key}/");
            if let Some(name) = file_key.strip_prefix(&prefix) {
                if files.contains_key(name) {
                    return Some((dir_key.clone(), name.to_string()));
                }
            }
        }
        None
    }

    fn locate_by_display(&self, path: &str) -> Option<(String, String)> {
        let target = normalize_path_text(Path::new(path));
        for (dir_key, (_, files)) in self.dirs.iter() {
            for (name, file) in files {
                if normalize_path_text(Path::new(&file.display)) == target {
                    return Some((dir_key.clone(), name.clone()));
                }
            }
        }
        None
    }
}

struct Inner {
    watcher: Option<RecommendedWatcher>,
    shared: Arc<Mutex<Shared>>,
}

/// 注册进 tauri::Builder::manage 的全局监听状态
pub struct FileWatcherState {
    inner: Mutex<Inner>,
}

impl Default for FileWatcherState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Inner {
                watcher: None,
                shared: Arc::new(Mutex::new(Shared::default())),
            }),
        }
    }
}

/// 统一路径文本：去掉 Windows 扩展前缀、统一分隔符，Windows 下忽略大小写
fn normalize_path_text(p: &Path) -> String {
    let raw = p.to_string_lossy();
    let trimmed = raw.strip_prefix(r"\\?\").unwrap_or(raw.as_ref());
    let unified = trimmed.replace('\\', "/");
    if cfg!(windows) {
        unified.to_lowercase()
    } else {
        unified
    }
}

/// 文件键：父目录规范化 + 文件名（Windows 忽略大小写）
fn file_key_of(p: &Path) -> String {
    let parent = p.parent().unwrap_or_else(|| Path::new(""));
    let dir_key = match fs::canonicalize(parent) {
        Ok(c) => normalize_path_text(&c),
        Err(_) => normalize_path_text(parent),
    };
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let name_key = if cfg!(windows) {
        name.to_lowercase()
    } else {
        name
    };
    format!("{dir_key}/{name_key}")
}

impl FileWatcherState {
    fn lock_inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn shared_arc(&self) -> Arc<Mutex<Shared>> {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .shared
            .clone()
    }

    /// 登记一次内部写入：在短时间内抑制该路径的外部变更事件，防止自己保存触发提示
    pub fn mark_internal_write(&self, path: &Path) {
        let key = file_key_of(path);
        let shared = self.shared_arc();
        let mut shared = shared.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        shared.suppress.retain(|_, until| *until > now);
        shared.suppress.insert(
            key,
            now + Duration::from_millis(INTERNAL_WRITE_SUPPRESS_MS),
        );
    }

    fn watch_impl(&self, path: &str, sink: Sink) -> Result<(), String> {
        let p = PathBuf::from(path);
        let parent_raw = p
            .parent()
            .filter(|d| !d.as_os_str().is_empty())
            .ok_or_else(|| "无效文件路径".to_string())?;
        if !parent_raw.is_dir() {
            return Err("文件所在目录不存在".to_string());
        }
        let parent = fs::canonicalize(parent_raw).map_err(|e| format!("解析文件目录失败: {e}"))?;
        let dir_key = normalize_path_text(&parent);
        let file_name = p
            .file_name()
            .ok_or_else(|| "无效文件路径".to_string())?
            .to_string_lossy()
            .to_string();
        let name_key = if cfg!(windows) {
            file_name.to_lowercase()
        } else {
            file_name.clone()
        };

        let mut guard = self.lock_inner();
        if guard.watcher.is_none() {
            guard.start_watcher(sink)?;
        }

        let dir_known = {
            let shared = guard.shared.lock().unwrap_or_else(|e| e.into_inner());
            shared.dirs.contains_key(&dir_key)
        };
        if !dir_known {
            guard
                .watcher
                .as_mut()
                .ok_or_else(|| "监听器未初始化".to_string())?
                .watch(&parent, RecursiveMode::NonRecursive)
                .map_err(|e| format!("监听目录失败: {e}"))?;
        }

        let mut shared = guard.shared.lock().unwrap_or_else(|e| e.into_inner());
        let entry = shared
            .dirs
            .entry(dir_key)
            .or_insert_with(|| (parent.clone(), HashMap::new()));
        entry.1.insert(
            name_key,
            WatchedFile {
                display: path.to_string(),
                fs_path: parent.join(&file_name),
            },
        );
        Ok(())
    }

    fn unwatch_impl(&self, path: &str) -> Result<(), String> {
        let key = file_key_of(Path::new(path));
        let mut guard = self.lock_inner();
        let located = {
            let shared = guard.shared.lock().unwrap_or_else(|e| e.into_inner());
            shared
                .locate(&key)
                .or_else(|| shared.locate_by_display(path))
        };
        let Some((dir_key, name_key)) = located else {
            return Ok(());
        };

        let removed_dir = {
            let mut shared = guard.shared.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((dir_path, files)) = shared.dirs.get_mut(&dir_key) {
                files.remove(&name_key);
                if files.is_empty() {
                    let dir_path = dir_path.clone();
                    shared.dirs.remove(&dir_key);
                    Some(dir_path)
                } else {
                    None
                }
            } else {
                None
            }
        };

        if let Some(dir_path) = removed_dir {
            if let Some(watcher) = guard.watcher.as_mut() {
                let _ = watcher.unwatch(&dir_path);
            }
            let empty = guard
                .shared
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .dirs
                .is_empty();
            if empty {
                // 释放监听器，分发改线程随通道断开自动退出
                guard.watcher = None;
            }
        }
        Ok(())
    }

    #[cfg(test)]
    fn is_suppressed(&self, path: &Path) -> bool {
        let key = file_key_of(path);
        let shared = self.shared_arc();
        let mut shared = shared.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        shared.suppress.retain(|_, until| *until > now);
        shared.suppress.contains_key(&key)
    }
}

impl Inner {
    fn start_watcher(&mut self, sink: Sink) -> Result<(), String> {
        if self.watcher.is_some() {
            return Ok(());
        }
        let (tx, rx): (Sender<notify::Result<Event>>, Receiver<notify::Result<Event>>) =
            channel();
        let watcher = RecommendedWatcher::new(
            move |res| {
                let _ = tx.send(res);
            },
            notify::Config::default(),
        )
        .map_err(|e| format!("初始化文件监听失败: {e}"))?;
        let shared = self.shared.clone();
        std::thread::spawn(move || dispatcher_loop(sink, shared, rx));
        self.watcher = Some(watcher);
        Ok(())
    }
}

/// 分发改线程：收集事件、按路径防抖，再查询是否存在并推送前端
fn dispatcher_loop(sink: Sink, shared: Arc<Mutex<Shared>>, rx: Receiver<notify::Result<Event>>) {
    let debounce = Duration::from_millis(DEBOUNCE_MS);
    let mut pending: HashMap<String, Instant> = HashMap::new();
    loop {
        match rx.recv_timeout(Duration::from_millis(40)) {
            Ok(Ok(event)) => {
                let now = Instant::now();
                for key in matching_file_keys(&shared, &event.paths) {
                    pending.insert(key, now);
                }
            }
            Ok(Err(_)) => {}
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }

        let now = Instant::now();
        let ready: Vec<String> = pending
            .iter()
            .filter(|(_, seen)| now.duration_since(**seen) >= debounce)
            .map(|(key, _)| key.clone())
            .collect();
        for key in ready {
            pending.remove(&key);
            emit_for_key(&sink, &shared, &key);
        }
    }
}

/// 把一条文件系统事件映射到已注册的文件键（同时兼容事件落在父目录本身的情况）
fn matching_file_keys(shared: &Arc<Mutex<Shared>>, paths: &[PathBuf]) -> Vec<String> {
    let guard = shared.lock().unwrap_or_else(|e| e.into_inner());
    let mut out = Vec::new();
    for path in paths {
        // 事件路径就是被监听的父目录：该目录下所有已注册文件都视为可能变化
        let self_key = normalize_path_text(path);
        if let Some((_, files)) = guard.dirs.get(&self_key) {
            out.extend(files.keys().map(|name| format!("{self_key}/{name}")));
            continue;
        }

        let Some(parent) = path.parent() else {
            continue;
        };
        let dir_key = match fs::canonicalize(parent) {
            Ok(c) => normalize_path_text(&c),
            Err(_) => normalize_path_text(parent),
        };
        let Some((_, files)) = guard.dirs.get(&dir_key) else {
            continue;
        };
        let Some(name) = path.file_name() else {
            continue;
        };
        let name = name.to_string_lossy().to_string();
        let name_key = if cfg!(windows) {
            name.to_lowercase()
        } else {
            name
        };
        if files.contains_key(&name_key) {
            out.push(format!("{dir_key}/{name_key}"));
        }
    }
    out.sort();
    out.dedup();
    out
}

fn emit_for_key(sink: &Sink, shared: &Arc<Mutex<Shared>>, key: &str) {
    let (display, fs_path, suppressed) = {
        let mut guard = shared.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        guard.suppress.retain(|_, until| *until > now);
        let suppressed = guard.suppress.contains_key(key);
        let mut found = None;
        for (dir_key, (_, files)) in guard.dirs.iter() {
            let prefix = format!("{dir_key}/");
            if let Some(name) = key.strip_prefix(&prefix) {
                if let Some(file) = files.get(name) {
                    found = Some((file.display.clone(), file.fs_path.clone()));
                    break;
                }
            }
        }
        match found {
            Some((display, fs_path)) => (display, fs_path, suppressed),
            None => return,
        }
    };

    if suppressed {
        return;
    }
    let kind = if fs::metadata(&fs_path).is_ok() {
        "modified"
    } else {
        "removed"
    };
    sink(ExternalFileChangedEvent {
        path: display,
        kind: kind.to_string(),
        timestamp: now_ms(),
    });
}

#[tauri::command]
pub fn watch_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, FileWatcherState>,
    path: String,
) -> Result<(), String> {
    use tauri::Emitter;
    let sink: Sink = Arc::new(move |event| {
        let _ = app.emit("file-external-changed", event);
    });
    state.watch_impl(&path, sink)
}

#[tauri::command]
pub fn unwatch_file(
    state: tauri::State<'_, FileWatcherState>,
    path: String,
) -> Result<(), String> {
    state.unwatch_impl(&path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let n = SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "blue-editor-watcher-test-{}-{}-{}",
                std::process::id(),
                now_ms(),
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
    fn internal_write_is_suppressed_temporarily() {
        let dir = TempDir::new();
        let file = dir.path().join("self-save.md");
        fs::write(&file, "v1").unwrap();

        let state = FileWatcherState::default();
        state.mark_internal_write(&file);
        assert!(state.is_suppressed(&file), "写盘后应立即抑制自身事件");

        std::thread::sleep(Duration::from_millis(INTERNAL_WRITE_SUPPRESS_MS + 100));
        assert!(!state.is_suppressed(&file), "抑制窗口过期后应恢复事件");
    }

    #[test]
    fn parent_dir_is_shared_and_released() {
        let dir = TempDir::new();
        let a = dir.path().join("a.md");
        let b = dir.path().join("b.md");
        fs::write(&a, "a").unwrap();
        fs::write(&b, "b").unwrap();
        let a_str = a.to_string_lossy().to_string();
        let b_str = b.to_string_lossy().to_string();

        let state = FileWatcherState::default();
        let sink: Sink = Arc::new(|_| {});
        state.watch_impl(&a_str, sink.clone()).unwrap();
        state.watch_impl(&b_str, sink.clone()).unwrap();
        // 同一文件重复注册不应增加计数
        state.watch_impl(&a_str, sink).unwrap();

        {
            let guard = state.lock_inner();
            let shared = guard.shared.lock().unwrap();
            assert_eq!(shared.dirs.len(), 1, "同一父目录只监听一次");
            let (_, files) = shared.dirs.values().next().unwrap();
            assert_eq!(files.len(), 2);
            assert!(guard.watcher.is_some());
        }

        state.unwatch_impl(&a_str).unwrap();
        {
            let guard = state.lock_inner();
            let shared = guard.shared.lock().unwrap();
            assert_eq!(shared.dirs.len(), 1, "目录下仍有文件时保持监听");
        }

        state.unwatch_impl(&b_str).unwrap();
        {
            let guard = state.lock_inner();
            let shared = guard.shared.lock().unwrap();
            assert!(shared.dirs.is_empty(), "最后一个文件移除后应清理目录");
            assert!(guard.watcher.is_none(), "无监听文件时释放底层 watcher");
        }
    }

    #[test]
    fn external_write_emits_change_event() {
        let dir = TempDir::new();
        let file = dir.path().join("watched.md");
        fs::write(&file, "v0").unwrap();
        let registered = file.to_string_lossy().to_string();

        let state = FileWatcherState::default();
        let (tx, rx) = channel::<ExternalFileChangedEvent>();
        let sink: Sink = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        state.watch_impl(&registered, sink).unwrap();

        // 不同平台文件系统事件到达时间有差异，重试写入直到收到通知
        let mut received = None;
        for round in 0..10 {
            std::thread::sleep(Duration::from_millis(150));
            fs::write(&file, format!("v{round}")).unwrap();
            if let Ok(event) = rx.recv_timeout(Duration::from_millis(700)) {
                received = Some(event);
                break;
            }
        }

        let event = received.expect("外部修改应触发 file-external-changed 事件");
        assert_eq!(event.kind, "modified");
        assert_eq!(event.path, registered);
        assert!(event.timestamp > 0);
    }
}
