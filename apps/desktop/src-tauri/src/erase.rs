//! What the uninstaller deletes when the user asks it to delete Mythra's data too. The NSIS hooks
//! (`nsis/hooks.nsh`) run it last, once the engine has stopped and the program is gone:
//!
//!   --installer-erase <identifier>
//!       Exit code 0 when all of it is gone, 24 when something is left. The output names each folder.
//!
//! The release has 1.x's identifier, so what's named after it isn't 2.0's alone. 1.x has its threads
//! and settings in `%APPDATA%\com.kiwi.harness`, and both versions' windows keep their files in the
//! same folder in `%LOCALAPPDATA%\com.kiwi.harness`. Those two are what Tauri's own checkbox deletes.
//! The hooks never let it, and nothing here names them: 1.x's data stays (decisions/0011).
// quirk: PLATFORM-043

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::{Duration, Instant};

use crate::engine_http::read_engine_json;
use crate::paths::data_root;
use crate::process;

// scripts/uninstaller.test.mjs compares these lists with the code that makes the data.
/// The folders beside the data root, `<data root>-<this>`.
const BESIDE: [&str; 6] = [
    "worktrees",
    "codex-server",
    "chats",
    "cursor",
    "accounts",
    "reviews",
];
/// 2.0's keys in Credential Manager. 1.x's are under the same identifier, with other names.
const KEYS: [&str; 3] = ["voice-api-key", "claude-api-key", "codex-api-key"];
/// The one installed build whose identifier 1.x never had, so its window's folder is its own.
const OWN_WINDOW_FILES: &str = "com.mythra.code.beta";

const LEFT: i32 = 24;
/// How long a folder may stay in use.
const IN_USE_WAIT: Duration = Duration::from_secs(10);

/// Nothing here goes to the shell's log: that's in the data root, and logging would make it again.
pub fn run(identifier: &str) -> i32 {
    // Then the data is in a folder somebody chose, maybe with other things in it.
    if std::env::var_os("MYTHRA_HOME").is_some_and(|v| !v.is_empty()) {
        println!("MYTHRA_HOME is set, so nothing was deleted");
        return LEFT;
    }
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let (Some(home), Some(local)) = (std::env::home_dir(), local) else {
        println!("Couldn't find the user's folders, so nothing was deleted");
        return LEFT;
    };
    let engine = read_engine_json(&data_root(identifier, &home));
    if engine.is_some_and(|i| process::engine_alive(i.pid, &i.process_started_at, &i.exe_path)) {
        println!("The engine is still running, so nothing was deleted");
        return LEFT;
    }
    let mut left = erase(&folders(identifier, &home, &local), IN_USE_WAIT);
    // Only when it's empty: the other builds and Agent Relay have folders in there too.
    let _ = std::fs::remove_dir(home.join(".mythra"));
    for key in KEYS {
        match forget(&format!("{key}.{identifier}")) {
            Ok(true) => println!("Deleted {key} from Credential Manager"),
            Ok(false) => {}
            Err(why) => {
                println!("Couldn't delete {key} from Credential Manager: {why}");
                left += 1;
            }
        }
    }
    if left == 0 { 0 } else { LEFT }
}

/// The folders that hold this build's data and nothing else.
fn folders(identifier: &str, home: &Path, local: &Path) -> Vec<PathBuf> {
    let root = data_root(identifier, home);
    let mut all = vec![root.clone()];
    for name in BESIDE {
        let mut beside = root.clone().into_os_string();
        beside.push(format!("-{name}"));
        all.push(beside.into());
    }
    if identifier == OWN_WINDOW_FILES {
        all.push(local.join(identifier));
    }
    all
}

/// Deletes the folders and says so for each. Returns how many are left.
fn erase(folders: &[PathBuf], limit: Duration) -> usize {
    let mut left = 0;
    for folder in folders {
        match remove(folder, limit) {
            Ok(true) => println!("Deleted {}", folder.display()),
            Ok(false) => {}
            Err(why) => {
                println!("Couldn't delete {}: {why}", folder.display());
                left += 1;
            }
        }
    }
    left
}

/// Deletes a folder with everything in it; `false` when there was none. A link inside goes, and what
/// it points to stays: an added account's folder has links into the user's own `~/.claude`. (NSIS's
/// `RMDir /r` deletes through them.) A file in use is tried again, for as long as `limit`.
fn remove(folder: &Path, limit: Duration) -> Result<bool, String> {
    match folder.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(false),
        // Somebody moved the data and left a link. What's there is theirs to decide.
        Ok(meta) if meta.is_symlink() => return Err("it's a link to another place".into()),
        _ => {}
    }
    let mut stuck = Instant::now();
    loop {
        let started = Instant::now();
        match std::fs::remove_dir_all(folder) {
            Ok(()) => return Ok(true),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(true),
            Err(e) => {
                // It deletes until it meets a file in use, so a try that took a while got somewhere.
                if started.elapsed() > Duration::from_secs(1) {
                    stuck = Instant::now();
                }
                if stuck.elapsed() >= limit {
                    return Err(e.to_string());
                }
            }
        }
        sleep(Duration::from_millis(100));
    }
}

