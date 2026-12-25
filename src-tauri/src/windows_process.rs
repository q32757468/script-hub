//! Native Windows startup keeps the console hidden and suspends the initial thread
//! until its process has been placed in a kill-on-close Job Object.
//! Simple executable invocations and standard npm/pnpm `.cmd` shims are launched
//! directly without an intermediate `cmd.exe` process; shell syntax, built-ins,
//! and custom batch scripts fall back to `cmd.exe /D /S /C`.
use crate::{model::Preview, process::run_marker};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs::File,
    mem::{size_of, zeroed},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        process::ExitStatusExt,
    },
    path::{Path, PathBuf},
    process::ExitStatus,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::SECURITY_ATTRIBUTES,
    Storage::FileSystem::*,
    System::{Pipes::*, Threading::*},
};

const DEFAULT_PATHEXT: &str = ".COM;.EXE;.BAT;.CMD";
const MAX_SHIM_BYTES: u64 = 16 * 1024;
const CMD_BUILTINS: &[&str] = &[
    "assoc", "break", "call", "cd", "chdir", "cls", "color", "copy", "date", "del", "dir",
    "dpath", "echo", "endlocal", "erase", "exit", "for", "ftype", "goto", "if", "keys", "md",
    "mkdir", "mklink", "move", "path", "pause", "popd", "prompt", "pushd", "rd", "rem", "ren",
    "rename", "rmdir", "set", "setlocal", "shift", "start", "time", "title", "type", "ver",
    "verify", "vol",
];

type Result<T> = std::result::Result<T, String>;
type EnvMap = BTreeMap<String, (OsString, OsString)>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LaunchMode {
    DirectExe,
    UnwrappedNodeShim,
    CmdFallback,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LaunchPlan {
    pub mode: LaunchMode,
    pub application: PathBuf,
    pub command_line: String,
    pub extra_env: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct NodeShim {
    prefer_local_node: bool,
    node_args: Vec<String>,
    script_path: PathBuf,
    prepend_node_path: Option<String>,
}

fn error() -> String {
    std::io::Error::last_os_error().to_string()
}
fn wide(text: &std::ffi::OsStr) -> Vec<u16> {
    text.encode_wide().chain(Some(0)).collect()
}
fn handle(raw: HANDLE) -> OwnedHandle {
    unsafe { OwnedHandle::from_raw_handle(raw as RawHandle) }
}

fn quote_win32_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| matches!(c, ' ' | '\t' | '"')) {
        return arg.to_owned();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                for _ in 0..backslashes * 2 + 1 {
                    out.push('\\');
                }
                out.push('"');
                backslashes = 0;
            }
            _ => {
                for _ in 0..backslashes {
                    out.push('\\');
                }
                backslashes = 0;
                out.push(ch);
            }
        }
    }
    for _ in 0..backslashes * 2 {
        out.push('\\');
    }
    out.push('"');
    out
}

fn build_cmdline(parts: &[&str], raw_rest: &str) -> String {
    let mut out = parts
        .iter()
        .map(|part| quote_win32_arg(part))
        .collect::<Vec<_>>()
        .join(" ");
    if !raw_rest.is_empty() {
        out.push(' ');
        out.push_str(raw_rest);
    }
    out
}

/// Splits a simple Windows command line into `(program, raw_rest)` if it contains
/// no `cmd.exe` metacharacters, variable expansions, newlines, or unclosed quotes.
fn split_direct_command(command: &str) -> Option<(String, &str)> {
    let trimmed = command.trim_start_matches([' ', '\t']);
    if trimmed.is_empty() {
        return None;
    }

    // Validate the full command line against cmd.exe syntax rules first.
    let mut in_quotes = false;
    for ch in trimmed.chars() {
        if matches!(ch, '%' | '\r' | '\n') {
            return None;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            continue;
        }
        if !in_quotes && matches!(ch, '|' | '&' | '<' | '>' | '(' | ')' | '^') {
            return None;
        }
    }
    if in_quotes {
        return None;
    }

    // Extract the first token (program) while preserving the exact tail substring.
    let mut program = String::new();
    let mut in_quotes = false;
    let mut end_idx = trimmed.len();
    for (idx, ch) in trimmed.char_indices() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && matches!(ch, ' ' | '\t') {
            end_idx = idx;
            break;
        } else {
            program.push(ch);
        }
    }
    if program.is_empty() {
        return None;
    }
    let rest = trimmed[end_idx..].trim_start_matches([' ', '\t']);
    Some((program, rest))
}

fn has_path_component(program: &str) -> bool {
    program.contains(['\\', '/'])
        || (program.len() >= 2 && program.as_bytes()[1] == b':')
}

