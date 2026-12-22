//! The icon in the tray and its menu. Linux: StatusNotifierItem over D-Bus (ksni), which KDE and
//! most desktops show (GNOME with its AppIndicator extension). Windows and macOS: the system's own
//! (tray-icon).

use std::sync::Arc;

use tokio::sync::mpsc::UnboundedSender;

use crate::agent::Agent;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Item {
    Show,
    OpenHub,
    Browser,
    SyncOpen,
    SyncNow,
    Drive,
    Connected,
    Quit,
}

/// What the menu shows right now.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Look {
    pub line: String,
    pub sync_line: String,
    pub connected: bool,
    pub set_up: bool,
    pub drive_supported: bool,
    pub drive_mounted: bool,
    pub drive_enabled: bool,
}

pub fn look(agent: &Agent) -> Look {
    let state = agent.state();
    Look {
        line: Agent::status_line(&state),
        sync_line: if state.sync.line.is_empty() { "No sync folder yet".into() } else { state.sync.line.clone() },
        connected: state.connected && state.set_up,
        set_up: state.set_up,
        drive_supported: state.drive_supported,
        drive_mounted: state.status.drive,
        drive_enabled: state.set_up && state.status.state == "ok",
    }
}

/// The menu, top to bottom: `None` is a separator. (label, choice, enabled, checkbox)
type Row = Option<(String, Option<Item>, bool, Option<bool>)>;

fn menu(look: &Look) -> Vec<Row> {
    let row = |label: &str, item: Item| -> Row { Some((label.to_string(), Some(item), true, None)) };
    let note = |label: &str| -> Row { Some((label.to_string(), None, false, None)) };
    // "Show AlvaOS" first: on Linux some desktops open this menu on every click.
    let mut rows = vec![
        row("Show AlvaOS", Item::Show),
        None,
        note(&look.line),
        note(&look.sync_line),
        None,
        row("Open the Hub apps", Item::OpenHub),
        row("Open in the browser", Item::Browser),
        row("Open the sync folder", Item::SyncOpen),
        row("Sync now", Item::SyncNow),
    ];
    if look.drive_supported {
        let label = if look.drive_mounted { "Remove the Files drive" } else { "Show Files as a drive" };
        rows.push(Some((label.into(), Some(Item::Drive), look.drive_enabled, None)));
    }
    rows.extend([
        None,
        Some(("Connected to the NAS".into(), Some(Item::Connected), look.set_up, Some(look.connected))),
        None,
        row("Quit AlvaOS", Item::Quit),
    ]);
    rows
}

fn icon() -> egui::IconData {
    eframe::icon_data::from_png_bytes(include_bytes!("../icons/tray.png")).expect("the tray icon")
}

#[cfg(target_os = "linux")]
mod system {
    use super::*;
    use ksni::menu::{CheckmarkItem, StandardItem};
    use ksni::{MenuItem, TrayMethods};

    struct Tray {
        look: Look,
        clicks: UnboundedSender<Item>,
    }

    impl ksni::Tray for Tray {
        fn id(&self) -> String {
            "alvaos".into()
        }
        fn title(&self) -> String {
            "AlvaOS".into()
        }
        fn icon_pixmap(&self) -> Vec<ksni::Icon> {
            let image = icon();
            // ARGB, as the protocol asks.
            let data = image.rgba.as_chunks::<4>().0.iter().flat_map(|p| [p[3], p[0], p[1], p[2]]).collect();
            vec![ksni::Icon { width: image.width as i32, height: image.height as i32, data }]
        }
        fn tool_tip(&self) -> ksni::ToolTip {
            ksni::ToolTip { title: format!("AlvaOS · {}", self.look.line), ..Default::default() }
        }
        fn activate(&mut self, _x: i32, _y: i32) {
            let _ = self.clicks.send(Item::Show);
        }
        fn menu(&self) -> Vec<MenuItem<Self>> {
            menu(&self.look)
                .into_iter()
                .map(|row| match row {
                    None => MenuItem::Separator,
                    Some((label, item, enabled, Some(checked))) => CheckmarkItem {
                        label: label.replace('_', "__"),
                        enabled,
                        checked,
                        activate: Box::new(move |t: &mut Self| {
                            if let Some(item) = item {
                                let _ = t.clicks.send(item);
                            }
                        }),
                        ..Default::default()
                    }
                    .into(),
                    Some((label, item, enabled, None)) => StandardItem {
                        // An underscore would mark the next letter as the shortcut.
                        label: label.replace('_', "__"),
                        enabled,
                        activate: Box::new(move |t: &mut Self| {
                            if let Some(item) = item {
                                let _ = t.clicks.send(item);
                            }
                        }),
                        ..Default::default()
                    }
                    .into(),
                })
                .collect()
        }
    }

    pub fn run(runtime: &tokio::runtime::Runtime, agent: Arc<Agent>, clicks: UnboundedSender<Item>) {
        runtime.block_on(async {
            let tray = Tray { look: look(&agent), clicks };
            // Also when the panel is not there yet (started at login); inside a Flatpak no bus name of our own.
            let handle = tray.disable_dbus_name(crate::platform::flatpak()).assume_sni_available(true).spawn().await;
            let handle = match handle {
                Ok(handle) => Some(handle),
                Err(err) => {
                    eprintln!("no tray icon: {err}");
                    None
                }
            };
            let mut changes = agent.subscribe();
            loop {
                if changes.changed().await.is_err() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                changes.borrow_and_update();
                let next = look(&agent);
                if let Some(handle) = &handle {
                    handle.update(|t| if t.look != next { t.look = next }).await;
                }
            }
        });
    }
}

#[cfg(any(windows, target_os = "macos"))]
mod system {
    use super::*;
    use std::sync::Mutex;
    use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
    use tray_icon::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

