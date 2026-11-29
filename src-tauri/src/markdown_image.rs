//! Images that a message's Markdown points at on this computer
//! (`![chart](/tmp/chart.png)`, `~/shots/a.png`, or a path relative to the
//! thread's project folder).
//!
//! The renderer receives the bytes over IPC and shows them from a blob URL,
//! so the asset protocol scope stays limited to app data. Only files with an
//! image extension whose contents also look like an image are read, and only
//! up to a size cap; nothing is written or authorized for later use.
//!
//! Where a path may lead. Agents save screenshots in the project, a worktree,
//! a temp folder or the home folder, so an absolute or `~/` path may name any
//! local file, but the file it resolves to (links followed) must itself be
//! an image by extension and by content. A relative path is confined to the
//! project folder once links are resolved, so `..` or an in-project link
//! cannot reach outside it. Network and device paths are refused before the
//! filesystem is touched: on Windows even looking one up can sign in to the
//! host it names.

use std::path::{Component, Path, PathBuf};

use tauri::{ipc::Response, AppHandle};
use tokio::io::AsyncReadExt;

const MAX_MARKDOWN_IMAGE_BYTES: u64 = 25 * 1024 * 1024;
const IMAGE_EXTENSIONS: [&str; 9] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"];

fn image_extension(path: &Path) -> Option<String> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    IMAGE_EXTENSIONS.contains(&extension.as_str()).then_some(extension)
}

/// The contents must be an image too, not only the name: a renamed text or
/// key file is never sent to the renderer.
fn looks_like_image(extension: &str, bytes: &[u8]) -> bool {
    if extension == "svg" {
        let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).to_ascii_lowercase();
        return head.contains("<svg");
    }
    let starts = |signature: &[u8]| bytes.starts_with(signature);
    starts(b"\x89PNG\r\n\x1a\n")
        || starts(&[0xFF, 0xD8, 0xFF])
        || starts(b"GIF87a")
        || starts(b"GIF89a")
        || (starts(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
        || (bytes.get(4..8) == Some(b"ftyp")
            && matches!(bytes.get(8..12), Some(b"avif" | b"avis" | b"mif1" | b"msf1")))
        || starts(b"BM")
        || starts(&[0, 0, 1, 0])
}

const NETWORK_PATH: &str = "Images on network or device paths are not shown";

/// `\\host\share`, `//host/share`, `\\?\…` and `\\.\…` paths, and on
/// Windows any prefix other than a local drive letter.
fn is_network_path(path: &Path) -> bool {
    if matches!(path.as_os_str().as_encoded_bytes(), [b'\\' | b'/', b'\\' | b'/', ..]) {
        return true;
    }
    #[cfg(windows)]
    if let Some(Component::Prefix(prefix)) = path.components().next() {
        return match prefix.kind() {
            std::path::Prefix::Disk(letter) => drive_is_remote(letter),
            _ => true,
        };
    }
    false
}

/// A mapped network drive. Asks only for the drive's type, which Windows
/// answers from the mapping without contacting the server.
#[cfg(windows)]
fn drive_is_remote(letter: u8) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    const DRIVE_REMOTE: u32 = 4;
    let root = [u16::from(letter), u16::from(b':'), u16::from(b'\\'), 0];
    // SAFETY: `root` is a NUL-terminated UTF-16 string that outlives the call.
    unsafe { GetDriveTypeW(root.as_ptr()) == DRIVE_REMOTE }
}

/// A canonical path on a local disk. On Windows a mapped drive canonicalizes
/// to its `\\?\UNC\…` share, which this refuses as well.
fn is_local_resolved(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::Prefix;
        matches!(path.components().next(), Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
    }
    #[cfg(not(windows))]
    {
        !is_network_path(path)
    }
}

/// The path's root (drive or share) and its names in order, `..` kept as is.
#[cfg(windows)]
fn split_path(path: &Path) -> (PathBuf, Vec<std::ffi::OsString>) {
    let mut root = PathBuf::new();
    let mut names = Vec::new();
    for component in path.components() {
        match component {
            Component::Prefix(_) | Component::RootDir => root.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => names.push("..".into()),
            Component::Normal(name) => names.push(name.to_os_string()),
        }
    }
    (root, names)
}

