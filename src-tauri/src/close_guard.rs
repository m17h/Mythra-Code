//! Native ownership of close completion. JavaScript may save, but cannot strand
//! an OS close request when its WebView process has exited.

use std::{
    collections::{HashMap, VecDeque},
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};
use tokio::sync::oneshot;

const CLOSE_DEADLINE: Duration = Duration::from_secs(20);
const RELOAD_WINDOW: Duration = Duration::from_secs(120);
const RELOAD_LIMIT: usize = 2;
const CANCELLED_EVENT: &str = "mythra://close-cancelled";
const DISCARD_LABEL: &str = "Close without saving";

fn explicitly_confirmed_discard(result: MessageDialogResult) -> bool {
    matches!(result, MessageDialogResult::Custom(label) if label == DISCARD_LABEL)
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Key {
    label: String,
    instance: u64,
    request_id: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    AwaitingFrontend,
    NativePrompt,
    Closing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Reason {
    SaveFailed,
    Deadline,
    DisplayExited,
}

#[derive(Debug, PartialEq, Eq)]
enum Action {
    Wait(Key),
    Prompt(Key, Reason),
    Destroy(Key),
    Cancel(Key),
}

struct Pending {
    request_id: u64,
    phase: Phase,
    cancel_deadline: Option<oneshot::Sender<()>>,
}

struct GuardedWindow {
    instance: u64,
    renderer: Renderer,
    reloads: VecDeque<Instant>,
    pending: Option<Pending>,
}

/// The native guard owns close from a confirmed process exit until a new
/// document has installed its close listeners and called close_guard_claim.
/// A successful reload request alone says nothing about frontend readiness.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Renderer {
    Healthy,
    Exited,
    ReloadRequested,
    Loading,
    // WebView2 cannot reload a control whose whole browser process exited.
    BrowserExited,
}

struct QaCloseFault {
    nonce: String,
    key: Key,
}

#[derive(Default)]
struct Machine {
    next_instance: u64,
    next_request: u64,
    windows: HashMap<String, GuardedWindow>,
    qa_fault: Option<QaCloseFault>,
    qa_fault_armed: bool,
}

impl Machine {
    fn arm_qa_fault(&mut self, label: &str, nonce: String) -> bool {
        let Some(window) = self.windows.get(label) else {
            return false;
        };
        if self.qa_fault_armed || window.pending.is_some() || window.renderer != Renderer::Healthy {
            return false;
        }
        self.qa_fault_armed = true;
        self.qa_fault = Some(QaCloseFault {
            nonce,
            key: Key {
                label: label.to_owned(),
                instance: window.instance,
                request_id: 0,
            },
        });
        true
    }

    fn take_qa_fault(&mut self, label: &str, request_id: u64) -> Option<String> {
        let fault = self.qa_fault.as_ref()?;
        if fault.key.label != label
            || fault.key.request_id != request_id
            || !self.matches(&fault.key, Phase::AwaitingFrontend)
        {
            return None;
        }
        self.qa_fault.take().map(|fault| fault.nonce)
    }

    fn qa_result(
        &mut self,
        label: &str,
        request_id: u64,
        result: CloseResult,
    ) -> (CloseResult, Option<String>) {
        let nonce = if matches!(result, CloseResult::Saved) {
            self.take_qa_fault(label, request_id)
        } else {
            None
        };
        (
            if nonce.is_some() {
                CloseResult::Failed
            } else {
                result
            },
            nonce,
        )
    }
    // Live labels are unique in Tauri. Repeated installation on that window is
    // a no-op; Destroyed removes the entry before a replacement can bind it.
    fn bind(&mut self, label: &str) -> Option<u64> {
        if self.windows.contains_key(label) {
            return None;
        }
        self.next_instance += 1;
        self.windows.insert(
            label.to_owned(),
            GuardedWindow {
                instance: self.next_instance,
                renderer: Renderer::Healthy,
                reloads: VecDeque::new(),
                pending: None,
            },
        );
        Some(self.next_instance)
    }

    fn remove(&mut self, label: &str, instance: u64) {
        if self
            .windows
            .get(label)
            .is_some_and(|w| w.instance == instance)
        {
            self.windows.remove(label);
        }
    }

    fn display_has_exited(&self, label: &str, instance: u64) -> bool {
        self.windows
            .get(label)
            .is_some_and(|window| window.instance == instance && window.renderer != Renderer::Healthy)
    }

    fn is_window_instance(&self, key: &Key) -> bool {
        self.windows
            .get(&key.label)
            .is_some_and(|window| window.instance == key.instance)
    }

    fn request(&mut self, label: &str, instance: u64) -> Option<Action> {
        let window = self.windows.get_mut(label)?;
        if window.instance != instance || window.pending.is_some() {
            return None;
        }
        self.next_request += 1;
        let key = Key {
            label: label.to_owned(),
            instance,
            request_id: self.next_request,
        };
        let phase = if window.renderer != Renderer::Healthy {
            Phase::NativePrompt
        } else {
            Phase::AwaitingFrontend
        };
        window.pending = Some(Pending {
            request_id: key.request_id,
            phase,
            cancel_deadline: None,
        });
        if let Some(fault) = self.qa_fault.as_mut() {
            if fault.key.label == key.label
                && fault.key.instance == key.instance
                && fault.key.request_id == 0
            {
                fault.key = key.clone();
            }
        }
        Some(if window.renderer != Renderer::Healthy {
            Action::Prompt(key, Reason::DisplayExited)
        } else {
            Action::Wait(key)
        })
    }

    fn claim(&self, label: &str) -> Option<CloseRequest> {
        let pending = self.windows.get(label)?.pending.as_ref()?;
        (pending.phase == Phase::AwaitingFrontend).then_some(CloseRequest {
            request_id: pending.request_id,
        })
    }

    fn matches(&self, key: &Key, phase: Phase) -> bool {
        self.windows.get(&key.label).is_some_and(|window| {
            window.instance == key.instance
                && window.pending.as_ref().is_some_and(|pending| {
                    pending.request_id == key.request_id && pending.phase == phase
                })
        })
    }

    fn watch_deadline(&mut self, key: &Key) -> Option<oneshot::Receiver<()>> {
        if !self.matches(key, Phase::AwaitingFrontend) {
            return None;
        }
        let pending = self.windows.get_mut(&key.label)?.pending.as_mut()?;
        let (sender, receiver) = oneshot::channel();
        pending.cancel_deadline = Some(sender);
        Some(receiver)
    }

    fn finish(&mut self, label: &str, request_id: u64, result: CloseResult) -> Option<Action> {
        let window = self.windows.get_mut(label)?;
        let pending = window.pending.as_mut()?;
        // Once the native dialog owns the decision, late JS responses cannot
        // close underneath it, cancel it, or override the user's Keep open.
        if pending.request_id != request_id || pending.phase != Phase::AwaitingFrontend {
            return None;
        }
        let key = Key {
            label: label.to_owned(),
            instance: window.instance,
            request_id,
        };
        // Closing the channel releases the watchdog as soon as the frontend
        // finishes. Removing a pending request/window does the same via Drop.
        pending.cancel_deadline = None;
        Some(match result {
            CloseResult::Saved => {
                pending.phase = Phase::Closing;
                Action::Destroy(key)
            }
            CloseResult::Failed => {
                pending.phase = Phase::NativePrompt;
                Action::Prompt(key, Reason::SaveFailed)
            }
            CloseResult::Cancel => {
                window.pending = None;
                Action::Cancel(key)
            }
        })
    }

    fn deadline(&mut self, key: &Key) -> Option<Action> {
        if !self.matches(key, Phase::AwaitingFrontend) {
            return None;
        }
        let pending = self.windows.get_mut(&key.label)?.pending.as_mut()?;
        pending.phase = Phase::NativePrompt;
        pending.cancel_deadline = None;
        Some(Action::Prompt(key.clone(), Reason::Deadline))
    }

    #[cfg(any(windows, target_os = "macos"))]
    fn display_failed(&mut self, label: &str, instance: u64, browser_exited: bool) -> Option<Action> {
        let window = self.windows.get_mut(label)?;
        if window.instance != instance {
            return None;
        }
        if browser_exited {
            window.renderer = Renderer::BrowserExited;
        } else if matches!(window.renderer, Renderer::Healthy | Renderer::Loading) {
            window.renderer = Renderer::Exited;
        }
        let pending = window.pending.as_mut()?;
        if pending.phase != Phase::AwaitingFrontend {
            return None;
        }
        pending.phase = Phase::NativePrompt;
        pending.cancel_deadline = None;
        Some(Action::Prompt(
            Key {
                label: label.to_owned(),
                instance,
                request_id: pending.request_id,
            },
            Reason::DisplayExited,
        ))
    }

    fn answer(&mut self, key: &Key, confirmed: bool) -> Option<Action> {
        if !self.matches(key, Phase::NativePrompt) {
            return None;
        }
        let window = self.windows.get_mut(&key.label)?;
        Some(if confirmed {
            window.pending.as_mut()?.phase = Phase::Closing;
            Action::Destroy(key.clone())
        } else {
            window.pending = None;
            Action::Cancel(key.clone())
        })
    }

    fn destroy_failed(&mut self, key: &Key) -> Option<Action> {
        if !self.matches(key, Phase::Closing) {
            return None;
        }
        self.windows.get_mut(&key.label)?.pending = None;
        Some(Action::Cancel(key.clone()))
    }
}

#[derive(Default)]
pub(super) struct CloseGuardState(Mutex<Machine>);

impl CloseGuardState {
    fn with<T>(&self, f: impl FnOnce(&mut Machine) -> T) -> T {
        f(&mut self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner))
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CloseRequest {
    request_id: u64,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum CloseResult {
    Saved,
    Failed,
    Cancel,
}

// The only caller is the validated, owned QA control channel. Production
// processes have no profile and cannot arm this one-shot native-boundary fault.
pub(crate) fn arm_qa_save_failure(window: &WebviewWindow, nonce: String) -> bool {
    if !crate::release_qa::active() || window.label() != "main" {
        return false;
    }
    let armed = window
        .app_handle()
        .state::<CloseGuardState>()
        .with(|machine| machine.arm_qa_fault(window.label(), nonce.clone()));
    if armed {
        crate::release_qa::record(
            "qa-close-fault-armed",
            json!({"nonce":nonce,"kind":"save-failure-once","cause":"override-saved-result"}),
        );
    }
    armed
}

#[tauri::command]
pub(super) fn close_guard_claim(
    window: WebviewWindow,
    state: State<'_, CloseGuardState>,
) -> Option<CloseRequest> {
    let (claim, restored) = state.with(|machine| {
        let restored = machine.windows.get_mut(window.label()).is_some_and(|item| {
            if item.renderer != Renderer::Loading {
                return false;
            }
            item.renderer = Renderer::Healthy;
            true
        });
        (machine.claim(window.label()), restored)
    });
    if restored {
        audit(window.app_handle(), "native.webview.recovered", json!({ "window": window.label() }));
    }
    claim
}

#[tauri::command]
pub(super) fn close_guard_finish(
    window: WebviewWindow,
    state: State<'_, CloseGuardState>,
    request_id: u64,
    result: CloseResult,
    error: Option<String>,
) -> bool {
    // Persist only the structured native reason, not arbitrary frontend text
    // that could contain user data.
    let _ = error;
    let (action, result, fault_nonce) = state.with(|machine| {
        // A genuine frontend failure is never relabelled as an expected fault.
        let (result, nonce) = machine.qa_result(window.label(), request_id, result);
        if let Some(nonce) = &nonce {
            crate::release_qa::record("qa-close-fault-applied", json!({"nonce":nonce,"kind":"save-failure-once","cause":"override-saved-result","label":window.label(),"requestId":request_id,"originalResult":"saved","result":"failed"}));
        }
        (machine.finish(window.label(), request_id, result), result, nonce)
    });
    let accepted = action.is_some();
    crate::release_qa::record(
        "close-finish",
        serde_json::json!({"accepted":accepted,"requestId":request_id,"label":window.label(),"faultNonce":fault_nonce,"result": match result { CloseResult::Saved=>"saved",CloseResult::Failed=>"failed",CloseResult::Cancel=>"cancel" }}),
    );
    if let Some(action) = action {
        perform(window.app_handle(), action);
    }
    accepted
}

fn audit(app: &AppHandle, kind: &str, payload: serde_json::Value) {
    let app = app.clone();
    let kind = kind.to_owned();
    tauri::async_runtime::spawn(async move {
        let _ = super::audit_append(app, kind, None, payload).await;
    });
}

/// WKWebView's default Tauri handler reloads on every termination. Install
/// our own so a broken main document cannot enter an unbounded restart loop.
/// Windows reports its more granular process failures through the controller.
pub(super) fn with_renderer_recovery(
    builder: tauri::Builder<tauri::Wry>,
) -> tauri::Builder<tauri::Wry> {
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        let label = webview.label();
        if label != "main" {
            // Keep Tauri's existing behavior for separate preview webviews.
            let _ = webview.reload();
            return;
        }
        let app = webview.app_handle();
        let instance = app
            .state::<CloseGuardState>()
            .with(|machine| machine.windows.get(label).map(|window| window.instance));
        if let Some(instance) = instance {
            audit(app, "native.webview.processFailed", json!({ "window": label, "kind": "webContentTerminated" }));
            process_exited(app, label, instance, false);
        }
    });
    builder
}

/// Supersede a queued reload if an independent navigation already started.
/// Retain native close protection until the replacement JS is listening.
pub(super) fn page_started(webview: &tauri::Webview) {
    webview.state::<CloseGuardState>().with(|machine| {
        if let Some(window) = machine.windows.get_mut(webview.label()) {
            if matches!(window.renderer, Renderer::Exited | Renderer::ReloadRequested) {
                window.renderer = Renderer::Loading;
            }
        }
    });
}

#[cfg(any(windows, target_os = "macos"))]
fn process_exited(app: &AppHandle, label: &str, instance: u64, browser_exited: bool) {
    let Some(action) = app.state::<CloseGuardState>().with(|machine| {
        let window = machine.windows.get(label)?;
        if window.instance != instance { return None; }
        Some(machine.display_failed(label, instance, browser_exited))
    }) else { return };
    if label == "main" {
        crate::remote::hostbridge::renderer_lost(app);
    }
    if let Some(action) = action {
        perform(app, action);
    } else if !browser_exited {
        recover_renderer(app, label, instance);
    }
}

fn recover_renderer(app: &AppHandle, label: &str, instance: u64) {
    if label != "main" || !app.state::<CloseGuardState>().with(|machine| {
        machine.windows.get(label).is_some_and(|window| {
            window.instance == instance && window.renderer == Renderer::Exited && window.pending.is_none()
        })
    }) {
        return;
    }
    // Leave the WK delegate / WebView2 COM callback before navigating. A
    // pending close, another navigation, a browser failure or a replacement
    // window can win before this reaches the UI thread.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if handle.state::<crate::tray::TrayState>().quitting() {
                return;
            }
            let Some(window) = handle.get_webview_window("main") else { return };
            let attempt = handle.state::<CloseGuardState>().with(|machine| {
                let item = machine.windows.get_mut("main")?;
                if item.instance != instance || item.pending.is_some() || item.renderer != Renderer::Exited {
                    return None;
                }
                item.reloads.retain(|previous| previous.elapsed() < RELOAD_WINDOW);
                if item.reloads.len() >= RELOAD_LIMIT {
                    return Some(false);
                }
                item.reloads.push_back(Instant::now());
                item.renderer = Renderer::ReloadRequested;
                Some(true)
            });
            let event = match attempt {
                None => return,
                Some(false) => "native.webview.reloadLimit",
                // Do not show, focus or recreate the window, or replay a user
                // command. Normal startup owns restoration from durable data.
                Some(true) if window.reload().is_ok() => "native.webview.reloadRequested",
                Some(true) => "native.webview.reloadFailed",
            };
            audit(&handle, event, json!({ "window": "main" }));
        });
    });
}

