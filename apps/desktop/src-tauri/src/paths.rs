//! Where things are: the data root for this build's identity, the window's files, the sidecars, the
//! shell log.

use std::io::Write;
use std::path::{Path, PathBuf};

/// `~/.mythra/code` for the release; dev, beta and staging builds keep a root of their own
/// (`code-dev`, ...), so they run alongside it and each other (PLAN.md §4, D8). `MYTHRA_HOME`
/// overrides it, for QA.
pub fn data_root(identifier: &str, home_dir: &Path) -> PathBuf {
    if let Some(dir) = std::env::var_os("MYTHRA_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    let name = match identifier.strip_prefix("com.mythra.code.") {
        Some(build) => format!("code-{build}"),
        None => "code".into(),
    };
    home_dir.join(".mythra").join(name)
}

/// A folder beside the data root, `~/.mythra/code-<name>`, as the engine makes its own (`enginePaths`).
pub fn beside(root: &Path, name: &str) -> PathBuf {
    let mut folder = root.file_name().unwrap_or_default().to_os_string();
    folder.push(format!("-{name}"));
    root.with_file_name(folder)
}

/// The builds whose identifier no 1.x ever had. scripts/uninstaller.test.mjs reads this list.
const NEVER_1X: [&str; 3] = [
    "com.mythra.code.beta",
    "com.mythra.code.dev",
    "com.mythra.code.perf",
];

/// Where WebView2 keeps the window's files: its caches, and the page's storage with the theme, the
/// layout and what was open last. `None` is Tauri's default, `%LOCALAPPDATA%\<identifier>`. The release
/// has 1.x's identifier, so 1.x's window has its files there, and 2.0 has a folder of its own. So does
/// the staging build, which stands in for the release and updates a 1.x.
///
/// It isn't inside the data root: at every start the engine sets the permissions of all that's in
/// there.
// quirk: PLATFORM-044
#[cfg_attr(not(windows), allow(dead_code))]
pub fn window_files(identifier: &str, root: &Path) -> Option<PathBuf> {
    (!NEVER_1X.contains(&identifier)).then(|| beside(root, "window"))
}

/// The engine's runtime, next to the shell (0001 §2.2). `tauri build` and `tauri dev` copy the
/// sidecars next to the shell binary with the target triple stripped.
pub struct Sidecars {
    pub dir: PathBuf,
    pub node: PathBuf,
    pub spawn: PathBuf,
    pub script: PathBuf,
}

impl Sidecars {
    pub fn locate(resource_dir: &Path) -> Result<Sidecars, String> {
        let exe = std::env::current_exe().map_err(|e| format!("current_exe: {e}"))?;
        let dir = exe
            .parent()
            .ok_or("the shell binary has no folder")?
            .to_path_buf();
        let ext = std::env::consts::EXE_SUFFIX;
        Ok(Sidecars {
            node: dir.join(format!("mythra-node{ext}")),
            spawn: dir.join(format!("mythra-spawn{ext}")),
            script: resource_dir.join("engine").join("engine.mjs"),
            dir,
        })
    }
}

/// One line in `<home>/logs/shell.log`. Never secrets or tickets. Truncated past 1 MB.
pub fn log_line(home: &Path, msg: &str) {
    let dir = home.join("logs");
    let file = dir.join("shell.log");
    let _ = std::fs::create_dir_all(&dir);
    if std::fs::metadata(&file).is_ok_and(|m| m.len() > 1024 * 1024) {
        let _ = std::fs::rename(&file, dir.join("shell.log.1"));
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&file)
    {
        let _ = writeln!(f, "{now} [{}] {msg}", std::process::id());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_identity_gets_its_own_data_root() {
        if std::env::var_os("MYTHRA_HOME").is_some() {
            return;
        }
        let home = Path::new("H");
        assert_eq!(
            data_root("com.mythra.code.dev", home),
            home.join(".mythra").join("code-dev")
        );
        assert_eq!(
            data_root("com.mythra.code.beta", home),
            home.join(".mythra").join("code-beta")
        );
        assert_eq!(
            data_root("com.mythra.code.staging", home),
            home.join(".mythra").join("code-staging")
        );
        assert_eq!(
            data_root("com.kiwi.harness", home),
            home.join(".mythra").join("code")
        );
    }

    #[test]
    fn a_window_stays_out_of_the_folder_1x_has() {
        let files = |identifier, root| window_files(identifier, &Path::new("H").join(root));
        let own = |name| Some(Path::new("H").join(name));
        assert_eq!(files("com.kiwi.harness", "code"), own("code-window"));
        assert_eq!(
            files("com.mythra.code.staging", "code-staging"),
            own("code-staging-window")
        );
        // An identity nobody has thought about gets one too: a shared folder is never the default.
        assert_eq!(files("com.example.new", "code"), own("code-window"));
        assert_eq!(files("com.mythra.code.beta", "code-beta"), None);
        assert_eq!(files("com.mythra.code.dev", "code-dev"), None);
    }
}
