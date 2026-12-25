//! The engine's loopback HTTP endpoints, as the shell uses them (protocol.md §1).

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// `engine.json`. Holds the bootstrap secret, which never leaves the shell.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineJson {
    pub pid: u32,
    pub process_started_at: String,
    pub exe_path: String,
    pub port: u16,
    pub version: String,
    pub protocols: Vec<u32>,
    pub instance_id: String,
    pub bootstrap_secret: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    pub app: String,
    pub version: String,
    pub instance_id: String,
    pub pid: u32,
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ticket {
    pub ticket: String,
    pub expires_at: String,
}

/// `GET /admin/status`: whether tray Quit has to ask first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub active_work: u32,
    /// Questions and approvals that wait for the user. An older engine doesn't say.
    #[serde(default)]
    pub open_requests: u32,
}

pub fn read_engine_json(home: &Path) -> Option<EngineJson> {
    let text = std::fs::read_to_string(home.join("engine.json")).ok()?;
    serde_json::from_str(&text).ok()
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .build()
        .into()
}

fn read<T: for<'de> Deserialize<'de>>(
    r: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
    what: &str,
) -> Result<T, String> {
    let mut res = r.map_err(|e| format!("{what}: {e}"))?;
    let status = res.status().as_u16();
    let body = res
        .body_mut()
        .read_to_string()
        .map_err(|e| format!("{what}: {e}"))?;
    if !(200..300).contains(&status) {
        return Err(format!("{what}: HTTP {status}"));
    }
    serde_json::from_str(&body).map_err(|e| format!("{what}: bad reply: {e}"))
}

fn bearer(info: &EngineJson) -> String {
    format!("Bearer {}", info.bootstrap_secret)
}

/// `/health`, trusted only when it names the PID and instance in `engine.json` (another process
/// may have taken the port).
pub fn health(info: &EngineJson, timeout: Duration) -> Result<Health, String> {
    let url = format!("http://127.0.0.1:{}/health", info.port);
    let h: Health = read(agent(timeout).get(&url).call(), "health")?;
    if h.app != "mythra-engine" || h.pid != info.pid || h.instance_id != info.instance_id {
        return Err("health: a different process answered on the engine's port".into());
    }
    Ok(h)
}

pub fn ticket(info: &EngineJson) -> Result<Ticket, String> {
    let url = format!("http://127.0.0.1:{}/auth/ticket", info.port);
    let req = agent(Duration::from_secs(3))
        .post(&url)
        .header("Authorization", bearer(info));
    read(req.send_empty(), "ticket")
}

pub fn status(info: &EngineJson) -> Result<Status, String> {
    let url = format!("http://127.0.0.1:{}/admin/status", info.port);
    let req = agent(Duration::from_secs(2))
        .get(&url)
        .header("Authorization", bearer(info));
    read(req.call(), "status")
}

/// `POST /admin/drain` with `mode` "wait" or "stop". The engine answers 202 and drains on its own.
pub fn drain(info: &EngineJson, mode: &str) -> Result<(), String> {
    let url = format!("http://127.0.0.1:{}/admin/drain", info.port);
    let req = agent(Duration::from_secs(3))
        .post(&url)
        .header("Authorization", bearer(info))
        .header("Content-Type", "application/json");
    let _: serde_json::Value = read(req.send(format!("{{\"mode\":\"{mode}\"}}")), "drain")?;
    Ok(())
}

/// Compare dotted versions with an optional `-prerelease` (a release sorts after its prereleases).
pub fn cmp_version(a: &str, b: &str) -> std::cmp::Ordering {
    fn split(v: &str) -> (Vec<u64>, Option<&str>) {
        let (core, pre) = match v.split_once('-') {
            Some((c, p)) => (c, Some(p)),
            None => (v, None),
        };
        (
            core.split('.').map(|n| n.parse().unwrap_or(0)).collect(),
            pre,
        )
    }
    let (ca, pa) = split(a);
    let (cb, pb) = split(b);
    ca.cmp(&cb).then_with(|| match (pa, pb) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
        (Some(x), Some(y)) => {
            let num = |s: &str| s.rsplit('.').next().and_then(|n| n.parse::<u64>().ok());
            match (num(x), num(y), x.rsplit_once('.'), y.rsplit_once('.')) {
                (Some(nx), Some(ny), Some((lx, _)), Some((ly, _))) if lx == ly => nx.cmp(&ny),
                _ => x.cmp(y),
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::cmp_version;
    use std::cmp::Ordering::*;

    #[test]
    fn orders_versions_the_way_drain_and_replace_needs() {
        assert_eq!(cmp_version("2.0.0", "2.0.0"), Equal);
        assert_eq!(cmp_version("2.0.0-alpha.2", "2.0.0-alpha.10"), Less);
        assert_eq!(cmp_version("2.0.0-alpha.9", "2.0.0"), Less);
        assert_eq!(cmp_version("2.1.0", "2.0.9"), Greater);
        assert_eq!(cmp_version("2.0.0-beta.1", "2.0.0-alpha.3"), Greater);
    }
}