fn is_cmd_builtin(program: &str) -> bool {
    let lower = program.to_ascii_lowercase();
    CMD_BUILTINS.contains(&lower.as_str())
}

fn env_string(environment: &EnvMap, key_upper: &str) -> Option<String> {
    environment
        .get(key_upper)
        .map(|(_, v)| v.to_string_lossy().into_owned())
}

fn pathext_list(environment: &EnvMap) -> Vec<String> {
    let raw = env_string(environment, "PATHEXT").unwrap_or_else(|| DEFAULT_PATHEXT.to_owned());
    let mut exts: Vec<String> = raw
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            let lower = s.to_ascii_lowercase();
            if lower.starts_with('.') {
                lower
            } else {
                format!(".{lower}")
            }
        })
        .collect();
    if exts.is_empty() {
        exts = DEFAULT_PATHEXT
            .split(';')
            .map(str::to_ascii_lowercase)
            .collect();
    }
    exts
}

fn find_in_dir(dir: &Path, name: &str, exts: &[String]) -> Option<PathBuf> {
    let exact = dir.join(name);
    let has_ext = Path::new(name).extension().is_some();
    if has_ext && exact.is_file() {
        return Some(exact);
    }
    for ext in exts {
        let candidate = dir.join(format!("{name}{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn resolve_executable(
    program: &str,
    working_directory: &Path,
    environment: &EnvMap,
) -> Option<PathBuf> {
    let exts = pathext_list(environment);
    if has_path_component(program) {
        let base = if Path::new(program).is_absolute() {
            PathBuf::from(program)
        } else {
            working_directory.join(program)
        };
        if base.extension().is_some() && base.is_file() {
            return Some(base);
        }
        for ext in &exts {
            let mut os = base.as_os_str().to_os_string();
            os.push(ext);
            let candidate = PathBuf::from(os);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        return None;
    }

    if is_cmd_builtin(program) {
        return None;
    }

    if let Some(found) = find_in_dir(working_directory, program, &exts) {
        return Some(found);
    }

    let path_var = env_string(environment, "PATH")?;
    for entry in path_var.split(';') {
        let cleaned = entry.trim().trim_matches('"');
        if cleaned.is_empty() {
            continue;
        }
        if let Some(found) = find_in_dir(Path::new(cleaned), program, &exts) {
            return Some(found);
        }
    }
    None
}

fn strip_at(line: &str) -> &str {
    let s = line.trim();
    s.strip_prefix('@').map(str::trim_start).unwrap_or(s)
}

fn expand_dp0(text: &str, shim_dir: &Path) -> Option<String> {
    let mut dir_str = shim_dir.to_string_lossy().into_owned();
    if !dir_str.ends_with(['\\', '/']) {
        dir_str.push('\\');
    }
    let replaced = text
        .replace("%~dp0\\", &dir_str)
        .replace("%~dp0/", &dir_str)
        .replace("%~dp0", &dir_str)
        .replace("%dp0%\\", &dir_str)
        .replace("%dp0%/", &dir_str)
        .replace("%dp0%", &dir_str);
    if replaced.contains('%') {
        return None;
    }
    Some(replaced)
}

fn parse_batch_tokens(text: &str) -> Option<Vec<String>> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut has_token = false;
    for ch in text.chars() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
                has_token = true;
            }
            ' ' | '\t' if !in_quotes => {
                if has_token {
                    tokens.push(std::mem::take(&mut current));
                    has_token = false;
                }
            }
            _ => {
                current.push(ch);
                has_token = true;
            }
        }
    }
    if in_quotes {
        return None;
    }
    if has_token {
        tokens.push(current);
    }
    Some(tokens)
}

fn parse_node_invocation_tail(tail: &str, shim_dir: &Path) -> Option<(Vec<String>, PathBuf)> {
    let trimmed = tail.trim();
    let without_star = trimmed.strip_suffix("%*")?;
    if !without_star.is_empty()
        && !without_star.ends_with([' ', '\t'])
    {
        return None;
    }
    let tokens = parse_batch_tokens(without_star.trim())?;
    let (script_raw, flag_tokens) = tokens.split_last()?;
    let script_expanded = expand_dp0(script_raw, shim_dir)?;
    if script_expanded.is_empty() {
        return None;
    }
    let mut node_args = Vec::with_capacity(flag_tokens.len());
    for token in flag_tokens {
        let expanded = expand_dp0(token, shim_dir)?;
        if expanded.contains(['|', '&', '<', '>', '\r', '\n']) {
            return None;
        }
        node_args.push(expanded);
    }
    Some((node_args, PathBuf::from(script_expanded)))
}