fn perform(app: &AppHandle, action: Action) {
    match action {
        Action::Wait(key) => {
            let Some(mut cancel) = app
                .state::<CloseGuardState>()
                .with(|machine| machine.watch_deadline(&key))
            else {
                return;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::select! {
                    _ = tokio::time::sleep(CLOSE_DEADLINE) => {},
                    _ = &mut cancel => return,
                }
                let action = app
                    .state::<CloseGuardState>()
                    .with(|machine| machine.deadline(&key));
                if let Some(action) = action {
                    perform(&app, action);
                }
            });
        }
        Action::Cancel(key) => {
            if !app
                .state::<CloseGuardState>()
                .with(|machine| machine.is_window_instance(&key))
            {
                return;
            }
            if let Some(window) = app.get_webview_window(&key.label) {
                crate::release_qa::record(
                    "close-cancelled",
                    json!({"label":key.label,"requestId":key.request_id}),
                );
                let _ = window.emit(
                    CANCELLED_EVENT,
                    CloseRequest {
                        request_id: key.request_id,
                    },
                );
                // A crash during a close request leaves the discard decision
                // with the user. Only try recovery after the close is cancelled.
                recover_renderer(app, &key.label, key.instance);
            }
        }
        Action::Destroy(key) => {
            let app_ = app.clone();
            let _ = app.run_on_main_thread(move || {
                if !app_
                    .state::<CloseGuardState>()
                    .with(|machine| machine.matches(&key, Phase::Closing))
                {
                    return;
                }
                if let Some(window) = app_.get_webview_window(&key.label) {
                    // Destroy bypasses Tauri's stale JS close listener. Normal
                    // WindowDestroyed/Exit cleanup still owns backend shutdown.
                    if window.destroy().is_err() {
                        let action = app_
                            .state::<CloseGuardState>()
                            .with(|machine| machine.destroy_failed(&key));
                        if let Some(action) = action {
                            perform(&app_, action);
                        }
                    }
                }
            });
        }
        Action::Prompt(key, reason) => {
            audit(
                app,
                "native.close.confirmation",
                json!({ "window": key.label, "requestId": key.request_id, "reason": format!("{reason:?}") }),
            );
            let app_ = app.clone();
            let _ = app.run_on_main_thread(move || {
                if !app_.state::<CloseGuardState>().with(|machine| machine.matches(&key, Phase::NativePrompt)) {
                    return;
                }
                let Some(window) = app_.get_webview_window(&key.label) else { return; };
                let explanation = if reason == Reason::DisplayExited {
                    "The application display has stopped."
                } else {
                    "Mythra Code could not confirm that pending changes were saved."
                };
                let message = format!("{explanation}\n\nClosing may lose recent unsaved changes and stop running tasks. Close without saving?");
                crate::release_qa::record("close-prompt", json!({"label":key.label,"requestId":key.request_id,"reason":format!("{reason:?}")}));
                app_.dialog().message(message)
                    .title(crate::release_qa::close_dialog_title())
                    .kind(MessageDialogKind::Warning)
                    // The first button is the safe default on Windows. The
                    // third Cancel label is also non-destructive: the dialog
                    // plugin maps Escape, X, and rfd errors to that label.
                    // Swapping two Ok/Cancel labels would make Escape discard.
                    .buttons(MessageDialogButtons::YesNoCancelCustom("Keep open".into(), DISCARD_LABEL.into(), "Cancel".into()))
                    .parent(&window)
                    .show_with_result(move |result| {
                        let choice = if matches!(&result, MessageDialogResult::Custom(label) if label == "Keep open") { "keep-open" } else { "other" };
                        let confirmed = explicitly_confirmed_discard(result);
                        let action = app_.state::<CloseGuardState>().with(|machine| machine.answer(&key, confirmed));
                        crate::release_qa::record("close-prompt-answer", json!({"label":key.label,"requestId":key.request_id,"confirmed":confirmed,"choice":choice,"accepted":action.is_some()}));
                        if let Some(action) = action { perform(&app_, action); }
                    });
            });
        }
    }
}

