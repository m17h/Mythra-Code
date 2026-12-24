//! The tray count, and which of the engine's news is worth a notification, from its `desk` topic
//! (protocol.md §3.4, §5.10). Pure: `watch.rs` feeds it what arrives and shows what it returns.
//!
//! A request, a run's start and its end are claimed by their ids before they're shown or kept quiet, so
//! each is told once however often it arrives: in another delta, or in the snapshot after a reconnect.
//! The claims live in the shell's process, which outlives the page and its window.

use std::collections::{HashMap, HashSet, VecDeque};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeskEntry {
    id: String,
    /// 1 needsYou, 2 failedChecks, 3 readyToReview, 4 running.
    bucket: u8,
    kind: String,
    project_id: String,
    #[serde(default)]
    thread_id: Option<String>,
    title: String,
    detail: String,
    /// The user has had it in front of them (bucket 1).
    #[serde(default)]
    seen: bool,
    #[serde(default)]
    refs: Refs,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Refs {
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    turn_id: Option<String>,
}

/// `FinishedWork`: a run, or checks started by hand, are over. The engine may say so again.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Finished {
    id: String,
    project_id: String,
    thread_id: String,
    title: String,
    outcome: String,
    detail: String,
    #[serde(default)]
    receipt_id: Option<String>,
}

/// `ShellNavigate` in packages/protocol/src/shell.ts: what a clicked notification is about.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Navigate {
    pub project_id: String,
    pub thread_id: String,
    pub reason: Reason,
    pub desk_entry_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub receipt_id: Option<String>,
}

/// Ordered by priority: one toast per thread per batch, the most important one.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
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
    pub label: &'static str,
    pub detail: String,
    pub target: Navigate,
}

/// What the user has in front of them.
#[derive(Debug, Clone, Default)]
pub struct Focus {
    /// The window is open and in front.
    pub window: bool,
    /// The thread it shows, and whether that's by its Receipt: no request is answered there.
    pub thread: Option<String>,
    pub receipt: bool,
}

impl Focus {
    /// Nothing to tell: it's on their screen, or can wait until they look around in the app.
    fn covers(&self, news: &Navigate) -> bool {
        let here = self.thread.as_ref() == Some(&news.thread_id);
        self.window
            && match news.reason {
                Reason::NeedsYou => here && !self.receipt,
                Reason::ChecksFailed => here,
                Reason::FollowUp | Reason::Finished => true,
            }
    }
}

enum Op {
    Upsert(DeskEntry),
    Remove(String),
    Finished(Finished),
}

/// More bucket 1 kinds worth interrupting for, after `approval` and `question`. A queue held after a
/// restart isn't: the Desk shows it.
const NEEDS_YOU: &[&str] = &[
    "childLaunch",
    "runControl",
    "deliveryUnknown",
    "childResultsHeld",
    "spendingLimit",
    "providerSignedOut",
];

/// More than a reconnect can bring back.
const CLAIMS: usize = 1000;

#[derive(Default)]
pub struct Desk {
    entries: HashMap<String, DeskEntry>,
    /// Events told or kept quiet, the oldest first.
    claimed: VecDeque<String>,
    /// Threads whose run ended without the engine calling them finished: their sub-agents work on.
    paused: HashSet<String>,
    primed: bool,
}

impl Desk {
    /// What the Inbox counts: what needs the user and what finished, until they've seen it.
    pub fn count(&self) -> usize {
        let unseen = |e: &&DeskEntry| (e.bucket == 1 && !e.seen) || e.kind == "finished";
        self.entries.values().filter(unseen).count()
    }

    /// The whole Desk and what ended lately. The first one is how things are at start-up, which is
    /// no news; a later one (a reconnect, an overflow) tells what came up meanwhile.
    pub fn snapshot(&mut self, snapshot: &Value, focus: &Focus) -> Vec<Toast> {
        let entries: Vec<DeskEntry> = each(&snapshot["entries"]).collect();
        let gone = |id: &&String| !entries.iter().any(|e| &e.id == *id);
        let gone: Vec<String> = self.entries.keys().filter(gone).cloned().collect();
        let ops = gone.into_iter().map(Op::Remove);
        let ops = ops.chain(entries.into_iter().map(Op::Upsert));
        let ops = ops.chain(each(&snapshot["finished"]).map(Op::Finished));
        let toasts = self.apply(ops, focus);
        if std::mem::replace(&mut self.primed, true) {
            toasts
        } else {
            Vec::new()
        }
    }

    /// The ops of one delta.
    pub fn delta(&mut self, ops: &Value, focus: &Focus) -> Vec<Toast> {
        let ops = ops.as_array().into_iter().flatten();
        self.apply(ops.filter_map(read), focus)
    }

