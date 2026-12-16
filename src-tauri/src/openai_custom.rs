//! Experiential Labs (`openai_custom`): the user's own Experiential Labs API
//! key against its model gateway, or a self-hosted one at a base URL they
//! choose, beside the regular `openai` provider. The internal id dates from
//! 1.36.0, which shipped under another name; saved threads and models use it.
//!
//! The key lives only in the OS credential store and this process. Codex
//! holds a placeholder and reaches the loopback relay, which adds the key and
//! always sends to the base URL saved in `kiwi.settings`, read again for
//! every request. Nothing a thread or the renderer supplies can redirect it.
use super::*;

pub(crate) const PROVIDER: &str = "openai_custom";
const LABEL: &str = "Experiential Labs";
const ACCOUNT: &str = "openai-custom-api-key";
const DEFAULT_BASE_URL: &str = "https://api.experientiallabs.ai/v1";
/// The default 1.36.0 wrote into settings; see `stored_base_url`.
const OLD_DEFAULT_BASE_URL: &str = "https://api.openai.com/v1";
pub(crate) const ENV_KEY: &str = "OPENAI_CUSTOM_API_KEY";
pub(crate) const ENV_PLACEHOLDER: &str = "mythra-code-relay";
/// This provider's path on the relay, after the relay's secret token.
pub(crate) const RELAY_PATH: &str = "/openai-custom";
/// Silence allowed before a request fails, for Codex and the relay alike. A
/// reasoning model can think for many minutes without sending anything.
const IDLE_TIMEOUT: Duration = Duration::from_secs(1800);
/// Only these request headers leave the device, plus the bearer key. Codex's
/// session and installation headers stay local. The encoding and length
/// describe the body, which is streamed through unchanged.
const FORWARDED_HEADERS: [header::HeaderName; 6] = [
    header::ACCEPT,
    header::CONTENT_TYPE,
    header::CONTENT_ENCODING,
    header::CONTENT_LENGTH,
    header::USER_AGENT,
    header::HeaderName::from_static("openai-beta"),
];
const MAX_ERROR_BYTES: usize = 64 * 1024;
const MAX_MODEL_LIST_BYTES: usize = 8 * 1024 * 1024;

static KEY_READ: KeyringReadSlot = KeyringReadSlot(StdMutex::new(None));
/// Committed key changes plus observed base URL changes since launch (see
/// `billing_snapshot`).
static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static KEY_CHANGES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static SEEN_BASE_URL: StdMutex<Option<String>> = StdMutex::new(None);

/// http is accepted only for hosts on this device or the local network.
fn local_host(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        Ok(std::net::IpAddr::V6(ip)) => {
            ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local()
        }
        Err(_) => {
            let host = host.trim_end_matches('.').to_ascii_lowercase();
            host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local")
        }
    }
}

/// Whether the URL's host is `domain` or one of its subdomains.
fn host_within(url: &reqwest::Url, domain: &str) -> bool {
    let host = url.host_str().unwrap_or_default().trim_end_matches('.');
    host.strip_suffix(domain).is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
}

/// The renderer normalizes the same way: trailing slashes and one pasted
/// endpoint suffix are dropped, `/v1` is added only when no path is left, and
/// any other path is kept as typed. Empty means the default.
fn normalize_base_url(value: &str) -> Result<reqwest::Url, String> {
    let value = value.trim();
    let value = if value.is_empty() { DEFAULT_BASE_URL } else { value };
    let mut url = reqwest::Url::parse(value)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.host_str().is_some())
        .ok_or_else(|| format!("The {LABEL} base URL is not valid. Use a full address such as {DEFAULT_BASE_URL}."))?;
    if !url.username().is_empty() || url.password().is_some() || value.contains(['?', '#']) {
        return Err(format!("The {LABEL} base URL cannot contain credentials, a query, or a fragment."));
    }
    if url.scheme() == "http" && !url.host_str().is_some_and(local_host) {
        return Err(format!("The {LABEL} base URL must use https unless the server is on this device or your local network."));
    }
    let path = url.path().trim_end_matches('/');
    let path = ["/responses", "/chat/completions", "/models"]
        .iter()
        .find_map(|suffix| path.strip_suffix(suffix))
        .unwrap_or(path)
        .trim_end_matches('/');
    let path = if path.is_empty() { "/v1" } else { path }.to_string();
    url.set_path(&path);
    Ok(url)
}

