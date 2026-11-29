//! Global and project instruction files (CLAUDE.md, AGENTS.md), read fresh for
//! every turn and edited in place. Discovery covers each provider's global
//! file and the project-root files only: no ancestor/nested search, rules
//! directories or execution. CLAUDE `@path` imports are followed, confined to
//! the home folder (global files) or the project folder (project files).
//! Writes happen only through the explicit save/create commands, bound to a
//! fresh revision or an exclusive create.
mod imports;

use std::{
    collections::HashSet,
    env, fs,
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

const MAX_FILE_BYTES: usize = 128 * 1024;
const MAX_TURN_BYTES: usize = 256 * 1024;
const MAX_PATH_BYTES: usize = 32 * 1024;
const MAX_ACL_BYTES: usize = 64 * 1024;
const MAX_IMPORT_DEPTH: usize = 5;
// Bounds the reads a file full of `@name/path`-like prose can trigger.
const MAX_IMPORTS: usize = 64;
const MAX_PINNED_OVERRIDES: usize = 32;
const TOO_LARGE: &str =
    "The instruction file exceeds the 128 KiB limit; no content was imported. Shorten it to 128 KiB or less.";

struct SaveState {
    // Keep an explicitly edited override bound to itself after the user empties
    // it. Discovery may now prefer AGENTS.md, but saving must never switch files.
    // Keyed by the selected path so global and project editors do not collide.
    emptied_codex_overrides: Vec<(String, String)>,
}

impl SaveState {
    fn pin(&self, path: &str) -> Option<(String, String)> {
        self.emptied_codex_overrides.iter().find(|(selected, _)| selected == path).cloned()
    }

    fn set_pin(&mut self, path: &str, pin: Option<(String, String)>) {
        self.emptied_codex_overrides.retain(|(selected, _)| selected != path);
        if let Some(pin) = pin {
            if self.emptied_codex_overrides.len() >= MAX_PINNED_OVERRIDES {
                self.emptied_codex_overrides.remove(0);
            }
            self.emptied_codex_overrides.push(pin);
        }
    }
}

static SAVE_STATE: tokio::sync::Mutex<SaveState> =
    tokio::sync::Mutex::const_new(SaveState { emptied_codex_overrides: Vec::new() });

#[derive(Clone, Copy, PartialEq, Eq)]
enum Scope {
    Global,
    Project,
}

impl Scope {
    fn as_str(self) -> &'static str {
        match self {
            Self::Global => "global",
            Self::Project => "project",
        }
    }

    fn code(self) -> &'static str {
        match self {
            Self::Global => "GLOBAL_INSTRUCTION",
            Self::Project => "PROJECT_INSTRUCTION",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum InstructionFileStatus {
    Ready,
    Missing,
    Empty,
    Unreadable,
    TooLarge,
    InvalidUtf8,
    InvalidPath,
    OutsideProject,
    NotRegularFile,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct InstructionFileDescriptor {
    pub(super) provider: &'static str,
    pub(super) path: String,
    pub(super) name: String,
    pub(super) scope: &'static str,
    pub(super) imported_by: Option<String>,
    pub(super) content: Option<String>,
    pub(super) revision: Option<String>,
    pub(super) status: InstructionFileStatus,
    pub(super) error: Option<String>,
}

struct ReadFailure {
    status: InstructionFileStatus,
    message: &'static str,
}

impl ReadFailure {
    fn new(status: InstructionFileStatus, message: &'static str) -> Self {
        Self { status, message }
    }

    fn from_io(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::NotFound => Self::new(
                InstructionFileStatus::Missing,
                "The instruction file does not exist.",
            ),
            io::ErrorKind::PermissionDenied => Self::new(
                InstructionFileStatus::Unreadable,
                "Permission was denied while reading the instruction file.",
            ),
            _ => Self::new(
                InstructionFileStatus::Unreadable,
                "The instruction file could not be opened or read.",
            ),
        }
    }
}

/// `root` names files relative to it: the project folder for project files,
/// the home folder for files imported by a global file.
fn descriptor(
    provider: &'static str,
    path: &Path,
    scope: Scope,
    root: Option<&Path>,
) -> InstructionFileDescriptor {
    let filename = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(if provider == "codex" {
            "AGENTS.md"
        } else {
            "CLAUDE.md"
        });
    let relative = root
        .and_then(|root| path.strip_prefix(root).ok())
        .and_then(Path::to_str)
        .filter(|relative| !relative.is_empty());
    let display = path.to_string_lossy();
    InstructionFileDescriptor {
        provider,
        path: if display.len() <= MAX_PATH_BYTES {
            display.into_owned()
        } else {
            String::new()
        },
        name: match (scope, relative) {
            (Scope::Global, None) => format!("Global {filename}"),
            (Scope::Global, Some(relative)) => format!("~/{relative}"),
            (Scope::Project, Some(relative)) => relative.to_owned(),
            (Scope::Project, None) => filename.to_owned(),
        },
        scope: scope.as_str(),
        imported_by: None,
        content: None,
        revision: None,
        status: InstructionFileStatus::Missing,
        error: None,
    }
}

fn fail(mut item: InstructionFileDescriptor, failure: ReadFailure) -> InstructionFileDescriptor {
    item.content = None;
    item.revision = None;
    item.status = failure.status;
    item.error = Some(failure.message.to_owned());
    item
}

fn ready(mut item: InstructionFileDescriptor, snapshot: FileSnapshot) -> InstructionFileDescriptor {
    item.status = if snapshot.content.trim().is_empty() {
        InstructionFileStatus::Empty
    } else {
        InstructionFileStatus::Ready
    };
    item.content = Some(snapshot.content);
    item.revision = Some(snapshot.revision);
    item.error = None;
    item
}

fn check_path(path: &Path) -> Result<(), ReadFailure> {
    if !path.is_absolute() || path.as_os_str().len() > MAX_PATH_BYTES || path.to_str().is_none() {
        return Err(ReadFailure::new(
            InstructionFileStatus::InvalidPath,
            "The instruction-file path must be an absolute UTF-8 path within the path limit.",
        ));
    }
    Ok(())
}

fn ensure_regular(metadata: &fs::Metadata) -> Result<(), ReadFailure> {
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(ReadFailure::new(
            InstructionFileStatus::NotRegularFile,
            "Only regular instruction files can be read.",
        ));
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Reject every reparse-point kind, including junctions and other kinds
        // that are not reported as ordinary symbolic links.
        if metadata.file_attributes() & 0x400 != 0 {
            return Err(ReadFailure::new(
                InstructionFileStatus::NotRegularFile,
                "Only regular instruction files can be read.",
            ));
        }
    }
    Ok(())
}

struct FileSnapshot {
    content: String,
    revision: String,
    resolved: PathBuf,
    metadata: fs::Metadata,
}

fn snapshot_identity(file: &fs::File, metadata: &fs::Metadata) -> Result<Vec<u8>, ReadFailure> {
    let mut identity = Vec::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let _ = file;
        for value in [metadata.dev(), metadata.ino(), metadata.len(), metadata.mode() as u64,
            metadata.uid() as u64, metadata.gid() as u64, metadata.nlink(),
            metadata.mtime() as u64, metadata.mtime_nsec() as u64,
            metadata.ctime() as u64, metadata.ctime_nsec() as u64] {
            identity.extend_from_slice(&value.to_le_bytes());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::{fs::MetadataExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(ReadFailure::from_io(io::Error::last_os_error()));
        }
        for value in [info.dwVolumeSerialNumber as u64, info.nFileIndexHigh as u64,
            info.nFileIndexLow as u64, info.nNumberOfLinks as u64, metadata.file_size(),
            metadata.file_attributes() as u64, metadata.creation_time(), metadata.last_write_time()] {
            identity.extend_from_slice(&value.to_le_bytes());
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (file, metadata);
        return Err(ReadFailure::new(InstructionFileStatus::Unreadable,
            "Safe instruction-file revisions are unavailable on this platform."));
    }
    Ok(identity)
}

fn read_handle_snapshot(file: &mut fs::File, resolved: &Path) -> Result<FileSnapshot, ReadFailure> {
    let metadata = file.metadata().map_err(ReadFailure::from_io)?;
    ensure_regular(&metadata)?;
    if metadata.len() > MAX_FILE_BYTES as u64 {
        return Err(ReadFailure::new(InstructionFileStatus::TooLarge, TOO_LARGE));
    }
    let identity = snapshot_identity(file, &metadata)?;
    file.seek(SeekFrom::Start(0)).map_err(ReadFailure::from_io)?;
    let mut bytes = vec![0u8; MAX_FILE_BYTES + 1];
    let mut count = 0;
    while count < bytes.len() {
        match file.read(&mut bytes[count..]) {
            Ok(0) => break,
            Ok(read) => count += read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(ReadFailure::from_io(error)),
        }
    }
    if count > MAX_FILE_BYTES {
        return Err(ReadFailure::new(InstructionFileStatus::TooLarge, TOO_LARGE));
    }
    bytes.truncate(count);
    let after = file.metadata().map_err(ReadFailure::from_io)?;
    if snapshot_identity(file, &after)? != identity {
        return Err(ReadFailure::new(InstructionFileStatus::Unreadable,
            "The instruction file changed while it was being read. Reload it before editing."));
    }
    let mut hash = Sha256::new();
    hash.update(b"mythra-global-instruction-revision-v1\0");
    let path = resolved.to_str().ok_or_else(|| ReadFailure::new(
        InstructionFileStatus::InvalidPath, "The instruction-file path is not valid UTF-8."))?;
    hash.update((path.len() as u64).to_le_bytes());
    hash.update(path.as_bytes());
    hash.update(identity);
    hash.update(&bytes);
    let revision = format!("{:x}", hash.finalize());
    let content = decode_text(bytes).ok_or_else(|| {
        ReadFailure::new(InstructionFileStatus::InvalidUtf8,
            "The instruction file is not valid UTF-8 or UTF-16 text; no content was imported.")
    })?;
    Ok(FileSnapshot { content, revision, resolved: resolved.to_path_buf(), metadata: after })
}

/// UTF-8, without its byte-order mark if it has one, or UTF-16 that starts
/// with one (Windows PowerShell 5.1 `echo text > CLAUDE.md` writes UTF-16LE).
/// A save writes the text back as plain UTF-8.
fn decode_text(bytes: Vec<u8>) -> Option<String> {
    let utf16 = |rest: &[u8], big_endian: bool| {
        if rest.len() % 2 != 0 {
            return None;
        }
        let units = rest.chunks_exact(2).map(|pair| {
            let pair = [pair[0], pair[1]];
            if big_endian { u16::from_be_bytes(pair) } else { u16::from_le_bytes(pair) }
        });
        char::decode_utf16(units).collect::<Result<String, _>>().ok()
    };
    match bytes.as_slice() {
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8(rest.to_vec()).ok(),
        [0xFF, 0xFE, rest @ ..] => utf16(rest, false),
        [0xFE, 0xFF, rest @ ..] => utf16(rest, true),
        _ => String::from_utf8(bytes).ok(),
    }
}

fn read_snapshot(path: &Path, root: Option<&Path>) -> Result<FileSnapshot, ReadFailure> {
    check_path(path)?;
    // Resolve a selected symlink once, then open its resolved target without
    // following replacement links. Project scope is checked before any read.
    let resolved = fs::canonicalize(path).map_err(ReadFailure::from_io)?;
    check_path(&resolved)?;
    if let Some(root) = root {
        if !resolved.starts_with(root) {
            return Err(ReadFailure::new(
                InstructionFileStatus::OutsideProject,
                "The instruction file resolves outside the selected project folder.",
            ));
        }
    }
    let metadata = fs::symlink_metadata(&resolved).map_err(ReadFailure::from_io)?;
    ensure_regular(&metadata)?;
    if metadata.len() > MAX_FILE_BYTES as u64 {
        return Err(ReadFailure::new(InstructionFileStatus::TooLarge, TOO_LARGE));
    }
    let mut file = open_resolved_file(&resolved, root)?;
    read_handle_snapshot(&mut file, &resolved)
}

#[cfg(unix)]
fn open_resolved_file(path: &Path, root: Option<&Path>) -> Result<fs::File, ReadFailure> {
    use std::os::{
        fd::{AsRawFd, FromRawFd},
        unix::{ffi::OsStrExt, fs::OpenOptionsExt},
    };
    use std::path::Component;

    let file_flags = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
    if let Some(root) = root {
        path.strip_prefix(root).map_err(|_| {
            ReadFailure::new(
                InstructionFileStatus::OutsideProject,
                "The instruction file resolves outside the selected project folder.",
            )
        })?;
    }
    let relative = path.strip_prefix(Path::new("/")).map_err(|_| {
        ReadFailure::new(
            InstructionFileStatus::InvalidPath,
            "The instruction-file path must be absolute.",
        )
    })?;
    // Directory traversal requires search permission, not permission to list
    // every ancestor's contents. Keep the handles usable by openat.
    #[cfg(target_os = "macos")]
    let directory_access = libc::O_SEARCH;
    #[cfg(target_os = "linux")]
    let directory_access = libc::O_PATH;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let directory_access = libc::O_RDONLY;
    let directory_flags = directory_access
        | libc::O_DIRECTORY
        | libc::O_NOFOLLOW
        | libc::O_NONBLOCK
        | libc::O_CLOEXEC;
    // Anchor at the filesystem root and reject links in every resolved path
    // component, including ancestors of the project/configuration directory.
    // O_NOFOLLOW on a full root path alone does not protect its ancestors.
    let mut parent = fs::OpenOptions::new()
        .read(true)
        .custom_flags(directory_flags)
        .open(Path::new("/"))
        .map_err(ReadFailure::from_io)?;
    let mut components = relative.components().peekable();
    while let Some(component) = components.next() {
        let Component::Normal(name) = component else {
            return Err(ReadFailure::new(
                InstructionFileStatus::InvalidPath,
                "The instruction-file path is invalid.",
            ));
        };
        let name = std::ffi::CString::new(name.as_bytes()).map_err(|_| {
            ReadFailure::new(
                InstructionFileStatus::InvalidPath,
                "The instruction-file path is invalid.",
            )
        })?;
        let flags = if components.peek().is_some() {
            directory_flags
        } else {
            file_flags
        };
        // Every component is relative to a retained directory handle. Neither
        // renamed parents nor replacement links can redirect the read.
        let handle = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags) };
        if handle < 0 {
            return Err(ReadFailure::from_io(io::Error::last_os_error()));
        }
        let file = unsafe { fs::File::from_raw_fd(handle) };
        if components.peek().is_none() {
            return Ok(file);
        }
        parent = file;
    }
    Err(ReadFailure::new(
        InstructionFileStatus::NotRegularFile,
        "Only regular instruction files can be read.",
    ))
}