/// Called once for each configured window after native WebView construction.
/// Covers lifetime process failures; early WebView creation is a separate path.
pub(super) fn install(window: &WebviewWindow) {
    let app = window.app_handle();
    let label = window.label().to_owned();
    let Some(instance) = app
        .state::<CloseGuardState>()
        .with(|machine| machine.bind(&label))
    else {
        return;
    };
    let app_ = app.clone();
    let label_ = label.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            // Only hide a healthy main window with a working way back in.
            // A pending close or dead renderer always keeps the native guard.
            let may_hide = label_ == "main" && app_.state::<CloseGuardState>().with(|machine| {
                machine.windows.get(&label_).is_some_and(|window|
                    window.instance == instance && window.renderer == Renderer::Healthy && window.pending.is_none())
            });
            let tray = app_.state::<crate::tray::TrayState>();
            if may_hide && tray.hide_on_close(&app_) {
                api.prevent_close();
                return;
            }
            tray.request_quit(false);
            let (display_exited, action) = app_.state::<CloseGuardState>().with(|machine| {
                (
                    machine.display_has_exited(&label_, instance),
                    machine.request(&label_, instance),
                )
            });
            // Tauri already prevents close when the standard JS close listener
            // exists. Before that listener is installed, healthy startup close
            // proceeds normally; Destroyed invalidates the unused watchdog.
            // A confirmed dead display needs native prevention and consent.
            if display_exited {
                api.prevent_close();
            }
            if let Some(action) = action {
                perform(&app_, action);
            }
        }
        WindowEvent::Destroyed => app_
            .state::<CloseGuardState>()
            .with(|machine| machine.remove(&label_, instance)),
        _ => {}
    });
    #[cfg(windows)]
    install_process_failure_handler(window, label, instance);
}

