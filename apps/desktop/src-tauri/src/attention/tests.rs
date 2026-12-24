use super::*;
use serde_json::json;

fn away() -> Focus {
    Focus::default()
}

/// Looking at a thread: at its conversation, or at its Receipt.
fn at(thread: &str, receipt: bool) -> Focus {
    Focus {
        window: true,
        thread: Some(thread.into()),
        receipt,
    }
}

fn entry(id: &str, thread: &str, bucket: u8, kind: &str, turn: &str) -> Value {
    json!({
        "id": id, "bucket": bucket, "kind": kind, "projectId": "prj_1", "threadId": thread,
        "title": "Title", "detail": "Run it?", "refs": { "turnId": turn },
    })
}
fn running(thread: &str, turn: &str) -> Value {
    entry(&format!("running:{thread}"), thread, 4, "running", turn)
}
fn approval(request: &str, thread: &str) -> Value {
    let mut entry = entry(&format!("request:{request}"), thread, 1, "approval", "u1");
    entry["refs"]["requestId"] = request.into();
    entry
}
fn finished(turn: &str, thread: &str, outcome: &str) -> Value {
    json!({
        "id": turn, "projectId": "prj_1", "threadId": thread, "title": "Title",
        "outcome": outcome, "detail": "2 files changed", "receiptId": "rcp_1",
    })
}
fn up(value: Value) -> Value {
    let kind = if value["bucket"].is_u64() {
        "deskEntry"
    } else {
        "finishedWork"
    };
    json!({ "op": "upsert", "ref": { "type": kind, "id": value["id"] }, "value": value })
}
fn gone(id: &str) -> Value {
    json!({ "op": "remove", "ref": { "type": "deskEntry", "id": id } })
}

fn started() -> Desk {
    let mut desk = Desk::default();
    desk.snapshot(&json!({ "entries": [] }), &away());
    desk
}
fn labels(toasts: Vec<Toast>) -> Vec<&'static str> {
    toasts.iter().map(|t| t.label).collect()
}

/// What the engine sent for two real runs (apps/engine/src/features/finished-work.test.ts). The
/// shell used to say "Finished", "Follow-up started", "Finished" about the first, and four
/// things about the second.
#[test]
fn a_run_is_told_once_however_many_changes_it_makes() {
    let runs = include_str!("../../../../../packages/protocol/fixtures/v1/shell/desk-runs.json");
    let runs: Value = serde_json::from_str(runs).unwrap();
    let mut desk = started();
    let mut told = |run: &str| {
        let (first, rest) = runs[run].as_array().unwrap().split_first().unwrap();
        // The user sends the message, then leaves.
        assert_eq!(desk.delta(first, &at("thr_other", false)), []);
        let toasts = rest.iter().flat_map(|ops| desk.delta(ops, &away()));
        let told: Vec<_> = toasts.map(|t| (t.label, t.detail, t.target)).collect();
        assert_eq!(told.len(), 1, "{told:#?}");
        told.into_iter().next().unwrap()
    };
    let (label, detail, target) = told("checksPass");
    assert_eq!((label, detail.as_str()), ("Finished", "No file changes"));
    assert_eq!(target.receipt_id.unwrap(), "rcp_01JFX0RECE1PT0000000000001");
    let (label, detail, _) = told("checkFails");
    assert_eq!(
        (label, detail.as_str()),
        ("Checks failed", "1 of 2 checks failed")
    );
}

#[test]
fn an_approval_is_told_once_whatever_the_window_did_since() {
    let mut desk = started();
    desk.delta(&json!([up(running("t1", "u1"))]), &at("t1", false));
    // Hidden in the tray: it's told. Not again when it changes, or after a reconnect.
    let asks = json!([gone("running:t1"), up(approval("r1", "t1"))]);
    assert_eq!(labels(desk.delta(&asks, &away())), ["Approval needed"]);
    let mut renamed = approval("r1", "t1");
    renamed["title"] = "New title".into();
    assert_eq!(desk.delta(&json!([up(renamed.clone())]), &away()), []);
    let now = json!({ "entries": [renamed, approval("r2", "t2")], "finished": [] });
    let toasts = desk.snapshot(&now, &away());
    assert_eq!(toasts.len(), 1);
    assert_eq!(toasts[0].target.desk_entry_id, "request:r2");
    assert_eq!(desk.count(), 2);
    // Answered: the same run goes on, which isn't a follow-up.
    let answered = json!([gone("request:r1"), up(running("t1", "u1"))]);
    assert_eq!(desk.delta(&answered, &away()), []);
    // Its project was taken out of Mythra and put back.
    let back = json!([gone("request:r2"), up(approval("r2", "t2"))]);
    assert_eq!(desk.delta(&back, &away()), []);
}

#[test]
fn a_message_that_is_held_again_is_told_again() {
    let mut desk = started();
    let mut tell = |ops: Value| labels(desk.delta(&ops, &away()));
    let held = up(entry("queueHeld:q1", "t1", 1, "spendingLimit", "u1"));
    assert_eq!(tell(json!([held])), ["Needs you"]);
    assert!(tell(json!([held])).is_empty());
    // The user raised the limit, and it was reached again.
    assert!(tell(json!([gone("queueHeld:q1")])).is_empty());
    assert_eq!(tell(json!([held])), ["Needs you"]);
}

