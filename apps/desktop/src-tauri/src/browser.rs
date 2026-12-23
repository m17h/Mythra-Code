//! What the web view would do as a browser, switched off (decisions/0017, decision 16). The right-click
//! menu stays the web view's own, with its spelling suggestions, but only what an app has use for is
//! left in it. A browser's keys (reload, print, save the page, the inspector) do nothing by themselves,
//! and the page still gets them: F5 is Run. The Mac's part comes with M3.8 (apps/desktop/README.md).
// quirk: PLATFORM-045

use std::cell::RefCell;
use std::rc::Rc;

use tauri::WebviewWindow;
use tauri::webview::PlatformWebview;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND as COMMAND,
    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR as SEPARATOR, ICoreWebView2_11,
    ICoreWebView2AcceleratorKeyPressedEventArgs, ICoreWebView2AcceleratorKeyPressedEventArgs2,
    ICoreWebView2ContextMenuItem, ICoreWebView2ContextMenuRequestedEventArgs,
    ICoreWebView2Environment9,
};
use webview2_com::{
    AcceleratorKeyPressedEventHandler, ContextMenuRequestedEventHandler,
    CustomItemSelectedEventHandler, take_pwstr,
};
use windows::Win32::Globalization::{ISpellCheckerFactory, SpellCheckerFactory};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
use windows::core::{BOOL, HSTRING, Interface, PWSTR, Result, w};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, VK_CONTROL, VK_F3, VK_F12, VK_MENU, VK_SHIFT,
};

/// One suggestion for a misspelled word. They come first in the menu.
const SUGGESTION: &str = "spellcheck";
/// The items that stay, by WebView2's own names for them, which it doesn't translate. A list of what
/// stays, so that whatever a later WebView2 adds stays out. Nothing for a picture: WebView2 takes any
/// canvas for one, so "Copy image" came up all over the welcome scene (decisions/0019, G14).
const KEPT: [&str; 5] = [SUGGESTION, "cut", "copy", "paste", "selectAll"];
/// Only for a link that leads out of the app: the address of one of its own pages opens nowhere else.
const COPY_LINK: &str = "copyLinkLocation";

/// Filters the menu and the keys of the window's web view. The keys are already off as a whole
/// (`browser_accelerator_keys` in chrome.rs); this lets the few that stay through.
pub fn tame(window: &WebviewWindow, log: impl Fn(&str) + Send + 'static) {
    let _ = window.with_webview(move |webview| {
        // SAFETY: Tauri runs this on the main thread, which owns the web view.
        if let Err(e) = unsafe { listen(&webview) } {
            log(&format!(
                "the web view keeps the browser's menu or keys: {e}"
            ));
        }
    });
}

unsafe fn listen(webview: &PlatformWebview) -> Result<()> {
    let controller = webview.controller();
    let word = Rc::new(RefCell::new(String::new()));
    // SAFETY: the caller is on the web view's thread, and so are the events.
    unsafe {
        let view: ICoreWebView2_11 = controller.CoreWebView2()?.cast()?;
        let items: ICoreWebView2Environment9 = webview.environment().cast()?;
        // WebView2 has the suggestions but not this one.
        let add = items.CreateContextMenuItem(w!("Add to dictionary"), None, COMMAND)?;
        let chosen = word.clone();
        let learn = CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
            add_to_dictionary(&chosen.borrow())
        }));
        add.add_CustomItemSelected(&learn, &mut 0)?;
        let menu = ContextMenuRequestedEventHandler::create(Box::new(move |_, event| {
            let Some(event) = event else { return Ok(()) };
            // No menu is better than the browser's.
            if !filter(&event, &add, &word).unwrap_or(false) {
                event.SetHandled(true)?;
            }
            Ok(())
        }));
        view.add_ContextMenuRequested(&menu, &mut 0)?;
        let keys = AcceleratorKeyPressedEventHandler::create(Box::new(|_, event| {
            event.map_or(Ok(()), |event| let_through(&event))
        }));
        controller.add_AcceleratorKeyPressed(&keys, &mut 0)
    }
}