#[cfg(windows)]
fn install_process_failure_handler(window: &WebviewWindow, label: String, instance: u64) {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
    use windows_core::Interface;

    let app = window.app_handle().clone();
    let registration = window.with_webview(move |platform| {
        let result = (|| unsafe {
            let webview = platform.controller().CoreWebView2()?;
            let mut browser_pid = 0;
            let _ = webview.BrowserProcessId(&mut browser_pid);
            let mut token = 0;
            let app_ = app.clone();
            webview.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()); };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                let mut reason = None;
                let mut exit_code = None;
                if let Ok(details) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                    let mut value = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                    if details.Reason(&mut value).is_ok() { reason = Some(value.0); }
                    let mut value = 0;
                    if details.ExitCode(&mut value).is_ok() { exit_code = Some(value); }
                }
                audit(&app_, "native.webview.processFailed", json!({ "window": label, "kind": kind.0, "reason": reason, "exitCode": exit_code, "browserPid": browser_pid }));
                // A hung renderer can still have live, unsaved drafts. Neither
                // that signal nor an iframe/GPU crash is a main renderer exit.
                let browser_exited = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
                if browser_exited || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    process_exited(&app_, &label, instance, browser_exited);
                }
                Ok(())
            })), &mut token)?;
            // WebView2 retains its handler until the control is released.
            Ok::<(), windows_core::Error>(())
        })();
        if result.is_err() {
            audit(&app, "native.webview.failureHandlerUnavailable", json!({ "window": "main" }));
        }
    });
    if registration.is_err() {
        audit(
            window.app_handle(),
            "native.webview.failureHandlerUnavailable",
            json!({ "window": window.label() }),
        );
    }
}
