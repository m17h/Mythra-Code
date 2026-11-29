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

/// Whether following the links along `path` would reach a network share or
/// device. `canonicalize` opens each link's target, so a link (or junction)
/// in the project that points at `\\host\share` must be caught before it.
/// Links are checked by reading them, never by opening their targets.
#[cfg(windows)]
fn links_reach_network(path: &Path, depth: u8) -> bool {
    use std::path::Prefix;
    // Windows itself gives up after 63 links.
    if depth > 63 {
        return true;
    }
    let mut ancestor = PathBuf::new();
    for component in path.components() {
        ancestor.push(component.as_os_str());
        if !matches!(component, Component::Normal(_)) {
            continue;
        }
        let Ok(metadata) = std::fs::symlink_metadata(&ancestor) else {
            // Missing: opening it fails later without leaving this computer.
            return false;
        };
        if !metadata.file_type().is_symlink() {
            continue;
        }
        let Ok(target) = std::fs::read_link(&ancestor) else {
            return true;
        };
        let local = match target.components().next() {
            Some(Component::Prefix(prefix)) => match prefix.kind() {
                Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => !drive_is_remote(letter),
                _ => false,
            },
            _ => !is_network_path(&target),
        };
        if !local {
            return true;
        }
        let target = match ancestor.parent() {
            Some(parent) if target.is_relative() => parent.join(&target),
            _ => target,
        };
        if links_reach_network(&target, depth + 1) {
            return true;
        }
    }
    false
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
        let network = tokio::task::spawn_blocking(move || links_reach_network(&path, 0))
            .await
            .unwrap_or(true);
        if network {
            return Err(NETWORK_PATH.into());
        }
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
    let metadata = file
        .metadata()
        .await
        .map_err(|error| format!("Could not open the image: {error}"))?;
    validate_metadata(&metadata)?;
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