#[cfg(windows)]
fn windows_handle_path(file: &fs::File) -> Result<PathBuf, ReadFailure> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    let mut buffer = vec![0u16; 512];
    loop {
        let count = unsafe {
            windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                0,
            )
        };
        if count == 0 {
            return Err(ReadFailure::from_io(io::Error::last_os_error()));
        }
        if count as usize >= buffer.len() {
            if count as usize > MAX_PATH_BYTES {
                return Err(ReadFailure::new(
                    InstructionFileStatus::InvalidPath,
                    "The instruction-file path exceeds the path limit.",
                ));
            }
            buffer.resize(count as usize + 1, 0);
            continue;
        }
        buffer.truncate(count as usize);
        return Ok(PathBuf::from(std::ffi::OsString::from_wide(&buffer)));
    }
}

#[cfg(windows)]
fn open_resolved_file(path: &Path, root: Option<&Path>) -> Result<fs::File, ReadFailure> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    };

    let root_handle = match root {
        Some(root) => {
            let directory = fs::OpenOptions::new()
                .read(true)
                .share_mode(7)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(root)
                .map_err(ReadFailure::from_io)?;
            let metadata = directory.metadata().map_err(ReadFailure::from_io)?;
            if !metadata.is_dir() || metadata.file_attributes() & 0x400 != 0 {
                return Err(ReadFailure::new(
                    InstructionFileStatus::InvalidPath,
                    "The selected project folder changed or could not be opened safely.",
                ));
            }
            if windows_handle_path(&directory)? != root {
                return Err(ReadFailure::new(
                    InstructionFileStatus::OutsideProject,
                    "The selected project folder changed or left its resolved location.",
                ));
            }
            Some(directory)
        }
        None => None,
    };
    let file = fs::OpenOptions::new()
        .read(true)
        .share_mode(7)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(ReadFailure::from_io)?;
    ensure_regular(&file.metadata().map_err(ReadFailure::from_io)?)?;
    let actual_file = windows_handle_path(&file)?;
    if root.is_none() && actual_file != path {
        return Err(ReadFailure::new(
            InstructionFileStatus::InvalidPath,
            "The instruction file changed or left its resolved location.",
        ));
    }
    if let (Some(root), Some(directory)) = (root, root_handle.as_ref()) {
        let actual_root = windows_handle_path(directory)?;
        let relative = path.strip_prefix(root).map_err(|_| {
            ReadFailure::new(
                InstructionFileStatus::OutsideProject,
                "The instruction file resolves outside the selected project folder.",
            )
        })?;
        if !actual_file.starts_with(&actual_root) || actual_file != actual_root.join(relative) {
            return Err(ReadFailure::new(
                InstructionFileStatus::OutsideProject,
                "The instruction file changed or left the selected project folder.",
            ));
        }
    }
    Ok(file)
}

#[cfg(not(any(unix, windows)))]
fn open_resolved_file(_path: &Path, _root: Option<&Path>) -> Result<fs::File, ReadFailure> {
    Err(ReadFailure::new(
        InstructionFileStatus::Unreadable,
        "Safe instruction-file reads are unavailable on this platform.",
    ))
}

fn read_descriptor(
    provider: &'static str,
    path: &Path,
    scope: Scope,
    root: Option<&Path>,
) -> InstructionFileDescriptor {
    let item = descriptor(provider, path, scope, root);
    match read_snapshot(path, root) {
        Ok(snapshot) => ready(item, snapshot),
        Err(error) => fail(item, error),
    }
}

fn read_codex(directory: &Path, scope: Scope, root: Option<&Path>) -> InstructionFileDescriptor {
    let override_file = read_descriptor("codex", &directory.join("AGENTS.override.md"), scope, root);
    if !matches!(
        override_file.status,
        InstructionFileStatus::Missing | InstructionFileStatus::Empty
    ) {
        return override_file;
    }
    let base = read_descriptor("codex", &directory.join("AGENTS.md"), scope, root);
    if base.status == InstructionFileStatus::Missing
        && override_file.status == InstructionFileStatus::Empty
    {
        override_file
    } else {
        base
    }
}

