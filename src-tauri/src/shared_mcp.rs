//! MCP servers from Settings › MCP & language servers, shared with every
//! provider.
//!
//! The Settings pane writes `mcp_servers.*` through Codex's app-server into
//! the app's own Codex configuration (`<app data>/codex-home/config.toml`),
//! which Codex reads natively. This module is the single place that reads
//! that same table for Claude and Cursor turns, at spawn time, so parents,
//! Mythra-managed sub-agents, scheduled and workflow runs all get the same
//! list. It reads the file directly instead of asking the app-server so a
//! Claude or Cursor turn never has to start Codex; Codex replaces the file
//! when it saves, and a file that does not parse is skipped for that turn.
//!
//! Translation rules (a Codex entry is forwarded only when it is a plain
//! definition another CLI can run the same way):
//! - `enabled = false`: left out everywhere.
//! - `command` (+ `args`, `env`, `env_vars`): stdio. `env_vars` names are
//!   resolved from the app's environment now; unset names are left out, as
//!   Codex does.
//! - `url` (+ `bearer_token_env_var`, `http_headers`, `env_http_headers`):
//!   streamable HTTP. A bearer variable that is not set keeps it Codex only,
//!   and so does a server Codex reports as signing in with OAuth.
//! - `cwd`, any `enabled_tools` (an empty list means no tools), a non-empty
//!   `disabled_tools`, or anything malformed: Codex
//!   only, because Claude and Cursor cannot express it and forwarding would
//!   run it differently (or expose tools the user turned off).
//! - The app's own `mythra_agents` bridge name is reserved and never shared.
//!
//! Resolved values (environment variables, tokens, headers) only ever go into
//! a private 0600 file (Claude) or the ACP stdin pipe (Cursor). They are never
//! put in argv and never logged; log lines name servers only.

use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use tauri::AppHandle;

