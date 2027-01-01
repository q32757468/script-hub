use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::{Component, Path};

pub const VERSION: u32 = 1;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    #[serde(default)]
    pub launch_at_login: bool,
    #[serde(default = "default_true")]
    pub lightweight_mode: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            launch_at_login: false,
            lightweight_mode: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Variable {
    pub value: Option<String>,
    #[serde(default)]
    pub allow_empty: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Part {
    Program { value: String },
    Text { value: String },
    File { file_id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    Direct { text: String },
    Composed { parts: Vec<Part> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Task {
    pub id: String,
    pub name: String,
    pub command: Command,
    pub working_directory: String,
    #[serde(default)]
    pub environment: BTreeMap<String, String>,
    #[serde(default)]
    pub variables: BTreeMap<String, Variable>,
    #[serde(default)]
    pub auto_start: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportedFile {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Link {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default = "default_true")]
    pub show_in_tray: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub version: u32,
    pub settings: Settings,
    pub tasks: Vec<Task>,
    #[serde(default)]
    pub links: Vec<Link>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            version: VERSION,
            settings: Settings::default(),
            tasks: vec![],
            links: vec![],
        }
    }
}

const RESERVED_TAURI_HOSTS: &[&str] = &["tauri.localhost", "ipc.localhost", "asset.localhost"];

pub fn is_reserved_tauri_host(host: &str) -> bool {
    let normalized = host.trim_end_matches('.').to_ascii_lowercase();
    RESERVED_TAURI_HOSTS.iter().any(|reserved| {
        normalized == *reserved
            || normalized
                .strip_suffix(reserved)
                .is_some_and(|prefix| prefix.ends_with('.'))
    })
}

pub fn is_allowed_link_url(url: &tauri::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url
            .host_str()
            .is_some_and(|host| !host.is_empty() && !is_reserved_tauri_host(host))
}

pub fn redact_url_for_error(raw: &str) -> String {
    match tauri::Url::parse(raw) {
        Ok(url) => match url.host_str() {
            Some(host) => match url.port() {
                Some(port) => format!("{}://{host}:{port}", url.scheme()),
                None => format!("{}://{host}", url.scheme()),
            },
            None => format!("{}://", url.scheme()),
        },
        Err(_) => "<无效 URL>".into(),
    }
}

pub fn parse_link_url(raw: &str) -> Result<tauri::Url, String> {
    if raw.is_empty() {
        return Err("快捷链接 URL 不能为空".into());
    }
    if raw != raw.trim() || raw.chars().any(char::is_control) {
        return Err("快捷链接 URL 不能包含首尾空白或控制字符".into());
    }
    let url = tauri::Url::parse(raw)
        .map_err(|_| "快捷链接 URL 格式无效，请填写完整的 http:// 或 https:// 地址".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("快捷链接仅支持 http:// 或 https:// 协议".into());
    }
    let Some(host) = url.host_str().filter(|host| !host.is_empty()) else {
        return Err("快捷链接 URL 缺少有效主机名".into());
    };
    if is_reserved_tauri_host(host) {
        return Err(format!(
            "快捷链接不能指向应用内部保留地址（{}）",
            redact_url_for_error(raw)
        ));
    }
    Ok(url)
}

pub fn valid_link_name(name: &str) -> bool {
    !name.trim().is_empty() && !name.chars().any(char::is_control)
}

pub fn valid_file_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains(['/', '\\', '\0'])
        && Path::new(name).components().count() == 1
        && matches!(
            Path::new(name).components().next(),
            Some(Component::Normal(_))
        )
}

pub fn ignored_file_name(name: &str) -> bool {
    (name.starts_with(".script-hub-") && name.ends_with(".tmp"))
        || name.eq_ignore_ascii_case(".DS_Store")
        || name.eq_ignore_ascii_case("Thumbs.db")
        || name.eq_ignore_ascii_case("ehthumbs.db")
        || name.eq_ignore_ascii_case("desktop.ini")
}

pub fn same_file_id(a: &str, b: &str) -> bool {
    #[cfg(windows)]
    {
        a.to_lowercase() == b.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

/// Scans the flat `files/` directory for regular user files, excluding subdirectories and metadata junk.
pub fn list_files(root: &Path) -> Result<Vec<ImportedFile>, String> {
    let dir = root.join("files");
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.path().is_file() {
            continue;
        }
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !valid_file_name(&name) || ignored_file_name(&name) {
            continue;
        }
        files.push(ImportedFile {
            id: name.clone(),
            name,
        });
    }
    files.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(files)
}

pub fn resolve_file_path(root: &Path, file_id: &str) -> std::path::PathBuf {
    if let Ok(files) = list_files(root)
        && let Some(found) = files.into_iter().find(|f| same_file_id(&f.id, file_id))
    {
        return root.join("files").join(found.id);
    }
    root.join("files").join(file_id)
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn variable_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes
        .next()
        .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

// A single left-to-right pass keeps escaped placeholders and substituted values literal.
pub fn substitute(
    text: &str,
    variables: &BTreeMap<String, Variable>,
    names: &mut HashSet<String>,
    strict: bool,
) -> Result<String, String> {
    let mut result = String::new();
    let mut i = 0;
    while i < text.len() {
        let escaped = text[i..].starts_with("$${");
        let prefix = if escaped { 3 } else { 2 };
        if (escaped || text[i..].starts_with("${"))
            && let Some(end) = text[i + prefix..].find('}')
        {
            let name = &text[i + prefix..i + prefix + end];
            if variable_name(name) {
                if escaped {
                    result.push_str(&format!("${{{name}}}"));
                } else {
                    names.insert(name.to_owned());
                    match variables.get(name) {
                        Some(v)
                            if v.allow_empty || v.value.as_ref().is_some_and(|s| !s.is_empty()) =>
                        {
                            result.push_str(v.value.as_deref().unwrap_or(""));
                        }
                        _ if strict => return Err(format!("输入变量「{name}」尚未赋值")),
                        _ => result.push_str(&format!("${{{name}}}")),
                    }
                }
                i += prefix + end + 1;
                continue;
            }
        }
        let c = text[i..].chars().next().unwrap();
        result.push(c);
        i += c.len_utf8();
    }
    Ok(result)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub command: String,
    pub working_directory: String,
    pub environment: BTreeMap<String, String>,
    pub variable_names: Vec<String>,
}

pub fn render(task: &Task, root: &Path, strict: bool) -> Result<Preview, String> {
    let mut names = HashSet::new();
    let mut sub = |s: &str| substitute(s, &task.variables, &mut names, strict);
    let command = match &task.command {
        Command::Direct { text } => sub(text)?,
        Command::Composed { parts } => parts
            .iter()
            .map(|part| match part {
                Part::Program { value } | Part::Text { value } => sub(value),
                Part::File { file_id } => {
                    if file_id.is_empty() {
                        return Err("请选择导入文件".into());
                    }
                    if !valid_file_name(file_id) {
                        return Err(format!("导入文件名称无效：{file_id}"));
                    }
                    let path = resolve_file_path(root, file_id);
                    if strict && !path.is_file() {
                        return Err(format!("导入文件不存在或已丢失：{file_id}"));
                    }
                    quote_file(&path.to_string_lossy())
                }
            })
            .collect::<Result<Vec<_>, _>>()?
            .join(" "),
    };
    let working_directory = sub(&task.working_directory)?;
    let environment = task
        .environment
        .iter()
        .map(|(k, v)| Ok((k.clone(), sub(v)?)))
        .collect::<Result<BTreeMap<_, _>, String>>()?;
    let mut variable_names: Vec<_> = names.into_iter().collect();
    variable_names.sort();
    Ok(Preview {
        command,
        working_directory,
        environment,
        variable_names,
    })
}

fn quote_file(path: &str) -> Result<String, String> {
    #[cfg(windows)]
    {
        // cmd expands % even within quotes. Refuse an unrepresentable managed path.
        if path.contains(['%', '!', '"', '\r', '\n']) {
            return Err("当前文件路径含命令解释器无法安全引用的字符，请更改用户目录".into());
        }
        Ok(format!("\"{path}\""))
    }
    #[cfg(not(windows))]
    {
        Ok(format!("'{}'", path.replace('\'', "'\\''")))
    }
}

impl Config {
    pub fn validate(&self, root: &Path) -> Result<(), String> {
        if self.version != VERSION {
            return Err(format!(
                "不支持配置版本 {}，当前支持版本 {VERSION}。请使用匹配版本的软件。",
                self.version
            ));
        }
        let mut ids = HashSet::new();
        for task in &self.tasks {
            if !valid_id(&task.id) || !ids.insert(&task.id) || task.name.trim().is_empty() {
                return Err("任务名称必填，任务 ID 必须有效且唯一".into());
            }
            if task.working_directory.trim().is_empty() || task.working_directory.contains('\0') {
                return Err(format!("任务「{}」的工作目录无效", task.name));
            }
            if let Command::Composed { parts } = &task.command {
                if !matches!(parts.first(), Some(Part::Program { value }) if !value.trim().is_empty())
                    || parts
                        .iter()
                        .skip(1)
                        .any(|p| matches!(p, Part::Program { .. }))
                {
                    return Err("组合命令首项必须是程序，后续仅允许文件引用与文本".into());
                }
            } else if let Command::Direct { text } = &task.command
                && text.trim().is_empty()
            {
                return Err(format!("任务「{}」的命令不能为空", task.name));
            }
            if task
                .environment
                .iter()
                .any(|(k, v)| k.is_empty() || k.contains(['=', '\0']) || v.contains('\0'))
            {
                return Err("任务环境变量的名称或值无效".into());
            }
            if task.variables.keys().any(|key| !variable_name(key)) {
                return Err("输入变量名称无效".into());
            }
            let p = render(task, root, false)?;
            if p.command.contains('\0')
                || p.working_directory.contains('\0')
                || p.environment.values().any(|v| v.contains('\0'))
            {
                return Err("替换后的命令、工作目录和环境变量不能含空字符".into());
            }
        }
        let mut link_ids = HashSet::new();
        for link in &self.links {
            if !valid_id(&link.id) || !link_ids.insert(&link.id) {
                return Err("快捷链接 ID 必须有效且唯一".into());
            }
            if !valid_link_name(&link.name) {
                return Err("快捷链接名称必填且不能包含控制字符".into());
            }
            parse_link_url(&link.url)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn placeholders_are_case_sensitive_escaped_and_non_recursive() {
        let vars = BTreeMap::from([
            (
                "name".into(),
                Variable {
                    value: Some("${other}".into()),
                    allow_empty: false,
                },
            ),
            (
                "empty".into(),
                Variable {
                    value: None,
                    allow_empty: true,
                },
            ),
        ]);
        let mut names = HashSet::new();
        assert_eq!(
            substitute(
                "$${skip} ${name} ${empty} ${2bad} 中文",
                &vars,
                &mut names,
                true
            )
            .unwrap(),
            "${skip} ${other}  ${2bad} 中文"
        );
        assert_eq!(
            names,
            HashSet::from(["name".to_string(), "empty".to_string()])
        );
        assert!(substitute("${Name}", &vars, &mut names, true).is_err());
    }

    #[test]
    fn list_files_reads_flat_directory_and_render_allows_missing_file_unless_strict() {
        let root = std::env::temp_dir().join(format!("script-hub-model-{}", uuid::Uuid::new_v4()));
        let files_dir = root.join("files");
        std::fs::create_dir_all(files_dir.join("nested")).unwrap();
        std::fs::write(files_dir.join("nested/ignored.py"), "x").unwrap();
        std::fs::write(files_dir.join(".DS_Store"), "junk").unwrap();
        std::fs::write(files_dir.join("Thumbs.db"), "junk").unwrap();
        std::fs::write(files_dir.join(".script-hub-123.tmp"), "tmp").unwrap();
        std::fs::write(files_dir.join("b.py"), "print('b')").unwrap();
        std::fs::write(files_dir.join("A.py"), "print('a')").unwrap();

        let files = list_files(&root).unwrap();
        assert_eq!(
            files,
            vec![
                ImportedFile {
                    id: "A.py".into(),
                    name: "A.py".into(),
                },
                ImportedFile {
                    id: "b.py".into(),
                    name: "b.py".into(),
                },
            ]
        );

        let task = Task {
            id: "t1".into(),
            name: "测试".into(),
            command: Command::Composed {
                parts: vec![
                    Part::Program {
                        value: "python".into(),
                    },
                    Part::File {
                        file_id: "missing.py".into(),
                    },
                ],
            },
            working_directory: root.to_string_lossy().into(),
            environment: BTreeMap::new(),
            variables: BTreeMap::new(),
            auto_start: false,
        };
        let mut config = Config::default();
        config.tasks.push(task.clone());
        assert!(config.validate(&root).is_ok());
        assert!(render(&task, &root, false).is_ok());
        assert!(
            render(&task, &root, true)
                .unwrap_err()
                .contains("missing.py")
        );

        let invalid = Task {
            command: Command::Composed {
                parts: vec![
                    Part::Program {
                        value: "python".into(),
                    },
                    Part::File {
                        file_id: "../escape.py".into(),
                    },
                ],
            },
            ..task
        };
        assert!(render(&invalid, &root, false).is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn settings_default_enables_lightweight_mode_and_parses_legacy_config() {
        let default_cfg = Config::default();
        assert!(!default_cfg.settings.launch_at_login);
        assert!(default_cfg.settings.lightweight_mode);

        let legacy: Config =
            serde_json::from_str(r#"{"version":1,"settings":{"launchAtLogin":true},"tasks":[]}"#)
                .unwrap();
        assert!(legacy.settings.launch_at_login);
        assert!(legacy.settings.lightweight_mode);

        let disabled: Config = serde_json::from_str(
            r#"{"version":1,"settings":{"launchAtLogin":false,"lightweightMode":false},"tasks":[]}"#,
        )
        .unwrap();
        assert!(!disabled.settings.lightweight_mode);
        assert!(legacy.links.is_empty());
    }

    #[test]
    fn links_validate_url_name_id_and_default_show_in_tray() {
        let root = std::env::temp_dir().join(format!("script-hub-links-{}", uuid::Uuid::new_v4()));
        let parsed: Config = serde_json::from_str(
            r#"{"version":1,"settings":{},"tasks":[],"links":[{"id":"local-1","name":"本地后台","url":"http://127.0.0.1:8080/admin"},{"id":"ipv6","name":"IPv6","url":"http://[::1]:3000/","showInTray":false}]}"#,
        )
        .unwrap();
        assert!(parsed.links[0].show_in_tray);
        assert!(!parsed.links[1].show_in_tray);
        assert!(parsed.validate(&root).is_ok());

        for valid_url in [
            "http://localhost:5173",
            "https://example.com/path?a=1#b",
            "http://notauri.localhost:8080",
            "https://user:pass@internal.example/app",
        ] {
            assert!(
                parse_link_url(valid_url).is_ok(),
                "should allow {valid_url}"
            );
        }

        for invalid_url in [
            "",
            "   ",
            " http://example.com",
            "http://example.com ",
            "http://example.com/\nfoo",
            "http://example.com/\tfoo",
            "example.com",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,hi",
            "http://tauri.localhost/index.html",
            "https://TAURI.LOCALHOST./x",
            "http://sub.ipc.localhost/call",
            "https://asset.localhost/a",
        ] {
            assert!(
                parse_link_url(invalid_url).is_err(),
                "should reject {invalid_url:?}"
            );
        }

        let err = parse_link_url("https://alice:secret@tauri.localhost:443/").unwrap_err();
        assert!(!err.contains("secret"));
        assert!(!err.contains("alice"));
        assert!(err.contains("https://tauri.localhost"));
        assert_eq!(
            redact_url_for_error("https://example.com:8443/callback?token=xyz"),
            "https://example.com:8443"
        );

        assert!(!valid_link_name(""));
        assert!(!valid_link_name("   "));
        assert!(!valid_link_name("bad\nname"));
        assert!(!valid_link_name("bad\0name"));
        assert!(valid_link_name("管理后台 & 日志"));

        let mut dup = parsed.clone();
        dup.links.push(Link {
            id: "local-1".into(),
            name: "重复ID".into(),
            url: "http://localhost:9000".into(),
            show_in_tray: true,
        });
        assert!(dup.validate(&root).is_err());

        let mut same_name_and_url = parsed;
        same_name_and_url.links.push(Link {
            id: "local-2".into(),
            name: "本地后台".into(),
            url: "http://127.0.0.1:8080/admin".into(),
            show_in_tray: true,
        });
        assert!(same_name_and_url.validate(&root).is_ok());
    }
}