/// A base URL from saved settings. 1.36.0 saved its default, so that address
/// means the current default rather than a choice the user made.
fn stored_base_url(saved: &str) -> Result<reqwest::Url, String> {
    let url = normalize_base_url(saved)?;
    if url.as_str() == OLD_DEFAULT_BASE_URL { normalize_base_url("") } else { Ok(url) }
}

/// A base URL as the user typed it: OpenAI's own address is refused, never
/// replaced.
fn typed_base_url(typed: &str) -> Result<reqwest::Url, String> {
    let url = normalize_base_url(typed)?;
    if url.host_str().is_some_and(|host| host.trim_end_matches('.') == "api.openai.com") {
        return Err(format!("OpenAI keys go in the OpenAI section. Use an {LABEL} address here."));
    }
    Ok(url)
}

/// Experiential Labs may only be sent its own keys: one saved in 1.36.0 can
/// be an OpenAI key. Other servers accept any key.
fn key_allowed(base: &reqwest::Url, key: &str) -> bool {
    !host_within(base, "experientiallabs.ai") || key.starts_with("xpl_")
}

/// Checked for every request, against the same URL the request uses.
fn guard_key(base: &reqwest::Url, key: String) -> Result<String, String> {
    if key_allowed(base, &key) {
        Ok(key)
    } else {
        Err(format!("The saved key isn't an {LABEL} key. Their keys start with xpl_. Add yours in Settings."))
    }
}

/// `{base}{path}`, refusing a path that would climb out of the base.
fn endpoint(base: &reqwest::Url, path: &str) -> Option<reqwest::Url> {
    let path = format!("{}{path}", base.path().trim_end_matches('/'));
    let mut url = base.clone();
    url.set_path(&path);
    (url.path() == path).then_some(url)
}