/// Refuses a path whose links lead to a network share or device.
/// `canonicalize` opens each link's target, so a symlink or junction in the
/// project pointing at `\\host\share` must be caught before it. This
/// resolves the path the way Windows does, reading links without opening
/// their targets: `.` and `..` in the given path collapse by name first, then
/// each name is looked up under the folder resolved so far, and a link's
/// target continues from where the link is. Anything that can't be checked
/// is refused, except a name that doesn't exist, which opening then reports.
#[cfg(windows)]
fn check_windows_links(path: &Path) -> Result<(), String> {
    use std::path::Prefix;
    const UNCHECKED: &str = "Could not check where the image path leads";
    let (mut current, names) = split_path(path);
    if !current.has_root() {
        return Err(UNCHECKED.into());
    }
    let mut collapsed = Vec::new();
    for name in names {
        if name == ".." {
            collapsed.pop();
        } else {
            collapsed.push(name);
        }
    }
    // Next name last.
    let mut pending: Vec<_> = collapsed.into_iter().rev().collect();
    let mut links = 0;
    while let Some(name) = pending.pop() {
        if name == ".." {
            current.pop();
            continue;
        }
        let next = current.join(&name);
        let metadata = match std::fs::symlink_metadata(&next) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && pending.is_empty() => return Ok(()),
            Err(_) => return Err(UNCHECKED.into()),
        };
        if !metadata.file_type().is_symlink() {
            current = next;
            continue;
        }
        // Windows itself gives up after 63 links.
        links += 1;
        if links > 63 {
            return Err(UNCHECKED.into());
        }
        let target = std::fs::read_link(&next).map_err(|_| UNCHECKED.to_string())?;
        let local = match target.components().next() {
            Some(Component::Prefix(prefix)) => target.has_root()
                && matches!(prefix.kind(), Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) if !drive_is_remote(letter)),
            _ => !is_network_path(&target),
        };
        if !local {
            return Err(NETWORK_PATH.into());
        }
        let (root, names) = split_path(&target);
        // A drive replaces the folder so far; a bare `\` keeps its drive; a
        // relative target continues from the link's folder.
        if !root.as_os_str().is_empty() {
            current.push(&root);
        }
        pending.extend(names.into_iter().rev());
    }
    Ok(())
}

/// Stays relative when joined to a folder: no drive, root or device prefix
/// that would replace the folder (`C:x.png`, `\\host\x.png`).
fn is_plain_relative(path: &Path) -> bool {
    path.components()
        .all(|component| matches!(component, Component::Normal(_) | Component::CurDir | Component::ParentDir))
}

/// The path to open, and for a relative path the folder it must stay inside.
/// `~/…` is the home folder; a relative path needs the thread's folder.
fn resolve_image_path(
    app: &AppHandle,
    path: &str,
    root: Option<&str>,
) -> Result<(PathBuf, Option<PathBuf>), String> {
    let path = path.trim();
    if path.is_empty() || path.contains('\0') {
        return Err("The image path is empty".into());
    }
    if path == "~" || path.starts_with("~/") || path.starts_with("~\\") {
        let rest = Path::new(path[1..].trim_start_matches(['/', '\\']));
        if !is_plain_relative(rest) {
            return Err("The image path is not valid".into());
        }
        let home = crate::release_qa::home_dir(app)
            .map_err(|error| format!("Could not find the home folder: {error}"))?;
        return Ok((home.join(rest), None));
    }
    let candidate = PathBuf::from(path);
    if is_network_path(&candidate) {
        return Err(NETWORK_PATH.into());
    }
    if candidate.is_absolute() {
        return Ok((candidate, None));
    }
    if !is_plain_relative(&candidate) {
        return Err("The image path is not valid".into());
    }
    match root.map(str::trim).filter(|root| !root.is_empty()) {
        Some(root) if Path::new(root).is_absolute() => {
            Ok((Path::new(root).join(&candidate), Some(PathBuf::from(root))))
        }
        _ => Err("This relative image path has no project folder to be read from".into()),
    }
}

/// Follows links to the file that would be read, and checks where it is.
async fn resolve_image_file(requested: &Path, confine: Option<&Path>) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let path = requested.to_path_buf();
        tokio::task::spawn_blocking(move || check_windows_links(&path))
            .await
            .map_err(|error| format!("Could not check the image path: {error}"))??;
    }
    let resolved = tokio::fs::canonicalize(requested)
        .await
        .map_err(|error| format!("Could not open the image: {error}"))?;
    if !is_local_resolved(&resolved) {
        return Err(NETWORK_PATH.into());
    }
    if let Some(root) = confine {
        let root = tokio::fs::canonicalize(root)
            .await
            .map_err(|error| format!("Could not open the project folder: {error}"))?;
        if !resolved.starts_with(&root) {
            return Err("A relative image path must stay inside the project folder".into());
        }
    }
    Ok(resolved)
}

fn validate_metadata(metadata: &std::fs::Metadata) -> Result<(), String> {
    if !metadata.is_file() {
        return Err("The image path is not a file".into());
    }
    if metadata.len() > MAX_MARKDOWN_IMAGE_BYTES {
        return Err("The image is larger than 25 MB".into());
    }
    Ok(())
}

