//! Live HTML views in assistant messages (```html-render fenced blocks).
//!
//! The chat registers a finished block's document with `html_view_register`
//! and frames the returned id from the `mythra-view` URI scheme in an
//! `<iframe sandbox="allow-scripts">` (no `allow-same-origin`), so the view
//! runs in an opaque origin that cannot read the app's DOM or storage.
//!
//! The scheme serves each document with its own Content-Security-Policy
//! (never the app's): inline script and style run, images, fonts and media
//! may be inline (data: or blob:), and nothing loads from the network,
//! frames, submits forms or starts workers. Any remote resource would let a
//! view's script report out (an image URL carrying data, a ping each time
//! the thread is opened), so views are self-contained. The policy's
//! `sandbox` directive keeps the document opaque even if it were ever
//! loaded outside the sandboxed frame. Links leave a view only when the
//! person confirms them in the app (HtmlRenderBlock.tsx).
//!
//! Connection hints. `<link rel=preconnect>` (and dns-prefetch, prefetch,
//! preload, prerender, modulepreload) can open a connection to a host
//! without the fetch that CSP checks, which would reveal the person's
//! address when a thread opens. Every `<link>` tag in a view's markup gets
//! `rel=mythra-inert` as its first attribute; the HTML tokenizer keeps the
//! first of duplicate attributes, so the author's own `rel` is dropped and
//! the element stays a void, inert `<link>` (a view has no other use for
//! one: external stylesheets and icons cannot load). Links a view's script adds
//! later are handled by the bootstrap, which refuses hint values for `rel`
//! and removes hint links it sees added. That part is best effort against a
//! hostile script: an engine may act on a link as it is inserted, before
//! the observer runs. Responses carry no `Link` header, and browsers do not
//! honour `Link` from `<meta http-equiv>`; DNS prefetching is turned off by
//! header, which a page cannot turn back on.
//!
//! IPC isolation. Tauri treats every registered URI scheme as a local
//! origin, so this module must never be the only thing between a view and
//! the app's commands. What keeps a view out:
//! - Every IPC call must carry the per-launch random invoke key. On macOS
//!   and Linux Tauri injects it (with `__TAURI_INTERNALS__`) into the main
//!   frame only; a cross-origin sandboxed child cannot read the parent's
//!   scripts, so the key is unknown to the view.
//! - The custom-protocol IPC transport is a `fetch` to `ipc:` /
//!   `http://ipc.localhost`, which this policy's `connect-src 'none'`
//!   blocks; and a sandboxed frame's request carries `Origin: null`, which
//!   Tauri rejects as an invalid origin before resolving a command.
//! - WKWebView (macOS) exposes `webkit.messageHandlers.ipc` to every frame,
//!   so a view can post to wry's IPC handler, which reports the frame's URL
//!   (a local origin, see above). Tauri drops such a message before any
//!   command runs because it lacks the invoke key; that key is the only
//!   barrier on this path.
//! - WebView2 (Windows) injects init scripts into subframes too, but it
//!   delivers a subframe's `chrome.webview.postMessage` only to
//!   `CoreWebView2Frame.WebMessageReceived`, which wry never subscribes to;
//!   wry's IPC handler listens on the top-level document only.
//! - The app CSP's `frame-src` admits only this scheme, so a view cannot
//!   navigate its frame to the app's own origin.
//!
//! Documents are held in memory only, keyed by a content hash, with a
//! bounded count and size; the oldest are dropped first. A dropped view is
//! registered again by the chat when it reloads.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};

use sha2::{Digest, Sha256};
use tauri::http::{header, Request, Response, StatusCode};

pub(crate) const SCHEME: &str = "mythra-view";

const MAX_DOCUMENT_BYTES: usize = 4 * 1024 * 1024;
const MAX_STORE_BYTES: usize = 48 * 1024 * 1024;
const MAX_STORE_ENTRIES: usize = 256;
const ID_HEX_LEN: usize = 32;

const VIEW_CSP: &str = concat!(
    "default-src 'none'; ",
    "script-src 'unsafe-inline'; ",
    "style-src 'unsafe-inline' data:; ",
    "img-src data: blob:; ",
    "font-src data:; ",
    "media-src data: blob:; ",
    "connect-src 'none'; ",
    "frame-src 'none'; ",
    "child-src 'none'; ",
    "worker-src 'none'; ",
    "object-src 'none'; ",
    "manifest-src 'none'; ",
    "form-action 'none'; ",
    "base-uri 'none'; ",
    "sandbox allow-scripts"
);

