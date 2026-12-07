use std::process::Command;

fn git(args: &[&str]) -> Option<String> {
    let output = Command::new("git").args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (!text.is_empty()).then_some(text)
}

fn main() {
    // The short commit is a diagnostics label (first-token timing). A build
    // without git, or outside a checkout, is labelled "unknown" and never fails.
    if let Some(sha) = git(&["rev-parse", "--short", "HEAD"]) {
        println!("cargo:rustc-env=MYTHRA_GIT_SHA={sha}");
    }
    // The worktree's HEAD reflog changes on every commit and checkout, so a
    // new commit refreshes the label without rebuilding on every edit.
    if let Some(reflog) = git(&["rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD"]) {
        println!("cargo:rerun-if-changed={reflog}");
    }
    println!("cargo:rerun-if-env-changed=MYTHRA_BUILD_LABEL");
    tauri_build::build()
}