fn parse_set_node_path_value(line: &str) -> Option<&str> {
    let s = strip_at(line);
    let rest = s
        .get(..4)
        .filter(|p| p.eq_ignore_ascii_case("set "))
        .map(|_| s[4..].trim())?;
    let inner = rest
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .unwrap_or(rest);
    let (key, val) = inner.split_once('=')?;
    if !key.trim().eq_ignore_ascii_case("NODE_PATH") {
        return None;
    }
    Some(val)
}

fn is_pathext_js_strip(line: &str) -> bool {
    let compact: String = strip_at(line)
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    compact.eq_ignore_ascii_case("setpathext=%pathext:;.js;=;%")
}

/// Parses standard npm (`cmd-shim`) and pnpm (`@pnpm/cmd-shim`) `.cmd` wrappers.
/// Returns `None` for any non-standard or unrecognized batch script so the caller
/// safely falls back to `cmd.exe`.
fn unwrap_node_cmd_shim(shim_path: &Path, content: &str) -> Option<NodeShim> {
    let shim_dir = shim_path.parent()?;
    let lines: Vec<&str> = content
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if lines.is_empty() {
        return None;
    }

    let mut i = 0usize;
    let mut prepend_node_path: Option<String> = None;

    // Optional npm cmd-shim header lines and pnpm @SETLOCAL / NODE_PATH block.
    while i < lines.len() {
        let s = strip_at(lines[i]);
        let upper = s.to_ascii_uppercase();
        if matches!(
            upper.as_str(),
            "ECHO OFF"
                | "GOTO START"
                | ":FIND_DP0"
                | "SET DP0=%~DP0"
                | "SET \"DP0=%~DP0\""
                | "EXIT /B"
                | ":START"
                | "SETLOCAL"
                | "CALL :FIND_DP0"
        ) {
            i += 1;
            continue;
        }
        if upper == "IF NOT DEFINED NODE_PATH (" {
            // Expect:
            //   @SET "NODE_PATH=<val>"
            // ) ELSE (
            //   @SET "NODE_PATH=<val>;%NODE_PATH%"
            // )
            if i + 4 >= lines.len() {
                return None;
            }
            let val1 = parse_set_node_path_value(lines[i + 1])?;
            if !strip_at(lines[i + 2]).eq_ignore_ascii_case(") ELSE (") {
                return None;
            }
            let val2 = parse_set_node_path_value(lines[i + 3])?;
            if strip_at(lines[i + 4]) != ")" {
                return None;
            }
            let expected_val2 = format!("{val1};%NODE_PATH%");
            if !val2.eq_ignore_ascii_case(&expected_val2) {
                return None;
            }
            prepend_node_path = Some(expand_dp0(val1, shim_dir)?);
            i += 5;
            continue;
        }
        break;
    }

    if i >= lines.len() {
        return None;
    }

    // Format A: pnpm / classic cmd-shim
    //   @IF EXIST "%~dp0\node.exe" (
    //     "%~dp0\node.exe" [flags] "<script>" %*
    //   ) ELSE (
    //     [@SETLOCAL]
    //     @SET PATHEXT=%PATHEXT:;.JS;=;%
    //     node [flags] "<script>" %*
    //   )
    let branch_head = strip_at(lines[i]).to_ascii_uppercase();
    if branch_head == r#"IF EXIST "%~DP0\NODE.EXE" ("#
        || branch_head == r#"IF EXIST "%~DP0NODE.EXE" ("#
        || branch_head == r#"IF EXIST "%DP0%\NODE.EXE" ("#
        || branch_head == r#"IF EXIST "%DP0%NODE.EXE" ("#
    {
        i += 1;
        // Branch 1: either direct invocation (Format A) or SET "_prog=..." (Format B)
        if i >= lines.len() {
            return None;
        }
        let branch1 = strip_at(lines[i]);
        let branch1_upper = branch1.to_ascii_uppercase();
        if branch1_upper == r#"SET "_PROG=%DP0%\NODE.EXE""#
            || branch1_upper == r#"SET "_PROG=%DP0%NODE.EXE""#
            || branch1_upper == r#"SET "_PROG=%~DP0\NODE.EXE""#
            || branch1_upper == r#"SET "_PROG=%~DP0NODE.EXE""#
        {
            // Format B: npm cmd-shim
            i += 1;
            if i >= lines.len() || !strip_at(lines[i]).eq_ignore_ascii_case(") ELSE (") {
                return None;
            }
            i += 1;
            let mut saw_prog_node = false;
            while i < lines.len() && strip_at(lines[i]) != ")" {
                let b = strip_at(lines[i]);
                if b.eq_ignore_ascii_case(r#"SET "_prog=node""#)
                    || b.eq_ignore_ascii_case("SET _prog=node")
                {
                    saw_prog_node = true;
                } else if is_pathext_js_strip(b) {
                    // allowed
                } else {
                    return None;
                }
                i += 1;
            }
            if !saw_prog_node || i >= lines.len() || strip_at(lines[i]) != ")" {
                return None;
            }
            i += 1;
            // Expect exactly one final invocation line.
            if i + 1 != lines.len() {
                return None;
            }
            let exec_line = strip_at(lines[i]);
            let marker = r#"& "%_prog%""#;
            let pos = exec_line
                .to_ascii_lowercase()
                .find(&marker.to_ascii_lowercase())?;
            let prefix = exec_line[..pos].trim();
            if !prefix
                .to_ascii_lowercase()
                .starts_with("endlocal & goto #_undefined_# 2>nul || title %comspec%")
            {
                return None;
            }
            let tail = &exec_line[pos + marker.len()..];
            let (node_args, script_path) = parse_node_invocation_tail(tail, shim_dir)?;
            return Some(NodeShim {
                prefer_local_node: true,
                node_args,
                script_path,
                prepend_node_path,
            });
        }

        // Format A: branch 1 is `"%~dp0\node.exe" [flags] "<script>" %*`
        let local_prefixes = [
            r#""%~dp0\node.exe""#,
            r#""%~dp0node.exe""#,
            r#""%dp0%\node.exe""#,
            r#""%dp0%node.exe""#,
        ];
        let b1_tail = local_prefixes.iter().find_map(|prefix| {
            branch1
                .get(..prefix.len())
                .filter(|head| head.eq_ignore_ascii_case(prefix))
                .map(|_| &branch1[prefix.len()..])
        })?;
        let (b1_args, b1_script) = parse_node_invocation_tail(b1_tail, shim_dir)?;
        i += 1;
        if i >= lines.len() || !strip_at(lines[i]).eq_ignore_ascii_case(") ELSE (") {
            return None;
        }
        i += 1;
        let mut b2_parsed: Option<(Vec<String>, PathBuf)> = None;
        while i < lines.len() && strip_at(lines[i]) != ")" {
            let b = strip_at(lines[i]);
            if b.eq_ignore_ascii_case("SETLOCAL") || is_pathext_js_strip(b) {
                i += 1;
                continue;
            }
            if b2_parsed.is_none()
                && b.len() > 4
                && b[..4].eq_ignore_ascii_case("node")
                && b.as_bytes()[4].is_ascii_whitespace()
            {
                b2_parsed = Some(parse_node_invocation_tail(&b[4..], shim_dir)?);
                i += 1;
                continue;
            }
            return None;
        }
        if i + 1 != lines.len() || strip_at(lines[i]) != ")" {
            return None;
        }
        let (b2_args, b2_script) = b2_parsed?;
        if b1_args != b2_args || b1_script != b2_script {
            return None;
        }
        return Some(NodeShim {
            prefer_local_node: true,
            node_args: b1_args,
            script_path: b1_script,
            prepend_node_path,
        });
    }

    None
}

fn resolve_node_for_shim(
    shim_path: &Path,
    prefer_local_node: bool,
    working_directory: &Path,
    environment: &EnvMap,
) -> Option<PathBuf> {
    if prefer_local_node
        && let Some(local) = shim_path.parent().map(|d| d.join("node.exe"))
        && local.is_file()
    {
        return Some(local);
    }
    let resolved = resolve_executable("node", working_directory, environment)?;
    let ext = resolved.extension()?.to_string_lossy().to_ascii_lowercase();
    (ext == "exe" || ext == "com").then_some(resolved)
}

fn cmd_fallback_plan(command: &str) -> LaunchPlan {
    let shell = std::env::var_os("COMSPEC").unwrap_or_else(|| OsString::from("cmd.exe"));
    let shell_str = shell.to_string_lossy();
    LaunchPlan {
        mode: LaunchMode::CmdFallback,
        application: PathBuf::from(&shell),
        command_line: format!("\"{shell_str}\" /D /S /C \"{command}\""),
        extra_env: Vec::new(),
    }
}

pub(crate) fn plan_launch(
    command: &str,
    working_directory: &Path,
    environment: &EnvMap,
) -> LaunchPlan {
    let Some((program, rest)) = split_direct_command(command) else {
        return cmd_fallback_plan(command);
    };
    let Some(resolved) = resolve_executable(&program, working_directory, environment) else {
        return cmd_fallback_plan(command);
    };
    let ext = resolved
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    if ext == "exe" || ext == "com" {
        let app_str = resolved.to_string_lossy();
        let command_line = build_cmdline(&[app_str.as_ref()], rest);
        return LaunchPlan {
            mode: LaunchMode::DirectExe,
            application: resolved,
            command_line,
            extra_env: Vec::new(),
        };
    }

    if ext == "cmd"
        && let Ok(meta) = std::fs::metadata(&resolved)
        && meta.len() <= MAX_SHIM_BYTES
        && let Ok(content) = std::fs::read_to_string(&resolved)
        && let Some(shim) = unwrap_node_cmd_shim(&resolved, &content)
        && shim.script_path.is_file()
        && let Some(node_exe) = resolve_node_for_shim(
            &resolved,
            shim.prefer_local_node,
            working_directory,
            environment,
        )
    {
        let node_str = node_exe.to_string_lossy();
        let script_str = shim.script_path.to_string_lossy();
        let mut parts: Vec<&str> = Vec::with_capacity(2 + shim.node_args.len());
        parts.push(node_str.as_ref());
        for arg in &shim.node_args {
            parts.push(arg.as_str());
        }
        parts.push(script_str.as_ref());
        let command_line = build_cmdline(&parts, rest);

        let mut extra_env = Vec::new();
        if let Some(prepend) = shim.prepend_node_path {
            let value = match env_string(environment, "NODE_PATH") {
                Some(existing) if !existing.is_empty() => format!("{prepend};{existing}"),
                _ => prepend,
            };
            extra_env.push(("NODE_PATH".to_owned(), value));
        }

        return LaunchPlan {
            mode: LaunchMode::UnwrappedNodeShim,
            application: node_exe,
            command_line,
            extra_env,
        };
    }

    cmd_fallback_plan(command)
}

pub struct WindowsChild {
    process: OwnedHandle,
    thread: Option<OwnedHandle>,
    pid: u32,
    pub stdout: Option<File>,
    pub stderr: Option<File>,
}
impl AsRawHandle for WindowsChild {
    fn as_raw_handle(&self) -> RawHandle {
        self.process.as_raw_handle()
    }
}
impl WindowsChild {
    pub fn id(&self) -> u32 {
        self.pid
    }
    pub fn resume(&mut self) -> Result<()> {
        let thread = self.thread.take().ok_or("初始线程已恢复")?;
        if unsafe { ResumeThread(thread.as_raw_handle() as _) } == u32::MAX {
            return Err(error());
        }
        Ok(())
    }
    pub fn try_wait(&mut self) -> Result<Option<ExitStatus>> {
        let result = unsafe { WaitForSingleObject(self.as_raw_handle() as _, 0) };
        if result == WAIT_TIMEOUT {
            return Ok(None);
        }
        if result != WAIT_OBJECT_0 {
            return Err(error());
        }
        let mut code = 0;
        if unsafe { GetExitCodeProcess(self.as_raw_handle() as _, &mut code) } == 0 {
            return Err(error());
        }
        Ok(Some(ExitStatus::from_raw(code)))
    }
    pub fn wait(&mut self) -> Result<ExitStatus> {
        if unsafe { WaitForSingleObject(self.as_raw_handle() as _, INFINITE) } != WAIT_OBJECT_0 {
            return Err(error());
        }
        self.try_wait()?.ok_or("进程尚未结束".into())
    }
    pub fn spawn(preview: &Preview, run_id: &str, job: HANDLE) -> Result<Self> {
        let attrs = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: null_mut(),
            bInheritHandle: 1,
        };
        let pipe = || -> Result<(File, OwnedHandle)> {
            let (mut read, mut write) = (null_mut(), null_mut());
            if unsafe { CreatePipe(&mut read, &mut write, &attrs, 0) } == 0 {
                return Err(error());
            }
            let read = handle(read);
            let write = handle(write);
            if unsafe { SetHandleInformation(read.as_raw_handle() as _, HANDLE_FLAG_INHERIT, 0) }
                == 0
            {
                return Err(error());
            }
            Ok((File::from(read), write))
        };
        let (stdout, stdout_write) = pipe()?;
        let (stderr, stderr_write) = pipe()?;
        let nul: Vec<_> = "NUL".encode_utf16().chain(Some(0)).collect();
        let input = unsafe {
            CreateFileW(
                nul.as_ptr(),
                GENERIC_READ,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                &attrs,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                null_mut(),
            )
        };
        if input == INVALID_HANDLE_VALUE {
            return Err(error());
        }
        let input = handle(input);
        let handles = [
            input.as_raw_handle(),
            stdout_write.as_raw_handle(),
            stderr_write.as_raw_handle(),
        ];
        let mut bytes = 0;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut bytes);
        }
        if bytes == 0 {
            return Err(error());
        }
        // usize backing storage provides the alignment required by the opaque list.
        let mut buffer = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        let list = buffer.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
        if unsafe { InitializeProcThreadAttributeList(list, 2, 0, &mut bytes) } == 0 {
            return Err(error());
        }
        struct Attributes(LPPROC_THREAD_ATTRIBUTE_LIST);
        impl Drop for Attributes {
            fn drop(&mut self) {
                unsafe {
                    DeleteProcThreadAttributeList(self.0);
                }
            }
        }
        let _attributes = Attributes(list);
        if unsafe {
            UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                handles.as_ptr() as _,
                size_of::<[RawHandle; 3]>(),
                null_mut(),
                null(),
            )
        } == 0
        {
            return Err(error());
        }
        // Assign at creation, eliminating the crash window between spawn and assignment.
        if unsafe {
            UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                &job as *const _ as _,
                size_of::<HANDLE>(),
                null_mut(),
                null(),
            )
        } == 0
        {
            return Err(error());
        }
        let mut startup: STARTUPINFOEXW = unsafe { zeroed() };
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
        startup.StartupInfo.wShowWindow = 0; // SW_HIDE
        startup.StartupInfo.hStdInput = input.as_raw_handle() as _;
        startup.StartupInfo.hStdOutput = stdout_write.as_raw_handle() as _;
        startup.StartupInfo.hStdError = stderr_write.as_raw_handle() as _;
        startup.lpAttributeList = list;
        // Windows environment names are case-insensitive. Preserve OS values and
        // apply task overrides using that same comparison.
        let mut environment: EnvMap = std::env::vars_os()
            .map(|(k, v)| (k.to_string_lossy().to_uppercase(), (k, v)))
            .collect();
        for (k, v) in &preview.environment {
            environment.insert(k.to_uppercase(), (k.into(), v.into()));
        }
        let marker = run_marker(run_id);
        environment.insert(marker.to_uppercase(), (marker.into(), "1".into()));

        let plan = plan_launch(
            &preview.command,
            Path::new(&preview.working_directory),
            &environment,
        );
        for (k, v) in plan.extra_env {
            environment.insert(k.to_uppercase(), (k.into(), v.into()));
        }

        let application = wide(plan.application.as_os_str());
        let mut command = wide(std::ffi::OsStr::new(&plan.command_line));
        let directory = wide(std::ffi::OsStr::new(&preview.working_directory));
        let mut block: Vec<u16> = Vec::new();
        for (_, (key, value)) in environment {
            block.extend(key.encode_wide());
            block.push('=' as u16);
            block.extend(value.encode_wide());
            block.push(0);
        }
        block.push(0);
        let mut info: PROCESS_INFORMATION = unsafe { zeroed() };
        let ok = unsafe {
            CreateProcessW(
                application.as_ptr(),
                command.as_mut_ptr(),
                null(),
                null(),
                1,
                CREATE_SUSPENDED
                    | CREATE_NEW_CONSOLE
                    | CREATE_UNICODE_ENVIRONMENT
                    | EXTENDED_STARTUPINFO_PRESENT,
                block.as_ptr() as _,
                directory.as_ptr(),
                &startup.StartupInfo,
                &mut info,
            )
        };
        if ok == 0 {
            return Err(format!(
                "启动失败：{}。请检查程序路径、工作目录和运行环境。",
                error()
            ));
        }
        Ok(Self {
            process: handle(info.hProcess),
            thread: Some(handle(info.hThread)),
            pid: info.dwProcessId,
            stdout: Some(stdout),
            stderr: Some(stderr),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::Read};

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(prefix: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "script-hub-{prefix}-{}",
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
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

    fn make_env(entries: &[(&str, &str)]) -> EnvMap {
        entries
            .iter()
            .map(|(k, v)| (k.to_uppercase(), (OsString::from(k), OsString::from(v))))
            .collect()
    }

    #[test]
    fn direct_exe_resolves_from_path_and_preserves_quoted_args() {
        let dir = TempDir::new("direct-exe");
        let bin_dir = dir.path().join("bin with space");
        fs::create_dir_all(&bin_dir).unwrap();
        let exe = bin_dir.join("mytool.exe");
        fs::write(&exe, b"").unwrap();

        let env = make_env(&[("PATH", &bin_dir.to_string_lossy())]);
        let plan = plan_launch(
            r#"mytool --flag="a b" -e "console.log(1)""#,
            dir.path(),
            &env,
        );
        assert_eq!(plan.mode, LaunchMode::DirectExe);
        assert_eq!(plan.application, exe);
        assert_eq!(
            plan.command_line,
            format!(
                r#""{}" --flag="a b" -e "console.log(1)""#,
                exe.to_string_lossy()
            )
        );
        assert!(plan.extra_env.is_empty());
    }

    #[test]
    fn shell_syntax_and_cmd_builtins_fall_back_to_cmd() {
        let dir = TempDir::new("fallback");
        let bin_dir = dir.path().join("bin");
        fs::create_dir_all(&bin_dir).unwrap();
        fs::write(bin_dir.join("mytool.exe"), b"").unwrap();
        // Even if echo.exe exists in PATH, bare `echo` must stay a cmd built-in.
        fs::write(bin_dir.join("echo.exe"), b"").unwrap();
        let env = make_env(&[("PATH", &bin_dir.to_string_lossy())]);

        for cmd in [
            "mytool a | mytool b",
            "mytool a && mytool b",
            "mytool a > out.txt",
            "mytool a < in.txt",
            "mytool (a)",
            "mytool ^a",
            "mytool %PATH%",
            r#"mytool "%USERPROFILE%""#,
            "mytool \"unclosed",
            "mytool a\nmytool b",
            "echo hello",
            "DIR /b",
            "nonexistent-tool --help",
        ] {
            let plan = plan_launch(cmd, dir.path(), &env);
            assert_eq!(
                plan.mode,
                LaunchMode::CmdFallback,
                "expected CmdFallback for `{cmd}`"
            );
        }
    }

    #[test]
    fn unwraps_pnpm_cmd_shim_with_node_path_merging() {
        let dir = TempDir::new("pnpm-shim");
        let node_dir = dir.path().join("nodejs");
        let bin_dir = dir.path().join("node_modules").join(".bin");
        let pkg_bin = dir.path().join("node_modules").join("vite").join("bin");
        fs::create_dir_all(&node_dir).unwrap();
        fs::create_dir_all(&bin_dir).unwrap();
        fs::create_dir_all(&pkg_bin).unwrap();

        let node_exe = node_dir.join("node.exe");
        let script = pkg_bin.join("vite.js");
        let shim = bin_dir.join("vite.cmd");
        fs::write(&node_exe, b"").unwrap();
        fs::write(&script, b"console.log('ok');").unwrap();
        fs::write(
            &shim,
            r#"@SETLOCAL
@IF NOT DEFINED NODE_PATH (
  @SET "NODE_PATH=D:\proj\node_modules\.pnpm\node_modules"
) ELSE (
  @SET "NODE_PATH=D:\proj\node_modules\.pnpm\node_modules;%NODE_PATH%"
)
@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe"  "%~dp0\..\vite\bin\vite.js" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\..\vite\bin\vite.js" %*
)
"#,
        )
        .unwrap();

        let path_val = format!("{};{}", bin_dir.display(), node_dir.display());
        let env_without_node_path = make_env(&[("PATH", &path_val)]);
        let plan = plan_launch("vite --host 0.0.0.0", dir.path(), &env_without_node_path);
        assert_eq!(plan.mode, LaunchMode::UnwrappedNodeShim);
        assert_eq!(plan.application, node_exe);
        assert!(plan.command_line.ends_with("--host 0.0.0.0"));
        assert_eq!(
            plan.extra_env,
            vec![(
                "NODE_PATH".to_owned(),
                r"D:\proj\node_modules\.pnpm\node_modules".to_owned()
            )]
        );

        let env_with_node_path = make_env(&[("PATH", &path_val), ("NODE_PATH", r"C:\custom")]);
        let plan2 = plan_launch("vite", dir.path(), &env_with_node_path);
        assert_eq!(plan2.mode, LaunchMode::UnwrappedNodeShim);
        assert_eq!(
            plan2.extra_env,
            vec![(
                "NODE_PATH".to_owned(),
                r"D:\proj\node_modules\.pnpm\node_modules;C:\custom".to_owned()
            )]
        );
    }

    #[test]
    fn unwraps_npm_cmd_shim_with_node_flags_and_prefers_local_node() {
        let dir = TempDir::new("npm-shim");
        let local_node = dir.path().join("node.exe");
        let pkg_bin = dir
            .path()
            .join("node_modules")
            .join("demo")
            .join("bin");
        fs::create_dir_all(&pkg_bin).unwrap();
        let script = pkg_bin.join("cli.js");
        let shim = dir.path().join("demo.cmd");
        fs::write(&local_node, b"").unwrap();
        fs::write(&script, b"console.log('demo');").unwrap();
        fs::write(
            &shim,
            r#"@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" --no-warnings "%dp0%\node_modules\demo\bin\cli.js" %*
"#,
        )
        .unwrap();

        let env = make_env(&[("PATH", &dir.path().to_string_lossy())]);
        let plan = plan_launch(r#"demo "hello world""#, dir.path(), &env);
        assert_eq!(plan.mode, LaunchMode::UnwrappedNodeShim);
        assert_eq!(plan.application, local_node);
        assert!(plan.command_line.contains("--no-warnings"));
        assert!(plan.command_line.ends_with(r#""hello world""#));
        assert!(plan.extra_env.is_empty());
    }

    #[test]
    fn custom_cmd_or_missing_script_falls_back_to_cmd() {
        let dir = TempDir::new("custom-cmd");
        let node_dir = dir.path().join("nodejs");
        fs::create_dir_all(&node_dir).unwrap();
        fs::write(node_dir.join("node.exe"), b"").unwrap();

        fs::write(
            dir.path().join("custom.cmd"),
            "@echo off\r\nset FOO=bar\r\nnode app.js %*\r\n",
        )
        .unwrap();
        fs::write(
            dir.path().join("broken-shim.cmd"),
            r#"@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe" "%~dp0\missing.js" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node "%~dp0\missing.js" %*
)
"#,
        )
        .unwrap();

        let path_val = format!("{};{}", dir.path().display(), node_dir.display());
        let env = make_env(&[("PATH", &path_val)]);
        assert_eq!(
            plan_launch("custom arg1", dir.path(), &env).mode,
            LaunchMode::CmdFallback
        );
        assert_eq!(
            plan_launch("broken-shim arg1", dir.path(), &env).mode,
            LaunchMode::CmdFallback
        );
    }

    #[test]
    fn end_to_end_unwrapped_shim_executes_node_without_cmd() {
        // Only run the real execution assertion when `node.exe` is available on PATH.
        let env: EnvMap = std::env::vars_os()
            .map(|(k, v)| (k.to_string_lossy().to_uppercase(), (k, v)))
            .collect();
        if resolve_executable("node", Path::new("."), &env).is_none() {
            return;
        }

        let dir = TempDir::new("e2e-shim");
        let script = dir.path().join("echo_args.js");
        let shim = dir.path().join("echo_args.cmd");
        fs::write(
            &script,
            "console.log(JSON.stringify({ ppid: process.ppid, argv: process.argv.slice(2), nodePath: process.env.NODE_PATH }));",
        )
        .unwrap();
        fs::write(
            &shim,
            r#"@SETLOCAL
@IF NOT DEFINED NODE_PATH (
  @SET "NODE_PATH=C:\fake-pnpm-store"
) ELSE (
  @SET "NODE_PATH=C:\fake-pnpm-store;%NODE_PATH%"
)
@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe" "%~dp0\echo_args.js" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node "%~dp0\echo_args.js" %*
)
"#,
        )
        .unwrap();

        let preview = Preview {
            command: r#"echo_args "hello world" --port=3000"#.into(),
            working_directory: dir.path().to_string_lossy().into_owned(),
            environment: BTreeMap::new(),
            variable_names: vec![],
        };
        let mut proc = crate::process::Process::spawn(&preview, "test-unwrapped-shim").unwrap();
        let mut out = String::new();
        proc.child
            .stdout
            .take()
            .unwrap()
            .read_to_string(&mut out)
            .unwrap();
        let status = proc.child.wait().unwrap();
        assert!(status.success(), "unexpected exit status: {status:?}");
        let parsed: serde_json::Value = serde_json::from_str(out.trim()).unwrap();
        assert_eq!(parsed["ppid"], serde_json::json!(std::process::id()));
        assert_eq!(parsed["argv"], serde_json::json!(["hello world", "--port=3000"]));
        assert!(
            parsed["nodePath"]
                .as_str()
                .unwrap_or_default()
                .starts_with(r"C:\fake-pnpm-store")
        );
    }

    #[test]
    fn end_to_end_direct_exe_executes_without_cmd() {
        let env: EnvMap = std::env::vars_os()
            .map(|(k, v)| (k.to_string_lossy().to_uppercase(), (k, v)))
            .collect();
        if resolve_executable("node", Path::new("."), &env).is_none() {
            return;
        }

        let dir = TempDir::new("e2e-direct");
        let preview = Preview {
            command: r#"node -e "console.log(process.ppid)""#.into(),
            working_directory: dir.path().to_string_lossy().into_owned(),
            environment: BTreeMap::new(),
            variable_names: vec![],
        };
        let mut proc = crate::process::Process::spawn(&preview, "test-direct-exe").unwrap();
        let mut out = String::new();
        proc.child
            .stdout
            .take()
            .unwrap()
            .read_to_string(&mut out)
            .unwrap();
        let status = proc.child.wait().unwrap();
        assert!(status.success(), "unexpected exit status: {status:?}");
        assert_eq!(out.trim().parse::<u32>().unwrap(), std::process::id());
    }
}