/// Whether the open image is still the file the checked path names, by
/// real file identity. Unix compares device and inode, with `checked` (read
/// before the open) and a fresh look at the path, which never opens it (a
/// pipe swapped in would block an open). Windows compares the volume serial
/// number and file index of the open handle with a fresh open of the path;
/// times, size and attributes alone can be shared by distinct files.
async fn still_same_file(
    path: &Path,
    checked: &std::fs::Metadata,
    file: &tokio::fs::File,
    opened: &std::fs::Metadata,
) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let _ = file;
        let Ok(current) = tokio::fs::metadata(path).await else { return false };
        let identity = |m: &std::fs::Metadata| (m.is_file(), m.dev(), m.ino());
        checked.is_file() && identity(checked) == identity(opened) && identity(opened) == identity(&current)
    }
    #[cfg(windows)]
    {
        let _ = (checked, opened);
        let Ok(current) = tokio::fs::File::open(path).await else { return false };
        matches!((windows_file_id(file), windows_file_id(&current)), (Some(a), Some(b)) if a == b)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (path, checked, file, opened);
        false
    }
}

/// Volume serial number and file index of an open file.
#[cfg(windows)]
fn windows_file_id(file: &tokio::fs::File) -> Option<(u32, u32, u32)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return None;
    }
    Some((info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow))
}

/// Reads one image file for a Markdown image. `root` is the thread's project
/// or worktree folder, used only for relative paths.
#[tauri::command]
pub(crate) async fn read_markdown_image(
    app: AppHandle,
    path: String,
    root: Option<String>,
) -> Result<Response, String> {
    const UNSUPPORTED: &str = "Only PNG, JPEG, GIF, WebP, SVG, AVIF, BMP and ICO images can be shown";
    let (requested, confine) = resolve_image_path(&app, &path, root.as_deref())?;
    image_extension(&requested).ok_or(UNSUPPORTED)?;
    let path = resolve_image_file(&requested, confine.as_deref()).await?;
    // A link named like an image must also lead to one.
    let extension = image_extension(&path).ok_or(UNSUPPORTED)?;
    // Reject special files before opening them (a pipe could otherwise wait
    // indefinitely), then check the opened file as well.
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|error| format!("Could not open the image: {error}"))?;
    validate_metadata(&metadata)?;
    let file = tokio::fs::File::open(&path)
        .await
        .map_err(|error| format!("Could not open the image: {error}"))?;
    let opened = file
        .metadata()
        .await
        .map_err(|error| format!("Could not open the image: {error}"))?;
    validate_metadata(&opened)?;
    // A folder on the path swapped for a link between the check and the open
    // would lead the open elsewhere. Read only if the open file is the one
    // that was checked and the path still resolves to itself, where allowed.
    const CHANGED: &str = "The image changed while it was being opened";
    let rechecked = resolve_image_file(&path, confine.as_deref()).await?;
    if rechecked != path || !still_same_file(&path, &metadata, &file, &opened).await {
        return Err(CHANGED.into());
    }
    // The extra byte tells a file at the cap from one that grew past it.
    let mut bytes = Vec::new();
    file.take(MAX_MARKDOWN_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|error| format!("Could not read the image: {error}"))?;
    if bytes.len() as u64 > MAX_MARKDOWN_IMAGE_BYTES {
        return Err("The image is larger than 25 MB".into());
    }
    if !looks_like_image(&extension, &bytes) {
        return Err("The file does not contain an image Mythra Code can show".into());
    }
    Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extensions_are_allowlisted() {
        assert_eq!(image_extension(Path::new("/a/b.PNG")).as_deref(), Some("png"));
        assert_eq!(image_extension(Path::new("/a/b.svg")).as_deref(), Some("svg"));
        assert!(image_extension(Path::new("/a/id_rsa")).is_none());
        assert!(image_extension(Path::new("/a/b.png.txt")).is_none());
    }

    #[test]
    fn contents_must_match_an_image() {
        assert!(looks_like_image("png", b"\x89PNG\r\n\x1a\n...."));
        assert!(looks_like_image("jpg", &[0xFF, 0xD8, 0xFF, 0xE0]));
        assert!(looks_like_image("webp", b"RIFF\0\0\0\0WEBPVP8 "));
        assert!(looks_like_image("avif", b"\0\0\0\x1cftypavif"));
        assert!(looks_like_image("svg", b"<?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>"));
        assert!(!looks_like_image("png", b"-----BEGIN OPENSSH PRIVATE KEY-----"));
        assert!(!looks_like_image("svg", b"just text"));
    }
}