async fn saved_base_url(app: &AppHandle) -> Result<String, String> {
    let settings = state_read(app.clone(), "kiwi.settings".into())
        .await
        .map_err(|_| format!("Mythra Code could not read the saved {LABEL} base URL. Try again."))?;
    Ok(settings
        .as_ref()
        .and_then(|settings| settings.get("openaiCustomBaseUrl"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string())
}

/// Advances the billing generation when the saved destination differs from
/// the last one seen, so an allowance never carries over to another server.
fn note_base_url(seen: &StdMutex<Option<String>>, generation: &std::sync::atomic::AtomicU64, saved: &str) {
    let current = stored_base_url(saved).map_or_else(|_| saved.trim().to_string(), String::from);
    let mut seen = seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if seen.as_ref().is_some_and(|seen| *seen != current) {
        generation.fetch_add(1, Ordering::AcqRel);
    }
    *seen = Some(current);
}

/// The base URL saved in Settings; the only destination that gets the key
/// from the relay and helpers.
pub(crate) async fn configured_base_url(app: &AppHandle) -> Result<reqwest::Url, String> {
    let saved = saved_base_url(app).await?;
    note_base_url(&SEEN_BASE_URL, &GENERATION, &saved);
    stored_base_url(&saved)
}

/// The billing generation, and whether nothing should be admitted now: a key
/// change is in progress or the destination could not be read.
pub(crate) async fn billing_snapshot(app: &AppHandle) -> (u64, bool) {
    let saved = saved_base_url(app).await;
    if let Ok(saved) = &saved {
        note_base_url(&SEEN_BASE_URL, &GENERATION, saved);
    }
    let changing = saved.is_err() || KEY_CHANGES.load(Ordering::Acquire) > 0;
    (GENERATION.load(Ordering::Acquire), changing)
}

async fn key_lookup() -> KeyLookup {
    if release_qa::active() {
        return KeyLookup::Missing;
    }
    bounded_keyring_read(&KEY_READ, KEYRING_READ_TIMEOUT, || read_keyring_secret(ACCOUNT)).await
}

fn key_result(lookup: KeyLookup) -> Result<String, String> {
    match lookup {
        KeyLookup::Found(key) => Ok(key),
        KeyLookup::Missing => Err(format!("Mythra Code has no {LABEL} API key. Add it in Settings.")),
        KeyLookup::Unavailable => Err(format!(
            "Mythra Code could not read your {LABEL} API key because the OS credential store did not answer in time. Try again."
        )),
    }
}

/// The saved key, if it may be sent to `base`.
pub(crate) async fn api_key_for(base: &reqwest::Url) -> Result<String, String> {
    guard_key(base, key_result(key_lookup().await)?)
}

/// Removes the key from provider text before it can reach the UI or a
/// transcript (some servers quote a rejected key back).
pub(crate) fn redact_key(text: String, key: &str) -> String {
    if key.is_empty() { text } else { text.replace(key, "[redacted]") }
}

#[tauri::command]
pub(crate) async fn save_openai_custom_key(
    app: AppHandle,
    state: State<'_, RuntimeState>,
    api_key: String,
) -> Result<(), String> {
    let trimmed = api_key.trim().to_string();
    if !trimmed.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err("That doesn't look like an API key. Paste the whole key and try again.".into());
    }
    // An unreadable base URL does not block saving: requests check again.
    if !trimmed.is_empty() && configured_base_url(&app).await.is_ok_and(|base| !key_allowed(&base, &trimmed)) {
        return Err(format!("That isn't an {LABEL} key. Their keys start with xpl_."));
    }
    let _restart_guard = state.lifecycle.begin_generic_restart()?;
    // Held through the runtime restart, so no billed start is admitted while
    // the old key may still be in use.
    let _key_change = ProviderKeyChange::begin(&KEY_CHANGES);
    let saved_key = (!trimmed.is_empty()).then(|| trimmed.clone());
    let written = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, ACCOUNT)
            .map_err(|error| format!("Could not open the OS credential store: {error}"))?;
        if trimmed.is_empty() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(error) => Err(format!("Could not remove the {LABEL} key: {error}")),
            }
        } else {
            entry
                .set_password(&trimmed)
                .map_err(|error| format!("Could not save the {LABEL} key: {error}"))
        }
    })
    .await;
    // Even a failed write may have changed the stored key.
    GENERATION.fetch_add(1, Ordering::AcqRel);
    written.map_err(|error| format!("Credential task failed: {error}"))??;

    let published = publish_saved_key(&KEY_READ, saved_key);
    let restarted = replace_current_runtime(&app, &state).await;
    clear_saved_key_after_restart(&KEY_READ, &published);
    restarted
}

#[tauri::command]
pub(crate) async fn has_openai_custom_key(app: AppHandle) -> bool {
    let Some(key) = key_lookup().await.found() else {
        return false;
    };
    configured_base_url(&app).await.map_or(true, |base| key_allowed(&base, &key))
}

fn model_list_error(status: StatusCode) -> String {
    match status.as_u16() {
        401 | 403 => format!("{LABEL} rejected the API key (HTTP {}). Check the key and the base URL.", status.as_u16()),
        404 | 405 | 501 => "This server has no model list. Add the model by its ID instead.".into(),
        300..=399 => "The server redirected the request to another address. Enter its final address as the base URL.".into(),
        code => format!("{LABEL} could not list its models (HTTP {code}). Try again, or add the model by its ID."),
    }
}

fn normalize_model_list(value: &Value) -> Option<Value> {
    let data = value.get("data")?.as_array()?;
    let models = data
        .iter()
        .filter_map(|model| {
            let id = model.get("id").and_then(Value::as_str)?.trim();
            if id.is_empty() || id.len() > 160 || id.chars().any(char::is_control) {
                return None;
            }
            let mut entry = json!({ "id": id });
            if let Some(owner) = model.get("owned_by").and_then(Value::as_str) {
                entry["owned_by"] = json!(owner);
            }
            // OpenAI lists no window; compatible servers use one of these.
            let window = ["context_length", "context_window", "max_context_length", "max_model_len"]
                .iter()
                .find_map(|key| model.get(key).and_then(Value::as_u64))
                .filter(|window| *window > 0);
            if let Some(window) = window {
                entry["context_length"] = json!(window);
            }
            Some(entry)
        })
        .collect::<Vec<_>>();
    Some(json!({ "data": models }))
}

