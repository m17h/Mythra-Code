//! Images that a message's Markdown points at on this computer
//! (`![chart](/tmp/chart.png)`, `~/shots/a.png`, or a path relative to the
//! thread's project folder).
//!
//! The renderer receives the bytes over IPC and shows them from a blob URL,
//! so the asset protocol scope stays limited to app data. Only files with an
//! image extension whose contents also look like an image are read, and only
//! up to a size cap; nothing is written or authorized for later use.

use std::path::{Path, PathBuf};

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

/// `~/…` is the home folder; a relative path needs the thread's folder.
fn resolve_image_path(app: &AppHandle, path: &str, root: Option<&str>) -> Result<PathBuf, String> {
    let path = path.trim();
    if path.is_empty() || path.contains('\0') {
        return Err("The image path is empty".into());
    }
    if path == "~" || path.starts_with("~/") || path.starts_with("~\\") {
        let home = crate::release_qa::home_dir(app)
            .map_err(|error| format!("Could not find the home folder: {error}"))?;
        return Ok(home.join(path[1..].trim_start_matches(['/', '\\'])));
    }
    let candidate = PathBuf::from(path);
    if candidate.is_absolute() {
        return Ok(candidate);
    }
    match root.map(str::trim).filter(|root| !root.is_empty()) {
        Some(root) if Path::new(root).is_absolute() => Ok(Path::new(root).join(candidate)),
        _ => Err("This relative image path has no project folder to be read from".into()),
    }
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
    let path = resolve_image_path(&app, &path, root.as_deref())?;
    let extension = image_extension(&path).ok_or_else(|| {
        "Only PNG, JPEG, GIF, WebP, SVG, AVIF, BMP and ICO images can be shown".to_string()
    })?;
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