/// Runs before any of the view's own markup. Reports the content height,
/// forwards link clicks and `window.open` to the parent as open requests
/// (only http(s); the parent asks the person before opening anything, since
/// a view's script can send these at will), and applies the app's
/// theme as `--mythra-*` variables: first from the URL fragment, then from
/// the parent's `theme` messages. The base style reserves the scrollbar
/// gutter: with classic scrollbars (Windows, or macOS set to always show
/// them) a scrollbar that came and went would change the width, and so the
/// height reported for it, leaving a view stuck one scrollbar short.
const BOOTSTRAP: &str = r##"<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style id="mythra-view-base">
:where(html){color-scheme:var(--mythra-scheme,dark);background:transparent;color:var(--mythra-fg,CanvasText);font:13.5px/1.5 var(--mythra-font-sans,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}
:where(body){margin:0;padding:12px;background:transparent}
:where(*,*::before,*::after){box-sizing:border-box}
:where(a){color:var(--mythra-accent,LinkText)}
:where(code,pre,kbd,samp){font-family:var(--mythra-font-mono,ui-monospace,Menlo,Consolas,monospace)}
:where(img,svg,canvas,video){max-width:100%}
:where(table){border-collapse:collapse}
:where(html){scrollbar-gutter:stable;scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--mythra-fg,CanvasText) 22%,transparent) transparent}
::-webkit-scrollbar{width:10px;height:10px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{border:3px solid transparent;border-radius:999px;background:color-mix(in srgb,var(--mythra-fg,CanvasText) 22%,transparent);background-clip:content-box}
:where(th,td){border:1px solid var(--mythra-line,rgba(128,128,128,.3));padding:4px 8px}
</style><script>
(function () {
  "use strict";
  // Connection hints added by script (see the module notes). Best effort.
  var HINT = /(?:^|\s)(?:preconnect|dns-prefetch|prefetch|preload|prerender|modulepreload)(?:\s|$)/i;
  function isHint(value) { return HINT.test(String(value)); }
  function guardSetter(proto, name) {
    var descriptor = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (!descriptor || !descriptor.set) return;
    Object.defineProperty(proto, name, {
      configurable: false,
      enumerable: descriptor.enumerable,
      get: descriptor.get,
      set: function (value) { descriptor.set.call(this, isHint(value) ? "" : value); }
    });
  }
  function guardMethod(name, valueIndex) {
    var original = Element.prototype[name];
    if (typeof original !== "function") return;
    Object.defineProperty(Element.prototype, name, {
      configurable: false,
      writable: false,
      value: function () {
        var args = Array.prototype.slice.call(arguments);
        if (this instanceof HTMLLinkElement && String(args[valueIndex - 1]).toLowerCase() === "rel" && isHint(args[valueIndex])) args[valueIndex] = "";
        return original.apply(this, args);
      }
    });
  }
  function scrub(node) {
    if (!node || node.nodeType !== 1) return;
    var links = node.localName === "link" ? [node] : node.querySelectorAll("link");
    for (var index = 0; index < links.length; index++) {
      if (isHint(links[index].getAttribute("rel") || "")) links[index].remove();
    }
  }
  try {
    if (typeof HTMLLinkElement === "function") {
      guardSetter(HTMLLinkElement.prototype, "rel");
      guardSetter(HTMLLinkElement.prototype, "relList");
      guardMethod("setAttribute", 1);
      guardMethod("setAttributeNS", 2);
    }
    new MutationObserver(function (records) {
      for (var index = 0; index < records.length; index++) {
        var record = records[index];
        if (record.type === "attributes") scrub(record.target);
        else for (var added = 0; added < record.addedNodes.length; added++) scrub(record.addedNodes[added]);
      }
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["rel"] });
  } catch (error) {}

  var KEYS = ["bg", "surface", "fg", "muted", "accent", "line", "danger", "warning", "success", "font-sans", "font-mono"];
  var parentWindow = window.parent;
  function post(message) {
    message.mythraView = 1;
    try { parentWindow.postMessage(message, "*"); } catch (error) {}
  }
  var themeStyle = document.createElement("style");
  themeStyle.id = "mythra-view-theme";
  (document.head || document.documentElement).appendChild(themeStyle);
  function applyTheme(theme) {
    if (!theme || typeof theme !== "object") return;
    var scheme = theme.scheme === "light" ? "light" : "dark";
    var rules = ["color-scheme:" + scheme, "--mythra-scheme:" + scheme];
    for (var index = 0; index < KEYS.length; index++) {
      var value = theme[KEYS[index]];
      if (typeof value === "string" && value.length > 0 && value.length <= 400 && !/[;{}<>\\]/.test(value)) {
        rules.push("--mythra-" + KEYS[index] + ":" + value);
      }
    }
    themeStyle.textContent = ":root{" + rules.join(";") + "}";
  }
  try { applyTheme(JSON.parse(decodeURIComponent(location.hash.slice(1)))); } catch (error) {}

  var lastHeight = -1;
  var scheduled = false;
  function measure() {
    scheduled = false;
    var root = document.documentElement;
    var body = document.body;
    var height = Math.ceil(Math.max(root.getBoundingClientRect().height, body ? body.scrollHeight : 0));
    if (height !== lastHeight) {
      lastHeight = height;
      post({ type: "size", height: height });
    }
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    (window.requestAnimationFrame || setTimeout)(measure);
  }
  var observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
  if (observer) observer.observe(document.documentElement);
  document.addEventListener("DOMContentLoaded", function () {
    if (observer && document.body) observer.observe(document.body);
    schedule();
  });
  window.addEventListener("load", schedule);

  function requestOpen(raw) {
    try {
      var url = new URL(String(raw), document.baseURI).href;
      if (/^https?:\/\//i.test(url)) post({ type: "open", url: url });
    } catch (error) {}
  }
  window.addEventListener("click", function (event) {
    if (event.defaultPrevented || event.button !== 0) return;
    var target = event.target;
    var anchor = target && target.closest ? target.closest("a") : null;
    if (!anchor) return;
    var href = anchor.getAttribute("href") || anchor.getAttribute("xlink:href");
    if (!href) return;
    if (href.charAt(0) === "#") return;
    event.preventDefault();
    requestOpen(href);
  });
  try {
    window.open = function (url) { if (url) requestOpen(url); return null; };
  } catch (error) {}
  window.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !event.defaultPrevented) post({ type: "escape" });
  });
  window.addEventListener("message", function (event) {
    if (event.source !== parentWindow) return;
    var data = event.data;
    if (!data || data.mythraView !== 1) return;
    if (data.type === "theme") applyTheme(data.theme);
  });
  post({ type: "ready" });
})();
</script>"##;