/// CLAUDE.md at the project root, falling back to `.claude/CLAUDE.md` only
/// when the root file is missing.
fn read_claude_project(root: &Path) -> InstructionFileDescriptor {
    let preferred = read_descriptor("claude", &root.join("CLAUDE.md"), Scope::Project, Some(root));
    if preferred.status != InstructionFileStatus::Missing {
        return preferred;
    }
    let fallback = read_descriptor(
        "claude",
        &root.join(".claude").join("CLAUDE.md"),
        Scope::Project,
        Some(root),
    );
    if fallback.status == InstructionFileStatus::Missing {
        preferred
    } else {
        fallback
    }
}

fn config_directory(
    variable: &str,
    default: &str,
    home: Option<&Path>,
) -> Result<PathBuf, ReadFailure> {
    let configured = env::var_os(variable).filter(|value| !value.is_empty());
    let path = match configured {
        Some(value) => {
            if value.len() > MAX_PATH_BYTES {
                return Err(ReadFailure::new(
                    InstructionFileStatus::InvalidPath,
                    "The configured instruction directory exceeds the path limit.",
                ));
            }
            let path = PathBuf::from(value);
            if path.is_absolute() {
                path
            } else {
                env::current_dir().map_err(ReadFailure::from_io)?.join(path)
            }
        }
        None => home
            .ok_or_else(|| {
                ReadFailure::new(
                    InstructionFileStatus::InvalidPath,
                    "The home directory could not be determined.",
                )
            })?
            .join(default),
    };
    check_path(&path)?;
    Ok(path)
}

fn parse_provider(provider: &str) -> Result<&'static str, String> {
    match provider {
        "codex" => Ok("codex"),
        "claude" => Ok("claude"),
        _ => Err("Unknown instruction-file provider.".to_owned()),
    }
}

fn global_filename(provider: &str) -> &'static str {
    if provider == "codex" {
        "AGENTS.md"
    } else {
        "CLAUDE.md"
    }
}

fn global_directory(provider: &str, home: Option<&Path>) -> Result<PathBuf, ReadFailure> {
    if provider == "codex" {
        config_directory("CODEX_HOME", ".codex", home)
    } else {
        config_directory("CLAUDE_CONFIG_DIR", ".claude", home)
    }
}

/// The provider's effective global file, as its CLI would load it.
fn read_global_main(provider: &'static str, home: Option<&Path>) -> InstructionFileDescriptor {
    match global_directory(provider, home) {
        Ok(directory) if provider == "codex" => read_codex(&directory, Scope::Global, None),
        Ok(directory) => read_descriptor(provider, &directory.join("CLAUDE.md"), Scope::Global, None),
        Err(error) => fail(
            descriptor(provider, Path::new(global_filename(provider)), Scope::Global, None),
            error,
        ),
    }
}

fn discover_globals_sync(app: &AppHandle) -> Vec<InstructionFileDescriptor> {
    // Tauri's home resolver handles native macOS/Windows home directories;
    // explicit provider environment directories do not depend on its success.
    let home = app.path().home_dir().ok();
    ["codex", "claude"]
        .into_iter()
        .map(|provider| read_global_main(provider, home.as_deref()))
        .collect()
}

fn canonical_project_root(project_path: &str) -> Result<PathBuf, ReadFailure> {
    let failure = |status| {
        ReadFailure::new(
            if status == InstructionFileStatus::Missing {
                InstructionFileStatus::InvalidPath
            } else {
                status
            },
            "The selected project folder could not be opened safely. Check that it still exists, then try again.",
        )
    };
    if project_path.len() > MAX_PATH_BYTES {
        return Err(failure(InstructionFileStatus::InvalidPath));
    }
    let requested = Path::new(project_path);
    check_path(requested).map_err(|error| failure(error.status))?;
    let root = fs::canonicalize(requested).map_err(|error| failure(ReadFailure::from_io(error).status))?;
    check_path(&root).map_err(|error| failure(error.status))?;
    if !fs::metadata(&root).map_err(|error| failure(ReadFailure::from_io(error).status))?.is_dir() {
        return Err(failure(InstructionFileStatus::InvalidPath));
    }
    Ok(root)
}

