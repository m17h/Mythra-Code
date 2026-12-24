//! A new window waits for the last one's files. WebView2 locks its folder for as long as its browser
//! process lives, and that process outlives the app by a moment, longer on a busy PC. An app started
//! right then (a rebuild under `pnpm desktop:dev`, the restart after an update, quitting and opening
//! again, a crashed window coming back) can't make its web view, and used to end there.
// quirk: PLATFORM-097

use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_secs(20);
const FIRST: Duration = Duration::from_millis(100);
const LONGEST: Duration = Duration::from_secs(1);

/// ERROR_BUSY, as an HRESULT. Tauri boxes WebView2's error away, but its text has the code in it, in
/// every language.
const BUSY: &str = "0x800700AA";

/// Runs `make` until the folder is free, for at most 20 seconds. Any other error comes back at once.
/// `make` hears whether it's a later try.
pub fn when_free<T, E: std::fmt::Display>(
    make: impl FnMut(bool) -> Result<T, E>,
    log: impl Fn(&str),
) -> Result<T, E> {
    let start = Instant::now();
    tries(make, log, || start.elapsed(), std::thread::sleep)
}

fn tries<T, E: std::fmt::Display>(
    mut make: impl FnMut(bool) -> Result<T, E>,
    log: impl Fn(&str),
    waited: impl Fn() -> Duration,
    sleep: impl Fn(Duration),
) -> Result<T, E> {
    let mut pause = FIRST;
    let mut again = false;
    loop {
        let made = make(again);
        let secs = waited().as_secs_f32();
        match &made {
            Err(e) if e.to_string().contains(BUSY) => {
                if waited() >= LIMIT {
                    log(&format!(
                        "WebView2's folder is still in use after {secs:.1} s, giving up"
                    ));
                    return made;
                }
                if !again {
                    log("WebView2's folder is still in use by the last window, waiting for it");
                }
            }
            Ok(_) if again => {
                log(&format!("WebView2's folder was free after {secs:.1} s"));
                return made;
            }
            _ => return made,
        }
        sleep(pause);
        pause = (pause * 2).min(LONGEST);
        again = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    const IN_USE: &str = "failed to create webview: WebView2 error: WindowsError(Error { code: \
                          HRESULT(0x800700AA), message: \"The requested resource is in use.\" })";

    /// The result, the tries it took and the lines logged, when the window fails with `errors` in turn.
    fn run(mut errors: Vec<&'static str>) -> (Result<(), &'static str>, usize, usize) {
        errors.reverse();
        let clock = Cell::new(Duration::ZERO);
        let lines = RefCell::new(0);
        let mut count = 0;
        let made = tries(
            |again| {
                assert_eq!(again, count > 0);
                count += 1;
                errors.pop().map_or(Ok(()), Err)
            },
            |_| *lines.borrow_mut() += 1,
            || clock.get(),
            |pause| clock.set(clock.get() + pause),
        );
        (made, count, lines.into_inner())
    }

    #[test]
    fn a_window_waits_for_the_folder_of_the_last_one_but_not_forever() {
        assert_eq!(run(vec![]), (Ok(()), 1, 0));
        assert_eq!(run(vec![IN_USE; 3]), (Ok(()), 4, 2));
        assert_eq!(
            run(vec!["no WebView2 here"]),
            (Err("no WebView2 here"), 1, 0)
        );
        let (made, count, lines) = run(vec![IN_USE; 1000]);
        assert_eq!((made, lines), (Err(IN_USE), 2));
        assert!(count < 30, "{count} tries");
    }
}
