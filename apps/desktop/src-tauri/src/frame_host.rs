//! The visual frame's own origin (decisions/0007, protocol.md §5.5a). Agent visuals render in an
//! `<iframe sandbox="allow-scripts">`. A `srcdoc` frame would inherit the page's CSP, which allows
//! no inline script, so nothing in it would run. The frame loads this scheme's one fixed host page
//! instead. The response carries the frame's own CSP, and the page takes the visual's document from
//! its parent by postMessage and writes it into itself (apps/web/src/visuals/host.ts).
//!
//! Tauri treats a page from a scheme the app registers as the app's own when it checks IPC
//! permissions, and on Windows its init scripts run in every frame. So this scheme serves nothing
//! but the host page, and every response sandboxes the page to scripts only, wherever it loads, on
//! top of the iframe's own `sandbox`. The page's origin is therefore always opaque, and its CSP
//! allows no connections at all.
// quirk: PLATFORM-032, PLATFORM-033

use std::borrow::Cow;

use tauri::http::{Method, Response, StatusCode, header};

pub const SCHEME: &str = "mythra-frame";

/// Where the web view loads the host page from: WebView2 serves a custom scheme as
/// `http://<scheme>.localhost`, WKWebView as `<scheme>://localhost`. The app CSP's `frame-src`
/// lists both forms (scripts/desktop-csp.test.mjs checks it).
#[cfg(windows)]
pub const ORIGIN: &str = "http://mythra-frame.localhost";
#[cfg(not(windows))]
pub const ORIGIN: &str = "mythra-frame://localhost";

/// `FRAME_CSP` in apps/web/src/visuals/frame.ts, byte for byte (scripts/desktop-csp.test.mjs).
const FRAME_CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'";

/// The host page. It takes one document, only from its parent (`FRAME_DOCUMENT_KEY` in host.ts),
/// and replaces itself with it. `document.open` keeps this response's CSP and sandbox.
const PAGE: &str = r#"<!doctype html><html><head><meta charset="utf-8"><script>
addEventListener("message", function take(e) {
  var d = e.data;
  if (parent === window || e.source !== parent || !d || typeof d.mythraFrameDocument !== "string") return;
  removeEventListener("message", take);
  document.open();
  document.write(d.mythraFrameDocument);
  document.close();
});
</script></head><body></body></html>"#;

/// Defines `SHELL_FRAME_ORIGIN_GLOBAL` (packages/protocol/src/shell.ts) before any page script runs.
pub fn init_script() -> String {
    format!(r#"Object.defineProperty(globalThis,"__MYTHRA_FRAME_ORIGIN__",{{value:"{ORIGIN}"}});"#)
}

/// The host page for `GET /`; an empty 404 for anything else. Every response gets the policy.
pub fn respond(method: &Method, path: &str) -> Response<Cow<'static, [u8]>> {
    let page = method == Method::GET && path == "/";
    Response::builder()
        .status(if page {
            StatusCode::OK
        } else {
            StatusCode::NOT_FOUND
        })
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(
            header::CONTENT_SECURITY_POLICY,
            format!("{FRAME_CSP}; sandbox allow-scripts"),
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Cow::Borrowed(if page { PAGE.as_bytes() } else { &[] }))
        .expect("static response parts are valid")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn csp<'a>(r: &'a Response<Cow<'static, [u8]>>) -> &'a str {
        r.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
    }

    #[test]
    fn serves_the_host_page_sandboxed_under_the_frame_policy() {
        let r = respond(&Method::GET, "/");
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(
            r.headers()[header::CONTENT_TYPE],
            "text/html; charset=utf-8"
        );
        assert_eq!(r.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        let policy = csp(&r);
        assert!(policy.starts_with("default-src 'none'; "));
        assert!(policy.ends_with("; sandbox allow-scripts"));
        assert!(policy.contains("connect-src 'none'"));
        assert!(!policy.contains("allow-same-origin"));
        assert!(!policy.contains("'unsafe-eval'"));
        let body = std::str::from_utf8(r.body()).unwrap();
        assert!(body.contains("d.mythraFrameDocument"));
        assert!(body.contains("e.source !== parent"));
    }

    #[test]
    fn serves_nothing_else() {
        for (method, path) in [
            (Method::GET, "/index.html"),
            (Method::GET, "//tauri.localhost/"),
            (Method::POST, "/"),
            (Method::OPTIONS, "/"),
        ] {
            let r = respond(&method, path);
            assert_eq!(r.status(), StatusCode::NOT_FOUND, "{method} {path}");
            assert!(r.body().is_empty());
            assert!(csp(&r).ends_with("; sandbox allow-scripts"));
        }
    }

    #[test]
    fn the_global_names_the_origin() {
        let script = init_script();
        assert!(script.contains(r#""__MYTHRA_FRAME_ORIGIN__""#));
        assert!(script.contains(&format!(r#"value:"{ORIGIN}""#)));
        assert!(ORIGIN.contains(SCHEME));
    }
}