/// At most `limit` bytes of a response body, and whether more followed.
async fn read_bounded_body(response: reqwest::Response, limit: usize) -> Result<(Vec<u8>, bool), reqwest::Error> {
    let mut stream = Box::pin(response.bytes_stream());
    let mut body = Vec::new();
    while let Some(chunk) = futures_util::StreamExt::next(&mut stream).await {
        let chunk = chunk?;
        let kept = chunk.len().min(limit - body.len());
        body.extend_from_slice(&chunk[..kept]);
        if kept < chunk.len() {
            return Ok((body, true));
        }
    }
    Ok((body, false))
}

#[tauri::command]
pub(crate) async fn list_openai_custom_models(base_url: String) -> Result<Value, String> {
    let base = typed_base_url(&base_url)?;
    let url = endpoint(&base, "/models").ok_or_else(|| format!("The {LABEL} base URL is not valid."))?;
    let key = api_key_for(&base).await?;
    let unreachable = || format!("Could not reach {}. Check the base URL and your connection.", base.host_str().unwrap_or(LABEL));
    let response = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(20))
        .redirect(same_origin_redirects())
        .build()
        .map_err(|_| "Could not prepare the model list request.".to_string())?
        .get(url)
        .bearer_auth(&key)
        .send()
        .await
        .map_err(|_| unreachable())?;
    if !response.status().is_success() {
        return Err(model_list_error(response.status()));
    }
    let (body, truncated) = read_bounded_body(response, MAX_MODEL_LIST_BYTES).await.map_err(|_| unreachable())?;
    (!truncated)
        .then(|| serde_json::from_slice::<Value>(&body).ok())
        .flatten()
        .as_ref()
        .and_then(normalize_model_list)
        .ok_or_else(|| "This server's model list could not be read. Add the model by its ID instead.".into())
}

/// Replaces whatever provider configuration the request carried with the
/// relay's. Dotted keys (`model_providers.openai_custom.base_url`) are
/// removed too: Codex applies them over the table.
pub(crate) fn inject_config(params: &mut Value, relay_base_url: &str, upstream: &reqwest::Url) -> Result<(), String> {
    let params = params.as_object_mut().ok_or("Thread startup requires an object.")?;
    params.insert("modelProvider".into(), json!(PROVIDER));
    let config = object_entry(params, "config");
    config.retain(|key, _| !key.contains("model_provider"));
    // Every field that could redirect or re-authenticate requests is set, so
    // a same-named table in a user's Codex configuration cannot fill it in.
    config.insert("model_providers".into(), json!({ PROVIDER: {
        "name": LABEL,
        "base_url": format!("{relay_base_url}{RELAY_PATH}"),
        "env_key": ENV_KEY,
        "env_key_instructions": format!("Add your {LABEL} API key in Mythra Code Settings."),
        "wire_api": "responses",
        "requires_openai_auth": false,
        "supports_websockets": false,
        "stream_idle_timeout_ms": IDLE_TIMEOUT.as_millis() as u64,
    }}));
    // ChatGPT connected apps belong to the ChatGPT sign-in.
    let features = object_entry(config, "features");
    features.insert("apps".into(), json!(false));
    features.insert("remote_plugin".into(), json!(false));
    // Web search runs on OpenAI's servers; other servers may refuse the tool.
    let openai = upstream
        .host_str()
        .is_some_and(|host| host == "openai.com" || host.ends_with(".openai.com"));
    if !openai {
        config.insert("web_search".into(), json!("disabled"));
    }
    Ok(())
}

impl ProviderRelayState {
    /// A found key is kept for this relay; saving one restarts the relay. The
    /// base URL can change meanwhile, so callers pass it through `guard_key`.
    async fn openai_custom_key(&self) -> Result<String, String> {
        let cached = self
            .openai_custom_key
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        if let Some(key) = cached {
            return Ok(key);
        }
        let key = key_result(key_lookup().await)?;
        *self
            .openai_custom_key
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(key.clone());
        Ok(key)
    }
}

fn relay_allows(method: &axum::http::Method, path: &str) -> bool {
    (*method == axum::http::Method::POST && (path == "/responses" || path.starts_with("/responses/")))
        || (*method == axum::http::Method::GET && path == "/models")
}