fn failed_project_files(
    project_path: &str,
    files: &[(&'static str, &str)],
    error: &ReadFailure,
) -> Vec<InstructionFileDescriptor> {
    files
        .iter()
        .map(|(provider, filename)| {
            fail(
                descriptor(provider, &Path::new(project_path).join(filename), Scope::Project, None),
                ReadFailure::new(error.status, error.message),
            )
        })
        .collect()
}

fn discover_project_sync(project_path: &str) -> Vec<InstructionFileDescriptor> {
    match canonical_project_root(project_path) {
        Ok(root) => vec![
            read_codex(&root, Scope::Project, Some(&root)),
            read_claude_project(&root),
            read_descriptor("claude", &root.join("CLAUDE.local.md"), Scope::Project, Some(&root)),
        ],
        Err(error) => failed_project_files(
            project_path,
            &[("codex", "AGENTS.md"), ("claude", "CLAUDE.md"), ("claude", "CLAUDE.local.md")],
            &error,
        ),
    }
}

fn identity_key(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Files for one turn in prompt order: each main file directly followed by
/// its imports (depth first), with one combined byte budget for the call.
struct TurnFiles {
    files: Vec<InstructionFileDescriptor>,
    seen: HashSet<PathBuf>,
    used: usize,
    imports: usize,
    home: Option<PathBuf>,
}

impl TurnFiles {
    fn add_main(
        &mut self,
        item: InstructionFileDescriptor,
        scope: Scope,
        confine: Option<&Path>,
        follow: bool,
    ) {
        // A file already loaded for this turn (for example one imported by the
        // global file) is not sent twice.
        if self.seen.insert(identity_key(Path::new(&item.path))) {
            let mut item = item;
            self.charge(&mut item);
            self.push(item, scope, confine, 0, follow);
        }
    }

    fn charge(&mut self, item: &mut InstructionFileDescriptor) {
        let Some(length) = item.content.as_ref().map(String::len) else {
            return;
        };
        if self.used + length <= MAX_TURN_BYTES {
            self.used += length;
            return;
        }
        item.content = None;
        item.revision = None;
        item.status = InstructionFileStatus::TooLarge;
        item.error = Some(format!(
            "Instruction files for one turn are limited to 256 KiB in total, and {} would exceed it, so it was not sent. Shorten it or the instruction files loaded before it.",
            item.name
        ));
    }

    /// `item` has already been charged against the turn's byte budget.
    fn push(
        &mut self,
        item: InstructionFileDescriptor,
        scope: Scope,
        confine: Option<&Path>,
        depth: usize,
        follow: bool,
    ) {
        let tokens = match &item.content {
            Some(content) if follow && depth < MAX_IMPORT_DEPTH => imports::import_tokens(content),
            _ => Vec::new(),
        };
        let importer = PathBuf::from(&item.path);
        self.files.push(item);
        for token in tokens {
            if self.imports >= MAX_IMPORTS {
                return;
            }
            let Some(target) = imports::resolve_import(&token.path, &importer, self.home.as_deref()) else {
                continue;
            };
            // Before any filesystem call: looking up a network or device path
            // can make Windows sign in to that host, or stall the turn.
            if !imports::is_local_path(&token.path, &target) {
                self.imports += 1;
                let mut child = fail(
                    descriptor("claude", &target, scope, None),
                    ReadFailure::new(
                        InstructionFileStatus::InvalidPath,
                        "Instruction files can't import files on network or device paths.",
                    ),
                );
                child.imported_by = Some(importer.to_string_lossy().into_owned());
                self.files.push(child);
                continue;
            }
            // A bare `@name` that names no file is a mention, not a failed import.
            if token.needs_file && !fs::metadata(&target).is_ok_and(|metadata| metadata.is_file()) {
                continue;
            }
            // Skips cycles and files already included anywhere in this turn.
            let key = identity_key(&target);
            if self.seen.contains(&key) {
                continue;
            }
            self.imports += 1;
            let mut child = match confine {
                Some(root) => read_descriptor("claude", &target, scope, Some(root)),
                None => fail(
                    descriptor("claude", &target, scope, None),
                    ReadFailure::new(
                        InstructionFileStatus::InvalidPath,
                        "The home folder could not be determined, so imports were not read.",
                    ),
                ),
            };
            if child.status == InstructionFileStatus::OutsideProject {
                child.error = Some(match scope {
                    Scope::Global => "Files imported by a global instruction file must be inside your home folder.",
                    Scope::Project => "Files imported by a project instruction file must be inside the project folder.",
                }.to_owned());
            }
            child.imported_by = Some(importer.to_string_lossy().into_owned());
            self.charge(&mut child);
            // Only a file that was read and fit the budget counts as included:
            // a rejected or over-budget import (a global one pointing into a
            // project outside home, say) must not stop that file from loading,
            // or reporting its own error, in its own scope later.
            if child.content.is_some() {
                self.seen.insert(key);
            }
            self.push(child, scope, confine, depth + 1, true);
        }
    }
}

/// The project folder a Mythra Code thread worktree (app data `worktrees/`)
/// was made from, found through the worktree's `.git` file. A worktree holds
/// only tracked files, so a gitignored CLAUDE.local.md or AGENTS.override.md
/// stays in the project folder, and turns in the worktree read it there.
fn worktree_project_root(app: &AppHandle, root: &Path) -> Option<PathBuf> {
    let worktrees = fs::canonicalize(crate::release_qa::app_data_dir(app).ok()?.join("worktrees")).ok()?;
    if !root.starts_with(&worktrees) {
        return None;
    }
    let small = |path: &Path| {
        let metadata = fs::symlink_metadata(path).ok()?;
        (metadata.is_file() && metadata.len() <= 4096).then(|| fs::read_to_string(path).ok()).flatten()
    };
    let git_dir = PathBuf::from(small(&root.join(".git"))?.trim().strip_prefix("gitdir:")?.trim());
    let git_dir = root.join(git_dir);
    let common = fs::canonicalize(git_dir.join(small(&git_dir.join("commondir"))?.trim())).ok()?;
    if common.file_name()? != ".git" {
        return None;
    }
    canonical_project_root(common.parent()?.to_str()?)
        .ok()
        .filter(|project| project != root && !project.starts_with(&worktrees))
}

fn read_for_turn_sync(
    app: &AppHandle,
    family: &str,
    project_path: Option<&str>,
    include_project: bool,
) -> Result<Vec<InstructionFileDescriptor>, String> {
    let provider = match family {
        "codex" => "codex",
        "claude" => "claude",
        _ => return Err("Unknown instruction-file family.".to_owned()),
    };
    let follow = provider == "claude";
    let home = app.path().home_dir().ok();
    let home_root = home
        .as_deref()
        .and_then(|home| fs::canonicalize(home).ok())
        .filter(|home| check_path(home).is_ok());
    let mut turn = TurnFiles {
        files: Vec::new(),
        seen: HashSet::new(),
        used: 0,
        imports: 0,
        home: home.clone(),
    };
    turn.add_main(
        read_global_main(provider, home.as_deref()),
        Scope::Global,
        home_root.as_deref(),
        follow,
    );
    let Some(project_path) = project_path.filter(|path| include_project && !path.is_empty()) else {
        return Ok(turn.files);
    };
    match canonical_project_root(project_path) {
        Ok(root) if provider == "codex" => {
            let mut main = read_codex(&root, Scope::Project, Some(&root));
            let mut confine = root.clone();
            if main.name != "AGENTS.override.md" {
                if let Some(project) = worktree_project_root(app, &root) {
                    let shared = read_descriptor("codex", &project.join("AGENTS.override.md"), Scope::Project, Some(&project));
                    if !matches!(shared.status, InstructionFileStatus::Missing | InstructionFileStatus::Empty) {
                        main = shared;
                        confine = project;
                    }
                }
            }
            turn.add_main(main, Scope::Project, Some(&confine), false);
        }
        Ok(root) => {
            turn.add_main(read_claude_project(&root), Scope::Project, Some(&root), true);
            let mut local = read_descriptor("claude", &root.join("CLAUDE.local.md"), Scope::Project, Some(&root));
            let mut confine = root.clone();
            if local.status == InstructionFileStatus::Missing {
                if let Some(project) = worktree_project_root(app, &root) {
                    local = read_descriptor("claude", &project.join("CLAUDE.local.md"), Scope::Project, Some(&project));
                    confine = project;
                }
            }
            turn.add_main(local, Scope::Project, Some(&confine), true);
        }
        Err(error) => {
            // Turns skip an unreadable instruction file, but a project folder
            // that can't be opened must still stop the turn.
            turn.files.extend(failed_project_files(
                project_path,
                &[(provider, global_filename(provider))],
                &ReadFailure::new(InstructionFileStatus::InvalidPath, error.message),
            ));
        }
    }
    Ok(turn.files)
}

/// Where an editable file may live: a provider's global directory, or a
/// canonical project root that also confines every read and write.
struct Location {
    scope: Scope,
    directory: PathBuf,
}

impl Location {
    fn global(app: &AppHandle, provider: &'static str) -> Result<Self, String> {
        let home = app.path().home_dir().ok();
        let directory = global_directory(provider, home.as_deref()).map_err(|_| {
            "The global instruction folder could not be found. Check that your home folder is available and that CLAUDE_CONFIG_DIR or CODEX_HOME, if set, names a valid folder.".to_owned()
        })?;
        Ok(Self { scope: Scope::Global, directory })
    }

    fn project(project_path: &str) -> Result<Self, String> {
        let directory = canonical_project_root(project_path).map_err(|error| error.message.to_owned())?;
        Ok(Self { scope: Scope::Project, directory })
    }

    fn root(&self) -> Option<&Path> {
        (self.scope == Scope::Project).then_some(self.directory.as_path())
    }

    fn describe(&self, provider: &'static str, path: &Path) -> InstructionFileDescriptor {
        descriptor(provider, path, self.scope, self.root())
    }

    fn is_override(&self, provider: &str, path: &Path) -> bool {
        provider == "codex" && path == self.directory.join("AGENTS.override.md")
    }

    fn allowed(&self, provider: &str, path: &Path) -> bool {
        let directory = &self.directory;
        match (provider, self.scope) {
            ("codex", _) => path == directory.join("AGENTS.md") || self.is_override(provider, path),
            (_, Scope::Global) => path == directory.join("CLAUDE.md"),
            (_, Scope::Project) => {
                path == directory.join("CLAUDE.md")
                    || path == directory.join(".claude").join("CLAUDE.md")
                    || path == directory.join("CLAUDE.local.md")
            }
        }
    }

    /// The file this path competes with for its provider's slot; saving is
    /// only allowed while the selected path is still the effective one.
    fn effective(&self, provider: &'static str, path: &Path) -> InstructionFileDescriptor {
        let root = self.root();
        if provider == "codex" {
            read_codex(&self.directory, self.scope, root)
        } else if self.scope == Scope::Project && path != self.directory.join("CLAUDE.local.md") {
            read_claude_project(&self.directory)
        } else {
            read_descriptor(provider, path, self.scope, root)
        }
    }

    /// Creating this file must not silently shadow, or be shadowed by, an
    /// existing file that the provider prefers for the same slot.
    fn creation_blocked(&self, provider: &'static str, leaf: &str) -> bool {
        let root = self.root();
        let present = |path: PathBuf| {
            !matches!(
                read_descriptor(provider, &path, self.scope, root).status,
                InstructionFileStatus::Missing | InstructionFileStatus::Empty
            )
        };
        if provider == "codex" {
            present(self.directory.join("AGENTS.override.md"))
        } else {
            self.scope == Scope::Project
                && leaf == "CLAUDE.md"
                && read_descriptor(provider, &self.directory.join(".claude").join("CLAUDE.md"), self.scope, root).status
                    != InstructionFileStatus::Missing
        }
    }
}

// Recovery and unsupported-platform failures arise only on some platforms.
#[allow(dead_code)]
enum SaveFailure {
    Conflict,
    Exists,
    Failed,
    SavedReload,
    NotAllowed,
    ReadOnly,
    NotOwned,
    TooLarge,
    Unsupported,
    RecoveryAt(PathBuf),
    RecoveryUnknown,
}

impl SaveFailure {
    fn message(self, scope: Scope) -> String {
        let code = scope.code();
        let noun = scope.as_str();
        match self {
            Self::Conflict => format!("{code}_CONFLICT: The original instruction file or selected source changed. Reload it before saving; your draft has not been written."),
            Self::Exists => format!("{code}_CONFLICT: This instruction file already exists. Reload to edit it; your draft has not been written."),
            Self::Failed => format!("The {noun} instruction file could not be saved safely. Check its permissions and reload it before trying again."),
            Self::SavedReload => format!("{code}_SAVED_RELOAD: The file was saved, but its new revision could not be confirmed. Reload before making further edits."),
            Self::NotAllowed => format!("Only the discovered {noun} instruction files can be edited. Reload the instruction files and try again."),
            Self::ReadOnly => format!("The {noun} instruction file is read-only; its permissions were not changed. Make it writable, then reload and save again."),
            Self::NotOwned => "This instruction file belongs to another user or has more than one hard link, so it cannot be edited safely here. Edit it outside the app or fix its ownership, then reload.".to_owned(),
            Self::TooLarge => "Instruction files must be 128 KiB or smaller; nothing was written. Shorten the draft and save again.".to_owned(),
            Self::Unsupported => "Safe instruction-file saving is unavailable on this platform.".to_owned(),
            Self::RecoveryAt(backup) => format!("{code}_RECOVERY_REQUIRED: Saving failed. The original is preserved at {}. Reload before editing.", backup.display()),
            Self::RecoveryUnknown => format!("{code}_RECOVERY_REQUIRED: Saving failed and the original file's location could not be confirmed. Reload and inspect retained backups before editing."),
        }
    }
}

fn save_uncertain(scope: Scope) -> String {
    format!("{}_SAVE_UNCERTAIN: Saving could not be confirmed; the file may have changed. Reload before making further edits.", scope.code())
}

fn conflict() -> SaveFailure {
    SaveFailure::Conflict
}

fn save_error() -> SaveFailure {
    SaveFailure::Failed
}

fn saved_reload_error() -> SaveFailure {
    SaveFailure::SavedReload
}

fn ensure_owned(metadata: &fs::Metadata) -> Result<(), SaveFailure> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.uid() != unsafe { libc::geteuid() } || metadata.nlink() != 1 {
            return Err(SaveFailure::NotOwned);
        }
    }
    #[cfg(not(unix))]
    let _ = metadata;
    Ok(())
}

fn read_editable_sync(
    location: &Location,
    provider: &'static str,
    selected_path: &str,
    pinned: &mut Option<(String, String)>,
) -> Result<InstructionFileDescriptor, String> {
    let noun = location.scope.as_str();
    let path = Path::new(selected_path);
    if check_path(path).is_err() || !location.allowed(provider, path) {
        return Err(format!("Only a known {noun} instruction file can be reloaded. Reload the instruction files and try again."));
    }
    let snapshot = match read_snapshot(path, location.root()) {
        Ok(snapshot) => snapshot,
        // Deleted meanwhile: report it as discovery does, so the editor can
        // offer Create instead of a failed reload.
        Err(error) if error.status == InstructionFileStatus::Missing => {
            if location.is_override(provider, path) {
                *pinned = None;
            }
            return Ok(fail(location.describe(provider, path), error));
        }
        Err(error) => {
            return Err(format!("The {noun} instruction file could not be reloaded safely. {}", error.message));
        }
    };
    ensure_owned(&snapshot.metadata).map_err(|error| error.message(location.scope))?;
    if location.is_override(provider, path) {
        *pinned = snapshot
            .content
            .trim()
            .is_empty()
            .then(|| (selected_path.to_owned(), snapshot.revision.clone()));
    }
    Ok(ready(location.describe(provider, path), snapshot))
}

fn validate_binding(
    location: &Location,
    provider: &'static str,
    path: &Path,
    expected_revision: &str,
    pinned: &Option<(String, String)>,
) -> Result<FileSnapshot, SaveFailure> {
    if !location.allowed(provider, path) {
        return Err(SaveFailure::NotAllowed);
    }
    let effective = location.effective(provider, path);
    let pinned_override = location.is_override(provider, path)
        && pinned.as_ref().is_some_and(|(selected, revision)| {
            Path::new(selected) == path && revision == expected_revision
        });
    if (Path::new(&effective.path) != path && !pinned_override)
        || (!pinned_override && !matches!(effective.status,
            InstructionFileStatus::Ready | InstructionFileStatus::Empty))
    {
        return Err(conflict());
    }
    let snapshot = read_snapshot(path, location.root()).map_err(|_| conflict())?;
    if snapshot.revision != expected_revision {
        return Err(conflict());
    }
    if snapshot.metadata.permissions().readonly() {
        return Err(SaveFailure::ReadOnly);
    }
    ensure_owned(&snapshot.metadata)?;
    Ok(snapshot)
}

fn save_editable_sync(
    location: &Location,
    provider: &'static str,
    selected_path: &str,
    content: &str,
    expected_revision: &str,
    pinned: &mut Option<(String, String)>,
) -> Result<InstructionFileDescriptor, SaveFailure> {
    if content.len() > MAX_FILE_BYTES {
        return Err(SaveFailure::TooLarge);
    }
    if expected_revision.len() != 64 || !expected_revision.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(conflict());
    }
    let path = Path::new(selected_path);
    check_path(path).map_err(|_| SaveFailure::NotAllowed)?;
    let snapshot = validate_binding(location, provider, path, expected_revision, pinned)?;
    let validate = || {
        let current = validate_binding(location, provider, path, expected_revision, pinned)?;
        if current.resolved != snapshot.resolved {
            return Err(conflict());
        }
        Ok(())
    };
    // OS filesystems do not offer a portable conditional rename. This last
    // revision check catches observed external changes; non-cooperating writers
    // can still race the final check/replace. The async mutex serializes all
    // saves from this application, and retained parent handles prevent redirects.
    let saved = atomic_replace(&snapshot, content.as_bytes(), validate)?;
    if saved.content != content {
        return Err(saved_reload_error());
    }
    // Retained file handles survive moved parents, replaced symlinks and later
    // replacements. Confirm the selected path still names the saved snapshot
    // (inside the project folder for project files) before returning its
    // revision as the editor's next save base.
    let named = read_snapshot(path, location.root()).map_err(|_| saved_reload_error())?;
    if named.resolved != saved.resolved || named.revision != saved.revision {
        return Err(saved_reload_error());
    }
    if location.is_override(provider, path) {
        *pinned = saved
            .content
            .trim()
            .is_empty()
            .then(|| (selected_path.to_owned(), saved.revision.clone()));
    }
    Ok(ready(location.describe(provider, path), saved))
}

