//! The tray count and which Desk changes deserve a notification, from the engine's `desk` topic
//! (protocol.md §3.4, §5.10). Pure: `watch.rs` feeds it entries and acts on what it returns.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskEntry {
    pub id: String,
    /// 1 needsYou, 2 failedChecks, 3 readyToReview, 4 running.
    pub bucket: u8,
    pub kind: String,
    pub project_id: String,
    #[serde(default)]
    pub thread_id: Option<String>,
    pub title: String,
    pub detail: String,
    #[serde(default)]
    pub refs: Refs,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Refs {
    #[serde(default)]
    pub turn_id: Option<String>,
}

/// `ShellNavigate` in packages/protocol/src/shell.ts: sent to the web view when a toast is clicked.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Navigate {
    pub project_id: String,
    pub thread_id: String,
    pub reason: Reason,
    pub desk_entry_id: String,
}

/// Ordered by priority: one toast per thread per batch, the most important one.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    NeedsYou,
    ChecksFailed,
    FollowUp,
    Finished,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Toast {
    pub title: String,
    pub label: String,
    pub detail: String,
    pub target: Navigate,
}

/// Where the user is looking: notifications about that thread are pointless.
#[derive(Debug, Clone, Default)]
pub struct Focus {
    pub window: bool,
    pub thread: Option<String>,
}

pub enum Op {
    Upsert(DeskEntry),
    Remove(String),
}

/// Bucket 1 kinds worth interrupting for. A queue held after a restart isn't: the Desk shows it.
const NEEDS_YOU: &[&str] = &[
    "question",
    "approval",
    "childLaunch",
    "runControl",
    "deliveryUnknown",
    "spendingLimit",
    "providerSignedOut",
];

#[derive(Default)]
pub struct Desk {
    entries: HashMap<String, DeskEntry>,
    primed: bool,
}

impl Desk {
    /// Approvals and questions, failed checks and finished-unreviewed work (buckets 1–3).
    pub fn count(&self) -> usize {
        self.entries.values().filter(|e| e.bucket <= 3).count()
    }

    /// A snapshot or resnapshot. The first one only primes the state (no toast storm at start-up);
    /// later ones (a reconnect, an overflow) are diffed like a delta.
    pub fn snapshot(&mut self, entries: Vec<DeskEntry>, focus: &Focus) -> Vec<Toast> {
        if !self.primed {
            self.primed = true;
            self.entries = entries.into_iter().map(|e| (e.id.clone(), e)).collect();
            return Vec::new();
        }
        let mut ops: Vec<Op> = self
            .entries
            .keys()
            .filter(|id| !entries.iter().any(|e| &e.id == *id))
            .map(|id| Op::Remove(id.clone()))
            .collect();
        ops.extend(entries.into_iter().map(Op::Upsert));
        self.apply(ops, focus)
    }

    /// One delta batch: applies it and returns at most one toast per thread.
    pub fn apply(&mut self, ops: Vec<Op>, focus: &Focus) -> Vec<Toast> {
        let mut found: Vec<(Reason, DeskEntry)> = Vec::new();
        for op in ops {
            let event = match op {
                Op::Upsert(e) => {
                    let prev = self.entries.insert(e.id.clone(), e.clone());
                    reason_for_upsert(prev.as_ref(), &e).map(|r| (r, e))
                }
                Op::Remove(id) => self
                    .entries
                    .remove(&id)
                    .filter(|p| p.kind == "running")
                    .map(|p| (Reason::Finished, p)),
            };
            let Some((reason, e)) = event else { continue };
            let Some(thread) = e.thread_id.clone() else {
                continue;
            };
            match found
                .iter_mut()
                .find(|(_, f)| f.thread_id.as_ref() == Some(&thread))
            {
                Some(slot) if reason < slot.0 => *slot = (reason, e),
                Some(_) => {}
                None => found.push((reason, e)),
            }
        }
        found
            .into_iter()
            .filter(|(reason, e)| {
                let looking = focus.window && focus.thread == e.thread_id;
                let quiet = matches!(reason, Reason::Finished | Reason::FollowUp) && focus.window;
                !looking && !quiet
            })
            .map(|(reason, e)| toast(reason, e))
            .collect()
    }
}

fn reason_for_upsert(prev: Option<&DeskEntry>, e: &DeskEntry) -> Option<Reason> {
    match prev {
        None if e.bucket == 1 && NEEDS_YOU.contains(&e.kind.as_str()) => Some(Reason::NeedsYou),
        None if e.kind == "checksFailed" => Some(Reason::ChecksFailed),
        None if e.kind == "readyToReview" => Some(Reason::Finished),
        // A turn this window didn't start (a queued follow-up, a woken launcher); the window-focus
        // filter drops the ones the user just sent.
        None if e.kind == "running" => Some(Reason::FollowUp),
        Some(p) if e.kind == "running" && p.refs.turn_id != e.refs.turn_id => {
            Some(Reason::FollowUp)
        }
        _ => None,
    }
}

