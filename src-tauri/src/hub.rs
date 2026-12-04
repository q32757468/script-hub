use crate::{
    model::*,
    process::{self, Process},
    storage::{Store, atomic_copy, atomic_write},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const MAX_LOG: usize = 10 * 1024 * 1024;
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub task_id: String,
    pub task_name: String,
    pub snapshot: Task,
    pub preview: PreviewRecord,
    pub status: String,
    pub started_at: u64,
    pub ended_at: Option<u64>,
    pub exit_code: Option<i32>,
    pub pid: Option<u32>,
    pub message: Option<String>,
    #[serde(default)]
    pub truncated: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewRecord {
    pub command: String,
    pub working_directory: String,
    pub environment: std::collections::BTreeMap<String, String>,
}
impl From<&Preview> for PreviewRecord {
    fn from(p: &Preview) -> Self {
        Self {
            command: p.command.clone(),
            working_directory: p.working_directory.clone(),
            environment: p.environment.clone(),
        }
    }
}
pub fn active(status: &str) -> bool {
    matches!(status, "starting" | "running" | "stopping" | "abnormal")
}

struct Control {
    stop: AtomicBool,
}
pub struct Hub {
    pub store: Store,
    pub config: Config,
    pub config_error: Option<String>,
    pub runtime_error: Option<String>,
    pub app_error: Option<String>,
    pub runs: Vec<Run>,
    runtime_loaded: bool,
    controls: HashMap<String, Arc<Control>>,
    pub shutting_down: bool,
}
#[derive(Clone)]
pub struct Shared(pub Arc<Mutex<Hub>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub config: Config,
    pub files: Vec<ImportedFile>,
    pub config_error: Option<String>,
    pub runtime_error: Option<String>,
    pub app_error: Option<String>,
    pub root: String,
    pub runs: Vec<Run>,
}

impl Hub {
    pub fn open(root: PathBuf) -> Result<Self> {
        let mut store = Store::new(root)?;
        let (config, config_error) = match store.load() {
            Ok(c) => (c, None),
            Err(e) => (Config::default(), Some(e)),
        };
        let (runs, runtime_error) = match fs::read(store.root.join("runs.json")) {
            Ok(v) => match serde_json::from_slice::<Vec<Run>>(&v) {
                Ok(runs) if valid_runs(&runs) => (runs, None),
                _ => (vec![], Some("运行状态文件损坏。为防止重复执行，已阻止启动；请检查 runs.json 和遗留进程后重启应用。".into())),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (vec![], None),
            Err(e) => (vec![], Some(format!("无法读取运行状态：{e}"))),
        };
        let runtime_loaded = runtime_error.is_none();
        let mut hub = Self {
            store,
            config,
            config_error,
            runtime_error,
            app_error: None,
            runs,
            runtime_loaded,
            controls: HashMap::new(),
            shutting_down: false,
        };
        for run in &mut hub.runs {
            if active(&run.status) {
                match process::locate_orphan(run.pid, &run.id) {
                    Ok(None) => {
                        run.status = "interrupted".into();
                        run.ended_at = Some(now());
                        run.message = Some("上次软件异常退出，旧运行实例已结束".into());
                    }
                    other => {
                        if let Ok(Some(pid)) = &other {
                            run.pid = Some(*pid);
                        }
                        run.status = "abnormal".into();
                        run.message = Some(format!(
                            "可能存在遗留进程，请清理并核查后再运行。{}",
                            other.err().unwrap_or_default()
                        ));
                    }
                }
            }
        }
        if hub.runtime_error.is_none() {
            hub.persist()?;
        }
        Ok(hub)
    }
    pub fn snapshot(&self) -> Result<Snapshot> {
        Ok(Snapshot {
            config: self.config.clone(),
            files: list_files(&self.store.root)?,
            config_error: self.config_error.clone(),
            runtime_error: self.runtime_error.clone(),
            app_error: self.app_error.clone(),
            root: self.store.root.to_string_lossy().into(),
            runs: self.runs.clone(),
        })
    }
    pub fn persist(&mut self) -> Result<()> {
        if !self.runtime_loaded {
            return Err("运行状态未有效加载，保留原文件；请检查后重启应用".into());
        }
        let result = atomic_write(
            &self.store.root.join("runs.json"),
            &serde_json::to_vec_pretty(&self.runs).map_err(|e| e.to_string())?,
        );
        if let Err(e) = &result {
            self.runtime_error = Some(format!("运行状态保存失败，已阻止新启动：{e}"));
        }
        result
    }
    pub fn require_stopped(&self) -> Result<()> {
        if self.runs.iter().any(|r| active(&r.status)) {
            return Err("请先停止全部运行实例并处理异常状态".into());
        }
        Ok(())
    }
    pub fn save(&mut self, config: Config, overwrite: bool) -> Result<()> {
        if let Some(e) = &self.config_error {
            return Err(e.clone());
        }
        for run in &self.runs {
            if active(&run.status) && !config.tasks.iter().any(|t| t.id == run.task_id) {
                return Err("运行中的任务必须先停止才能删除".into());
            }
        }
        self.store.save(&config, overwrite)?;
        let previous_tasks = std::mem::replace(&mut self.config, config).tasks;
        self.cleanup_removed_workspaces(&previous_tasks)
    }
    fn cleanup_removed_workspaces(&self, previous_tasks: &[Task]) -> Result<()> {
        let mut errors = Vec::new();
        for task in previous_tasks {
            if self.config.tasks.iter().any(|t| t.id == task.id) {
                continue;
            }
            let workspace = self.store.root.join("workspaces").join(&task.id);
            if !same_path(Path::new(&task.working_directory), &workspace) {
                continue;
            }
            let in_use = self
                .config
                .tasks
                .iter()
                .any(|t| same_path(Path::new(&t.working_directory), &workspace))
                || self.runs.iter().any(|r| {
                    active(&r.status)
                        && (same_path(Path::new(&r.snapshot.working_directory), &workspace)
                            || same_path(Path::new(&r.preview.working_directory), &workspace))
                });
            if in_use {
                continue;
            }
            if let Err(e) = remove_workspace_dir(&workspace) {
                errors.push(format!("「{}」（{}）：{e}", task.name, workspace.display()));
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(format!(
                "任务已删除，但无法删除默认工作目录：{}",
                errors.join("；")
            ))
        }
    }
    pub fn reload(&mut self) -> Result<()> {
        self.require_stopped()?;
        if !self.store.path().is_file() {
            return Err("config.json 不存在，保留当前有效配置".into());
        }
        let config = self.store.load()?;
        self.config = config;
        self.config_error = None;
        Ok(())
    }
    pub fn recover(&mut self, backup: bool) -> Result<()> {
        self.require_stopped()?;
        if self.config_error.is_none() {
            return Err("仅配置加载失败时可执行恢复".into());
        }
        self.config = self.store.recover(backup)?;
        self.config_error = None;
        Ok(())
    }
    fn task_references_file(task: &Task, file_id: &str) -> bool {
        matches!(&task.command, Command::Composed { parts } if parts.iter().any(|p| matches!(p, Part::File { file_id: id } if same_file_id(id, file_id))))
    }
    fn file_referenced_by_active_run(&self, file_id: &str) -> bool {
        self.runs.iter().any(|r| {
            active(&r.status)
                && (Self::task_references_file(&r.snapshot, file_id)
                    || self
                        .config
                        .tasks
                        .iter()
                        .any(|t| t.id == r.task_id && Self::task_references_file(t, file_id)))
        })
    }
    pub fn import(&mut self, source: PathBuf, overwrite: bool) -> Result<()> {
        if self.config_error.is_some() {
            return Err("请先恢复有效配置".into());
        }
        if !fs::metadata(&source).map_err(|e| e.to_string())?.is_file() {
            return Err("仅支持导入普通文件".into());
        }
        let files_dir = self.store.root.join("files");
        fs::create_dir_all(&files_dir).map_err(|e| e.to_string())?;
        let name = source
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("文件名必须为有效的 Unicode")?
            .to_string();
        if !valid_file_name(&name) || ignored_file_name(&name) {
            return Err("文件名无效或不受支持".into());
        }
        if let Some(existing) = list_files(&self.store.root)?
            .into_iter()
            .find(|f| same_file_id(&f.id, &name))
        {
            let dest = files_dir.join(&existing.id);
            if same_path(&source, &dest) {
                return Err("该文件已在导入目录中".into());
            }
            if self.file_referenced_by_active_run(&existing.id) {
                return Err("引用该文件的任务正在运行，无法覆盖".into());
            }
            if !overwrite {
                return Err(format!("FILE_EXISTS：{}", existing.id));
            }
            return atomic_copy(&source, &dest);
        }
        atomic_copy(&source, &files_dir.join(&name))
    }
    pub fn delete_file(&mut self, file_id: &str) -> Result<()> {
        if self.config_error.is_some() {
            return Err("请先恢复有效配置".into());
        }
        if !valid_file_name(file_id) {
            return Err("文件名无效".into());
        }
        if self
            .config
            .tasks
            .iter()
            .any(|t| Self::task_references_file(t, file_id))
            || self
                .runs
                .iter()
                .any(|r| active(&r.status) && Self::task_references_file(&r.snapshot, file_id))
        {
            return Err("请先解除所有任务对该文件的引用，并停止引用它的运行实例".into());
        }
        let existing = list_files(&self.store.root)?
            .into_iter()
            .find(|f| same_file_id(&f.id, file_id))
            .ok_or("文件不存在")?;
        fs::remove_file(self.store.root.join("files").join(&existing.id))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    fn log_path(&self, run_id: &str) -> PathBuf {
        self.store.root.join("logs").join(format!("{run_id}.jsonl"))
    }
    pub fn output(&self, run_id: &str) -> Result<String> {
        if !self.runs.iter().any(|r| r.id == run_id) {
            return Err("运行记录不存在".into());
        }
        match fs::read(self.log_path(run_id)) {
            Ok(s) => Ok(String::from_utf8_lossy(&s).into_owned()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
            Err(e) => Err(e.to_string()),
        }
    }
    pub fn clear_output(&mut self, run_id: &str) -> Result<()> {
        let run = self
            .runs
            .iter_mut()
            .find(|r| r.id == run_id)
            .ok_or("运行记录不存在")?;
        run.truncated = false;
        atomic_write(&self.log_path(run_id), b"")?;
        self.persist()
    }
    pub fn clear_history(&mut self, task_id: &str) -> Result<()> {
        if self
            .runs
            .iter()
            .any(|r| r.task_id == task_id && active(&r.status))
        {
            return Err("请先停止任务再清除全部历史".into());
        }
        let ids: Vec<_> = self
            .runs
            .iter()
            .filter(|r| r.task_id == task_id)
            .map(|r| r.id.clone())
            .collect();
        self.runs.retain(|r| r.task_id != task_id);
        self.persist()?;
        for id in ids {
            let _ = fs::remove_file(self.log_path(&id));
        }
        Ok(())
    }
    pub fn cleanup(&mut self, run_id: &str, terminate: bool) -> Result<()> {
        let run = self
            .runs
            .iter_mut()
            .find(|r| r.id == run_id)
            .ok_or("运行记录不存在")?;
        if run.status != "abnormal" || self.controls.contains_key(&run.task_id) {
            return Err("此运行实例由应用管理，请使用停止".into());
        }
        if let Some(pid) = run.pid {
            if terminate {
                process::cleanup_orphan(pid, &run.id)?;
                thread::sleep(Duration::from_millis(100));
            }
            if process::orphan_alive(pid, &run.id)? {
                return Err("进程仍存活，暂不能再次启动此任务".into());
            }
        }
        run.status = "interrupted".into();
        run.ended_at = Some(now());
        run.message = Some("遗留运行实例已确认结束".into());
        self.persist()
    }
}

impl Shared {
    pub fn start(&self, task_id: &str) -> Result<()> {
        let mut hub = self.0.lock().map_err(|e| e.to_string())?;
        if hub.shutting_down {
            return Err("软件正在退出".into());
        }
        if let Some(e) = hub.config_error.as_ref().or(hub.runtime_error.as_ref()) {
            return Err(e.clone());
        }
        if hub
            .runs
            .iter()
            .any(|r| r.task_id == task_id && active(&r.status))
        {
            return Err("该任务已有运行实例，确认结束后才能再次启动".into());
        }
        let task = hub
            .config
            .tasks
            .iter()
            .find(|t| t.id == task_id)
            .cloned()
            .ok_or("任务不存在")?;
        let attempt = render(&task, &hub.store.root, true);
        let preview = render(&task, &hub.store.root, false)?;
        let run_id = id();
        let mut run = Run {
            id: run_id.clone(),
            task_id: task.id.clone(),
            task_name: task.name.clone(),
            snapshot: task.clone(),
            preview: PreviewRecord::from(&preview),
            status: "starting".into(),
            started_at: now(),
            ended_at: None,
            exit_code: None,
            pid: None,
            message: None,
            truncated: false,
        };
        // Journal the attempt before a process can exist. Recovery can locate a
        // process by its unique run marker even if the app dies before saving PID.
        hub.runs.insert(0, run.clone());
        prune(&mut hub, task_id);
        hub.persist()?;
        let result = attempt.and_then(|p| Process::spawn(&p, &run_id));
        let mut process = match result {
            Ok(p) => p,
            Err(e) => {
                run.status = "failed".into();
                run.ended_at = Some(now());
                run.message = Some(e.clone());
                hub.runs[0] = run;
                hub.persist()?;
                return Err(e);
            }
        };
        run.pid = Some(process.child.id());
        run.status = "running".into();
        hub.runs[0] = run;
        if let Err(e) = hub.persist() {
            let _ = process.force();
            let _ = process.child.wait();
            if let Some(r) = hub.runs.iter_mut().find(|r| r.id == run_id) {
                r.status = "failed".into();
                r.ended_at = Some(now());
                r.message = Some(e.clone());
            }
            return Err(e);
        }
        let control = Arc::new(Control {
            stop: AtomicBool::new(false),
        });
        hub.controls.insert(task.id.clone(), control.clone());
        let stdout = process.child.stdout.take().unwrap();
        let stderr = process.child.stderr.take().unwrap();
        drop(hub);
        let mut readers = vec![];
        for (stream, reader) in [
            ("stdout", Box::new(stdout) as Box<dyn Read + Send>),
            ("stderr", Box::new(stderr) as Box<dyn Read + Send>),
        ] {
            let shared = self.clone();
            let id = run_id.clone();
            readers.push(thread::spawn(move || {
                read_output(shared, id, stream, reader)
            }));
        }
        let shared = self.clone();
        thread::spawn(move || {
            let mut stopping = None;
            let mut forced = false;
            let mut exit = None;
            let mut error = None;
            loop {
                if control.stop.load(Ordering::SeqCst) && stopping.is_none() {
                    stopping = Some(Instant::now());
                    if let Err(e) = process.graceful() {
                        error = Some(e);
                    }
                }
                match process.child.try_wait() {
                    Ok(Some(status)) => {
                        exit = Some(status);
                    }
                    Ok(None) => {}
                    Err(e) => {
                        error = Some(e.to_string());
                        break;
                    }
                }
                match process.tree_alive() {
                    Ok(false) if exit.is_some() => break,
                    Err(e) => {
                        error = Some(e);
                        break;
                    }
                    _ => {}
                }
                if stopping.is_some_and(|s| s.elapsed() >= Duration::from_secs(5)) && !forced {
                    if let Err(e) = process.force() {
                        error = Some(e);
                    }
                    forced = true;
                }
                if stopping.is_some_and(|s| s.elapsed() >= Duration::from_secs(8)) {
                    error = Some("无法确认进程树已结束，已保留异常状态并阻止重复启动".into());
                    break;
                }
                thread::sleep(Duration::from_millis(50));
            }
            let ended = matches!(process.tree_alive(), Ok(false));
            if ended {
                for reader in readers {
                    let _ = reader.join();
                }
            }
            let mut hub = shared.0.lock().unwrap();
            if let Some(run) = hub.runs.iter_mut().find(|r| r.id == run_id) {
                run.ended_at = if ended { Some(now()) } else { None };
                run.exit_code = exit.and_then(|s| s.code());
                run.status = if !ended {
                    "abnormal"
                } else if stopping.is_some() {
                    "stopped"
                } else if exit.is_some_and(|s| s.success()) {
                    "succeeded"
                } else {
                    "failed"
                }
                .into();
                run.message = error;
            }
            hub.controls.remove(&task.id);
            let _ = hub.persist();
        });
        Ok(())
    }
    pub fn stop(&self, task_id: &str) -> Result<()> {
        let mut hub = self.0.lock().map_err(|e| e.to_string())?;
        let control = hub
            .controls
            .get(task_id)
            .ok_or("没有可停止的受管运行实例；异常实例请执行核查")?;
        control.stop.store(true, Ordering::SeqCst);
        if let Some(run) = hub
            .runs
            .iter_mut()
            .find(|r| r.task_id == task_id && active(&r.status))
        {
            run.status = "stopping".into();
        }
        hub.persist()
    }
    pub fn restart(&self, task_id: &str) -> Result<()> {
        let is_active = self
            .0
            .lock()
            .unwrap()
            .runs
            .iter()
            .any(|r| r.task_id == task_id && active(&r.status));
        if is_active {
            self.stop(task_id)?;
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                {
                    let hub = self.0.lock().unwrap();
                    if !hub.controls.contains_key(task_id) {
                        if hub
                            .runs
                            .iter()
                            .any(|r| r.task_id == task_id && active(&r.status))
                        {
                            return Err("旧运行实例未确认结束，取消重启".into());
                        }
                        break;
                    }
                }
                if Instant::now() > deadline {
                    return Err("等待旧运行实例结束超时".into());
                }
                thread::sleep(Duration::from_millis(50));
            }
        }
        self.start(task_id)
    }
    pub fn shutdown(&self) -> Result<()> {
        {
            let mut hub = self.0.lock().unwrap();
            // No run can start in this session when the journal failed to load.
            // Leave the original file intact so the next launch stays blocked.
            if !hub.runtime_loaded {
                return Ok(());
            }
            hub.shutting_down = true;
            for control in hub.controls.values() {
                control.stop.store(true, Ordering::SeqCst);
            }
            for r in &mut hub.runs {
                if r.status == "running" {
                    r.status = "stopping".into();
                }
            }
            hub.persist()?;
        }
        let deadline = Instant::now() + Duration::from_secs(11);
        loop {
            let mut hub = self.0.lock().unwrap();
            if hub.controls.is_empty() {
                if hub.runs.iter().any(|r| active(&r.status)) {
                    hub.shutting_down = false;
                    return Err("仍有未确认结束的运行实例，请处理异常状态后退出".into());
                }
                return Ok(());
            }
            if Instant::now() > deadline {
                hub.shutting_down = false;
                return Err("停止任务超时，取消退出".into());
            }
            drop(hub);
            thread::sleep(Duration::from_millis(50));
        }
    }
}

fn valid_runs(runs: &[Run]) -> bool {
    let mut ids = std::collections::HashSet::new();
    runs.iter().all(|r| {
        valid_id(&r.id)
            && valid_id(&r.task_id)
            && r.snapshot.id == r.task_id
            && ids.insert(&r.id)
            && matches!(
                r.status.as_str(),
                "starting"
                    | "running"
                    | "stopping"
                    | "abnormal"
                    | "succeeded"
                    | "failed"
                    | "stopped"
                    | "interrupted"
            )
    })
}

fn prune(hub: &mut Hub, task_id: &str) {
    let mut count = 0;
    let mut removed = vec![];
    hub.runs.retain(|r| {
        if r.task_id != task_id {
            return true;
        }
        count += 1;
        if count <= 20 || active(&r.status) {
            true
        } else {
            removed.push(r.id.clone());
            false
        }
    });
    for id in removed {
        let _ = fs::remove_file(hub.log_path(&id));
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    #[cfg(windows)]
    {
        let norm = |p: &Path| {
            p.components()
                .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
                .collect::<Vec<_>>()
        };
        if norm(a) == norm(b) {
            return true;
        }
    }
    let is_symlink = |p: &Path| {
        fs::symlink_metadata(p)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false)
    };
    if !is_symlink(a)
        && !is_symlink(b)
        && let (Ok(ca), Ok(cb)) = (fs::canonicalize(a), fs::canonicalize(b))
    {
        return ca == cb;
    }
    false
}

fn remove_workspace_dir(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                // Only unlink a symlinked slot; never traverse into external targets.
                #[cfg(windows)]
                let res = fs::remove_dir(path).or_else(|_| fs::remove_file(path));
                #[cfg(not(windows))]
                let res = fs::remove_file(path);
                res.map_err(|e| e.to_string())
            } else if meta.is_dir() {
                fs::remove_dir_all(path).map_err(|e| e.to_string())
            } else {
                Ok(())
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Decodes streaming stdout/stderr bytes, preserving UTF-8 and falling back to
/// the Windows console/system code page per line when bytes are not valid UTF-8.
struct OutputDecoder<F, L> {
    pending: Vec<u8>,
    line_is_fallback: bool,
    uses_dbcs: bool,
    decode_fallback: F,
    is_lead_byte: L,
}

impl<F, L> OutputDecoder<F, L>
where
    F: FnMut(&[u8]) -> String,
    L: FnMut(u8) -> bool,
{
    fn new(uses_dbcs: bool, decode_fallback: F, is_lead_byte: L) -> Self {
        Self {
            pending: Vec::new(),
            line_is_fallback: false,
            uses_dbcs,
            decode_fallback,
            is_lead_byte,
        }
    }

    fn complete_fallback_len(&mut self) -> usize {
        if self.uses_dbcs {
            let mut i = 0;
            while i < self.pending.len() {
                if (self.is_lead_byte)(self.pending[i]) {
                    if i + 1 < self.pending.len() {
                        i += 2;
                    } else {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            i
        } else {
            self.pending.len() - trailing_incomplete_utf8_len(&self.pending)
        }
    }

    fn flush_fallback_prefix(&mut self, out: &mut String) {
        let complete_len = self.complete_fallback_len();
        if complete_len > 0 {
            out.push_str(&(self.decode_fallback)(&self.pending[..complete_len]));
            self.pending.drain(..complete_len);
        }
    }

    fn push(&mut self, chunk: &[u8]) -> Option<String> {
        self.pending.extend_from_slice(chunk);
        let mut out = String::new();

        if let Some(last_nl) = self.pending.iter().rposition(|&b| b == b'\n') {
            for line in self.pending[..=last_nl].split_inclusive(|&b| b == b'\n') {
                decode_line_segment(
                    &mut self.decode_fallback,
                    self.line_is_fallback,
                    line,
                    &mut out,
                );
                self.line_is_fallback = false;
            }
            self.pending.drain(..=last_nl);
        }

        if !self.pending.is_empty() {
            if self.line_is_fallback {
                self.flush_fallback_prefix(&mut out);
            } else {
                match std::str::from_utf8(&self.pending) {
                    Ok(s) => {
                        out.push_str(s);
                        self.pending.clear();
                    }
                    Err(e) if e.error_len().is_none() => {
                        let valid_len = e.valid_up_to();
                        if valid_len > 0 {
                            let s = std::str::from_utf8(&self.pending[..valid_len]).unwrap();
                            out.push_str(s);
                            self.pending.drain(..valid_len);
                        }
                    }
                    Err(_) => {
                        self.line_is_fallback = true;
                        self.flush_fallback_prefix(&mut out);
                    }
                }
            }
        }

        (!out.is_empty()).then_some(out)
    }

    fn finish(&mut self) -> Option<String> {
        if self.pending.is_empty() {
            return None;
        }
        let remaining = std::mem::take(&mut self.pending);
        let mut out = String::new();
        decode_line_segment(
            &mut self.decode_fallback,
            self.line_is_fallback,
            &remaining,
            &mut out,
        );
        self.line_is_fallback = false;
        (!out.is_empty()).then_some(out)
    }
}

fn decode_line_segment<F>(
    decode_fallback: &mut F,
    force_fallback: bool,
    bytes: &[u8],
    out: &mut String,
) where
    F: FnMut(&[u8]) -> String,
{
    if force_fallback {
        out.push_str(&decode_fallback(bytes));
    } else if let Ok(s) = std::str::from_utf8(bytes) {
        out.push_str(s);
    } else {
        out.push_str(&decode_fallback(bytes));
    }
}

fn trailing_incomplete_utf8_len(bytes: &[u8]) -> usize {
    let start = bytes.len().saturating_sub(3);
    for pos in start..bytes.len() {
        if let Err(e) = std::str::from_utf8(&bytes[pos..])
            && e.error_len().is_none()
            && e.valid_up_to() == 0
        {
            return bytes.len() - pos;
        }
    }
    0
}

#[cfg(windows)]
fn windows_fallback_codepage() -> Option<u32> {
    use windows_sys::Win32::Globalization::{GetACP, GetOEMCP};
    let oem = unsafe { GetOEMCP() };
    if oem != 0 && oem != 65001 {
        return Some(oem);
    }
    let acp = unsafe { GetACP() };
    if acp != 0 && acp != 65001 {
        return Some(acp);
    }
    None
}

#[cfg(windows)]
fn is_dbcs_codepage(codepage: u32) -> bool {
    use windows_sys::Win32::Globalization::{CPINFO, GetCPInfo};
    let mut info: CPINFO = unsafe { std::mem::zeroed() };
    unsafe { GetCPInfo(codepage, &mut info) != 0 && info.MaxCharSize == 2 }
}

#[cfg(windows)]
fn is_windows_lead_byte(codepage: u32, byte: u8) -> bool {
    use windows_sys::Win32::Globalization::IsDBCSLeadByteEx;
    unsafe { IsDBCSLeadByteEx(codepage, byte) != 0 }
}

#[cfg(windows)]
fn decode_windows_codepage(codepage: u32, bytes: &[u8]) -> String {
    use windows_sys::Win32::Globalization::MultiByteToWideChar;
    if bytes.is_empty() {
        return String::new();
    }
    let Ok(len) = i32::try_from(bytes.len()) else {
        return String::from_utf8_lossy(bytes).into_owned();
    };
    let wide_len =
        unsafe { MultiByteToWideChar(codepage, 0, bytes.as_ptr(), len, std::ptr::null_mut(), 0) };
    if wide_len <= 0 {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    let mut wide = vec![0u16; wide_len as usize];
    let written = unsafe {
        MultiByteToWideChar(
            codepage,
            0,
            bytes.as_ptr(),
            len,
            wide.as_mut_ptr(),
            wide_len,
        )
    };
    if written <= 0 {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    String::from_utf16_lossy(&wide[..written as usize])
}

#[cfg(windows)]
fn platform_output_decoder() -> OutputDecoder<impl FnMut(&[u8]) -> String, impl FnMut(u8) -> bool> {
    let codepage = windows_fallback_codepage();
    let uses_dbcs = codepage.is_some_and(is_dbcs_codepage);
    OutputDecoder::new(
        uses_dbcs,
        move |bytes| match codepage {
            Some(cp) => decode_windows_codepage(cp, bytes),
            None => String::from_utf8_lossy(bytes).into_owned(),
        },
        move |byte| codepage.is_some_and(|cp| is_windows_lead_byte(cp, byte)),
    )
}

#[cfg(not(windows))]
fn platform_output_decoder() -> OutputDecoder<impl FnMut(&[u8]) -> String, impl FnMut(u8) -> bool> {
    OutputDecoder::new(
        false,
        |bytes| String::from_utf8_lossy(bytes).into_owned(),
        |_| false,
    )
}

fn read_output(shared: Shared, run_id: String, stream: &str, mut reader: Box<dyn Read + Send>) {
    let mut buf = [0; 8192];
    let mut decoder = platform_output_decoder();
    loop {
        match reader.read(&mut buf) {
            Ok(0) => {
                if let Some(text) = decoder.finish() {
                    append_output(&shared, &run_id, stream, &text);
                }
                break;
            }
            Ok(n) => {
                if let Some(text) = decoder.push(&buf[..n]) {
                    append_output(&shared, &run_id, stream, &text);
                }
            }
            Err(e) => {
                if let Some(text) = decoder.finish() {
                    append_output(&shared, &run_id, stream, &text);
                }
                append_output(
                    &shared,
                    &run_id,
                    "stderr",
                    &format!("\n读取输出失败：{e}\n"),
                );
                break;
            }
        }
    }
}
fn append_output(shared: &Shared, run_id: &str, stream: &str, text: &str) {
    let mut hub = shared.0.lock().unwrap();
    let path = hub.log_path(run_id);
    let line = format!(
        "{}\n",
        serde_json::json!({"stream": stream, "text": text, "at": now()})
    );
    let mut first_truncation = false;
    let result = (|| -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)?;
        file.write_all(line.as_bytes())?;
        if file.metadata()?.len() > MAX_LOG as u64 {
            drop(file);
            let data = fs::read(&path)?;
            // Compact with headroom so sustained output does not rewrite 10 MB
            // for every small pipe read. The file always remains below the cap.
            let start = data.len().saturating_sub(MAX_LOG * 9 / 10);
            let start = data[start..]
                .iter()
                .position(|b| *b == b'\n')
                .map(|p| start + p + 1)
                .unwrap_or(data.len());
            atomic_write(&path, &data[start..]).map_err(std::io::Error::other)?;
            if let Some(run) = hub.runs.iter_mut().find(|r| r.id == run_id) {
                first_truncation = !run.truncated;
                run.truncated = true;
            }
        }
        Ok(())
    })();
    if let Err(e) = result {
        hub.runtime_error = Some(format!("输出日志保存失败：{e}"));
    }
    if first_truncation {
        let _ = hub.persist();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    struct Fixture {
        shared: Shared,
        root: PathBuf,
    }
    impl Fixture {
        fn new(command: &str) -> Self {
            let root = std::env::temp_dir().join(format!("script-hub-runtime-{}", id()));
            let mut hub = Hub::open(root.clone()).unwrap();
            hub.config.tasks.push(Task {
                id: "task".into(),
                name: "测试任务".into(),
                command: Command::Direct {
                    text: command.into(),
                },
                working_directory: root.to_string_lossy().into(),
                environment: BTreeMap::new(),
                variables: BTreeMap::new(),
                auto_start: false,
            });
            let config = hub.config.clone();
            hub.store.save(&config, false).unwrap();
            Self {
                shared: Shared(Arc::new(Mutex::new(hub))),
                root,
            }
        }
        fn wait(&self) -> Run {
            let deadline = Instant::now() + Duration::from_secs(12);
            loop {
                {
                    let hub = self.shared.0.lock().unwrap();
                    if hub.controls.is_empty() {
                        return hub.runs[0].clone();
                    }
                }
                assert!(Instant::now() < deadline, "运行未在期限内结束");
                thread::sleep(Duration::from_millis(30));
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = self.shared.shutdown();
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn missing_variable_records_failure_without_spawning() {
        let f = Fixture::new("echo ${required}");
        assert!(f.shared.start("task").unwrap_err().contains("required"));
        let run = f.wait();
        assert_eq!(run.status, "failed");
        assert!(run.pid.is_none());
    }

    #[test]
    fn failed_reload_keeps_memory_and_reload_never_starts_auto_tasks() {
        let f = Fixture::new("echo test");
        let mut hub = f.shared.0.lock().unwrap();
        fs::write(hub.store.path(), b"{broken").unwrap();
        assert!(hub.reload().is_err());
        assert_eq!(hub.config.tasks[0].name, "测试任务");
        let mut disk = hub.config.clone();
        disk.tasks[0].auto_start = true;
        fs::write(hub.store.path(), serde_json::to_vec(&disk).unwrap()).unwrap();
        hub.reload().unwrap();
        assert!(hub.config.tasks[0].auto_start);
        assert!(hub.controls.is_empty() && hub.runs.is_empty());
    }

    #[test]
    fn damaged_runtime_journal_is_never_replaced_with_empty_history() {
        let f = Fixture::new("echo test");
        let path = f.root.join("runs.json");
        fs::write(&path, b"broken journal").unwrap();
        let mut hub = Hub::open(f.root.clone()).unwrap();
        assert!(hub.runtime_error.is_some());
        assert!(hub.clear_history("task").is_err());
        let shared = Shared(Arc::new(Mutex::new(hub)));
        assert!(shared.start("task").is_err());
        shared.shutdown().unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"broken journal");
    }

    #[cfg(windows)]
    #[test]
    fn windows_full_command_retains_redirection_and_exit_code() {
        let f = Fixture::new("echo output & echo error 1>&2 & exit /b 7");
        f.shared.start("task").unwrap();
        let run = f.wait();
        assert_eq!(run.status, "failed");
        assert_eq!(run.exit_code, Some(7));
        let output = f.shared.0.lock().unwrap().output(&run.id).unwrap();
        assert!(output.contains("output") && output.contains("error") && output.contains("stderr"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_owns_children_and_blocks_duplicate_start() {
        let f = Fixture::new("ping -t 127.0.0.1 >NUL");
        f.shared.start("task").unwrap();
        assert!(f.shared.start("task").is_err());
        f.shared.stop("task").unwrap();
        let run = f.wait();
        assert_eq!(run.status, "stopped");
        assert!(!process::orphan_alive(run.pid.unwrap(), &run.id).unwrap());
    }

    #[test]
    fn flat_files_support_manual_placement_overwrite_and_reference_protection() {
        let f = Fixture::new("echo test");
        let source = f.root.join("data.txt");
        fs::write(&source, "first").unwrap();
        {
            let mut hub = f.shared.0.lock().unwrap();
            hub.import(source.clone(), false).unwrap();
            assert_eq!(
                fs::read_to_string(hub.store.root.join("files").join("data.txt")).unwrap(),
                "first"
            );
            assert!(
                !serde_json::to_value(&hub.config)
                    .unwrap()
                    .as_object()
                    .unwrap()
                    .contains_key("files")
            );

            // Duplicate filename requires explicit overwrite.
            let dup = f.root.join("other/data.txt");
            fs::create_dir_all(dup.parent().unwrap()).unwrap();
            fs::write(&dup, "second").unwrap();
            assert_eq!(
                hub.import(dup.clone(), false).unwrap_err(),
                "FILE_EXISTS：data.txt"
            );
            hub.import(dup, true).unwrap();
            assert_eq!(
                fs::read_to_string(hub.store.root.join("files").join("data.txt")).unwrap(),
                "second"
            );

            // Manually placed files show up in snapshot; subdirectories are ignored.
            fs::write(hub.store.root.join("files").join("manual.py"), "print(1)").unwrap();
            fs::create_dir_all(hub.store.root.join("files").join("subdir")).unwrap();
            let snap_files: Vec<_> = hub
                .snapshot()
                .unwrap()
                .files
                .into_iter()
                .map(|file| file.id)
                .collect();
            assert_eq!(snap_files, vec!["data.txt", "manual.py"]);

            // Referenced files cannot be deleted via delete_file.
            let mut next = hub.config.clone();
            next.tasks[0].command = Command::Composed {
                parts: vec![
                    Part::Program {
                        value: "echo".into(),
                    },
                    Part::File {
                        file_id: "data.txt".into(),
                    },
                ],
            };
            hub.save(next.clone(), false).unwrap();
            assert!(hub.delete_file("data.txt").unwrap_err().contains("引用"));
            hub.delete_file("manual.py").unwrap();
            assert!(!hub.store.root.join("files").join("manual.py").exists());

            // Active run referencing data.txt blocks overwriting it.
            let snap_task = next.tasks[0].clone();
            hub.runs.push(Run {
                id: "active-file-run".into(),
                task_id: snap_task.id.clone(),
                task_name: snap_task.name.clone(),
                preview: PreviewRecord {
                    command: "echo data.txt".into(),
                    working_directory: snap_task.working_directory.clone(),
                    environment: BTreeMap::new(),
                },
                snapshot: snap_task,
                status: "running".into(),
                started_at: now(),
                ended_at: None,
                exit_code: None,
                pid: None,
                message: None,
                truncated: false,
            });
            let active_dup = f.root.join("other/data.txt");
            assert!(
                hub.import(active_dup, true)
                    .unwrap_err()
                    .contains("正在运行")
            );
            hub.runs.clear();
        }

        // Externally deleting a referenced file never breaks Hub::open or saving other tasks,
        // and only fails when starting the task with the missing file.
        fs::remove_file(f.root.join("files").join("data.txt")).unwrap();
        let reopened = Hub::open(f.root.clone()).unwrap();
        assert!(reopened.config_error.is_none());
        let shared = Shared(Arc::new(Mutex::new(reopened)));
        {
            let mut hub = shared.0.lock().unwrap();
            let mut edited = hub.config.clone();
            edited.tasks[0].name = "仍可保存".into();
            hub.save(edited, false).unwrap();
        }
        assert!(shared.start("task").unwrap_err().contains("data.txt"));
        let mut hub = shared.0.lock().unwrap();
        assert_eq!(hub.runs[0].status, "failed");
        assert!(hub.runs[0].message.as_deref().unwrap().contains("data.txt"));
        hub.controls.clear();
    }

    #[cfg(unix)]
    #[test]
    fn full_command_stdout_stderr_environment_and_history_survive_reopen() {
        let f = Fixture::new("printf '%s' \"$VALUE\"; printf 'error' >&2; exit 7");
        {
            let mut hub = f.shared.0.lock().unwrap();
            hub.config.tasks[0]
                .environment
                .insert("VALUE".into(), "中文 ${name}".into());
            hub.config.tasks[0].variables.insert(
                "name".into(),
                Variable {
                    value: Some("ok".into()),
                    allow_empty: false,
                },
            );
        }
        f.shared.start("task").unwrap();
        let run = f.wait();
        assert_eq!(run.status, "failed");
        assert_eq!(run.exit_code, Some(7));
        let hub = f.shared.0.lock().unwrap();
        let output = hub.output(&run.id).unwrap();
        assert!(
            output.contains("中文 ok") && output.contains("stderr") && output.contains("error")
        );
        drop(hub);
        let reopened = Hub::open(f.root.clone()).unwrap();
        assert_eq!(reopened.runs[0].exit_code, Some(7));
        assert_eq!(reopened.output(&run.id).unwrap(), output);
    }

    #[cfg(unix)]
    #[test]
    fn duplicate_start_blocked_snapshot_immutable_and_entire_tree_stopped() {
        let f = Fixture::new("sleep 60 & wait");
        f.shared.start("task").unwrap();
        assert!(f.shared.start("task").is_err());
        {
            let mut hub = f.shared.0.lock().unwrap();
            let mut edited = hub.config.clone();
            edited.tasks[0].name = "修改后的任务".into();
            hub.save(edited, false).unwrap();
            assert_eq!(hub.runs[0].snapshot.name, "测试任务");
            assert!(hub.reload().is_err());
            let mut deleted = hub.config.clone();
            deleted.tasks.clear();
            assert!(hub.save(deleted, false).is_err());
        }
        f.shared.stop("task").unwrap();
        let run = f.wait();
        assert_eq!(run.status, "stopped");
        assert!(!process::orphan_alive(run.pid.unwrap(), &run.id).unwrap());
        f.shared.start("task").unwrap();
        f.shared.stop("task").unwrap();
        assert_eq!(f.wait().snapshot.name, "修改后的任务");
    }

    #[cfg(unix)]
    #[test]
    fn restart_waits_for_old_tree_and_uses_saved_command() {
        let f = Fixture::new("sleep 60");
        f.shared.start("task").unwrap();
        let old_id = f.shared.0.lock().unwrap().runs[0].id.clone();
        {
            let mut hub = f.shared.0.lock().unwrap();
            let mut config = hub.config.clone();
            config.tasks[0].command = Command::Direct {
                text: "printf restarted".into(),
            };
            hub.save(config, false).unwrap();
        }
        f.shared.restart("task").unwrap();
        let run = f.wait();
        assert_eq!(run.status, "succeeded");
        let hub = f.shared.0.lock().unwrap();
        assert_eq!(
            hub.runs.iter().find(|r| r.id == old_id).unwrap().status,
            "stopped"
        );
        assert!(hub.output(&run.id).unwrap().contains("restarted"));
    }

    #[cfg(unix)]
    #[test]
    fn uncooperative_process_tree_is_forced_after_grace_period() {
        let f = Fixture::new("trap '' TERM; printf ready; sleep 60 & wait");
        f.shared.start("task").unwrap();
        // Wait for the shell's explicit readiness marker rather than racing its trap.
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let ready = {
                let hub = f.shared.0.lock().unwrap();
                hub.output(&hub.runs[0].id).unwrap().contains("ready")
            };
            if ready {
                break;
            }
            assert!(Instant::now() < deadline, "未收到就绪输出");
            thread::sleep(Duration::from_millis(10));
        }
        let before = Instant::now();
        f.shared.stop("task").unwrap();
        assert_eq!(f.wait().status, "stopped");
        assert!(before.elapsed() >= Duration::from_secs(5));
    }

    #[test]
    fn output_is_bounded_clearable_and_history_is_pruned() {
        let f = Fixture::new("echo test");
        {
            let mut hub = f.shared.0.lock().unwrap();
            for index in 0..25 {
                let task = hub.config.tasks[0].clone();
                hub.runs.push(Run {
                    id: format!("run-{index}"),
                    task_id: task.id.clone(),
                    task_name: task.name.clone(),
                    preview: PreviewRecord {
                        command: String::new(),
                        working_directory: String::new(),
                        environment: BTreeMap::new(),
                    },
                    snapshot: task,
                    status: "succeeded".into(),
                    started_at: now(),
                    ended_at: Some(now()),
                    exit_code: Some(0),
                    pid: None,
                    message: None,
                    truncated: false,
                });
            }
            prune(&mut hub, "task");
            assert_eq!(hub.runs.len(), 20);
        }
        let text = "x".repeat(8192);
        for _ in 0..1300 {
            append_output(&f.shared, "run-0", "stdout", &text);
        }
        let mut hub = f.shared.0.lock().unwrap();
        assert!(fs::metadata(hub.log_path("run-0")).unwrap().len() <= MAX_LOG as u64);
        assert!(hub.runs[0].truncated);
        for line in hub.output("run-0").unwrap().lines() {
            assert!(serde_json::from_str::<serde_json::Value>(line).is_ok());
        }
        hub.clear_output("run-0").unwrap();
        assert!(hub.output("run-0").unwrap().is_empty());
        hub.clear_history("task").unwrap();
        assert!(hub.runs.is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn recovery_finds_process_when_crash_precedes_pid_journal() {
        let f = Fixture::new("sleep 60");
        f.shared.start("task").unwrap();
        {
            let mut hub = f.shared.0.lock().unwrap();
            hub.runs[0].pid = None;
            hub.persist().unwrap();
        }
        let mut recovered = Hub::open(f.root.clone()).unwrap();
        assert_eq!(recovered.runs[0].status, "abnormal");
        assert!(recovered.runs[0].pid.is_some());
        let id = recovered.runs[0].id.clone();
        recovered.cleanup(&id, true).unwrap();
        assert_eq!(recovered.runs[0].status, "interrupted");
        f.wait();
    }

    fn test_task(id: &str, working_directory: PathBuf) -> Task {
        Task {
            id: id.into(),
            name: format!("任务-{id}"),
            command: Command::Direct {
                text: "echo test".into(),
            },
            working_directory: working_directory.to_string_lossy().into(),
            environment: BTreeMap::new(),
            variables: BTreeMap::new(),
            auto_start: false,
        }
    }

    #[test]
    fn deleting_task_removes_non_empty_default_workspace_only_after_commit() {
        let f = Fixture::new("echo test");
        let custom_dir = f.root.join("custom-dir");
        fs::create_dir_all(&custom_dir).unwrap();
        fs::write(custom_dir.join("keep.txt"), "custom").unwrap();

        let ws_a = f.root.join("workspaces").join("default-a");
        let ws_b = f.root.join("workspaces").join("default-b");
        {
            let mut hub = f.shared.0.lock().unwrap();
            let mut config = hub.config.clone();
            config.tasks.push(test_task("default-a", ws_a.clone()));
            config.tasks.push(test_task("default-b", ws_b.clone()));
            config.tasks.push(test_task("custom-c", custom_dir.clone()));
            hub.save(config, false).unwrap();
        }
        fs::create_dir_all(ws_a.join("nested")).unwrap();
        fs::write(ws_a.join("nested/out.txt"), "artifact").unwrap();
        fs::write(ws_b.join("keep.txt"), "other").unwrap();

        let mut hub = f.shared.0.lock().unwrap();
        // Conflict aborts save and leaves workspace intact.
        let disk_bytes = fs::read(hub.store.path()).unwrap();
        let mut modified_disk: Config = serde_json::from_slice(&disk_bytes).unwrap();
        modified_disk.settings.launch_at_login = true;
        fs::write(
            hub.store.path(),
            serde_json::to_vec_pretty(&modified_disk).unwrap(),
        )
        .unwrap();

        let mut without_a = hub.config.clone();
        without_a.tasks.retain(|t| t.id != "default-a");
        assert!(
            hub.save(without_a.clone(), false)
                .unwrap_err()
                .contains("CONFIG_CONFLICT")
        );
        assert!(ws_a.join("nested/out.txt").is_file());

        // Overwrite commits deletion and recursively removes default-a workspace.
        hub.save(without_a, true).unwrap();
        assert!(!ws_a.exists());
        assert_eq!(fs::read_to_string(ws_b.join("keep.txt")).unwrap(), "other");

        // Deleting custom-dir task preserves custom directory and its contents.
        let mut without_c = hub.config.clone();
        without_c.tasks.retain(|t| t.id != "custom-c");
        hub.save(without_c, false).unwrap();
        assert_eq!(
            fs::read_to_string(custom_dir.join("keep.txt")).unwrap(),
            "custom"
        );

        // Deleting task whose default workspace was already removed externally succeeds.
        fs::remove_dir_all(&ws_b).unwrap();
        let mut without_b = hub.config.clone();
        without_b.tasks.retain(|t| t.id != "default-b");
        hub.save(without_b, false).unwrap();
        assert!(!ws_b.exists());
    }

    #[test]
    fn deleting_task_preserves_workspace_when_shared_with_task_or_active_run() {
        let f = Fixture::new("echo test");
        let ws_shared = f.root.join("workspaces").join("shared-owner");
        let ws_run = f.root.join("workspaces").join("run-owner");
        let mut hub = f.shared.0.lock().unwrap();
        let mut config = hub.config.clone();
        config
            .tasks
            .push(test_task("shared-owner", ws_shared.clone()));
        config
            .tasks
            .push(test_task("other-task", ws_shared.clone()));
        config.tasks.push(test_task("run-owner", ws_run.clone()));
        let active_holder = test_task("active-holder", f.root.clone());
        config.tasks.push(active_holder.clone());
        hub.save(config, false).unwrap();

        fs::write(ws_shared.join("shared.txt"), "shared").unwrap();
        fs::write(ws_run.join("run.txt"), "active").unwrap();

        // Active run of active-holder still holds snapshot pointing to ws_run.
        let mut snap = active_holder;
        snap.working_directory = ws_run.to_string_lossy().into();
        hub.runs.push(Run {
            id: "active-run".into(),
            task_id: snap.id.clone(),
            task_name: snap.name.clone(),
            preview: PreviewRecord {
                command: "echo test".into(),
                working_directory: ws_run.to_string_lossy().into(),
                environment: BTreeMap::new(),
            },
            snapshot: snap,
            status: "running".into(),
            started_at: now(),
            ended_at: None,
            exit_code: None,
            pid: None,
            message: None,
            truncated: false,
        });

        let mut next = hub.config.clone();
        next.tasks
            .retain(|t| t.id != "shared-owner" && t.id != "run-owner");
        hub.save(next, false).unwrap();
        assert_eq!(
            fs::read_to_string(ws_shared.join("shared.txt")).unwrap(),
            "shared"
        );
        assert_eq!(
            fs::read_to_string(ws_run.join("run.txt")).unwrap(),
            "active"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlink_is_unlinked_without_touching_target_and_removal_error_is_reported() {
        use std::os::unix::fs::{PermissionsExt, symlink};

        let f = Fixture::new("echo test");
        let external = f.root.join("external");
        fs::create_dir_all(&external).unwrap();
        fs::write(external.join("precious.txt"), "keep").unwrap();

        let ws_sym = f.root.join("workspaces").join("sym-task");
        symlink(&external, &ws_sym).unwrap();
        let ws_locked = f.root.join("workspaces").join("locked-task");

        let mut hub = f.shared.0.lock().unwrap();
        let mut config = hub.config.clone();
        config.tasks.push(test_task("sym-task", ws_sym.clone()));
        config
            .tasks
            .push(test_task("locked-task", ws_locked.clone()));
        hub.save(config, false).unwrap();
        fs::write(ws_locked.join("item.txt"), "x").unwrap();

        // Removing sym-task unlinks only the symlink and preserves external target.
        let mut without_sym = hub.config.clone();
        without_sym.tasks.retain(|t| t.id != "sym-task");
        hub.save(without_sym, false).unwrap();
        assert!(fs::symlink_metadata(&ws_sym).is_err());
        assert_eq!(
            fs::read_to_string(external.join("precious.txt")).unwrap(),
            "keep"
        );

        // If workspace deletion fails, task stays deleted in config and error is surfaced.
        fs::set_permissions(&ws_locked, fs::Permissions::from_mode(0o555)).unwrap();
        let mut without_locked = hub.config.clone();
        without_locked.tasks.retain(|t| t.id != "locked-task");
        let err = hub.save(without_locked, false).unwrap_err();
        fs::set_permissions(&ws_locked, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(err.contains("无法删除默认工作目录"));
        assert!(!hub.config.tasks.iter().any(|t| t.id == "locked-task"));
    }

    fn decode_test_gbk(bytes: &[u8]) -> String {
        let mut out = String::new();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] < 0x80 {
                out.push(bytes[i] as char);
                i += 1;
            } else if i + 1 < bytes.len() {
                let ch = match [bytes[i], bytes[i + 1]] {
                    [0xce, 0xde] => '无',
                    [0xb7, 0xa8] => '法',
                    [0xd4, 0xcb] => '运',
                    [0xd0, 0xd0] => '行',
                    [0xbd, 0xc5] => '脚',
                    [0xb1, 0xbe] => '本',
                    [0xd2, 0xbb] => '一',
                    [0x81, 0x40] => '丂',
                    _ => '\u{FFFD}',
                };
                out.push(ch);
                i += 2;
            } else {
                out.push('\u{FFFD}');
                i += 1;
            }
        }
        out
    }

    #[test]
    fn decoder_preserves_split_utf8_and_non_newline_ascii() {
        let mut dec = OutputDecoder::new(
            false,
            |b| String::from_utf8_lossy(b).into_owned(),
            |_| false,
        );
        assert_eq!(dec.push(b"ready").as_deref(), Some("ready"));
        assert_eq!(dec.push(b"\xe4\xb8"), None);
        assert_eq!(dec.push(b"\xad\xe6").as_deref(), Some("中"));
        assert_eq!(dec.push(b"\x96\x87\n").as_deref(), Some("文\n"));

        // Invalid UTF-8 byte followed by split 3-byte UTF-8 keeps trailing sequence intact.
        assert_eq!(dec.push(b"\xff\xe4\xb8").as_deref(), Some("\u{FFFD}"));
        assert_eq!(dec.push(b"\xad\n").as_deref(), Some("中\n"));
        assert_eq!(dec.finish(), None);
    }

    #[test]
    fn decoder_handles_dbcs_splits_mixed_utf8_lines_and_line_memory() {
        let mut dec = OutputDecoder::new(true, decode_test_gbk, |b| (0x81..=0xfe).contains(&b));

        // 2-byte GBK split across reads without newline, plus line_is_fallback memory
        // preventing [0xd2, 0xbb, b'\n'] ("一\n") from colliding with UTF-8 ("һ\n").
        assert_eq!(dec.push(b"\xce\xde\xb7").as_deref(), Some("无"));
        assert_eq!(dec.push(b"\xa8\xd2").as_deref(), Some("法"));
        assert_eq!(dec.push(b"\xbb\r\n").as_deref(), Some("一\r\n"));

        // Mixed UTF-8 line and GBK line inside a single chunk, plus trailing non-newline GBK.
        assert_eq!(
            dec.push(b"\xe4\xb8\xad\xe6\x96\x87\n\xd4\xcb\xd0\xd0\r\n\xbd\xc5")
                .as_deref(),
            Some("中文\n运行\r\n脚")
        );
        // Trail byte in ASCII range (0x40 in 0x81 0x40 "丂") followed by dangling lead byte.
        assert_eq!(dec.push(b"\xb1\xbe\x81\x40\xce").as_deref(), Some("本丂"));
        assert_eq!(dec.push(b"\xde").as_deref(), Some("无"));
        assert_eq!(dec.finish(), None);

        // Unpaired trailing DBCS lead byte flushes cleanly at EOF.
        assert_eq!(dec.push(b"\xce"), None);
        assert_eq!(dec.finish().as_deref(), Some("\u{FFFD}"));
    }

    #[test]
    fn read_output_persists_split_multibyte_stream() {
        struct ChunkedReader<'a> {
            chunks: &'a [&'a [u8]],
            index: usize,
        }
        impl Read for ChunkedReader<'_> {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                if self.index >= self.chunks.len() {
                    return Ok(0);
                }
                let chunk = self.chunks[self.index];
                self.index += 1;
                buf[..chunk.len()].copy_from_slice(chunk);
                Ok(chunk.len())
            }
        }

        let f = Fixture::new("echo test");
        let run_id = {
            let mut hub = f.shared.0.lock().unwrap();
            let task = hub.config.tasks[0].clone();
            hub.runs.push(Run {
                id: "decode-run".into(),
                task_id: task.id.clone(),
                task_name: task.name.clone(),
                preview: PreviewRecord {
                    command: "echo test".into(),
                    working_directory: task.working_directory.clone(),
                    environment: BTreeMap::new(),
                },
                snapshot: task,
                status: "succeeded".into(),
                started_at: now(),
                ended_at: Some(now()),
                exit_code: Some(0),
                pid: None,
                message: None,
                truncated: false,
            });
            "decode-run".to_string()
        };
        let reader = ChunkedReader {
            chunks: &[b"\xe4\xb8", b"\xad\xe6\x96\x87\n", b"done"],
            index: 0,
        };
        read_output(f.shared.clone(), run_id.clone(), "stdout", Box::new(reader));
        let raw = f.shared.0.lock().unwrap().output(&run_id).unwrap();
        let combined: String = raw
            .lines()
            .map(|l| {
                serde_json::from_str::<serde_json::Value>(l).unwrap()["text"]
                    .as_str()
                    .unwrap()
                    .to_string()
            })
            .collect();
        assert_eq!(combined, "中文\ndone");
    }

    #[cfg(windows)]
    #[test]
    fn windows_codepage_936_decodes_powershell_gbk_message() {
        let gbk = [
            0xce, 0xde, 0xb7, 0xa8, 0xd4, 0xcb, 0xd0, 0xd0, 0xbd, 0xc5, 0xb1, 0xbe, 0x20, 0x53,
            0x74, 0x61, 0x72, 0x74, 0x2d, 0x45, 0x64, 0x67, 0x65, 0x43, 0x64, 0x70, 0x50, 0x6f,
            0x72, 0x74, 0x46, 0x6f, 0x72, 0x77, 0x61, 0x72, 0x64, 0x2e, 0x70, 0x73, 0x31, 0xa1,
            0xa3, 0xb4, 0xcb, 0xbd, 0xc5, 0xb1, 0xbe, 0xb0, 0xfc, 0xba, 0xac, 0xd0, 0xe8, 0xd2,
            0xaa, 0xb9, 0xdc, 0xc0, 0xed, 0xd4, 0xb1, 0xc8, 0xa8, 0xcf, 0xde, 0xb5, 0xc4, 0x20,
            0x22, 0x23, 0x72, 0x65, 0x71, 0x75, 0x69, 0x72, 0x65, 0x73, 0x22, 0x20, 0xd3, 0xef,
            0xbe, 0xe4, 0xa1, 0xa3, 0x0d, 0x0a,
        ];
        assert!(is_dbcs_codepage(936));
        assert!(is_windows_lead_byte(936, 0xce));
        assert!(!is_windows_lead_byte(936, b'A'));

        let mut dec = OutputDecoder::new(
            true,
            |b| decode_windows_codepage(936, b),
            |b| is_windows_lead_byte(936, b),
        );
        let mut decoded = String::new();
        for chunk in gbk.chunks(5) {
            if let Some(text) = dec.push(chunk) {
                decoded.push_str(&text);
            }
        }
        if let Some(text) = dec.finish() {
            decoded.push_str(&text);
        }
        assert_eq!(
            decoded,
            "无法运行脚本 Start-EdgeCdpPortForward.ps1。此脚本包含需要管理员权限的 \"#requires\" 语句。\r\n"
        );
    }
}