fn create_editable_sync(
    location: &Location,
    provider: &'static str,
    leaf: &str,
    content: &str,
) -> Result<InstructionFileDescriptor, SaveFailure> {
    if content.len() > MAX_FILE_BYTES {
        return Err(SaveFailure::TooLarge);
    }
    if location.creation_blocked(provider, leaf) {
        return Err(SaveFailure::Exists);
    }
    if location.scope == Scope::Global {
        fs::create_dir_all(&location.directory).map_err(|_| save_error())?;
    }
    // Create through the canonical folder so every ancestor can be opened
    // without following links; the project root is already canonical.
    let directory = fs::canonicalize(&location.directory).map_err(|_| save_error())?;
    check_path(&directory).map_err(|_| save_error())?;
    if location.root().is_some_and(|root| root != directory) {
        return Err(conflict());
    }
    create_exclusive(&directory.join(leaf), content.as_bytes())?;
    let path = location.directory.join(leaf);
    let created = read_snapshot(&path, location.root()).map_err(|_| saved_reload_error())?;
    if created.content != content {
        return Err(saved_reload_error());
    }
    Ok(ready(location.describe(provider, &path), created))
}

/// The file name a project create may target, or None for any other path.
fn project_create_leaf(location: &Location, provider: &str, path: &Path) -> Option<&'static str> {
    let leaves: &[&'static str] = if provider == "codex" {
        &["AGENTS.md"]
    } else {
        &["CLAUDE.md", "CLAUDE.local.md"]
    };
    leaves.iter().copied().find(|leaf| path == location.directory.join(leaf))
}

#[cfg(unix)]
fn unix_save_parent(path: &Path) -> Result<(fs::File, std::ffi::CString), SaveFailure> {
    use std::os::{fd::{AsRawFd, FromRawFd}, unix::{ffi::OsStrExt, fs::OpenOptionsExt}};
    let leaf = path.file_name().ok_or_else(save_error)?;
    let leaf = std::ffi::CString::new(leaf.as_bytes()).map_err(|_| save_error())?;
    let parent_path = path.parent().ok_or_else(save_error)?;
    let relative = parent_path.strip_prefix("/").map_err(|_| save_error())?;
    #[cfg(target_os = "macos")]
    let access = libc::O_SEARCH;
    #[cfg(target_os = "linux")]
    let access = libc::O_PATH;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let access = libc::O_RDONLY;
    let flags = access | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    let mut parent = fs::OpenOptions::new().read(true).custom_flags(flags)
        .open("/").map_err(|_| save_error())?;
    for part in relative.components() {
        if !matches!(part, std::path::Component::Normal(_)) {
            return Err(save_error());
        }
        let name = std::ffi::CString::new(part.as_os_str().as_bytes()).map_err(|_| save_error())?;
        let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags) };
        if fd < 0 { return Err(save_error()); }
        parent = unsafe { fs::File::from_raw_fd(fd) };
    }
    Ok((parent, leaf))
}

#[cfg(unix)]
struct UnixCreatedFile<'a> {
    parent: &'a fs::File,
    name: std::ffi::CString,
    identity: (u64, u64),
    committed: bool,
}

#[cfg(unix)]
impl Drop for UnixCreatedFile<'_> {
    fn drop(&mut self) {
        use std::os::fd::AsRawFd;
        if self.committed { return; }
        let mut info: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstatat(self.parent.as_raw_fd(), self.name.as_ptr(), &mut info,
            libc::AT_SYMLINK_NOFOLLOW) } == 0
            && (info.st_dev as u64, info.st_ino as u64) == self.identity
        {
            // Only unlink the file this save or create made, never a raced-in
            // replacement or the selected instruction file.
            unsafe { libc::unlinkat(self.parent.as_raw_fd(), self.name.as_ptr(), 0); }
        }
    }
}