const RESERVED_NAMES: &[&str] = &["mythra_agents"];
const BRIDGE_MARKER: &str = "--openkiwi-agent-bridge";

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum SharedTransport {
    Stdio {
        command: String,
        args: Vec<String>,
        env: BTreeMap<String, String>,
    },
    Http {
        url: String,
        headers: BTreeMap<String, String>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SharedServer {
    pub name: String,
    pub transport: SharedTransport,
}

/// One `mcp_servers` entry and whether it can be forwarded.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Entry {
    Shared(SharedServer),
    CodexOnly { name: String, reason: &'static str },
    Off { name: String },
}

fn codex_config_path(app: &AppHandle) -> Result<PathBuf, String> {
    crate::release_qa::app_data_dir(app)
        .map(|directory| directory.join("codex-home").join("config.toml"))
        .map_err(|error| format!("Could not resolve Mythra Code app data: {error}"))
}

fn string_map(value: Option<&Value>) -> Option<BTreeMap<String, String>> {
    match value {
        None => Some(BTreeMap::new()),
        Some(Value::Object(map)) => map
            .iter()
            .map(|(key, value)| value.as_str().map(|value| (key.clone(), value.to_owned())))
            .collect(),
        Some(_) => None,
    }
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn non_empty_list(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Array(items)) => !items.is_empty(),
        Some(_) => true,
    }
}

fn translate(name: &str, entry: &Value, env: &dyn Fn(&str) -> Option<String>) -> Entry {
    let codex_only = |reason| Entry::CodexOnly { name: name.to_owned(), reason };
    let Some(table) = entry.as_object() else {
        return codex_only("Its Codex settings could not be read.");
    };
    match table.get("enabled") {
        Some(Value::Bool(false)) => return Entry::Off { name: name.to_owned() },
        None | Some(Value::Bool(true)) => {}
        Some(_) => return codex_only("Its Codex settings could not be read."),
    }
    if !valid_name(name) {
        return codex_only("Its name has characters other providers don't accept.");
    }
    if table.contains_key("cwd") {
        return codex_only("It runs from its own folder, which only Codex supports.");
    }
    // Any `enabled_tools`, even an empty one (zero tools in Codex), is an
    // allowlist; an empty `disabled_tools` restricts nothing.
    if table.contains_key("enabled_tools") || non_empty_list(table.get("disabled_tools")) {
        return codex_only("It limits which of its tools agents can use, which only Codex supports.");
    }
    let command = table.get("command").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty());
    let url = table.get("url").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty());
    match (command, url) {
        (Some(command), None) => {
            let Some(args) = (match table.get("args") {
                None => Some(Vec::new()),
                Some(Value::Array(args)) => args.iter().map(|arg| arg.as_str().map(str::to_owned)).collect(),
                Some(_) => None,
            }) else {
                return codex_only("Its Codex settings could not be read.");
            };
            if args.iter().any(|arg| arg == BRIDGE_MARKER) {
                return codex_only("It is a Mythra Code bridge.");
            }
            let Some(mut resolved) = string_map(table.get("env")) else {
                return codex_only("Its Codex settings could not be read.");
            };
            match table.get("env_vars") {
                None => {}
                Some(Value::Array(names)) => {
                    for item in names {
                        let variable = item.as_str().or_else(|| item.get("name").and_then(Value::as_str));
                        let Some(variable) = variable.filter(|variable| !variable.is_empty()) else {
                            return codex_only("Its Codex settings could not be read.");
                        };
                        if resolved.contains_key(variable) { continue; }
                        if let Some(value) = env(variable) {
                            resolved.insert(variable.to_owned(), value);
                        }
                    }
                }
                Some(_) => return codex_only("Its Codex settings could not be read."),
            }
            Entry::Shared(SharedServer {
                name: name.to_owned(),
                transport: SharedTransport::Stdio { command: command.to_owned(), args, env: resolved },
            })
        }
        (None, Some(url)) => {
            if !(url.starts_with("https://") || url.starts_with("http://")) {
                return codex_only("Its Codex settings could not be read.");
            }
            let Some(mut headers) = string_map(table.get("http_headers")) else {
                return codex_only("Its Codex settings could not be read.");
            };
            let Some(env_headers) = string_map(table.get("env_http_headers")) else {
                return codex_only("Its Codex settings could not be read.");
            };
            for (header, variable) in env_headers {
                if let Some(value) = env(&variable).filter(|value| !value.is_empty()) {
                    headers.insert(header, value);
                }
            }
            match table.get("bearer_token_env_var") {
                None => {}
                Some(Value::String(variable)) => {
                    let Some(token) = env(variable).filter(|token| !token.is_empty()) else {
                        return codex_only("Its sign-in token variable isn't set for Mythra Code.");
                    };
                    headers.insert("Authorization".into(), format!("Bearer {token}"));
                }
                Some(_) => return codex_only("Its Codex settings could not be read."),
            }
            Entry::Shared(SharedServer {
                name: name.to_owned(),
                transport: SharedTransport::Http { url: url.to_owned(), headers },
            })
        }
        _ => codex_only("It isn't a plain command or URL server."),
    }
}

/// Every `mcp_servers` entry in a Codex `config.toml`, in name order.
pub(crate) fn parse_entries(raw: &str, env: &dyn Fn(&str) -> Option<String>) -> Result<Vec<Entry>, String> {
    let table: toml::Table = raw.parse().map_err(|_| "The Codex configuration could not be parsed.".to_string())?;
    let table = serde_json::to_value(table).map_err(|_| "The Codex configuration could not be read.".to_string())?;
    let Some(servers) = table.get("mcp_servers") else { return Ok(Vec::new()); };
    let servers = servers.as_object().ok_or_else(|| "The Codex MCP server table is malformed.".to_string())?;
    let mut names: Vec<&String> = servers.keys().collect();
    names.sort();
    Ok(names
        .into_iter()
        .filter(|name| !RESERVED_NAMES.contains(&name.as_str()))
        .map(|name| translate(name, &servers[name], env))
        .collect())
}