const MISSING_DOCUMENT: &str = "<!DOCTYPE html><meta charset=\"utf-8\"><style>html{color-scheme:light dark;font:13px/1.5 -apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif;color:GrayText;background:transparent}</style><p>This view is no longer loaded. Use Reload to show it again.</p>";

#[derive(Default)]
struct Store {
    documents: HashMap<String, Arc<str>>,
    order: VecDeque<String>,
    bytes: usize,
}

impl Store {
    fn insert(&mut self, id: String, html: Arc<str>) {
        if self.documents.contains_key(&id) {
            // Most recently used last, so a view in use is dropped last.
            self.order.retain(|entry| entry != &id);
            self.order.push_back(id);
            return;
        }
        self.bytes += html.len();
        self.documents.insert(id.clone(), html);
        self.order.push_back(id);
        while self.order.len() > MAX_STORE_ENTRIES || (self.bytes > MAX_STORE_BYTES && self.order.len() > 1) {
            let Some(oldest) = self.order.pop_front() else { break };
            if let Some(removed) = self.documents.remove(&oldest) {
                self.bytes -= removed.len();
            }
        }
    }

    fn get(&self, id: &str) -> Option<Arc<str>> {
        self.documents.get(id).cloned()
    }
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(Store::default()))
}

fn document_id(html: &str) -> String {
    let digest = Sha256::digest(html.as_bytes());
    let mut id = String::with_capacity(ID_HEX_LEN);
    for byte in digest.iter().take(ID_HEX_LEN / 2) {
        id.push_str(&format!("{byte:02x}"));
    }
    id
}

/// Inserted right after `<link` (see the module notes). It holds no quotes
/// or angle brackets, so where it lands in text the scanner did not rule out
/// it changes only that text.
const INERT_REL: &str = " rel=mythra-inert ";

fn is_html_space(byte: u8) -> bool {
    // CR counts: the parser turns it into LF before tokenizing.
    matches!(byte, b'\t' | b'\n' | b'\x0c' | b'\r' | b' ')
}