#[cfg(unix)]
fn preserve_unix_acl(original: &fs::File, temporary: &fs::File) -> Result<(), SaveFailure> {
    use std::os::fd::AsRawFd;
    #[cfg(target_os = "macos")]
    {
        // fcopyfile(COPYFILE_ACL) merges destination-inherited entries and can
        // ignore ACL application failures. Set the original ACL exactly instead.
        extern "C" {
            fn acl_get_fd(fd: libc::c_int) -> *mut libc::c_void;
            fn acl_init(count: libc::c_int) -> *mut libc::c_void;
            fn acl_set_fd(fd: libc::c_int, acl: *mut libc::c_void) -> libc::c_int;
            fn acl_free(acl: *mut libc::c_void) -> libc::c_int;
            fn acl_size(acl: *mut libc::c_void) -> libc::ssize_t;
            fn acl_copy_ext(buffer: *mut libc::c_void, acl: *mut libc::c_void,
                size: libc::ssize_t) -> libc::ssize_t;
        }
        let mut acl = unsafe { acl_get_fd(original.as_raw_fd()) };
        if acl.is_null() && io::Error::last_os_error().raw_os_error() == Some(libc::ENOENT) {
            // An empty source ACL must also clear a temp file's inherited ACL.
            acl = unsafe { acl_init(0) };
        }
        if acl.is_null() { return Err(save_error()); }
        let size = unsafe { acl_size(acl) };
        let mut source = vec![0u8; if size > 0 && size as usize <= MAX_ACL_BYTES {
            size as usize
        } else { 0 }];
        let copied = !source.is_empty() && unsafe {
            acl_copy_ext(source.as_mut_ptr().cast(), acl, size)
        } == size;
        let applied = copied && unsafe { acl_set_fd(temporary.as_raw_fd(), acl) } == 0;
        unsafe { acl_free(acl); }
        if !applied { return Err(save_error()); }
        let mut actual = unsafe { acl_get_fd(temporary.as_raw_fd()) };
        if actual.is_null() && io::Error::last_os_error().raw_os_error() == Some(libc::ENOENT) {
            actual = unsafe { acl_init(0) };
        }
        if actual.is_null() { return Err(save_error()); }
        let actual_size = unsafe { acl_size(actual) };
        let mut destination = vec![0u8; source.len()];
        let confirmed = actual_size == size && unsafe {
            acl_copy_ext(destination.as_mut_ptr().cast(), actual, size)
        } == size && source == destination;
        unsafe { acl_free(actual); }
        if !confirmed { return Err(save_error()); }
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let name = b"system.posix_acl_access\0";
        let mut acl = vec![0u8; MAX_ACL_BYTES];
        let count = unsafe { libc::fgetxattr(original.as_raw_fd(), name.as_ptr().cast(),
            acl.as_mut_ptr().cast(), acl.len()) };
        if count < 0 {
            let error = io::Error::last_os_error().raw_os_error();
            if error == Some(libc::ENOTSUP) { return Ok(()); }
            if error != Some(libc::ENODATA) { return Err(save_error()); }
            if unsafe { libc::fremovexattr(temporary.as_raw_fd(), name.as_ptr().cast()) } != 0 {
                let error = io::Error::last_os_error().raw_os_error();
                if error != Some(libc::ENODATA) && error != Some(libc::ENOTSUP) {
                    return Err(save_error());
                }
            }
            return Ok(());
        }
        acl.truncate(count as usize);
        if unsafe { libc::fsetxattr(temporary.as_raw_fd(), name.as_ptr().cast(),
            acl.as_ptr().cast(), acl.len(), 0) } != 0 { return Err(save_error()); }
        let mut confirmed = vec![0u8; MAX_ACL_BYTES];
        let count = unsafe { libc::fgetxattr(temporary.as_raw_fd(), name.as_ptr().cast(),
            confirmed.as_mut_ptr().cast(), confirmed.len()) };
        if count < 0 { return Err(save_error()); }
        confirmed.truncate(count as usize);
        if confirmed != acl { return Err(save_error()); }
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (original, temporary);
        Err(SaveFailure::Unsupported)
    }
}

#[cfg(unix)]
fn atomic_replace(
    snapshot: &FileSnapshot,
    bytes: &[u8],
    validate: impl FnOnce() -> Result<(), SaveFailure>,
) -> Result<FileSnapshot, SaveFailure> {
    use std::os::{fd::{AsRawFd, FromRawFd}, unix::fs::MetadataExt};
    let (parent, leaf) = unix_save_parent(&snapshot.resolved)?;
    // A writable parent permits rename even when the file's own mode or ACL
    // denies editing. Ask the OS for write access without truncating or writing
    // the original, rather than bypassing that protection through replacement.
    let source_fd = unsafe { libc::openat(parent.as_raw_fd(), leaf.as_ptr(),
        libc::O_RDWR | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC) };
    if source_fd < 0 { return Err(save_error()); }
    let mut original = unsafe { fs::File::from_raw_fd(source_fd) };
    if read_handle_snapshot(&mut original, &snapshot.resolved).map_err(|_| conflict())?.revision
        != snapshot.revision { return Err(conflict()); }
    let temp_name = std::ffi::CString::new(format!(".mythra-instructions-{}.tmp", uuid::Uuid::new_v4()))
        .map_err(|_| save_error())?;
    let fd = unsafe { libc::openat(parent.as_raw_fd(), temp_name.as_ptr(),
        libc::O_RDWR | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC, 0o600) };
    if fd < 0 { return Err(save_error()); }
    let mut temp = unsafe { fs::File::from_raw_fd(fd) };
    let created = temp.metadata().map_err(|_| save_error())?;
    let mut cleanup = UnixCreatedFile {
        parent: &parent,
        name: temp_name,
        identity: (created.dev(), created.ino()),
        committed: false,
    };
    // Preserve ownership/group and permission bits; refuse rather than relax
    // protection if the current user cannot reproduce the original metadata.
    if unsafe { libc::fchown(temp.as_raw_fd(), snapshot.metadata.uid(), snapshot.metadata.gid()) } != 0 {
        return Err(save_error());
    }
    temp.set_permissions(snapshot.metadata.permissions()).map_err(|_| save_error())?;
    preserve_unix_acl(&original, &temp)?;
    temp.write_all(bytes).map_err(|_| save_error())?;
    temp.set_permissions(snapshot.metadata.permissions()).map_err(|_| save_error())?;
    temp.sync_all().map_err(|_| save_error())?;
    validate()?;
    let (current_parent, _) = unix_save_parent(&snapshot.resolved)?;
    let original_parent = parent.metadata().map_err(|_| save_error())?;
    let current_parent = current_parent.metadata().map_err(|_| save_error())?;
    if (original_parent.dev(), original_parent.ino()) != (current_parent.dev(), current_parent.ino()) {
        return Err(conflict());
    }
    let fd = unsafe { libc::openat(parent.as_raw_fd(), leaf.as_ptr(),
        libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC) };
    if fd < 0 { return Err(conflict()); }
    let mut named = unsafe { fs::File::from_raw_fd(fd) };
    let current = read_handle_snapshot(&mut named, &snapshot.resolved).map_err(|_| conflict())?;
    if current.revision != snapshot.revision { return Err(conflict()); }
    let mut info: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstatat(parent.as_raw_fd(), cleanup.name.as_ptr(), &mut info,
        libc::AT_SYMLINK_NOFOLLOW) } != 0
        || (info.st_dev as u64, info.st_ino as u64) != cleanup.identity
    { return Err(save_error()); }
    // renameat is atomic within this retained directory; failures leave the
    // original name/content intact and the guard removes only our temporary.
    if unsafe { libc::renameat(parent.as_raw_fd(), cleanup.name.as_ptr(),
        parent.as_raw_fd(), leaf.as_ptr()) } != 0 { return Err(save_error()); }
    cleanup.committed = true;
    read_handle_snapshot(&mut temp, &snapshot.resolved).map_err(|_| saved_reload_error())
}

#[cfg(windows)]
fn preserve_windows_dacl(original: &fs::File, temporary: &fs::File) -> Result<(), SaveFailure> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Security::{
        ACL, GetKernelObjectSecurity, GetSecurityDescriptorControl, GetSecurityDescriptorDacl,
        GetSecurityDescriptorOwner, GetLengthSid, OWNER_SECURITY_INFORMATION,
        DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
        UNPROTECTED_DACL_SECURITY_INFORMATION, SE_DACL_PROTECTED,
    };
    // SetSecurityInfo is the documented filesystem ACL API. Declare its small
    // ABI here because this crate does not enable Security_Authorization.
    #[link(name = "advapi32")]
    extern "system" {
        fn SetSecurityInfo(handle: *mut std::ffi::c_void, object_type: i32, information: u32,
            owner: *mut std::ffi::c_void, group: *mut std::ffi::c_void,
            dacl: *const ACL, sacl: *const ACL) -> u32;
    }
    fn read(file: &fs::File) -> Result<Vec<u32>, SaveFailure> {
        let mut descriptor = vec![0u32; MAX_ACL_BYTES / 4];
        let mut required = 0;
        if unsafe { GetKernelObjectSecurity(file.as_raw_handle(), DACL_SECURITY_INFORMATION | OWNER_SECURITY_INFORMATION,
            descriptor.as_mut_ptr().cast(), MAX_ACL_BYTES as u32, &mut required) } == 0
            || required as usize > MAX_ACL_BYTES
        { return Err(save_error()); }
        Ok(descriptor)
    }
    fn parts(descriptor: &mut [u32]) -> Result<(bool, Vec<u8>, Vec<u8>, *mut ACL), SaveFailure> {
        let pointer = descriptor.as_mut_ptr().cast();
        let mut control = 0;
        let mut revision = 0;
        let mut present = 0;
        let mut defaulted = 0;
        let mut acl = std::ptr::null_mut();
        let mut owner = std::ptr::null_mut();
        if unsafe { GetSecurityDescriptorControl(pointer, &mut control, &mut revision) } == 0
            || unsafe { GetSecurityDescriptorDacl(pointer, &mut present, &mut acl, &mut defaulted) } == 0
            || unsafe { GetSecurityDescriptorOwner(pointer, &mut owner, &mut defaulted) } == 0
        { return Err(save_error()); }
        let protected = control & SE_DACL_PROTECTED != 0;
        let start = descriptor.as_ptr() as usize;
        let end = start + descriptor.len() * 4;
        let owner_address = owner as usize;
        if owner_address < start || owner_address.saturating_add(8) > end {
            return Err(save_error());
        }
        let owner_length = unsafe { GetLengthSid(owner) } as usize;
        if owner_length < 8 || owner_address.saturating_add(owner_length) > end {
            return Err(save_error());
        }
        let owner_bytes = unsafe { std::slice::from_raw_parts(owner.cast::<u8>(), owner_length) }.to_vec();
        if present == 0 || acl.is_null() {
            return Ok((protected, owner_bytes, Vec::new(), std::ptr::null_mut()));
        }
        let address = acl as usize;
        if address < start || address.saturating_add(std::mem::size_of::<ACL>()) > end {
            return Err(save_error());
        }
        let length = unsafe { (*acl).AclSize } as usize;
        if length < std::mem::size_of::<ACL>() || address.saturating_add(length) > end {
            return Err(save_error());
        }
        let bytes = unsafe { std::slice::from_raw_parts(acl.cast::<u8>(), length) }.to_vec();
        Ok((protected, owner_bytes, bytes, acl))
    }
    let mut source = read(original)?;
    let (protected, source_owner, source_bytes, acl) = parts(&mut source)?;
    let flags = DACL_SECURITY_INFORMATION | if protected {
        PROTECTED_DACL_SECURITY_INFORMATION
    } else {
        UNPROTECTED_DACL_SECURITY_INFORMATION
    };
    // SE_FILE_OBJECT = 1. Preserve the original inheritance state and reject
    // any inherited destination ACEs that would change the source ACL.
    if unsafe { SetSecurityInfo(temporary.as_raw_handle(), 1, flags,
        std::ptr::null_mut(), std::ptr::null_mut(), acl, std::ptr::null_mut()) } != 0 {
        return Err(save_error());
    }
    let mut actual = read(temporary)?;
    let (actual_protected, actual_owner, actual_bytes, _) = parts(&mut actual)?;
    // An atomic replacement must not make this user the implicit ACL owner of
    // an instruction file previously owned by someone else.
    if actual_owner != source_owner || actual_protected != protected || actual_bytes != source_bytes {
        return Err(save_error());
    }
    Ok(())
}