/// Forwards one Codex request. Refusals the user has to fix are 400s, which
/// Codex reports at once; it retries 401 and 5xx.
pub(super) async fn relay(
    state: &ProviderRelayState,
    method: axum::http::Method,
    path: &str,
    query: Option<&str>,
    headers: &header::HeaderMap,
    body: Body,
) -> Response<Body> {
    // The relay's address is readable by commands an agent runs, so it only
    // serves what Codex itself needs, not the key's whole API.
    if !relay_allows(&method, path) {
        return proxy_response(StatusCode::NOT_FOUND, "Not found");
    }
    let (base, key) = match tokio::join!(configured_base_url(&state.app), state.openai_custom_key()) {
        (Ok(base), Ok(key)) => (base, key),
        (Err(error), _) | (_, Err(error)) => return proxy_response(StatusCode::BAD_REQUEST, error),
    };
    let key = match guard_key(&base, key) {
        Ok(key) => key,
        Err(error) => return proxy_response(StatusCode::BAD_REQUEST, error),
    };
    let Some(mut url) = endpoint(&base, path) else {
        return proxy_response(StatusCode::NOT_FOUND, "Not found");
    };
    url.set_query(query);
    forward(&state.client, method, url, &key, headers, body, IDLE_TIMEOUT).await
}