    const ITEMS: [(Item, &str); 8] = [
        (Item::Show, "show"), (Item::OpenHub, "open"), (Item::Browser, "browser"), (Item::SyncOpen, "sync-open"),
        (Item::SyncNow, "sync-now"), (Item::Drive, "drive"), (Item::Connected, "connected"), (Item::Quit, "quit"),
    ];

    fn build(look: &Look) -> Menu {
        let out = Menu::new();
        for row in menu(look) {
            let _ = match row {
                None => out.append(&PredefinedMenuItem::separator()),
                Some((label, item, enabled, checked)) => {
                    let id = ITEMS.iter().find(|(i, _)| Some(*i) == item).map(|(_, id)| *id).unwrap_or("note");
                    // "&" marks a shortcut letter in Windows' menus.
                    let label = label.replace('&', "&&");
                    match checked {
                        Some(on) => out.append(&CheckMenuItem::with_id(id, label, enabled, on, None)),
                        None => out.append(&MenuItem::with_id(id, label, enabled, None)),
                    }
                }
            };
        }
        out
    }

    fn create(look: &Look) -> Option<TrayIcon> {
        let image = icon();
        let icon = tray_icon::Icon::from_rgba(image.rgba, image.width, image.height).ok()?;
        TrayIconBuilder::new()
            .with_icon(icon)
            .with_tooltip(format!("AlvaOS · {}", look.line))
            .with_menu(Box::new(build(look)))
            .with_menu_on_left_click(false)
            .build()
            .map_err(|e| eprintln!("no tray icon: {e}"))
            .ok()
    }

    fn update(tray: &TrayIcon, look: &Look) {
        tray.set_menu(Some(Box::new(build(look))));
        let _ = tray.set_tooltip(Some(format!("AlvaOS · {}", look.line)));
    }

    fn listen(clicks: UnboundedSender<Item>) {
        let menu_clicks = clicks.clone();
        MenuEvent::set_event_handler(Some(std::sync::Arc::new(move |event: MenuEvent| {
            if let Some((item, _)) = ITEMS.iter().find(|(_, id)| *id == event.id().as_ref()) {
                let _ = menu_clicks.send(*item);
            }
        })));
        TrayIconEvent::set_event_handler(Some(move |event: TrayIconEvent| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                let _ = clicks.send(Item::Show);
            }
        }));
    }

    /// The newest look, left for the tray's thread; `wake` gets it moving.
    fn follow(runtime: &tokio::runtime::Runtime, agent: Arc<Agent>, wake: impl Fn() + Send + 'static) -> Arc<Mutex<Option<Look>>> {
        let next: Arc<Mutex<Option<Look>>> = Arc::default();
        let slot = next.clone();
        runtime.spawn(async move {
            let mut changes = agent.subscribe();
            let mut shown = None;
            loop {
                let look = look(&agent);
                if shown.as_ref() != Some(&look) {
                    shown = Some(look.clone());
                    *slot.lock().unwrap() = Some(look);
                    wake();
                }
                if changes.changed().await.is_err() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                changes.borrow_and_update();
            }
        });
        next
    }

    #[cfg(windows)]
    pub fn run(runtime: &tokio::runtime::Runtime, agent: Arc<Agent>, clicks: UnboundedSender<Item>) {
        use windows_sys::Win32::System::Threading::GetCurrentThreadId;
        use windows_sys::Win32::UI::WindowsAndMessaging::{DispatchMessageW, GetMessageW, PeekMessageW, PostThreadMessageW, TranslateMessage, MSG, PM_NOREMOVE, WM_APP};

        listen(clicks);
        let tray = create(&look(&agent));
        // SAFETY: plain Win32 message calls with a zeroed MSG that they fill.
        unsafe {
            let thread = GetCurrentThreadId();
            let mut message: MSG = std::mem::zeroed();
            PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_NOREMOVE); // the queue exists before anything is posted
            let next = follow(runtime, agent, move || {
                PostThreadMessageW(thread, WM_APP, 0, 0);
            });
            while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
                if let (Some(tray), Some(look)) = (&tray, next.lock().unwrap().take()) {
                    update(tray, &look);
                }
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
    }

    #[cfg(target_os = "macos")]
    pub fn run(runtime: &tokio::runtime::Runtime, agent: Arc<Agent>, clicks: UnboundedSender<Item>) {
        use winit::application::ApplicationHandler;
        use winit::event_loop::{ActiveEventLoop, EventLoop};
        use winit::platform::macos::{ActivationPolicy, EventLoopBuilderExtMacOS};

        struct App {
            tray: Option<TrayIcon>,
            first: Look,
            next: Arc<Mutex<Option<Look>>>,
        }
        impl ApplicationHandler for App {
            fn resumed(&mut self, _: &ActiveEventLoop) {
                if self.tray.is_none() {
                    self.tray = create(&self.first);
                }
            }
            fn window_event(&mut self, _: &ActiveEventLoop, _: winit::window::WindowId, _: winit::event::WindowEvent) {}
            fn user_event(&mut self, _: &ActiveEventLoop, _: ()) {
                if let (Some(tray), Some(look)) = (&self.tray, self.next.lock().unwrap().take()) {
                    update(tray, &look);
                }
            }
        }

        listen(clicks);
        // In the menu bar only: no icon in the Dock for the background app.
        let events = EventLoop::with_user_event().with_activation_policy(ActivationPolicy::Accessory).build().expect("an event loop");
        let proxy = events.create_proxy();
        let first = look(&agent);
        let next = follow(runtime, agent, move || {
            let _ = proxy.send_event(());
        });
        let _ = events.run_app(&mut App { tray: None, first, next });
    }
}

pub use system::run;