fn process_env(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

/// URL servers Codex reports as signing in through it (OAuth, signed in or
/// not), from the app's latest `mcpServerStatus/list`. Their sign-in stays in
/// Codex's own credential store, so Claude and Cursor would connect without
/// it. Empty until the app has listed Codex's servers this run.
static CODEX_SIGN_IN: std::sync::Mutex<BTreeSet<String>> = std::sync::Mutex::new(BTreeSet::new());

const CODEX_SIGN_IN_REASON: &str = "It signs in through Codex, which other providers can't reuse.";

/// Replaces the names of servers that sign in through Codex.
#[tauri::command]
pub fn mcp_note_codex_sign_in(names: Vec<String>) {
    if let Ok(mut current) = CODEX_SIGN_IN.lock() {
        *current = names.into_iter().collect();
    }
}

fn load_entries(app: &AppHandle) -> Vec<Entry> {
    let signs_in = CODEX_SIGN_IN.lock().map(|names| names.clone()).unwrap_or_default();
    load_config_entries(app)
        .into_iter()
        .map(|entry| match entry {
            Entry::Shared(SharedServer { name, transport: SharedTransport::Http { .. } }) if signs_in.contains(&name) => {
                Entry::CodexOnly { name, reason: CODEX_SIGN_IN_REASON }
            }
            entry => entry,
        })
        .collect()
}

fn load_config_entries(app: &AppHandle) -> Vec<Entry> {
    let Ok(path) = codex_config_path(app) else { return Vec::new(); };
    let raw = match std::fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
        Err(_) => {
            eprintln!("mythra.mcp: could not read the Codex configuration; shared MCP servers skipped for this turn");
            return Vec::new();
        }
    };
    parse_entries(&raw, &process_env).unwrap_or_else(|reason| {
        eprintln!("mythra.mcp: {reason} Shared MCP servers skipped for this turn.");
        Vec::new()
    })
}

/// The servers a Claude or Cursor turn should receive right now.
pub(crate) fn shared_servers(app: &AppHandle) -> Vec<SharedServer> {
    load_entries(app)
        .into_iter()
        .filter_map(|entry| match entry {
            Entry::Shared(server) => Some(server),
            Entry::CodexOnly { name, reason } => {
                eprintln!("mythra.mcp: `{name}` stays Codex only: {reason}");
                None
            }
            Entry::Off { .. } => None,
        })
        .collect()
}

/// How Claude and native-Windows Cursor should start a stdio command. On
/// Windows they start it without a shell, so a script launcher such as `npx`
/// (really `npx.cmd`) may not start; Codex resolves those itself. A command
/// that resolves to a batch file goes through `cmd /d /c <full path> args`,
/// as Claude Code's docs advise, but only when nothing in it means anything
/// to cmd (see `cmd_plain`). Everything else, including `.exe` files and
/// commands that do not resolve, is passed unchanged, as on other platforms.
fn launch_command(command: &str, args: &[String]) -> (String, Vec<String>) {
    #[cfg(windows)]
    if let Some(script) = windows_batch_file(command) {
        let script = script.to_string_lossy();
        // Spaces in the path are fine: cmd keeps one quoted program path as
        // long as it holds no special characters and nothing else is quoted.
        let path_ok = !script.contains(['"', '%', '!', '^', '&', '|', '<', '>', '(', ')', '@']);
        if path_ok && args.iter().all(|arg| cmd_plain(arg)) {
            let mut wrapped = vec!["/d".to_owned(), "/c".to_owned(), script.into_owned()];
            wrapped.extend(args.iter().cloned());
            return ("cmd".to_owned(), wrapped);
        }
    }
    (command.to_owned(), args.to_vec())
}

/// An argument cmd passes through as written. Claude and Cursor quote each
/// argument for the program they start (here cmd.exe), not for cmd's own
/// parser, so cmd would see `%VAR%`, `&`, `|`, `^`, `<`, `>` and the quotes
/// they add. Only arguments that need no quoting or escaping are wrapped.
#[cfg(windows)]
fn cmd_plain(arg: &str) -> bool {
    !arg.is_empty()
        && !arg.chars().any(|c| {
            c.is_whitespace() || c.is_control() || matches!(c, '"' | '%' | '!' | '^' | '&' | '|' | '<' | '>' | '(' | ')')
        })
}