/// The name of the tag whose name starts at `start` (just past `<` or `</`)
/// and where the tag ends, following the HTML tokenizer's attribute states:
/// a quote opens a value only right after `=`, and a `>` inside it does not
/// end the tag.
fn scan_tag(bytes: &[u8], start: usize) -> (&[u8], usize) {
    enum State { BeforeName, Name, AfterName, BeforeValue, Quoted(u8), Unquoted }
    let mut at = start;
    while at < bytes.len() && !is_html_space(bytes[at]) && bytes[at] != b'/' && bytes[at] != b'>' {
        at += 1;
    }
    let name = &bytes[start..at];
    let mut state = State::BeforeName;
    while let Some(&byte) = bytes.get(at) {
        at += 1;
        state = match state {
            _ if byte == b'>' && !matches!(state, State::Quoted(_)) => return (name, at),
            State::BeforeName if is_html_space(byte) || byte == b'/' => State::BeforeName,
            State::BeforeName => State::Name,
            State::Name if is_html_space(byte) => State::AfterName,
            State::Name if byte == b'/' => State::BeforeName,
            State::Name | State::AfterName if byte == b'=' => State::BeforeValue,
            State::Name => State::Name,
            State::AfterName if is_html_space(byte) => State::AfterName,
            State::AfterName if byte == b'/' => State::BeforeName,
            State::AfterName => State::Name,
            State::BeforeValue if is_html_space(byte) => State::BeforeValue,
            State::BeforeValue if byte == b'"' || byte == b'\'' => State::Quoted(byte),
            State::BeforeValue => State::Unquoted,
            // After a closing quote, anything starts the next attribute.
            State::Quoted(quote) if byte == quote => State::BeforeName,
            State::Quoted(quote) => State::Quoted(quote),
            State::Unquoted if is_html_space(byte) => State::BeforeName,
            State::Unquoted => State::Unquoted,
        };
    }
    (name, bytes.len())
}

fn find(bytes: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    bytes.get(from..)?.windows(needle.len()).position(|window| window == needle).map(|at| from + at)
}

/// Where a comment whose text starts at `from` (just past `<!--`) ends.
fn comment_end(bytes: &[u8], from: usize) -> usize {
    let rest = &bytes[from.min(bytes.len())..];
    if rest.starts_with(b">") {
        return from + 1;
    }
    if rest.starts_with(b"->") {
        return from + 2;
    }
    // One pass to the first `-->` or `--!>`: searching for each terminator
    // separately from every comment would rescan the rest of the document.
    let mut at = from;
    while let Some(dashes) = find(bytes, at, b"--") {
        match bytes.get(dashes + 2) {
            Some(b'>') => return dashes + 3,
            Some(b'!') if bytes.get(dashes + 3) == Some(&b'>') => return dashes + 4,
            _ => at = dashes + 1,
        }
    }
    bytes.len()
}

/// Where the raw text of `name` (script, style, textarea…) that starts at
/// `from` ends: at its `</name` end tag, which the main scan then reads.
fn raw_text_end(bytes: &[u8], from: usize, name: &[u8]) -> usize {
    let mut at = from;
    while let Some(open) = find(bytes, at, b"</") {
        let end = open + 2 + name.len();
        let named = bytes.get(open + 2..end).is_some_and(|candidate| candidate.eq_ignore_ascii_case(name));
        if named && bytes.get(end).is_none_or(|&byte| is_html_space(byte) || byte == b'/' || byte == b'>') {
            return open;
        }
        at = open + 2;
    }
    bytes.len()
}