/// The web view checks spelling with Windows' own checker, so a word added there is right in here too.
fn add_to_dictionary(word: &str) -> Result<()> {
    // SAFETY: plain COM calls, on the main thread, where COM is ready.
    unsafe {
        let factory: ISpellCheckerFactory =
            CoCreateInstance(&SpellCheckerFactory, None, CLSCTX_INPROC_SERVER)?;
        let checker = factory.CreateSpellChecker(w!("en-US"))?;
        checker.Add(&HSTRING::from(word))
    }
}

/// Takes the browser's items out of the menu. False when nothing useful is left.
fn filter(
    event: &ICoreWebView2ContextMenuRequestedEventArgs,
    add: &ICoreWebView2ContextMenuItem,
    word: &RefCell<String>,
) -> Result<bool> {
    // SAFETY: WebView2's own objects, on the thread they belong to, while its event lasts.
    unsafe {
        let menu = event.MenuItems()?;
        let mut count = 0;
        menu.Count(&mut count)?;
        let items = (0..count)
            .map(|i| Item::read(&menu.GetValueAtIndex(i)?))
            .collect::<Result<Vec<_>>>()?;
        let keep = kept(&items, links_out(event)?);
        for i in (0..count).rev() {
            if !keep[i as usize] {
                menu.RemoveValueAtIndex(i)?;
            }
        }
        let suggestions = items.iter().filter(|item| item.is(SUGGESTION)).count();
        if suggestions > 0 {
            // The right click selected the misspelled word.
            let mut selected = PWSTR::null();
            event.ContextMenuTarget()?.SelectionText(&mut selected)?;
            *word.borrow_mut() = take_pwstr(selected);
            menu.InsertValueAtIndex(suggestions as u32, add)?;
        }
        Ok(keep.contains(&true))
    }
}

/// Whether the click was on a link that leads out of the app.
fn links_out(event: &ICoreWebView2ContextMenuRequestedEventArgs) -> Result<bool> {
    // SAFETY: as in `filter`.
    let link = unsafe {
        let target = event.ContextMenuTarget()?;
        let mut has = BOOL::default();
        target.HasLinkUri(&mut has)?;
        if !has.as_bool() {
            return Ok(false);
        }
        let mut link = PWSTR::null();
        target.LinkUri(&mut link)?;
        take_pwstr(link)
    };
    Ok(tauri::Url::parse(&link).is_ok_and(|url| !crate::own_page(&url)))
}

struct Item {
    name: String,
    separator: bool,
    enabled: bool,
}

impl Item {
    /// The case isn't to be relied on: the docs say `spellCheck`, WebView2 says `spellcheck`.
    fn is(&self, name: &str) -> bool {
        self.name.eq_ignore_ascii_case(name)
    }

    fn read(item: &ICoreWebView2ContextMenuItem) -> Result<Item> {
        let mut name = PWSTR::null();
        let mut kind = SEPARATOR;
        let mut enabled = BOOL::default();
        // SAFETY: as in `filter`; `take_pwstr` frees the name.
        unsafe {
            item.Name(&mut name)?;
            item.Kind(&mut kind)?;
            item.IsEnabled(&mut enabled)?;
        }
        Ok(Item {
            name: take_pwstr(name),
            separator: kind == SEPARATOR,
            enabled: enabled.as_bool(),
        })
    }
}

/// Which items stay: the useful ones, and a separator only between two of them. None at all when
/// everything left would be greyed out.
fn kept(items: &[Item], links_out: bool) -> Vec<bool> {
    let useful = |item: &Item| {
        !item.separator
            && (KEPT.iter().any(|name| item.is(name)) || (links_out && item.is(COPY_LINK)))
    };
    let mut keep = vec![false; items.len()];
    if !items.iter().any(|item| item.enabled && useful(item)) {
        return keep;
    }
    let mut any = false;
    let mut separator = None;
    for (i, item) in items.iter().enumerate() {
        if item.separator {
            separator = any.then_some(i);
        } else if useful(item) {
            if let Some(before) = separator.take() {
                keep[before] = true;
            }
            keep[i] = true;
            any = true;
        }
    }
    keep
}