    /// At most one toast per thread: the most important, and the latest of equals.
    fn apply(&mut self, ops: impl Iterator<Item = Op>, focus: &Focus) -> Vec<Toast> {
        let mut out: Vec<Toast> = Vec::new();
        for op in ops {
            let Some(toast) = self.news(op).filter(|t| !focus.covers(&t.target)) else {
                continue;
            };
            let same = |t: &&mut Toast| t.target.thread_id == toast.target.thread_id;
            match out.iter_mut().find(same) {
                Some(slot) if toast.target.reason <= slot.target.reason => *slot = toast,
                Some(_) => {}
                None => out.push(toast),
            }
        }
        out
    }

    /// What an op tells the user, the first time it does.
    fn news(&mut self, op: Op) -> Option<Toast> {
        match op {
            Op::Remove(id) => {
                let gone = self.entries.remove(&id)?;
                if gone.kind == "running" {
                    self.paused.extend(gone.thread_id);
                }
                None
            }
            Op::Upsert(e) => {
                let toast = self.entry_news(&e);
                self.entries.insert(e.id.clone(), e);
                toast
            }
            Op::Finished(work) => {
                self.paused.remove(&work.thread_id);
                self.claim(work.id.clone()).then(|| finished(work))
            }
        }
    }

    fn entry_news(&mut self, e: &DeskEntry) -> Option<Toast> {
        let thread = e.thread_id.as_ref()?;
        let there = self.entries.contains_key(&e.id);
        // A run is known from its first entry on, whichever that is: a question hides `running`.
        let turn = e.refs.turn_id.as_ref();
        let began = turn.is_some_and(|turn| self.claim(format!("began {turn}")));
        if e.kind == "running" {
            // A queued message is news, and so is a finished thread that was woken. One that only
            // paused goes on with the same work: a sub-agent's result came back.
            if e.detail == "waitingChildren" {
                self.paused.insert(thread.clone());
            }
            let goes_on = turn.is_some() && self.paused.remove(thread);
            return (began && !goes_on)
                .then(|| toast(Reason::FollowUp, "Follow-up started", e, ""));
        }
        let label = match e.kind.as_str() {
            "approval" => "Approval needed",
            "question" => "Question for you",
            kind if NEEDS_YOU.contains(&kind) => "Needs you",
            _ => return None,
        };
        // A request never opens twice. Anything else can come up again: a message can be held once more.
        let new = !there && (e.refs.request_id.is_none() || self.claim(e.id.clone()));
        new.then(|| toast(Reason::NeedsYou, label, e, &e.detail))
    }

    /// True for the first caller only.
    fn claim(&mut self, event: String) -> bool {
        if self.claimed.contains(&event) {
            return false;
        }
        if self.claimed.len() == CLAIMS {
            self.claimed.pop_front();
        }
        self.claimed.push_back(event);
        true
    }
}

/// Those that parse: one that doesn't must not cost the user the rest.
fn each<T: DeserializeOwned>(list: &Value) -> impl Iterator<Item = T> {
    let list = list.as_array().into_iter().flatten();
    list.filter_map(|v| T::deserialize(v).ok())
}

fn read(op: &Value) -> Option<Op> {
    let value = &op["value"];
    match (op["op"].as_str()?, op["ref"]["type"].as_str()?) {
        ("upsert", "deskEntry") => DeskEntry::deserialize(value).ok().map(Op::Upsert),
        ("upsert", "finishedWork") => Finished::deserialize(value).ok().map(Op::Finished),
        ("remove", "deskEntry") => op["ref"]["id"].as_str().map(|id| Op::Remove(id.into())),
        _ => None,
    }
}

fn toast(reason: Reason, label: &'static str, e: &DeskEntry, detail: &str) -> Toast {
    Toast {
        title: e.title.clone(),
        label,
        detail: detail.into(),
        target: Navigate {
            project_id: e.project_id.clone(),
            thread_id: e.thread_id.clone().unwrap_or_default(),
            reason,
            desk_entry_id: e.id.clone(),
            receipt_id: None,
        },
    }
}

fn finished(work: Finished) -> Toast {
    let (reason, label) = match work.outcome.as_str() {
        "checksFailed" => (Reason::ChecksFailed, "Checks failed"),
        "checksPassed" => (Reason::Finished, "Checks passed"),
        "failed" => (Reason::Finished, "Failed"),
        "interrupted" => (Reason::Finished, "Interrupted"),
        _ => (Reason::Finished, "Finished"),
    };
    Toast {
        title: work.title,
        label,
        detail: work.detail,
        target: Navigate {
            project_id: work.project_id,
            thread_id: work.thread_id,
            reason,
            desk_entry_id: work.id,
            receipt_id: work.receipt_id,
        },
    }
}

#[cfg(test)]
mod tests;