/// The view's markup with [`INERT_REL`] after the name of every `<link` start
/// tag. A small subset of the HTML tokenizer: it reads tags and their
/// attributes, comments, bogus comments and doctypes, and leaves alone
/// `<link` that is only text in a comment, an attribute value, or a script,
/// style, textarea, title or other raw-text element. Every place it skips
/// must be one the browser also treats as text, or a real `<link>` could slip
/// through, so after `<svg>`, `<math>`, `<select>` or `<frameset>` (where
/// those elements parse differently) it stops skipping and marks every
/// `<link` that follows, as text or not.
fn inert_links(html: &str) -> String {
    let bytes = html.as_bytes();
    let mut out = String::with_capacity(html.len() + 64);
    let mut copied = 0;
    let mut at = 0;
    let mut exact = true;
    let mark = |out: &mut String, copied: &mut usize, lt: usize| {
        out.push_str(&html[*copied..lt + 5]);
        out.push_str(INERT_REL);
        *copied = lt + 5;
    };
    while let Some(lt) = find(bytes, at, b"<") {
        let next = bytes.get(lt + 1).copied();
        at = lt + 1;
        if !exact {
            let named = bytes.get(lt + 1..lt + 5).is_some_and(|name| name.eq_ignore_ascii_case(b"link"));
            if named && bytes.get(lt + 5).is_none_or(|&byte| is_html_space(byte) || byte == b'/' || byte == b'>') {
                mark(&mut out, &mut copied, lt);
            }
            continue;
        }
        match next {
            Some(b'!') if bytes[lt..].starts_with(b"<!--") => at = comment_end(bytes, lt + 4),
            // Doctypes, `<![CDATA[` outside SVG and other bogus comments end at the first `>`.
            Some(b'!' | b'?') => at = find(bytes, lt, b">").map_or(bytes.len(), |end| end + 1),
            Some(b'/') => match bytes.get(lt + 2) {
                Some(byte) if byte.is_ascii_alphabetic() => at = scan_tag(bytes, lt + 2).1,
                Some(b'>') => at = lt + 3,
                Some(_) => at = find(bytes, lt, b">").map_or(bytes.len(), |end| end + 1),
                None => at = bytes.len(),
            },
            Some(byte) if byte.is_ascii_alphabetic() => {
                let (name, end) = scan_tag(bytes, lt + 1);
                let name = name.to_ascii_lowercase();
                if name == b"link" {
                    mark(&mut out, &mut copied, lt);
                }
                at = end;
                match name.as_slice() {
                    b"svg" | b"math" | b"select" | b"frameset" => exact = false,
                    // Raw text and RCDATA; scripting is on, so noscript too.
                    b"script" | b"style" | b"textarea" | b"title" | b"xmp" | b"noscript" | b"iframe" | b"noembed" | b"noframes" => {
                        at = raw_text_end(bytes, end, &name);
                    }
                    b"plaintext" => at = bytes.len(),
                    _ => {}
                }
            }
            _ => {}
        }
    }
    out.push_str(&html[copied..]);
    out
}

/// The served page: the view's markup with the bootstrap placed first, after
/// a doctype (the view's own, or one added so the page renders in standards
/// mode). Fragments are fine; the parser puts the bootstrap in an implied
/// head and the fragment in an implied body.
fn compose(html: &str) -> String {
    let html = inert_links(html);
    let leading = html.len() - html.trim_start().len();
    let rest = &html[leading..];
    let has_doctype = rest.get(..9).is_some_and(|start| start.eq_ignore_ascii_case("<!doctype"));
    if has_doctype {
        if let Some(close) = rest.find('>') {
            let (doctype, body) = rest.split_at(close + 1);
            return format!("{doctype}{BOOTSTRAP}{body}");
        }
    }
    format!("<!DOCTYPE html>{BOOTSTRAP}{rest}")
}

/// Registers a finished view's document and returns its id, which the chat
/// turns into a `mythra-view` URL. The same document always gets the same id.
#[tauri::command]
pub(crate) fn html_view_register(html: String) -> Result<String, String> {
    if html.trim().is_empty() {
        return Err("The view is empty.".into());
    }
    if html.len() > MAX_DOCUMENT_BYTES {
        return Err("This view is too large to show live.".into());
    }
    let id = document_id(&html);
    let page: Arc<str> = Arc::from(compose(&html));
    store()
        .lock()
        .map_err(|_| "Live views are unavailable.".to_string())?
        .insert(id.clone(), page);
    Ok(id)
}

fn respond(status: StatusCode, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, VIEW_CSP)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::REFERRER_POLICY, "no-referrer")
        // CSP does not cover DNS prefetching, which could still leak a
        // hostname the view's script made up.
        .header("X-DNS-Prefetch-Control", "off")
        .body(body)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

/// The `mythra-view` scheme: `mythra-view://localhost/<id>` (macOS, Linux)
/// or `http://mythra-view.localhost/<id>` (Windows). Only GET of a
/// registered id returns a document; everything else is an inert page.
pub(crate) fn handle(request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    if request.method() != tauri::http::Method::GET {
        return respond(StatusCode::METHOD_NOT_ALLOWED, Vec::new());
    }
    let id = request.uri().path().trim_start_matches('/');
    let valid = id.len() == ID_HEX_LEN && id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    let page = if valid { store().lock().ok().and_then(|store| store.get(id)) } else { None };
    match page {
        Some(page) => respond(StatusCode::OK, page.as_bytes().to_vec()),
        None => respond(StatusCode::NOT_FOUND, MISSING_DOCUMENT.as_bytes().to_vec()),
    }
}

