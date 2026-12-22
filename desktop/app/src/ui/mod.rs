//! The window (a process of its own, `alvaos --window`): it shows what the background app says and
//! asks it to do things. It draws only when something changed, and does no work of its own.

mod pages;
mod theme;
mod widgets;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use eframe::egui;
use serde_json::Value;

use crate::ipc::{self, Connect, Envelope, Message, Request, State};

/// What comes in from the connection and from dialogs of the system.
enum Incoming {
    Message(Message),
    /// The background app is gone.
    Gone,
    /// A folder chosen in the system's dialog.
    Picked(Option<PathBuf>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Page {
    Welcome,
    Connect,
    Choose,
    SyncPick,
    Done,
    Home,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Way {
    Link,
    Code,
    Password,
}

/// What an answer is for.
#[derive(Debug, Clone)]
enum Pending {
    ParseLink,
    Connect,
    Choose,
    Shares,
    Folders(Vec<String>),
    AddSync,
    /// Nothing to show but a problem, or this line when it worked.
    Plain(Option<String>),
    /// "Free up space": how much.
    Free,
    Drive(bool),
}

enum Dialog {
    Settings,
    AddFolder,
    Folder { id: String, exclude: String, keep: String },
    SignOut,
    StopSync(String),
}

struct Share {
    name: String,
    read_only: bool,
}

/// Choosing a folder of the NAS, and where it goes on this computer.
#[derive(Default)]
struct Picker {
    shares: Option<Vec<Share>>,
    share: Option<usize>,
    path: Vec<String>,
    folders: Option<Vec<String>>,
    local: Option<PathBuf>,
    on_demand: bool,
}

struct Window {
    requests: tokio::sync::mpsc::UnboundedSender<Envelope>,
    incoming: mpsc::Receiver<Incoming>,
    /// For dialogs of the system, which answer from their own thread.
    notify: mpsc::Sender<Incoming>,
    ctx: egui::Context,
    logo: egui::TextureHandle,

    state: Option<State>,
    page: Page,
    /// In the steps of setting up: the state does not move the page.
    in_setup: bool,
    next_id: u64,
    pending: HashMap<u64, Pending>,
    dialog: Option<Dialog>,
    toast: Option<(String, Instant)>,
    /// A problem of the page or dialog in front.
    error: String,

    way: Way,
    link_text: String,
    /// What the pasted link says, under the field.
    link_found: Option<String>,
    code: String,
    address: String,
    name: String,
    password: String,
    two_step: String,
    needs_code: bool,

    want_window: bool,
    want_sync: bool,
    want_drive: bool,
    want_autostart: bool,
    picker: Picker,
    /// How high the page came out, to check that a step fits.
    content_height: f32,
    fitted: bool,
}

impl Window {
    fn ask(&mut self, request: Request, pending: Pending) {
        self.next_id += 1;
        let id = self.next_id;
        self.pending.insert(id, pending);
        let _ = self.requests.send(Envelope { id, request });
    }

    fn plain(&mut self, request: Request) {
        self.ask(request, Pending::Plain(None));
    }

    fn busy(&self, what: fn(&Pending) -> bool) -> bool {
        self.pending.values().any(what)
    }

    fn say(&mut self, text: impl Into<String>) {
        self.toast = Some((text.into(), Instant::now()));
        self.ctx.request_repaint_after(Duration::from_secs(4));
    }

    fn state(&self) -> State {
        self.state.clone().unwrap_or_default()
    }

    fn open(&mut self, dialog: Dialog) {
        self.error.clear();
        if matches!(dialog, Dialog::AddFolder) {
            self.start_picker();
        }
        self.dialog = Some(dialog);
    }

    fn start_picker(&mut self) {
        self.picker = Picker::default();
        self.ask(Request::RemoteShares, Pending::Shares);
    }

    fn list_folders(&mut self) {
        let Some(share) = self.picker.share.and_then(|i| self.picker.shares.as_ref()?.get(i)).map(|s| s.name.clone()) else { return };
        self.picker.folders = None;
        let path = self.picker.path.clone();
        self.ask(Request::RemoteFolders { share, path: path.join("/") }, Pending::Folders(path));
    }

    /// The folder chosen in the picker, and where it goes; `None` while at the list of shares.
    fn chosen(&self) -> Option<(Request, PathBuf)> {
        let share = self.picker.shares.as_ref()?.get(self.picker.share?)?;
        let sync = self.state.as_ref().map(|s| &s.sync);
        let place = self.picker.local.clone().unwrap_or_else(|| {
            let mut p = sync.map(|s| s.root.clone()).unwrap_or_default().join(&share.name);
            p.extend(&self.picker.path);
            p
        });
        let on_demand = sync.is_some_and(|s| s.on_demand_supported && (s.on_demand_forced || self.picker.on_demand));
        let request = Request::AddSync {
            share: share.name.clone(),
            folder: self.picker.path.join("/"),
            read_only: share.read_only,
            local: self.picker.local.clone(),
            on_demand,
        };
        Some((request, place))
    }

    /// The system's folder dialog, on a thread of its own: the window goes on drawing meanwhile.
    fn pick_local(&self) {
        let (notify, ctx) = (self.notify.clone(), self.ctx.clone());
        let start = self.state.as_ref().map(|s| s.sync.root.clone()).unwrap_or_default();
        std::thread::spawn(move || {
            let chosen = rfd::FileDialog::new().set_directory(start).set_title("Where should it be kept?").pick_folder();
            let _ = notify.send(Incoming::Picked(chosen));
            ctx.request_repaint();
        });
    }

    // ── What comes in ────────────────────────────────────────────────────

    fn receive(&mut self) {
        while let Ok(incoming) = self.incoming.try_recv() {
            match incoming {
                Incoming::Message(Message::State { state }) => self.apply(*state),
                Incoming::Message(Message::Reply { id, ok, error }) => {
                    if let Some(pending) = self.pending.remove(&id) {
                        match error {
                            Some(error) => self.failed(pending, error),
                            None => self.answered(pending, ok.unwrap_or_default()),
                        }
                    }
                }
                Incoming::Message(Message::Focus) => {
                    self.ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
                    self.ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                }
                Incoming::Message(Message::Quit) | Incoming::Gone => self.ctx.send_viewport_cmd(egui::ViewportCommand::Close),
                Incoming::Picked(path) => self.picker.local = path.or(self.picker.local.take()),
            }
        }
    }

    fn apply(&mut self, state: State) {
        let first = self.state.is_none();
        if !state.set_up {
            // Signed out (or nothing yet): the steps, with why if there is one.
            let signed_out = !state.status.message.is_empty() && state.status.state == "signed_out";
            if signed_out {
                self.page = Page::Connect;
                self.dialog = None;
                self.in_setup = false;
            } else if !matches!(self.page, Page::Welcome | Page::Connect) && !self.in_setup {
                self.page = Page::Welcome;
                self.dialog = None;
            }
        } else if !self.in_setup {
            self.page = Page::Home;
        }
        // A folder removed elsewhere closes its dialog.
        if let Some(Dialog::Folder { id, .. } | Dialog::StopSync(id)) = &self.dialog {
            if !state.sync.folders.iter().any(|f| &f.id == id) {
                self.dialog = None;
            }
        }
        if first && state.set_up {
            self.want_window = state.use_window;
            self.want_autostart = state.autostart;
        }
        self.state = Some(state);
    }

    fn failed(&mut self, pending: Pending, error: String) {
        match pending {
            Pending::ParseLink => self.link_found = None,
            Pending::Connect => {
                self.in_setup = false;
                if error == "needs_code" {
                    self.needs_code = true;
                    self.error = "Enter the code of your two-step sign-in.".into();
                } else {
                    self.error = error;
                }
            }
            Pending::Choose | Pending::Shares | Pending::Folders(_) | Pending::AddSync => self.error = error,
            Pending::Plain(_) | Pending::Free | Pending::Drive(_) => {
                if self.dialog.is_some() {
                    self.error = error;
                } else {
                    self.say(error);
                }
            }
        }
    }

    fn answered(&mut self, pending: Pending, value: Value) {
        match pending {
            Pending::ParseLink => {
                let who = value["user"].as_str().filter(|u| !u.is_empty()).unwrap_or("you").to_string();
                let nas = value["nas"].as_str().filter(|n| !n.is_empty()).map(|n| format!(" on {n}")).unwrap_or_default();
                let away = if value["away"] == true { "works from anywhere" } else { "at home only" };
                self.link_found = Some(format!("A link for {who}{nas}, {away}."));
            }
            Pending::Connect => {
                let state = self.state();
                self.password.clear();
                self.two_step.clear();
                self.want_window = state.use_window;
                self.want_autostart = state.autostart;
                self.want_sync = true;
                self.want_drive = state.drive_supported && state.use_drive;
                self.error.clear();
                self.page = Page::Choose;
            }
            Pending::Choose => {
                if self.want_sync {
                    self.page = Page::SyncPick;
                    self.start_picker();
                } else {
                    self.page = Page::Done;
                }
            }
            Pending::Shares => {
                let shares = value.as_array().map(|a| {
                    a.iter()
                        .filter_map(|s| Some(Share { name: s["name"].as_str()?.to_string(), read_only: s["access"] == "read" }))
                        .collect()
                });
                self.picker.shares = Some(shares.unwrap_or_default());
            }
            Pending::Folders(path) => {
                if path == self.picker.path {
                    self.picker.folders = Some(serde_json::from_value(value).unwrap_or_default());
                }
            }
            Pending::AddSync => {
                if self.page == Page::SyncPick {
                    self.page = Page::Done;
                } else {
                    self.dialog = None;
                    self.say("Added. The first round starts in a moment.");
                }
                self.error.clear();
            }
            Pending::Plain(line) => {
                if let Some(line) = line {
                    self.say(line);
                }
            }
            Pending::Free => self.say(format!("Freed {}. Files are fetched again when you open them.", value.as_str().unwrap_or("space"))),
            Pending::Drive(on) => {
                let place = value.as_str().unwrap_or_default();
                self.say(if !on {
                    "The drive is removed.".to_string()
                } else if place.is_empty() {
                    "Files is a drive now.".to_string()
                } else {
                    format!("Files is a drive now: {place}")
                });
            }
        }
    }

    // ── What the person does ─────────────────────────────────────────────

    fn connect(&mut self) {
        if self.busy(|p| matches!(p, Pending::Connect)) {
            return;
        }
        let how = match self.way {
            Way::Link => Connect::Link { text: self.link_text.clone() },
            Way::Code => Connect::Code { code: self.code.clone(), address: self.address.clone() },
            Way::Password => Connect::Password {
                address: self.address.clone(),
                user: self.name.clone(),
                password: self.password.clone(),
                code: self.two_step.clone(),
            },
        };
        self.error.clear();
        self.in_setup = true;
        self.ask(Request::Connect { how }, Pending::Connect);
    }
}

impl eframe::App for Window {
    fn logic(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.receive();
        self.fit_screen(ctx);
    }

    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        pages::draw(self, ui);
    }
}

/// The connection to the background app: its messages come in (and wake the window), requests go out.
fn link_up(dir: PathBuf, ctx: egui::Context, incoming: mpsc::Sender<Incoming>, mut requests: tokio::sync::mpsc::UnboundedReceiver<Envelope>) {
    std::thread::spawn(move || {
        let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return };
        runtime.block_on(async {
            let (mut reader, mut writer) = match connect(&dir).await {
                Ok(pair) => pair,
                Err(err) => {
                    eprintln!("{err:#}");
                    let _ = incoming.send(Incoming::Gone);
                    ctx.request_repaint();
                    return;
                }
            };
            let out = async {
                let _ = writer.write(&Envelope { id: 0, request: Request::Subscribe }).await;
                while let Some(envelope) = requests.recv().await {
                    if writer.write(&envelope).await.is_err() {
                        break;
                    }
                }
            };
            let back = async {
                while let Ok(message) = reader.read::<Message>().await {
                    if incoming.send(Incoming::Message(message)).is_err() {
                        break;
                    }
                    ctx.request_repaint();
                }
            };
            tokio::select! { _ = out => {}, _ = back => {} }
            let _ = incoming.send(Incoming::Gone);
            ctx.request_repaint();
        });
    });
}

async fn connect(dir: &Path) -> anyhow::Result<(ipc::Reader, ipc::Writer)> {
    let mut last = None;
    for _ in 0..30 {
        match ipc::connect(dir).await {
            Ok(pair) => return Ok(pair),
            Err(err) => last = Some(err),
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err(last.expect("tried"))
}

fn start(cc: &eframe::CreationContext<'_>, dir: PathBuf) -> Window {
    let ctx = cc.egui_ctx.clone();
    theme::apply(&ctx);
    match std::env::var("ALVAOS_THEME").as_deref() {
        // For screenshots and testing.
        Ok("light") => ctx.set_theme(egui::ThemePreference::Light),
        Ok("dark") => ctx.set_theme(egui::ThemePreference::Dark),
        _ => {
            ctx.set_theme(egui::ThemePreference::System);
            #[cfg(target_os = "linux")]
            theme::follow_system(ctx.clone());
        }
    }
    let (requests, outgoing) = tokio::sync::mpsc::unbounded_channel();
    let (notify, incoming) = mpsc::channel();
    link_up(dir, ctx.clone(), notify.clone(), outgoing);
    Window::new(ctx, requests, incoming, notify)
}

impl Window {
    /// Small screens with large display scaling are lower than the window: it is made to fit,
    /// once, leaving room for the task bar and the title bar.
    fn fit_screen(&mut self, ctx: &egui::Context) {
        let (screen, window) = ctx.input(|i| (i.viewport().monitor_size, i.viewport().inner_rect));
        let (Some(screen), Some(window), false) = (screen, window, self.fitted) else { return };
        self.fitted = true;
        let room = screen.y - 80.0;
        if window.height() > room {
            ctx.send_viewport_cmd(egui::ViewportCommand::InnerSize(egui::vec2(window.width(), room)));
            ctx.send_viewport_cmd(egui::ViewportCommand::OuterPosition(egui::pos2((screen.x - window.width()) / 2.0, 0.0)));
        }
    }

    fn new(
        ctx: egui::Context,
        requests: tokio::sync::mpsc::UnboundedSender<Envelope>,
        incoming: mpsc::Receiver<Incoming>,
        notify: mpsc::Sender<Incoming>,
    ) -> Self {
        let image = eframe::icon_data::from_png_bytes(include_bytes!("../../icons/logo.png")).expect("the logo");
        let logo = ctx.load_texture(
            "logo",
            egui::ColorImage::from_rgba_unmultiplied([image.width as usize, image.height as usize], &image.rgba),
            egui::TextureOptions::LINEAR,
        );
    Window {
        requests,
        incoming,
        notify,
        ctx,
        logo,
        state: None,
        page: Page::Welcome,
        in_setup: false,
        next_id: 0,
        pending: HashMap::new(),
        dialog: None,
        toast: None,
        error: String::new(),
        way: Way::Link,
        link_text: String::new(),
        link_found: None,
        code: String::new(),
        address: String::new(),
        name: String::new(),
        password: String::new(),
        two_step: String::new(),
        needs_code: false,
        want_window: true,
        want_sync: true,
        want_drive: false,
        want_autostart: true,
        picker: Picker::default(),
        content_height: 0.0,
        fitted: false,
    }
    }
}

/// Runs the window until it is closed.
pub fn run(dir: &Path) -> eframe::Result {
    let icon = eframe::icon_data::from_png_bytes(include_bytes!("../../icons/128x128.png")).expect("the window icon");
    // Matches the installed .desktop file, so the taskbar shows the right name and icon.
    let app_id = if crate::platform::flatpak() { "uk.timserver.alvaos.desktop" } else { "AlvaOS" };
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("AlvaOS")
            .with_app_id(app_id)
            .with_icon(icon)
            .with_inner_size([460.0, 640.0])
            .with_min_inner_size([380.0, 440.0]),
        #[cfg(windows)]
        renderer: eframe::Renderer::Wgpu,
        ..Default::default()
    };
    let dir = dir.to_path_buf();
    eframe::run_native("AlvaOS", options, Box::new(move |cc| Ok(Box::new(start(cc, dir)))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::{Folder, SyncState};

    /// The window on a 1366×768 screen at 150 % scaling, less the task bar and the title bar.
    const SMALL: egui::Vec2 = egui::vec2(460.0, 450.0);

    fn height(page: Page, set: impl FnOnce(&mut Window)) -> f32 {
        let ctx = egui::Context::default();
        theme::apply(&ctx);
        let (requests, _out) = tokio::sync::mpsc::unbounded_channel();
        let (notify, incoming) = mpsc::channel();
        let mut w = Window::new(ctx.clone(), requests, incoming, notify);
        w.page = page;
        w.state = Some(State {
            set_up: true,
            nas: "cygnus".into(),
            user: "anna".into(),
            link: true,
            use_window: true,
            autostart: true,
            drive_supported: true,
            platform: "windows".into(),
            sync: SyncState { root: "C:\\Users\\anna\\AlvaOS".into(), on_demand_supported: true, ..Default::default() },
            ..Default::default()
        });
        set(&mut w);
        for _ in 0..3 {
            let input = egui::RawInput { screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, SMALL)), ..Default::default() };
            let mut out = ctx.run_ui(input, |ui| pages::draw(&mut w, ui));
            out.textures_delta.clear(); // nothing paints it
        }
        w.content_height
    }

    fn shares(w: &mut Window) {
        w.picker.shares = Some((0..12).map(|i| Share { name: format!("Share {i}"), read_only: i % 3 == 0 }).collect());
    }

    #[test]
    fn every_step_of_setting_up_fits_without_scrolling() {
        let mut steps = vec![("welcome", height(Page::Welcome, |_| {}))];
        for (name, way) in [("link", Way::Link), ("code", Way::Code), ("password", Way::Password)] {
            steps.push((name, height(Page::Connect, |w| {
                w.way = way;
                w.needs_code = true;
                w.link_found = Some("A link for anna on cygnus, works from anywhere.".into());
                w.error = "Type the address of the NAS, as in the browser (like 192.168.1.20:8090).".into();
            })));
        }
        steps.push(("choose", height(Page::Choose, |w| w.error = "That did not work.".into())));
        steps.push(("shares", height(Page::SyncPick, shares)));
        steps.push(("folder", height(Page::SyncPick, |w| {
            shares(w);
            w.picker.share = Some(1);
            w.picker.path = vec!["Photos".into(), "Holidays".into()];
            w.picker.folders = Some((0..30).map(|i| format!("Folder {i}")).collect());
        })));
        steps.push(("done", height(Page::Done, |w| {
            let state = w.state.as_mut().unwrap();
            state.use_drive = true;
            state.sync.folders = vec![Folder { label: "Family › Photos".into(), local: "C:\\Users\\anna\\AlvaOS\\Family\\Photos".into(), ..Default::default() }];
        })));
        let high: Vec<_> = steps.iter().filter(|(_, h)| *h > SMALL.y || *h == 0.0).collect();
        assert!(high.is_empty(), "too high for {}: {high:?} (all: {steps:?})", SMALL.y);
    }
}