/// Deletes one entry of Credential Manager; `false` when there was none.
fn forget(target: &str) -> std::io::Result<bool> {
    use windows_sys::Win32::Foundation::ERROR_NOT_FOUND;
    use windows_sys::Win32::Security::Credentials::{CRED_TYPE_GENERIC, CredDeleteW};
    let name: Vec<u16> = target.encode_utf16().chain(Some(0)).collect();
    // SAFETY: a NUL-terminated name.
    if unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) } != 0 {
        return Ok(true);
    }
    match std::io::Error::last_os_error() {
        e if e.raw_os_error() == Some(ERROR_NOT_FOUND as i32) => Ok(false),
        e => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::windows::fs::OpenOptionsExt;

    const RELEASE: &str = "com.kiwi.harness";
    const BETA: &str = "com.mythra.code.beta";

    /// A user's folder with files of 1.x, of 2.0 and its beta, and of others.
    fn user(name: &str) -> PathBuf {
        let home = std::env::temp_dir().join(format!("mythra-erase-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        for file in [
            r".claude\skills\tidy\SKILL.md",
            r".mythra\code\mythra.db",
            r".mythra\code-accounts\claude\work\.claude.json",
            r".mythra\code-beta\mythra.db",
            r".mythra\code-beta-worktrees\app\fix\README.md",
            r".mythra\code-chats\one\notes.md",
            r".mythra\code-codex-server\empty",
            r".mythra\code-cursor\cli-config.json",
            r".mythra\code-notes\mine.txt",
            r".mythra\code-reviews\one\README.md",
            r".mythra\code-worktrees\app\fix\README.md",
            r".mythra\library\skills\tidy\SKILL.md",
            r"AppData\Local\com.kiwi.harness\EBWebView\Local State",
            r"AppData\Local\com.mythra.code.beta\EBWebView\Local State",
            r"AppData\Roaming\com.kiwi.harness\openkiwi.sqlite3",
        ] {
            let path = home.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, file).unwrap();
        }
        home
    }

    fn files(dir: &Path) -> Vec<String> {
        let mut found = Vec::new();
        let mut dirs = vec![dir.to_path_buf()];
        while let Some(next) = dirs.pop() {
            for entry in fs::read_dir(next).unwrap().flatten() {
                match entry.file_type().unwrap().is_dir() {
                    true => dirs.push(entry.path()),
                    false => found.push(entry.path()),
                }
            }
        }
        let inside = |p: &PathBuf| p.strip_prefix(dir).unwrap().display().to_string();
        let mut names: Vec<String> = found.iter().map(inside).collect();
        names.sort();
        names
    }

    fn erased(identifier: &str, home: &Path) -> usize {
        let local = home.join("AppData").join("Local");
        erase(&folders(identifier, home, &local), Duration::ZERO)
    }

    /// `data_root` goes by the variable when it's set, as in a developer's shell.
    fn home_is_overridden() -> bool {
        std::env::var_os("MYTHRA_HOME").is_some()
    }

    #[test]
    fn the_releases_data_goes_and_1xs_stays() {
        if home_is_overridden() {
            return;
        }
        let home = user("release");
        assert_eq!(erased(RELEASE, &home), 0);
        assert_eq!(
            files(&home),
            [
                r".claude\skills\tidy\SKILL.md",
                r".mythra\code-beta-worktrees\app\fix\README.md",
                r".mythra\code-beta\mythra.db",
                r".mythra\code-notes\mine.txt",
                r".mythra\library\skills\tidy\SKILL.md",
                r"AppData\Local\com.kiwi.harness\EBWebView\Local State",
                r"AppData\Local\com.mythra.code.beta\EBWebView\Local State",
                r"AppData\Roaming\com.kiwi.harness\openkiwi.sqlite3",
            ]
        );
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn the_betas_data_goes_with_its_windows_files() {
        if home_is_overridden() {
            return;
        }
        let home = user("beta");
        let before = files(&home);
        assert_eq!(erased(BETA, &home), 0);
        let gone: Vec<String> = before
            .into_iter()
            .filter(|file| !home.join(file).exists())
            .collect();
        assert_eq!(
            gone,
            [
                r".mythra\code-beta-worktrees\app\fix\README.md",
                r".mythra\code-beta\mythra.db",
                r"AppData\Local\com.mythra.code.beta\EBWebView\Local State",
            ]
        );
        fs::remove_dir_all(&home).unwrap();
    }

    fn junction(link: &Path, target: &Path) {
        let made = std::process::Command::new("cmd")
            .args(["/d", "/c", "mklink", "/J"])
            .args([link, target])
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
    }

    #[test]
    fn what_a_link_points_to_stays() {
        if home_is_overridden() {
            return;
        }
        let home = user("links");
        let account = home.join(r".mythra\code-accounts\claude\work");
        junction(&account.join("skills"), &home.join(r".claude\skills"));
        // The whole folder moved to another place, with a link where it was.
        let (chats, moved) = (home.join(r".mythra\code-chats"), home.join("moved"));
        fs::rename(&chats, &moved).unwrap();
        junction(&chats, &moved);
        assert_eq!(erased(RELEASE, &home), 1);
        assert!(!account.exists());
        assert!(home.join(r".claude\skills\tidy\SKILL.md").exists());
        assert!(moved.join(r"one\notes.md").exists());
        fs::remove_dir(&chats).unwrap();
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_file_in_use_keeps_only_its_own_folder() {
        if home_is_overridden() {
            return;
        }
        let home = user("held");
        // Git makes its objects read-only, which must not keep anything.
        let object = home.join(r".mythra\code-worktrees\app\fix\object");
        fs::write(&object, "object").unwrap();
        let mut locked = fs::metadata(&object).unwrap().permissions();
        locked.set_readonly(true);
        fs::set_permissions(&object, locked).unwrap();
        let held = home.join(r".mythra\code\mythra.db");
        let open = fs::OpenOptions::new().read(true).share_mode(1).open(&held);
        assert_eq!(erased(RELEASE, &home), 1);
        assert!(held.exists());
        assert!(!home.join(r".mythra\code-worktrees").exists());
        drop(open);
        assert_eq!(erased(RELEASE, &home), 0);
        assert!(!held.exists());
        fs::remove_dir_all(&home).unwrap();
    }
}