fn let_through(event: &ICoreWebView2AcceleratorKeyPressedEventArgs) -> Result<()> {
    let mut key = 0;
    // SAFETY: WebView2's own event, for the length of this call.
    unsafe { event.VirtualKey(&mut key)? };
    // SAFETY: only reads the keyboard's state as of the message being handled.
    let down = |vk: u16| unsafe { GetKeyState(vk.into()) } < 0;
    let held = Held {
        ctrl: down(VK_CONTROL),
        shift: down(VK_SHIFT),
        alt: down(VK_MENU),
    };
    if stays(key, held, cfg!(debug_assertions)) {
        let event: ICoreWebView2AcceleratorKeyPressedEventArgs2 = event.cast()?;
        // SAFETY: as above.
        unsafe { event.SetIsBrowserAcceleratorKeyEnabled(true)? };
    }
    Ok(())
}

#[derive(Clone, Copy, Default)]
struct Held {
    ctrl: bool,
    shift: bool,
    alt: bool,
}

/// The browser's keys that still work: find on the page everywhere, and F12 in a developer build.
/// Tauri has a script of its own for Ctrl+Shift+I, in debug builds only. Ctrl+Shift+C, the inspector's
/// other key, copies in a terminal.
fn stays(key: u32, held: Held, developer: bool) -> bool {
    let Held { ctrl, shift, alt } = held;
    if alt {
        return false;
    }
    let is = |vk: u16| key == u32::from(vk);
    let find = (key == u32::from(b'F') && ctrl && !shift) || (is(VK_F3) && !ctrl);
    let inspect = is(VK_F12) && !ctrl && !shift;
    find || (developer && inspect)
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::VK_F5;

    /// `-` is a separator, and `!` marks a greyed-out item.
    fn left(menu: &str, links_out: bool) -> String {
        let items: Vec<Item> = menu
            .split(' ')
            .map(|name| Item {
                name: name.trim_start_matches('!').replace('-', ""),
                separator: name == "-",
                enabled: !name.starts_with('!'),
            })
            .collect();
        let keep = kept(&items, links_out);
        let left = menu.split(' ').zip(keep).filter(|(_, keep)| *keep);
        left.map(|(name, _)| name).collect::<Vec<_>>().join(" ")
    }

    /// The menus as WebView2 159 fills them.
    #[test]
    fn only_what_an_app_has_use_for_is_left_in_the_menu() {
        let rest = "- moreTools - inspectElement";
        let menu = |own: &str, links_out| left(&format!("{own} {rest}"), links_out);
        let page = "!back forward reload - saveAs print";
        let link = "openLinkInNewWindow - saveLinkAs copyLinkLocation";
        let word = "spellcheck spellcheck - cut copy paste pasteAndMatchStyle";
        let text = "emoji - undo !redo - !cut !copy paste pasteAndMatchStyle selectAll - other";
        assert_eq!(menu(page, false), "");
        assert_eq!(menu(link, false), "");
        assert_eq!(menu(link, true), "copyLinkLocation");
        assert_eq!(menu("saveImageAs copyImage", false), "");
        assert_eq!(menu(word, false), "spellcheck spellcheck - cut copy paste");
        assert_eq!(menu(text, false), "!cut !copy paste selectAll");
        assert_eq!(menu("!cut !copy !paste", false), "");
        assert_eq!(menu("spellCheck", false), "spellCheck");
    }

    #[test]
    fn only_a_developer_build_opens_the_inspector() {
        let ctrl = Held {
            ctrl: true,
            ..Held::default()
        };
        let ctrl_shift = Held {
            shift: true,
            ..ctrl
        };
        let both = |key: u32, held| (stays(key, held, false), stays(key, held, true));
        let letter = |c: u8| u32::from(c);
        assert_eq!(both(VK_F12.into(), Held::default()), (false, true));
        assert_eq!(both(letter(b'C'), ctrl_shift), (false, false));
        assert_eq!(both(letter(b'F'), ctrl), (true, true));
        assert_eq!(both(VK_F3.into(), Held::default()), (true, true));
        for key in *b"PRS" {
            assert_eq!(both(letter(key), ctrl), (false, false));
        }
        assert_eq!(both(VK_F5.into(), Held::default()), (false, false));
    }
}