fn toast(reason: Reason, e: DeskEntry) -> Toast {
    let label = match (reason, e.kind.as_str()) {
        (Reason::NeedsYou, "approval") => "Approval needed",
        (Reason::NeedsYou, "question") => "Question for you",
        (Reason::NeedsYou, _) => "Needs you",
        (Reason::ChecksFailed, _) => "Checks failed",
        (Reason::FollowUp, _) => "Follow-up started",
        (Reason::Finished, _) => "Finished",
    };
    let detail = match reason {
        Reason::Finished | Reason::FollowUp => String::new(),
        _ => e.detail,
    };
    Toast {
        title: e.title,
        label: label.into(),
        detail,
        target: Navigate {
            project_id: e.project_id,
            thread_id: e.thread_id.unwrap_or_default(),
            reason,
            desk_entry_id: e.id,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, thread: &str, bucket: u8, kind: &str, turn: &str) -> DeskEntry {
        DeskEntry {
            id: id.into(),
            bucket,
            kind: kind.into(),
            project_id: "prj_1".into(),
            thread_id: Some(thread.into()),
            title: format!("{thread} title"),
            detail: "detail".into(),
            refs: Refs {
                turn_id: Some(turn.into()),
            },
        }
    }
    const AWAY: Focus = Focus {
        window: false,
        thread: None,
    };

    #[test]
    fn start_up_snapshot_is_silent_but_a_reconnect_reports_what_appeared_meanwhile() {
        let mut d = Desk::default();
        let approval = entry("request:r1", "t1", 1, "approval", "u1");
        assert!(d.snapshot(vec![approval.clone()], &AWAY).is_empty());
        assert_eq!(d.count(), 1);
        let question = entry("request:r2", "t2", 1, "question", "u2");
        let toasts = d.snapshot(vec![approval, question], &AWAY);
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].target.desk_entry_id, "request:r2");
        assert_eq!(d.count(), 2);
    }

    #[test]
    fn one_toast_per_thread_and_the_most_important_wins() {
        let mut d = Desk::default();
        d.snapshot(vec![entry("running:t1", "t1", 4, "running", "u1")], &AWAY);
        // The turn ends, its Receipt is ready and its checks failed, all in one batch.
        let toasts = d.apply(
            vec![
                Op::Remove("running:t1".into()),
                Op::Upsert(entry("ready:t1", "t1", 3, "readyToReview", "u1")),
                Op::Upsert(entry("checks:t1", "t1", 2, "checksFailed", "u1")),
            ],
            &AWAY,
        );
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].target.reason, Reason::ChecksFailed);
        assert_eq!(d.count(), 2);
        // A queued follow-up starts on the same thread: a new turn id on the running entry.
        d.apply(
            vec![Op::Upsert(entry("running:t1", "t1", 4, "running", "u2"))],
            &AWAY,
        );
        let t = d.apply(
            vec![Op::Upsert(entry("running:t1", "t1", 4, "running", "u3"))],
            &AWAY,
        );
        assert_eq!(t[0].target.reason, Reason::FollowUp);
    }

    #[test]
    fn the_focused_window_hears_only_about_other_threads_needing_it() {
        let mut d = Desk::default();
        d.snapshot(vec![entry("running:t1", "t1", 4, "running", "u1")], &AWAY);
        let looking = Focus {
            window: true,
            thread: Some("t2".into()),
        };
        let toasts = d.apply(
            vec![
                Op::Remove("running:t1".into()),
                Op::Upsert(entry("request:r1", "t2", 1, "approval", "u2")),
                Op::Upsert(entry("request:r2", "t3", 1, "question", "u3")),
            ],
            &looking,
        );
        let ids: Vec<_> = toasts
            .iter()
            .map(|t| t.target.desk_entry_id.as_str())
            .collect();
        assert_eq!(ids, ["request:r2"]);
    }

    #[test]
    fn navigate_payload_matches_the_protocol_fixture() {
        let fixture = include_str!("../../../../packages/protocol/fixtures/v1/shell/navigate.json");
        let navigate = Navigate {
            project_id: "prj_01JFX0PR0JECT0000000000001".into(),
            thread_id: "thr_01JFX0THREAD0000000000001".into(),
            reason: Reason::NeedsYou,
            desk_entry_id: "request:req_01JFX0REQVEST00000000001".into(),
        };
        let want: serde_json::Value = serde_json::from_str(fixture).unwrap();
        assert_eq!(serde_json::to_value(&navigate).unwrap(), want);
    }
}