/// The `.cmd` or `.bat` file a bare command name (or absolute path) runs as,
/// searching absolute `PATH` folders with `PATHEXT` as Windows does, but
/// never the current folder. `None` for anything else, `.exe` included.
#[cfg(windows)]
fn windows_batch_file(command: &str) -> Option<PathBuf> {
    let path = Path::new(command);
    let folders: Vec<PathBuf> = if path.is_absolute() {
        vec![PathBuf::new()]
    } else if matches!(path.components().collect::<Vec<_>>()[..], [std::path::Component::Normal(_)]) {
        std::env::split_paths(&std::env::var_os("PATH")?).filter(|folder| folder.is_absolute()).collect()
    } else {
        return None;
    };
    let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    let mut extensions: Vec<&str> = pathext.split(';').filter(|ext| ext.starts_with('.')).collect();
    if path.extension().is_some() {
        extensions.insert(0, "");
    }
    let found = folders.iter().find_map(|folder| {
        extensions.iter().map(|ext| folder.join(format!("{command}{ext}"))).find(|candidate| candidate.is_file())
    })?;
    let extension = found.extension()?.to_str()?.to_ascii_lowercase();
    matches!(extension.as_str(), "cmd" | "bat").then_some(found)
}

/// Claude Code's `--mcp-config` document for these servers.
pub(crate) fn claude_config(servers: &[SharedServer]) -> Value {
    let mut entries = Map::new();
    for server in servers {
        let value = match &server.transport {
            SharedTransport::Stdio { command, args, env } => {
                let (command, args) = launch_command(command, args);
                let mut env = env.clone();
                // Codex starts MCP servers with a minimal environment. Claude
                // passes its own, which can hold the app-supplied Anthropic
                // key, so blank it unless the entry set it on purpose.
                env.entry("ANTHROPIC_API_KEY".into()).or_default();
                json!({ "type": "stdio", "command": command, "args": args, "env": env })
            }
            SharedTransport::Http { url, headers } => {
                json!({ "type": "http", "url": url, "headers": headers })
            }
        };
        entries.insert(server.name.clone(), value);
    }
    json!({ "mcpServers": entries })
}

fn private_root(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = crate::release_qa::app_data_dir(app)
        .map_err(|error| format!("Could not resolve Mythra Code app data: {error}"))?
        .join("shared-mcp")
        .join(std::process::id().to_string());
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("Could not create the private MCP directory: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700))
            .map_err(|error| format!("Could not secure the private MCP directory: {error}"))?;
    }
    Ok(directory)
}

/// The managed folder holding one private folder per app process.
fn managed_root(app: &AppHandle) -> Option<PathBuf> {
    crate::release_qa::app_data_dir(app).ok().map(|data| data.join("shared-mcp"))
}

/// A real folder, not a link to one (nor, on Windows, any reparse point), so
/// removing it can't act on a folder somewhere else.
fn real_directory(path: &Path) -> bool {
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    metadata.is_dir() && !metadata.file_type().is_symlink()
}

/// At startup: remove this process identity's leftovers, as the sub-agent
/// bridge does, then, off the startup path, the folders of earlier app
/// processes that have ended.
pub(crate) fn purge_stale(app: &AppHandle) {
    remove_own(app);
    if let Some(root) = managed_root(app) {
        std::thread::spawn(move || purge_ended_processes(&root));
    }
}

/// At exit: this process's per-turn MCP configs and system prompt files.
pub(crate) fn remove_own(app: &AppHandle) {
    let Some(root) = managed_root(app).filter(|root| real_directory(root)) else {
        return;
    };
    let own = root.join(std::process::id().to_string());
    if real_directory(&own) {
        let _ = std::fs::remove_dir_all(&own);
    }
}

