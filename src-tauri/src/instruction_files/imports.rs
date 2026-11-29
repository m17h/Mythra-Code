//! CLAUDE.md `@path` import tokens. Parsing is purely lexical; reading,
//! confinement and limits stay with the caller.
use std::path::{Component, Path, PathBuf};

/// One `@path` mention.
pub(super) struct ImportToken {
    pub(super) path: String,
    /// A bare name such as `@README` or `@package.json`: an import only when it
    /// names an existing regular file, so a handle like `@someone` is just text.
    pub(super) needs_file: bool,
}

/// Import paths in document order. Tokens inside fenced code blocks and inline
/// code spans (which may continue over several lines of a paragraph) are
/// ignored, and `@` must start a line or follow whitespace so addresses such
/// as `name@example.com` are never treated as imports.
pub(super) fn import_tokens(content: &str) -> Vec<ImportToken> {
    let mut tokens = Vec::new();
    let mut fence: Option<(u8, usize)> = None;
    // The current paragraph: a code span can't cross a blank line or a fence.
    let mut paragraph = String::new();
    for line in content.lines() {
        let trimmed = line.trim_start_matches(' ');
        if line.len() - trimmed.len() <= 3 {
            if let Some(marker @ (b'`' | b'~')) = trimmed.bytes().next() {
                let run = trimmed.bytes().take_while(|byte| *byte == marker).count();
                let rest = &trimmed[run..];
                if run >= 3 {
                    match fence {
                        // A backtick fence's info string cannot contain backticks.
                        None if marker == b'~' || !rest.contains('`') => {
                            scan(paragraph.as_bytes(), &mut tokens);
                            paragraph.clear();
                            fence = Some((marker, run));
                            continue;
                        }
                        Some((open, length))
                            if open == marker && run >= length && rest.trim().is_empty() =>
                        {
                            fence = None;
                            continue;
                        }
                        _ => {}
                    }
                }
            }
        }
        if fence.is_some() {
            continue;
        }
        if line.trim().is_empty() {
            scan(paragraph.as_bytes(), &mut tokens);
            paragraph.clear();
        } else {
            paragraph.push_str(line);
            paragraph.push('\n');
        }
    }
    if fence.is_none() {
        scan(paragraph.as_bytes(), &mut tokens);
    }
    tokens
}

fn scan(bytes: &[u8], tokens: &mut Vec<ImportToken>) {
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            // A backslash-escaped backtick is literal and opens no code span.
            // Inside a span backslashes are literal, so closing runs aren't checked.
            b'`' if escaped(bytes, index) => index += 1,
            b'`' => {
                let run = bytes[index..].iter().take_while(|byte| **byte == b'`').count();
                index += run;
                // An unmatched backtick run is literal text, not a code span.
                if let Some(end) = closing_backticks(&bytes[index..], run) {
                    index += end;
                }
            }
            b'@' if index == 0 || bytes[index - 1].is_ascii_whitespace() => {
                let mut raw = Vec::new();
                index += 1;
                while index < bytes.len() && !bytes[index].is_ascii_whitespace() {
                    if bytes[index] == b'\\' && bytes.get(index + 1) == Some(&b' ') {
                        raw.push(b' ');
                        index += 2;
                    } else {
                        raw.push(bytes[index]);
                        index += 1;
                    }
                }
                // Splits happen only at ASCII bytes, so the token stays UTF-8.
                if let Some(token) = String::from_utf8(raw).ok().and_then(import_path) {
                    tokens.push(token);
                }
            }
            _ => index += 1,
        }
    }
}

/// Preceded by an odd number of backslashes.
fn escaped(bytes: &[u8], index: usize) -> bool {
    bytes[..index].iter().rev().take_while(|byte| **byte == b'\\').count() % 2 == 1
}

fn closing_backticks(rest: &[u8], length: usize) -> Option<usize> {
    let mut index = 0;
    while index < rest.len() {
        if rest[index] == b'`' {
            let run = rest[index..].iter().take_while(|byte| **byte == b'`').count();
            if run == length {
                return Some(index + run);
            }
            index += run;
        } else {
            index += 1;
        }
    }
    None
}

fn import_path(raw: String) -> Option<ImportToken> {
    // Prose punctuation after a mention is not part of the path.
    let token = raw.trim_end_matches(|character| {
        matches!(character, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '}' | '"' | '\'')
    });
    let explicit = token.starts_with("~/")
        || (token.starts_with('/') && token.len() > 1)
        || token.starts_with("./")
        || token.starts_with("../");
    let plain = token
        .chars()
        .next()
        .is_some_and(|first| first.is_alphanumeric() || matches!(first, '_' | '-' | '.'))
        && !token.contains("://");
    (explicit || plain).then(|| ImportToken {
        path: token.to_owned(),
        needs_file: !explicit && !token.contains('/') && !token.ends_with(".md"),
    })
}

/// Absolute, lexically normalized target of an import token. Symlinks are
/// resolved later by the confined read.
pub(super) fn resolve_import(token: &str, importer: &Path, home: Option<&Path>) -> Option<PathBuf> {
    let joined = if let Some(rest) = token.strip_prefix("~/") {
        home?.join(rest)
    } else {
        importer.parent()?.join(token)
    };
    let mut normalized = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other),
        }
    }
    normalized.is_absolute().then_some(normalized)
}

/// False for network (`\\server\share`, `//server/share`) and device (`\\.\`,
/// or `\\?\` other than a drive) paths. Judged from the text alone, so the
/// caller can refuse them before any filesystem call.
pub(super) fn is_local_path(token: &str, target: &Path) -> bool {
    let mut start = token.chars();
    if matches!((start.next(), start.next()), (Some('/' | '\\'), Some('/' | '\\'))) {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        if let Some(Component::Prefix(prefix)) = target.components().next() {
            return matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_));
        }
    }
    let _ = target;
    true
}