#[cfg(windows)]
fn windows_file_identity(file: &fs::File) -> Result<(u32, u32, u32, u32), SaveFailure> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(save_error());
    }
    Ok((info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow, info.nNumberOfLinks))
}

#[cfg(windows)]
fn windows_save_open(path: &Path) -> Result<fs::File, SaveFailure> {
    use std::os::windows::fs::OpenOptionsExt;
    let file = fs::OpenOptions::new().read(true).share_mode(5)
        .custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path).map_err(|_| save_error())?;
    ensure_regular(&file.metadata().map_err(|_| save_error())?).map_err(|_| save_error())?;
    if windows_handle_path(&file).map_err(|_| save_error())? != path {
        return Err(conflict());
    }
    Ok(file)
}

#[cfg(windows)]
fn windows_save_parents(path: &Path) -> Result<Vec<fs::File>, SaveFailure> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT};
    let parent = path.parent().ok_or_else(save_error)?;
    let ancestors: Vec<&Path> = parent.ancestors().collect();
    let mut held = Vec::with_capacity(ancestors.len());
    for cursor in ancestors.into_iter().rev() {
        let directory = fs::OpenOptions::new().read(true).share_mode(3)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(cursor).map_err(|_| save_error())?;
        let metadata = directory.metadata().map_err(|_| save_error())?;
        if !metadata.is_dir() || metadata.file_attributes() & 0x400 != 0
            || windows_handle_path(&directory).map_err(|_| save_error())? != cursor
        { return Err(conflict()); }
        // Omitting FILE_SHARE_DELETE retains every ancestor at this location
        // through the replacement and any required original-file recovery.
        held.push(directory);
    }
    Ok(held)
}

#[cfg(windows)]
fn windows_named_identity(path: &Path) -> Option<(u32, u32, u32, u32)> {
    windows_save_open(path).ok().and_then(|file| windows_file_identity(&file).ok())
}

#[cfg(windows)]
struct WindowsCreatedFile {
    path: PathBuf,
    identity: (u32, u32, u32, u32),
    file: Option<fs::File>,
    committed: bool,
}

#[cfg(windows)]
impl Drop for WindowsCreatedFile {
    fn drop(&mut self) {
        // Release any writing handle first, including on write/sync errors, so
        // the identity check and cleanup are not defeated by our own sharing.
        drop(self.file.take());
        if !self.committed && windows_named_identity(&self.path) == Some(self.identity) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(windows)]
fn windows_wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

#[cfg(windows)]
fn atomic_replace(
    snapshot: &FileSnapshot,
    bytes: &[u8],
    validate: impl FnOnce() -> Result<(), SaveFailure>,
) -> Result<FileSnapshot, SaveFailure> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Foundation::{GENERIC_READ, GENERIC_WRITE};
    use windows_sys::Win32::Storage::FileSystem::{
        ReplaceFileW, MoveFileExW, FILE_FLAG_OPEN_REPARSE_POINT, MOVEFILE_WRITE_THROUGH, WRITE_DAC,
    };
    let _parents = windows_save_parents(&snapshot.resolved)?;
    // Keep source reads permitted and normal writes denied while its revision
    // is checked. Delete sharing permits the atomic Windows replace operation.
    let mut original = windows_save_open(&snapshot.resolved)?;
    let original_identity = windows_file_identity(&original)?;
    if original_identity.3 != 1 { return Err(save_error()); }
    let current = read_handle_snapshot(&mut original, &snapshot.resolved).map_err(|_| conflict())?;
    if current.revision != snapshot.revision { return Err(conflict()); }
    let folder = snapshot.resolved.parent().ok_or_else(save_error)?;
    let temp_path = folder.join(format!(".mythra-instructions-{}.tmp", uuid::Uuid::new_v4()));
    let backup_path = folder.join(format!(".mythra-instructions-{}.backup", uuid::Uuid::new_v4()));
    let temp = fs::OpenOptions::new().read(true).write(true).create_new(true).share_mode(7)
        .access_mode(GENERIC_READ | GENERIC_WRITE | WRITE_DAC)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&temp_path).map_err(|_| save_error())?;
    ensure_regular(&temp.metadata().map_err(|_| save_error())?).map_err(|_| save_error())?;
    let temporary_identity = windows_file_identity(&temp)?;
    let mut cleanup = WindowsCreatedFile {
        path: temp_path.clone(), identity: temporary_identity, file: Some(temp), committed: false,
    };
    let temp = cleanup.file.as_mut().ok_or_else(save_error)?;
    preserve_windows_dacl(&original, temp)?;
    temp.write_all(bytes).and_then(|()| temp.sync_all()).map_err(|_| save_error())?;
    // ReplaceFile preserves DACLs, creation time, streams and encryption from
    // the original. Do not opt into its flags that ignore ACL/merge failures.
    drop(cleanup.file.take());
    validate()?;
    let current = read_handle_snapshot(&mut original, &snapshot.resolved).map_err(|_| conflict())?;
    if current.revision != snapshot.revision
        || windows_named_identity(&snapshot.resolved) != Some(original_identity)
        || windows_named_identity(&temp_path) != Some(temporary_identity)
        || fs::symlink_metadata(&backup_path).is_ok()
    { return Err(conflict()); }
    let destination = windows_wide(&snapshot.resolved);
    let temporary = windows_wide(&temp_path);
    let backup = windows_wide(&backup_path);
    let succeeded = unsafe { ReplaceFileW(destination.as_ptr(), temporary.as_ptr(), backup.as_ptr(),
        0, std::ptr::null(), std::ptr::null()) } != 0;
    drop(original);
    if !succeeded {
        // Some documented ReplaceFile failure modes rename the original to its
        // backup. Restore it only when the destination is absent; never replace
        // a new external file during recovery. Keep the original backup if a
        // recovery operation fails instead of destroying the remaining copy.
        if windows_named_identity(&backup_path) == Some(original_identity)
            && matches!(fs::symlink_metadata(&snapshot.resolved), Err(error) if error.kind() == io::ErrorKind::NotFound)
        {
            unsafe { MoveFileExW(backup.as_ptr(), destination.as_ptr(), MOVEFILE_WRITE_THROUGH); }
        }
        if windows_named_identity(&snapshot.resolved) != Some(original_identity) {
            return Err(if windows_named_identity(&backup_path) == Some(original_identity) {
                SaveFailure::RecoveryAt(backup_path)
            } else {
                SaveFailure::RecoveryUnknown
            });
        }
        return Err(save_error());
    }
    if windows_named_identity(&backup_path) == Some(original_identity) {
        let _ = fs::remove_file(&backup_path);
    }
    let mut saved = windows_save_open(&snapshot.resolved).map_err(|_| saved_reload_error())?;
    if windows_file_identity(&saved).map_err(|_| saved_reload_error())? != temporary_identity {
        return Err(saved_reload_error());
    }
    let receipt = read_handle_snapshot(&mut saved, &snapshot.resolved).map_err(|_| saved_reload_error());
    drop(cleanup);
    receipt
}

#[cfg(not(any(unix, windows)))]
fn atomic_replace(
    _snapshot: &FileSnapshot,
    _bytes: &[u8],
    _validate: impl FnOnce() -> Result<(), SaveFailure>,
) -> Result<FileSnapshot, SaveFailure> {
    Err(SaveFailure::Unsupported)
}