/// A force-quit skips both the per-turn destructors and the exit handler, so
/// an old process's folder (with its prompt and MCP files) can survive. A
/// folder is removed only when its process is confirmed to have ended; a
/// running process (even one that reused the PID) or an unclear check keeps
/// it for a later launch.
fn purge_ended_processes(root: &Path) {
    if !real_directory(root) {
        return;
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    let own = std::process::id();
    for entry in entries.flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|name| name.parse::<u32>().ok()) else {
            continue;
        };
        let path = entry.path();
        if pid != 0 && pid != own && real_directory(&path) && process_ended(pid) {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

/// Read-only existence probe. Never signals or opens another process for
/// anything but querying whether it still runs.
#[cfg(unix)]
fn process_ended(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    // SAFETY: signal 0 checks existence only and never sends a signal.
    pid > 0
        && unsafe { libc::kill(pid, 0) } == -1
        && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
}

#[cfg(windows)]
fn process_ended(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_INVALID_PARAMETER};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // GetExitCodeProcess reports STILL_ACTIVE (259) for a running process.
    const STILL_ACTIVE: u32 = 259;
    // SAFETY: a query-only handle, closed before returning.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            // No such process; access denied and other failures keep the folder.
            return GetLastError() == ERROR_INVALID_PARAMETER;
        }
        let mut code = 0u32;
        let ended = GetExitCodeProcess(handle, &mut code) != 0 && code != STILL_ACTIVE;
        CloseHandle(handle);
        ended
    }
}

#[cfg(not(any(unix, windows)))]
fn process_ended(_pid: u32) -> bool {
    false
}

/// A private config file that is deleted when the turn that owns it ends.
pub(crate) struct PrivateConfig {
    path: PathBuf,
}