#[test]
fn what_was_there_at_start_up_is_never_told() {
    let mut desk = Desk::default();
    let now = json!({
        "entries": [approval("r1", "t1"), running("t2", "u2")],
        "finished": [finished("u3", "t3", "completed")],
    });
    assert_eq!(desk.snapshot(&now, &away()), []);
    assert_eq!(desk.count(), 1);
    assert_eq!(desk.snapshot(&now, &away()), []);
    // An engine that restarted says what that broke off.
    let after = json!({ "entries": [], "finished": [finished("u2", "t2", "interrupted")] });
    assert_eq!(labels(desk.snapshot(&after, &away())), ["Interrupted"]);
}

/// The tray says what the Inbox in the sidebar does.
#[test]
fn the_count_is_what_the_user_has_not_seen() {
    let mut desk = started();
    let mut seen = approval("r1", "t1");
    seen["seen"] = true.into();
    let review = entry("review:t2", "t2", 3, "readyToReview", "u2");
    let done = entry("finished:u3", "t3", 3, "finished", "u3");
    let ops = json!([up(seen), up(approval("r2", "t4")), up(review), up(done)]);
    desk.delta(&ops, &away());
    assert_eq!(desk.count(), 2);
}

#[test]
fn nothing_is_told_about_what_the_user_is_looking_at() {
    let news = json!([
        up(approval("r1", "t1")),
        up(approval("r2", "t2")),
        up(finished("u3", "t3", "completed")),
        up(finished("u4", "t4", "checksFailed")),
    ]);
    let told = |focus: Focus| -> Vec<String> {
        let toasts = started().delta(&news, &focus);
        toasts.into_iter().map(|t| t.target.thread_id).collect()
    };
    assert_eq!(told(away()), ["t1", "t2", "t3", "t4"]);
    // In front, work that finished waits in the Inbox; a request elsewhere doesn't.
    assert_eq!(told(at("t1", false)), ["t2", "t4"]);
    assert_eq!(told(at("t4", true)), ["t1", "t2"]);
    // A Receipt doesn't show its thread's requests.
    assert_eq!(told(at("t1", true)), ["t1", "t2", "t4"]);
    // Behind another window, or in the tray, the thread it shows doesn't count.
    let hidden = Focus {
        window: false,
        ..at("t1", false)
    };
    assert_eq!(told(hidden), ["t1", "t2", "t3", "t4"]);
    // Seen once is told for good.
    let mut desk = started();
    desk.delta(&json!([up(approval("r1", "t1"))]), &at("t1", false));
    assert_eq!(desk.delta(&json!([up(approval("r1", "t1"))]), &away()), []);
}

#[test]
fn a_follow_up_is_a_run_after_finished_work_not_one_a_sub_agent_woke() {
    let mut desk = started();
    let mut tell = |ops: Value| labels(desk.delta(&ops, &away()));
    tell(json!([up(running("t1", "u1"))]));
    // A queued message takes over in the same step.
    assert_eq!(
        tell(json!([up(running("t1", "u2"))])),
        ["Follow-up started"]
    );
    // The run ends while its sub-agent works, whose result starts the next.
    assert!(tell(json!([gone("running:t1")])).is_empty());
    assert!(tell(json!([up(running("t1", "u3"))])).is_empty());
    assert!(tell(json!([gone("running:t1")])).is_empty());
    assert_eq!(
        tell(json!([up(finished("u3", "t1", "completed"))])),
        ["Finished"]
    );
    // The same while the Inbox lists it as working, which changes the entry in place.
    tell(json!([up(running("t2", "u1"))]));
    let mut waits = running("t2", "u1");
    waits["detail"] = "waitingChildren".into();
    waits["refs"] = json!({});
    assert!(tell(json!([up(waits)])).is_empty());
    assert!(tell(json!([up(running("t2", "u2"))])).is_empty());
    // Something it was waiting for woke it.
    assert_eq!(
        tell(json!([up(running("t1", "u4"))])),
        ["Follow-up started"]
    );
}

#[test]
fn one_toast_per_thread_and_the_most_important_wins() {
    let ops = json!([
        up(finished("u1", "t1", "completed")),
        up(approval("r1", "t1")),
        up(running("t1", "u2")),
        { "op": "upsert", "ref": { "type": "deskEntry", "id": "new" }, "value": { "id": "new" } },
        up(approval("r2", "t2")),
    ]);
    let toasts = started().delta(&ops, &away());
    let ids: Vec<_> = toasts
        .iter()
        .map(|t| t.target.desk_entry_id.as_str())
        .collect();
    assert_eq!(ids, ["request:r1", "request:r2"]);
}

#[test]
fn navigate_payload_matches_the_protocol_fixture() {
    let fixture = include_str!("../../../../../packages/protocol/fixtures/v1/shell/navigate.json");
    let navigate = Navigate {
        project_id: "prj_01JFX0PR0JECT0000000000001".into(),
        thread_id: "thr_01JFX0THREAD0000000000001".into(),
        reason: Reason::ChecksFailed,
        desk_entry_id: "trn_01JFX0TVRN00000000000001".into(),
        receipt_id: Some("rcp_01JFX0RECE1PT00000000001".into()),
    };
    let want: Value = serde_json::from_str(fixture).unwrap();
    assert_eq!(serde_json::to_value(&navigate).unwrap(), want);
}