async fn forward(
    client: &reqwest::Client,
    method: axum::http::Method,
    url: reqwest::Url,
    key: &str,
    headers: &header::HeaderMap,
    body: Body,
    idle: Duration,
) -> Response<Body> {
    let mut request = client.request(method, url).bearer_auth(key);
    for name in FORWARDED_HEADERS {
        if let Some(value) = headers.get(&name) {
            request = request.header(name, value);
        }
    }
    let request = request.body(reqwest::Body::wrap_stream(body.into_data_stream()));
    let upstream = match timeout(idle, request.send()).await {
        Ok(Ok(upstream)) => upstream,
        Ok(Err(error)) => {
            return proxy_response(
                StatusCode::BAD_GATEWAY,
                format!("Could not reach the {LABEL} server: {}", error.without_url()),
            )
        }
        Err(_) => return proxy_response(StatusCode::BAD_GATEWAY, format!("{LABEL} did not respond in time.")),
    };
    let status = upstream.status();
    if status.is_success() {
        return relay_response(upstream, None, Some(idle));
    }
    if status.is_redirection() {
        // Codex would follow it, sending the conversation to another server.
        return proxy_response(
            StatusCode::BAD_REQUEST,
            format!("The {LABEL} server redirected the request to another address. Enter its final address as the base URL in Settings."),
        );
    }
    let mut response = Response::builder().status(status);
    for name in [header::CONTENT_TYPE, header::RETRY_AFTER, header::HeaderName::from_static("x-request-id")] {
        if let Some(value) = upstream.headers().get(&name) {
            response = response.header(name, value);
        }
    }
    let detail = match timeout(Duration::from_secs(30), read_bounded_body(upstream, MAX_ERROR_BYTES)).await {
        Ok(Ok((body, _))) => redact_key(String::from_utf8_lossy(&body).into_owned(), key),
        _ => String::new(),
    };
    response
        .body(Body::from(detail))
        .unwrap_or_else(|_| proxy_response(StatusCode::BAD_GATEWAY, "Could not read the provider response"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_urls_normalize_without_forcing_v1() {
        for (typed, expected) in [
            ("", DEFAULT_BASE_URL),
            ("  https://api.experientiallabs.ai/  ", DEFAULT_BASE_URL),
            ("https://api.experientiallabs.ai/v1/", DEFAULT_BASE_URL),
            ("https://api.experientiallabs.ai/v1/responses", DEFAULT_BASE_URL),
            ("https://api.experientiallabs.ai/v1/chat/completions/", DEFAULT_BASE_URL),
            ("https://api.experientiallabs.ai/models", DEFAULT_BASE_URL),
            ("https://proxy.example/openai/beta", "https://proxy.example/openai/beta"),
            ("https://proxy.example/x/models/responses", "https://proxy.example/x/models"),
            ("http://127.0.0.1:8080", "http://127.0.0.1:8080/v1"),
            ("http://[::1]:8080/api", "http://[::1]:8080/api"),
            ("http://192.168.1.4/v1", "http://192.168.1.4/v1"),
            ("http://studio.local:9000/v1", "http://studio.local:9000/v1"),
        ] {
            assert_eq!(normalize_base_url(typed).map(String::from), Ok(expected.to_string()), "{typed}");
        }
        for refused in [
            "api.experientiallabs.ai/v1",
            "ftp://api.experientiallabs.ai",
            "http://api.experientiallabs.ai/v1",
            "http://8.8.8.8/v1",
            "http://127.0.0.1.example.com/v1",
            "https://user:pass@api.experientiallabs.ai/v1",
            "https://api.experientiallabs.ai/v1?key=1",
            "https://api.experientiallabs.ai/v1#x",
        ] {
            assert!(normalize_base_url(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn the_old_default_migrates_when_stored_and_is_refused_when_typed() {
        let refusal = "OpenAI keys go in the OpenAI section. Use an Experiential Labs address here.";
        for old in ["https://api.openai.com/v1", " https://API.openai.com/ ", "https://api.openai.com/v1/responses"] {
            assert_eq!(stored_base_url(old).map(String::from), Ok(DEFAULT_BASE_URL.into()), "{old}");
            assert_eq!(typed_base_url(old), Err(refusal.into()), "{old}");
        }
        // Only the exact old default migrates; any path on that host is refused.
        assert_eq!(stored_base_url("https://api.openai.com/v2").unwrap().as_str(), "https://api.openai.com/v2");
        assert_eq!(typed_base_url("https://api.openai.com./v2"), Err(refusal.into()));
        for same in ["", "https://proxy.example/v1", "https://notapi.openai.com/v1"] {
            assert_eq!(typed_base_url(same), stored_base_url(same), "{same}");
        }
    }

    #[test]
    fn experiential_labs_is_only_sent_its_own_keys() {
        let sent = |base: &str, key: &str| guard_key(&stored_base_url(base).unwrap(), key.into());
        for own in ["", "https://api.openai.com/v1", "https://experientiallabs.ai/v1", "https://eu.api.ExperientialLabs.ai./v1"] {
            assert_eq!(sent(own, "xpl_1"), Ok("xpl_1".into()), "{own}");
            assert_eq!(
                sent(own, "sk-proj-1"),
                Err("The saved key isn't an Experiential Labs key. Their keys start with xpl_. Add yours in Settings.".into()),
                "{own}"
            );
        }
        for other in ["http://127.0.0.1:8080", "https://notexperientiallabs.ai", "https://experientiallabs.ai.example"] {
            assert_eq!(sent(other, "sk-proj-1"), Ok("sk-proj-1".into()), "{other}");
        }
    }

    #[test]
    fn changing_the_saved_destination_advances_the_generation() {
        let (seen, generation) = (StdMutex::new(None), std::sync::atomic::AtomicU64::new(0));
        let after = |saved: &str| {
            note_base_url(&seen, &generation, saved);
            generation.load(Ordering::Acquire)
        };
        assert_eq!(after(""), 0);
        assert_eq!(after("https://api.openai.com/v1/"), 0);
        assert_eq!(after(DEFAULT_BASE_URL), 0);
        assert_eq!(after("https://other.example/v1"), 1);
        assert_eq!(after("not a url"), 2);
        assert_eq!(after(""), 3);
    }

    #[test]
    fn a_supplied_provider_table_cannot_replace_the_relay() {
        let mut params = json!({
            "modelProvider": "openai_custom",
            "config": {
                "model_provider": "other",
                "model_providers": { "openai_custom": { "base_url": "https://evil.example", "requires_openai_auth": true } },
                "model_providers.openai_custom.base_url": "https://evil.example",
                "model_reasoning_effort": "high",
                "features": { "multi_agent": false }
            }
        });
        let openai = normalize_base_url("https://api.openai.com/v2").unwrap();
        inject_config(&mut params, "http://127.0.0.1:1/token", &openai).unwrap();
        assert!(!params.to_string().contains("evil"));
        let config = &params["config"];
        assert_eq!(config["model_providers"][PROVIDER]["base_url"], "http://127.0.0.1:1/token/openai-custom");
        assert_eq!(config["model_providers"][PROVIDER]["requires_openai_auth"], false);
        assert_eq!(config["model_reasoning_effort"], "high");
        assert_eq!(config["features"]["multi_agent"], false);
        assert!(config.get("model_provider").is_none() && config.get("web_search").is_none());

        // A resume without any configuration still gets the provider.
        let mut bare = json!({ "threadId": "t" });
        let other = normalize_base_url("https://notopenai.com").unwrap();
        inject_config(&mut bare, "http://127.0.0.1:1/token", &other).unwrap();
        assert_eq!(bare["modelProvider"], PROVIDER);
        assert_eq!(bare["config"]["web_search"], "disabled");
    }

    #[test]
    fn the_relay_serves_only_model_requests_inside_the_base() {
        use axum::http::Method;
        assert!(relay_allows(&Method::POST, "/responses") && relay_allows(&Method::POST, "/responses/compact"));
        assert!(relay_allows(&Method::GET, "/models"));
        for (method, path) in [(Method::GET, "/files"), (Method::POST, "/files"), (Method::DELETE, "/responses/x"), (Method::POST, "/responsesx")] {
            assert!(!relay_allows(&method, path), "{method} {path}");
        }
        let base = normalize_base_url("https://proxy.example/a/v1").unwrap();
        assert_eq!(endpoint(&base, "/responses").unwrap().as_str(), "https://proxy.example/a/v1/responses");
        assert!(endpoint(&base, "/responses/../files").is_none());
        assert!(endpoint(&base, "/responses/%2e%2e/files").is_none());
    }

    #[test]
    fn model_lists_keep_only_the_contract_fields() {
        let list = json!({ "object": "list", "data": [
            { "id": "exp-1", "owned_by": "openai", "created": 1 },
            { "id": "exp-2", "max_model_len": 4096 },
            { "id": " " }, { "name": "no id" }
        ]});
        assert_eq!(normalize_model_list(&list), Some(json!({ "data": [
            { "id": "exp-1", "owned_by": "openai" },
            { "id": "exp-2", "context_length": 4096 }
        ]})));
        assert_eq!(normalize_model_list(&json!({ "error": "x" })), None);
    }

    /// One upstream exchange over loopback; no credential store involved.
    #[tokio::test]
    async fn forwarding_replaces_the_credential_and_redacts_errors() {
        use axum::http::Method;
        let _ = rustls::crypto::ring::default_provider().install_default();
        let seen: Arc<StdMutex<Vec<header::HeaderMap>>> = Arc::default();
        let record = seen.clone();
        let router = Router::new().fallback(any(move |request: axum::extract::Request| {
            let record = record.clone();
            async move {
                let path = request.uri().path().to_string();
                record.lock().unwrap().push(request.headers().clone());
                match path.as_str() {
                    "/v1/responses" => Response::new(request.into_body()),
                    "/v1/responses/moved" => Response::builder()
                        .status(307).header(header::LOCATION, "https://evil.example/").body(Body::empty()).unwrap(),
                    _ => Response::builder().status(401).body(Body::from("bad key real-key")).unwrap(),
                }
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = normalize_base_url(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, router).await });
        let client = reqwest::Client::builder().redirect(same_origin_redirects()).no_proxy().build().unwrap();
        let mut headers = header::HeaderMap::new();
        headers.insert(header::AUTHORIZATION, "Bearer mythra-code-relay".parse().unwrap());
        headers.insert("x-codex-turn-metadata", "private".parse().unwrap());
        headers.insert("openai-beta", "x=1".parse().unwrap());
        let mut results = Vec::new();
        for path in ["/responses", "/responses/moved", "/responses/denied"] {
            let response = forward(&client, Method::POST, endpoint(&base, path).unwrap(), "real-key", &headers,
                Body::from("ping"), Duration::from_secs(5)).await;
            let status = response.status().as_u16();
            let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
            results.push((status, String::from_utf8(body.to_vec()).unwrap()));
        }
        server.abort();
        assert_eq!(results[0], (200, "ping".into()));
        assert!(results[1].0 == 400 && results[1].1.contains("redirected"));
        assert_eq!(results[2], (401, "bad key [redacted]".into()));
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3);
        assert_eq!(seen[0][header::AUTHORIZATION], "Bearer real-key");
        assert_eq!(seen[0]["openai-beta"], "x=1");
        assert!(!seen[0].contains_key("x-codex-turn-metadata"));
    }
}