impl PrivateConfig {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for PrivateConfig {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn write_private(path: &Path, contents: &str) -> Result<(), String> {
    use std::io::Write;
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options
        .open(path)
        .map_err(|error| format!("Could not create the private MCP configuration: {error}"))?;
    file.write_all(contents.as_bytes())
        .map_err(|error| format!("Could not write the private MCP configuration: {error}"))
}

/// The `--mcp-config` document for the shared servers a Claude process should
/// receive right now, or None when there are none. Nothing is written, so a
/// turn can compare it with a warm process's launch first.
pub(crate) fn claude_config_text(app: &AppHandle) -> Option<String> {
    let servers = shared_servers(app);
    (!servers.is_empty()).then(|| claude_config(&servers).to_string())
}

/// Writes `config` (from `claude_config_text`) for one Claude process.
pub(crate) fn claude_config_file_from(app: &AppHandle, config: &str) -> Result<PrivateConfig, String> {
    let path = private_root(app)?.join(format!("{}.json", uuid::Uuid::new_v4()));
    let file = PrivateConfig { path };
    // `file` already owns the path, so a partial write is removed on error.
    write_private(file.path(), config)?;
    Ok(file)
}

/// Writes one Claude turn's assembled system prompt (instruction files and
/// Mythra Code's own instructions) for `--append-system-prompt-file`. Same
/// private folder and lifetime as the turn's MCP file; never logged.
pub(crate) fn claude_prompt_file(app: &AppHandle, prompt: &str) -> Result<PrivateConfig, String> {
    let path = private_root(app)?.join(format!("{}.prompt.md", uuid::Uuid::new_v4()));
    let file = PrivateConfig { path };
    write_private(file.path(), prompt)
        .map_err(|_| "Could not write this turn's system prompt to a private file.".to_string())?;
    Ok(file)
}

/// Server names Cursor Agent already loads itself from `~/.cursor/mcp.json`
/// (`home_config`, its contents) and the project's `.cursor/mcp.json`.
pub(crate) fn cursor_configured_names(home_config: Option<&str>, cwd: &Path) -> HashSet<String> {
    let mut names = HashSet::new();
    let project = std::fs::read_to_string(cwd.join(".cursor").join("mcp.json")).ok();
    for raw in home_config.into_iter().chain(project.as_deref()) {
        let Some(value) = serde_json::from_str::<Value>(raw).ok() else { continue; };
        if let Some(servers) = value.get("mcpServers").and_then(Value::as_object) {
            names.extend(servers.keys().cloned());
        }
    }
    names
}

fn name_values(map: &BTreeMap<String, String>) -> Vec<Value> {
    map.iter().map(|(name, value)| json!({ "name": name, "value": value })).collect()
}

/// ACP `McpServer` entries for Cursor. `initialized` is Cursor's
/// `initialize` result; HTTP servers need its `mcpCapabilities.http`.
/// Under WSL, stdio commands from the Windows configuration would not run, so
/// only HTTP servers are offered there.
pub(crate) fn acp_servers(
    servers: &[SharedServer],
    already_loaded: &HashSet<String>,
    initialized: &Value,
    wsl: bool,
) -> Vec<Value> {
    let http = initialized
        .pointer("/agentCapabilities/mcpCapabilities/http")
        .and_then(Value::as_bool)
        == Some(true);
    let mut result = Vec::new();
    for server in servers {
        if already_loaded.contains(&server.name) {
            eprintln!("mythra.mcp: `{}` is not passed to Cursor because Cursor already loads a server with that name", server.name);
            continue;
        }
        match &server.transport {
            SharedTransport::Stdio { .. } if wsl => {
                eprintln!("mythra.mcp: `{}` is not passed to Cursor in WSL because its command runs on Windows", server.name);
            }
            SharedTransport::Stdio { command, args, env } => {
                let (command, args) = launch_command(command, args);
                result.push(json!({
                    "name": server.name, "command": command, "args": args, "env": name_values(env),
                }));
            }
            SharedTransport::Http { .. } if !http => {
                eprintln!("mythra.mcp: `{}` is not passed to Cursor because this Cursor Agent does not accept HTTP MCP servers", server.name);
            }
            SharedTransport::Http { url, headers } => result.push(json!({
                "type": "http", "name": server.name, "url": url, "headers": name_values(headers),
            })),
        }
    }
    result
}

/// Appends the shared servers to a Cursor session's `mcpServers` list.
/// Read-only turns never receive them (see `claude_turn_start`).
pub(crate) async fn extend_cursor_servers(
    app: &AppHandle,
    mcp_servers: &mut Value,
    permission: &str,
    initialized: &Value,
    cwd: &Path,
    wsl: bool,
) {
    if permission == "read-only" {
        return;
    }
    let servers = shared_servers(app);
    // Under WSL only HTTP servers are offered (see `acp_servers`).
    if servers.is_empty()
        || (wsl && !servers.iter().any(|server| matches!(server.transport, SharedTransport::Http { .. })))
    {
        return;
    }
    // Cursor in WSL loads the WSL user's ~/.cursor/mcp.json, not the Windows
    // one. If that can't be read, its names just aren't de-duplicated.
    let home_config = if wsl {
        crate::cursor::wsl_cursor_mcp_config().await
    } else {
        crate::release_qa::home_dir(app)
            .ok()
            .and_then(|home| std::fs::read_to_string(home.join(".cursor").join("mcp.json")).ok())
    };
    let loaded = cursor_configured_names(home_config.as_deref(), cwd);
    if let Some(list) = mcp_servers.as_array_mut() {
        let taken: HashSet<String> = list.iter()
            .filter_map(|server| server.get("name").and_then(Value::as_str).map(str::to_owned))
            .chain(loaded)
            .collect();
        list.extend(acp_servers(&servers, &taken, initialized, wsl));
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedServerStatus {
    name: String,
    /// "all" (Codex, Claude and Cursor), "codex" (Codex only) or "off".
    scope: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
}

/// Which configured servers the Settings pane can show as shared. Names and
/// reasons only, never commands, URLs or values.
#[tauri::command]
pub async fn mcp_shared_servers(app: AppHandle) -> Vec<SharedServerStatus> {
    load_entries(&app)
        .into_iter()
        .map(|entry| match entry {
            Entry::Shared(server) => SharedServerStatus { name: server.name, scope: "all", reason: None },
            Entry::CodexOnly { name, reason } => SharedServerStatus { name, scope: "codex", reason: Some(reason) },
            Entry::Off { name } => SharedServerStatus { name, scope: "off", reason: None },
        })
        .collect()
}