#[cfg(unix)]
fn create_exclusive(path: &Path, bytes: &[u8]) -> Result<(), SaveFailure> {
    use std::os::{fd::{AsRawFd, FromRawFd}, unix::fs::MetadataExt};
    let (parent, leaf) = unix_save_parent(path)?;
    // O_EXCL fails on any existing name, including a symlink, so the final
    // component is never followed and an existing file is never truncated.
    let fd = unsafe { libc::openat(parent.as_raw_fd(), leaf.as_ptr(),
        libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC, 0o666) };
    if fd < 0 {
        return Err(if io::Error::last_os_error().raw_os_error() == Some(libc::EEXIST) {
            SaveFailure::Exists
        } else {
            save_error()
        });
    }
    let mut file = unsafe { fs::File::from_raw_fd(fd) };
    let created = file.metadata().map_err(|_| save_error())?;
    let mut cleanup = UnixCreatedFile {
        parent: &parent,
        name: leaf,
        identity: (created.dev(), created.ino()),
        committed: false,
    };
    file.write_all(bytes).and_then(|()| file.sync_all()).map_err(|_| save_error())?;
    cleanup.committed = true;
    Ok(())
}

#[cfg(windows)]
fn create_exclusive(path: &Path, bytes: &[u8]) -> Result<(), SaveFailure> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
    let _parents = windows_save_parents(path)?;
    // CREATE_NEW fails on any existing name, including a reparse point, so the
    // final component is never followed and an existing file is never touched.
    let file = fs::OpenOptions::new().read(true).write(true).create_new(true).share_mode(7)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|error| if error.kind() == io::ErrorKind::AlreadyExists {
            SaveFailure::Exists
        } else {
            save_error()
        })?;
    let identity = windows_file_identity(&file)?;
    let mut cleanup = WindowsCreatedFile {
        path: path.to_path_buf(), identity, file: Some(file), committed: false,
    };
    let file = cleanup.file.as_mut().ok_or_else(save_error)?;
    ensure_regular(&file.metadata().map_err(|_| save_error())?).map_err(|_| save_error())?;
    if windows_handle_path(file).map_err(|_| save_error())? != path {
        return Err(conflict());
    }
    file.write_all(bytes).and_then(|()| file.sync_all()).map_err(|_| save_error())?;
    cleanup.committed = true;
    Ok(())
}

#[cfg(not(any(unix, windows)))]
fn create_exclusive(_path: &Path, _bytes: &[u8]) -> Result<(), SaveFailure> {
    Err(SaveFailure::Unsupported)
}

#[tauri::command]
pub(super) async fn instruction_files_discover_globals(
    app: AppHandle,
) -> Result<Vec<InstructionFileDescriptor>, String> {
    tokio::task::spawn_blocking(move || discover_globals_sync(&app))
        .await
        .map_err(|_| "Could not finish discovering global instruction files.".to_owned())
}

#[tauri::command]
pub(super) async fn instruction_files_read_for_turn(
    app: AppHandle,
    family: String,
    project_path: Option<String>,
    include_project: bool,
) -> Result<Vec<InstructionFileDescriptor>, String> {
    tokio::task::spawn_blocking(move || {
        read_for_turn_sync(&app, &family, project_path.as_deref(), include_project)
    })
    .await
    .map_err(|_| "Could not finish reading instruction files.".to_owned())?
}

#[tauri::command]
pub(super) async fn instruction_files_discover_project(
    project_path: String,
) -> Result<Vec<InstructionFileDescriptor>, String> {
    tokio::task::spawn_blocking(move || discover_project_sync(&project_path))
        .await
        .map_err(|_| "Could not finish discovering project instruction files.".to_owned())
}

#[tauri::command]
pub(super) async fn instruction_files_read_global(
    app: AppHandle,
    provider: String,
    path: String,
) -> Result<InstructionFileDescriptor, String> {
    let mut state = SAVE_STATE.lock().await;
    tokio::task::spawn_blocking(move || {
        // Own serialization in the worker: cancelling the awaiting command
        // must not unlock a still-running filesystem operation. Acquire it
        // asynchronously first so waiting requests do not occupy workers.
        let provider = parse_provider(&provider)?;
        let location = Location::global(&app, provider)?;
        let mut pinned = state.pin(&path);
        let result = read_editable_sync(&location, provider, &path, &mut pinned)?;
        state.set_pin(&path, pinned);
        Ok(result)
    })
    .await
    .map_err(|_| "Could not finish reloading the global instruction file.".to_owned())?
}

#[tauri::command]
pub(super) async fn instruction_files_read_project_file(
    project_path: String,
    provider: String,
    path: String,
) -> Result<InstructionFileDescriptor, String> {
    let mut state = SAVE_STATE.lock().await;
    tokio::task::spawn_blocking(move || {
        let provider = parse_provider(&provider)?;
        let location = Location::project(&project_path)?;
        let mut pinned = state.pin(&path);
        let result = read_editable_sync(&location, provider, &path, &mut pinned)?;
        state.set_pin(&path, pinned);
        Ok(result)
    })
    .await
    .map_err(|_| "Could not finish reloading the project instruction file.".to_owned())?
}

#[tauri::command]
pub(super) async fn instruction_files_save_global(
    app: AppHandle,
    provider: String,
    path: String,
    content: String,
    expected_revision: String,
) -> Result<InstructionFileDescriptor, String> {
    // Reject oversized payloads before they occupy a worker or wait behind a
    // save. The synchronous operation retains its own defensive size check.
    if content.len() > MAX_FILE_BYTES {
        return Err(SaveFailure::TooLarge.message(Scope::Global));
    }
    let mut state = SAVE_STATE.lock().await;
    tokio::task::spawn_blocking(move || {
        let provider = parse_provider(&provider)?;
        let location = Location::global(&app, provider)?;
        let mut pinned = state.pin(&path);
        let saved = save_editable_sync(&location, provider, &path, &content, &expected_revision, &mut pinned)
            .map_err(|error| error.message(Scope::Global))?;
        state.set_pin(&path, pinned);
        Ok::<_, String>(saved)
    })
    .await
    .map_err(|_| save_uncertain(Scope::Global))?
}

#[tauri::command]
pub(super) async fn instruction_files_save_project(
    app: AppHandle,
    project_path: String,
    provider: String,
    path: String,
    content: String,
    expected_revision: String,
    remote_stamp: Option<crate::remote::commit::Stamp>,
) -> Result<InstructionFileDescriptor, String> {
    if content.len() > MAX_FILE_BYTES {
        return Err(SaveFailure::TooLarge.message(Scope::Project));
    }
    let mut state = SAVE_STATE.lock().await;
    tokio::task::spawn_blocking(move || {
        let provider = parse_provider(&provider)?;
        let location = Location::project(&project_path)?;
        let mut pinned = state.pin(&path);
        let save = |pinned: &mut Option<(String, String)>| {
            save_editable_sync(&location, provider, &path, &content, &expected_revision, pinned)
        };
        // A remote device's save is admitted again here, after any wait for
        // SAVE_STATE, and its grant can't be revoked until the file is written.
        let saved = match remote_stamp.as_ref() {
            Some(stamp) => crate::remote::commit::while_admitted(&app, stamp, "projects.instructionFiles.save", || save(&mut pinned))?,
            None => save(&mut pinned),
        }
        .map_err(|error| error.message(Scope::Project))?;
        state.set_pin(&path, pinned);
        Ok::<_, String>(saved)
    })
    .await
    .map_err(|_| save_uncertain(Scope::Project))?
}

#[tauri::command]
pub(super) async fn instruction_files_create_global(
    app: AppHandle,
    provider: String,
    content: String,
) -> Result<InstructionFileDescriptor, String> {
    if content.len() > MAX_FILE_BYTES {
        return Err(SaveFailure::TooLarge.message(Scope::Global));
    }
    let _state = SAVE_STATE.lock().await;
    tokio::task::spawn_blocking(move || {
        let _state = _state;
        let provider = parse_provider(&provider)?;
        let location = Location::global(&app, provider)?;
        create_editable_sync(&location, provider, global_filename(provider), &content)
            .map_err(|error| error.message(Scope::Global))
    })
    .await
    .map_err(|_| save_uncertain(Scope::Global))?
}

#[tauri::command]
pub(super) async fn instruction_files_create_project(
    app: AppHandle,
    project_path: String,
    provider: String,
    path: String,
    content: String,
    remote_stamp: Option<crate::remote::commit::Stamp>,
) -> Result<InstructionFileDescriptor, String> {
    if content.len() > MAX_FILE_BYTES {
        return Err(SaveFailure::TooLarge.message(Scope::Project));
    }
    let _state = SAVE_STATE.lock().await;
    tokio::task::spawn_blocking(move || {
        let _state = _state;
        let provider = parse_provider(&provider)?;
        let location = Location::project(&project_path)?;
        let leaf = project_create_leaf(&location, provider, Path::new(&path))
            .ok_or_else(|| "Only AGENTS.md, CLAUDE.md or CLAUDE.local.md can be created at the project root. Reload the instruction files and try again.".to_owned())?;
        let create = || create_editable_sync(&location, provider, leaf, &content);
        match remote_stamp.as_ref() {
            Some(stamp) => crate::remote::commit::while_admitted(&app, stamp, "projects.instructionFiles.create", create)?,
            None => create(),
        }
        .map_err(|error| error.message(Scope::Project))
    })
    .await
    .map_err(|_| save_uncertain(Scope::Project))?
}
