//! The pages and dialogs.

use eframe::egui::{self, Align, Id, Key, Layout, RichText, Vec2};

use super::theme::{palette, strong};
use super::widgets::*;
use super::{Dialog, Page, Pending, Way, Window};
use crate::ipc::{Folder, Request, State};

/// Narrower than this the content fills the window.
const WIDTH: f32 = 440.0;

pub fn draw(w: &mut Window, ui: &mut egui::Ui) {
    egui::CentralPanel::default().frame(egui::Frame::central_panel(ui.style()).inner_margin(0)).show(ui, |ui| {
        let page = egui::ScrollArea::vertical().auto_shrink(false).show(ui, |ui| {
            let side = ((ui.available_width() - WIDTH) / 2.0).max(16.0);
            egui::Frame::new().inner_margin(egui::Margin::symmetric(side as i8, 16)).show(ui, |ui| {
                ui.set_width(ui.available_width());
                if w.state.is_none() {
                    ui.add_space(120.0);
                    ui.vertical_centered(|ui| ui.spinner());
                    return;
                }
                match w.page {
                    Page::Welcome => welcome(w, ui),
                    Page::Connect => connect(w, ui),
                    Page::Choose => choose(w, ui),
                    Page::SyncPick => sync_pick(w, ui),
                    Page::Done => done(w, ui),
                    Page::Home => home(w, ui),
                }
            });
        });
        w.content_height = page.content_size.y;
    });
    dialogs(w, ui.ctx());
    toast(w, ui.ctx());
}

/// A folder of this computer as people write it: `~/AlvaOS/…`.
fn pretty(path: &std::path::Path) -> String {
    match dirs::home_dir().and_then(|home| path.strip_prefix(home).ok().map(|rest| rest.to_path_buf())) {
        Some(rest) if cfg!(not(windows)) => format!("~/{}", rest.display()),
        _ => path.display().to_string(),
    }
}

/// How high the window is: small screens and large display scaling leave about 450.
fn window_height(ui: &egui::Ui) -> f32 {
    ui.ctx().content_rect().height()
}

fn logo(w: &Window, ui: &mut egui::Ui, size: f32) {
    ui.add(egui::Image::new((w.logo.id(), Vec2::splat(size))).alt_text("AlvaOS"));
}

fn error(w: &Window, ui: &mut egui::Ui) {
    if !w.error.is_empty() {
        let color = palette(ui).danger;
        ui.add(egui::Label::new(RichText::new(&w.error).color(color)).wrap());
    }
}

// ── Setting up ────────────────────────────────────────────────────────────────

fn welcome(w: &mut Window, ui: &mut egui::Ui) {
    ui.add_space(((window_height(ui) - 370.0) / 2.0).clamp(8.0, 70.0));
    ui.vertical_centered(|ui| {
        logo(w, ui, 96.0);
        ui.add_space(12.0);
        title(ui, "Welcome to AlvaOS");
        ui.add_space(4.0);
        muted(ui, "Your NAS on this computer, at home and away.");
        ui.add_space(20.0);
        if primary(ui, "Get started", true, Some(220.0)).clicked() {
            w.page = Page::Connect;
        }
    });
}

fn field(ui: &mut egui::Ui, label: &str, text: &mut String, hint: &str, password: bool) -> egui::Response {
    let name = ui.label(label);
    let edit = egui::TextEdit::singleline(text).hint_text(hint).password(password).desired_width(f32::INFINITY).margin(egui::Margin::symmetric(10, 8));
    ui.add(edit).labelled_by(name.id)
}

fn connect(w: &mut Window, ui: &mut egui::Ui) {
    let state = w.state();
    title(ui, "Connect this computer");
    if w.way != Way::Password {
        muted(ui, "In the Hub of your NAS, open Devices › Connect a computer.");
    }
    if !state.status.message.is_empty() && state.status.state == "signed_out" {
        note(ui, &state.status.message);
    }
    ui.horizontal(|ui| {
        for (way, label) in [(Way::Link, "Paste a link"), (Way::Code, "Type the code"), (Way::Password, "Name and password")] {
            if ui.selectable_label(w.way == way, label).clicked() {
                w.way = way;
                w.error.clear();
            }
        }
    });
    let busy = w.busy(|p| matches!(p, Pending::Connect));
    let mut go = false;
    card(ui, |ui| {
        match w.way {
            Way::Link => {
                let name = ui.label("The link from the Hub");
                let id = Id::unique("link-text");
                let edit = egui::TextEdit::multiline(&mut w.link_text).id(id).hint_text("alvaos://pair?c=…").desired_rows(3).desired_width(f32::INFINITY);
                if ui.add(edit).labelled_by(name.id).changed() {
                    link_changed(w);
                }
                if let Some(found) = w.link_found.clone() {
                    let color = palette(ui).ok;
                    ui.label(RichText::new(found).color(color));
                }
                if secondary(ui, "Paste", true).clicked() {
                    w.link_text.clear();
                    ui.memory_mut(|m| m.request_focus(id));
                    ui.ctx().send_viewport_cmd(egui::ViewportCommand::RequestPaste);
                }
            }
            Way::Code => {
                field(ui, "Code", &mut w.code, "QFR9-YKZK", false);
                field(ui, "Address of the NAS", &mut w.address, "192.168.1.20:8090", false);
                muted(ui, "As in the browser at home. Away from home, use the link.");
            }
            Way::Password => {
                field(ui, "Address of the NAS", &mut w.address, "192.168.1.20:8090", false);
                ui.columns(2, |columns| {
                    field(&mut columns[0], "Name", &mut w.name, "", false);
                    field(&mut columns[1], "Password", &mut w.password, "", true);
                });
                if w.needs_code {
                    field(ui, "Two-step code", &mut w.two_step, "", false);
                }
            }
        }
        // Enter in a one-line field sends; the link's field takes new lines.
        let enter = w.way != Way::Link && ui.input(|i| i.key_pressed(Key::Enter));
        ui.add_space(4.0);
        ui.horizontal(|ui| {
            let label = if w.way == Way::Password { "Sign in" } else { "Connect" };
            go = primary(ui, label, !busy, Some(130.0)).clicked() || enter;
            if busy {
                ui.spinner();
                muted(ui, "Connecting…");
            }
        });
    });
    error(w, ui);
    if go {
        w.connect();
    }
}

/// A link pasted or typed: what it says is shown under the field.
fn link_changed(w: &mut Window) {
    let text = w.link_text.trim().to_string();
    w.link_found = None;
    if !text.is_empty() {
        w.ask(Request::ParseLink { text }, Pending::ParseLink);
    }
}

fn choose(w: &mut Window, ui: &mut egui::Ui) {
    let state = w.state();
    let nas = if state.nas.is_empty() { "your NAS" } else { &state.nas };
    title(ui, &format!("Connected to {nas}"));
    muted(ui, "What do you want on this computer? You can change it later.");
    card(ui, |ui| {
        switch_row(ui, "The Hub in a window", "Files, photos, calendar and chat.", &mut w.want_window, true);
        ui.separator();
        switch_row(ui, "A sync folder", "Folders of the NAS kept here, also offline.", &mut w.want_sync, true);
        ui.separator();
        let drive_text = if !state.drive_supported {
            "Not possible on this computer."
        } else if state.platform == "windows" {
            "A network drive in Explorer. Files up to 50 MB."
        } else {
            "Your shared folders in the file manager."
        };
        switch_row(ui, "Files as a drive", drive_text, &mut w.want_drive, state.drive_supported);
        ui.separator();
        switch_row(ui, "Start with the computer", "Quietly, in the tray.", &mut w.want_autostart, true);
    });
    let busy = w.busy(|p| matches!(p, Pending::Choose));
    if primary(ui, "Continue", !busy, Some(130.0)).clicked() {
        let request = Request::Choose { use_window: w.want_window, use_drive: w.want_drive, autostart: w.want_autostart };
        w.ask(request, Pending::Choose);
    }
    error(w, ui);
}

/// Shares, then the folders in one; where it goes on this computer. True when something is chosen.
fn picker(w: &mut Window, ui: &mut egui::Ui) -> bool {
    let sync = w.state().sync;
    let mut up_to: Option<usize> = None;
    ui.horizontal_wrapped(|ui| {
        if quiet(ui, "Shared folders", w.picker.share.is_some()).clicked() {
            w.picker.share = None;
            w.picker.path.clear();
            w.picker.folders = None;
            w.picker.local = None;
        }
        let share = w.picker.share.and_then(|i| w.picker.shares.as_ref()?.get(i)).map(|s| s.name.clone());
        if let Some(share) = share {
            ui.label("›");
            if quiet(ui, &share, !w.picker.path.is_empty()).clicked() {
                up_to = Some(0);
            }
            for (i, part) in w.picker.path.iter().enumerate() {
                ui.label("›");
                if quiet(ui, part, i + 1 < w.picker.path.len()).clicked() {
                    up_to = Some(i + 1);
                }
            }
        }
    });
    if let Some(n) = up_to {
        w.picker.path.truncate(n);
        w.picker.local = None;
        w.list_folders();
    }
    let mut open_share = None;
    let mut open_folder = None;
    card(ui, |ui| {
        // A long list scrolls in itself, so that the buttons below stay in view.
        let high = (window_height(ui) - 380.0).clamp(80.0, 260.0);
        egui::ScrollArea::vertical().max_height(high).min_scrolled_height(high).auto_shrink([false, true]).show(ui, |ui| {
            if w.picker.share.is_none() {
                match &w.picker.shares {
                    None if w.error.is_empty() => {
                        ui.spinner();
                    }
                    None => {}
                    Some(shares) if shares.is_empty() => {
                        muted(ui, "No shared folders for you on the NAS yet.");
                    }
                    Some(shares) => {
                        for (i, share) in shares.iter().enumerate() {
                            let tail = if share.read_only { "read only  ›" } else { "›" };
                            if list_button(ui, &share.name, tail).clicked() {
                                open_share = Some(i);
                            }
                        }
                    }
                }
            } else {
                match &w.picker.folders {
                    None if w.error.is_empty() => {
                        ui.spinner();
                    }
                    None => {}
                    Some(folders) if folders.is_empty() => {
                        muted(ui, "No folders in here. All of its files are kept.");
                    }
                    Some(folders) => {
                        for name in folders {
                            if list_button(ui, name, "›").clicked() {
                                open_folder = Some(name.clone());
                            }
                        }
                    }
                }
            }
        });
    });
    if let Some(i) = open_share {
        w.picker.share = Some(i);
        w.picker.path.clear();
        w.picker.local = None;
        w.list_folders();
    }
    if let Some(name) = open_folder {
        w.picker.path.push(name);
        w.picker.local = None;
        w.list_folders();
    }
    let chosen = w.chosen();
    if let Some((_, place)) = &chosen {
        ui.horizontal(|ui| {
            ui.label("Kept in");
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if quiet(ui, "Change…", true).clicked() {
                    w.pick_local();
                }
                ui.add(egui::Label::new(RichText::new(pretty(place)).monospace()).truncate());
            });
        });
    }
    if sync.on_demand_supported {
        if sync.on_demand_forced {
            muted(ui, "Files download when you open them. The folder must be empty.");
        } else {
            switch_row(ui, "Only download what you open", "", &mut w.picker.on_demand, true);
            if w.picker.on_demand {
                muted(ui, "The folder must be empty.");
            }
        }
    }
    chosen.is_some()
}

fn sync_pick(w: &mut Window, ui: &mut egui::Ui) {
    title(ui, "What to keep here?");
    muted(ui, "Pick a shared folder, or a folder in it.");
    let chosen = picker(w, ui);
    let busy = w.busy(|p| matches!(p, Pending::AddSync));
    ui.horizontal(|ui| {
        if primary(ui, "Keep it here", chosen && !busy, Some(140.0)).clicked() {
            if let Some((request, _)) = w.chosen() {
                w.error.clear();
                w.ask(request, Pending::AddSync);
            }
        }
        if quiet(ui, "Not now", !busy).clicked() {
            w.page = Page::Done;
        }
    });
    error(w, ui);
}

fn done(w: &mut Window, ui: &mut egui::Ui) {
    let state = w.state();
    let small = window_height(ui) < 560.0;
    ui.add_space(if small { 0.0 } else { 30.0 });
    ui.vertical_centered(|ui| {
        logo(w, ui, if small { 48.0 } else { 72.0 });
        ui.add_space(8.0);
        title(ui, "All set");
        muted(ui, "AlvaOS is in the tray. You can close this window.");
    });
    let nas = if state.nas.is_empty() { "your NAS" } else { &state.nas };
    let mut lines = vec![if state.link { format!("Connected to {nas}, from anywhere") } else { format!("Connected to {nas} at home") }];
    lines.extend(state.sync.folders.iter().map(|f| format!("{} kept in {}", f.label, pretty(&f.local))));
    if state.use_drive {
        lines.push("Files as a drive in the file manager".into());
    }
    if state.autostart {
        lines.push("Starts with the computer".into());
    }
    card(ui, |ui| {
        for line in lines {
            ui.horizontal(|ui| {
                dot(ui, palette(ui).ok);
                ui.add(egui::Label::new(line).wrap());
            });
        }
    });
    ui.vertical_centered(|ui| {
        let label = if state.use_window { "Open AlvaOS" } else { "Open in the browser" };
        if primary(ui, label, true, Some(220.0)).clicked() {
            w.in_setup = false;
            w.page = Page::Home;
            w.plain(if state.use_window { Request::OpenHub } else { Request::OpenBrowser });
        }
        if quiet(ui, "Show the status", true).clicked() {
            w.in_setup = false;
            w.page = Page::Home;
        }
    });
}

// ── Home ──────────────────────────────────────────────────────────────────────

fn status_word(state: &State) -> String {
    let s = &state.status;
    match s.state.as_str() {
        "ok" => match s.route.as_str() {
            "relay" => "Connected, through a relay".into(),
            "home" => "Connected, at home".into(),
            _ => format!("Connected, direct · {} ms", s.ms),
        },
        "connecting" => "Connecting…".into(),
        "offline" => "Cannot be reached".into(),
        "off" => "Switched off".into(),
        _ => "Not connected".into(),
    }
}

fn home(w: &mut Window, ui: &mut egui::Ui) {
    let state = w.state();
    let online = state.status.state == "ok";
    card(ui, |ui| {
        ui.horizontal(|ui| {
            logo(w, ui, 48.0);
            ui.vertical(|ui| {
                ui.set_width(ui.available_width() - 90.0);
                ui.add(egui::Label::new(RichText::new(if state.nas.is_empty() { "Your NAS" } else { &state.nas }).heading()).truncate());
                ui.horizontal(|ui| {
                    let p = palette(ui);
                    dot(ui, match state.status.state.as_str() {
                        "ok" => p.ok,
                        "connecting" => p.accent,
                        "offline" => p.warn,
                        _ => p.muted,
                    });
                    ui.label(status_word(&state));
                });
                muted(ui, format!("{} on {}", state.user, state.computer));
            });
            ui.with_layout(Layout::right_to_left(Align::TOP), |ui| {
                if quiet(ui, "Settings", true).clicked() {
                    w.open(Dialog::Settings);
                }
            });
        });
    });
    if state.status.state == "offline" && !state.status.message.is_empty() {
        note(ui, &format!("{} It tries again by itself.", state.status.message));
    }
    let label = if state.use_window { "Open AlvaOS" } else { "Open in the browser" };
    if primary(ui, label, online, Some(ui.available_width())).clicked() {
        w.plain(if state.use_window { Request::OpenHub } else { Request::OpenBrowser });
    }
    ui.horizontal(|ui| {
        if state.use_window && secondary(ui, "Open in the browser", online).clicked() {
            w.plain(Request::OpenBrowser);
        }
        if state.drive_supported && secondary(ui, "Open the drive", online).clicked() {
            w.ask(Request::OpenDrive, Pending::Plain(None));
        }
    });
    ui.add_space(8.0);
    sync_section(w, ui, &state);
}

fn state_word(state: &str) -> &str {
    match state {
        "waiting" => "Waiting",
        "syncing" => "Syncing",
        "ok" => "Up to date",
        "problem" => "Problem",
        "ask" => "Needs you",
        "paused" => "Paused",
        other => other,
    }
}

fn detail(f: &Folder) -> String {
    let s = &f.status;
    if s.state == "problem" {
        return if s.message.is_empty() { s.problems.first().cloned().unwrap_or_default() } else { s.message.clone() };
    }
    if let (true, Some(p)) = (s.state == "syncing", &s.progress) {
        if p.total > 0 {
            return format!("{} of {} · {}", p.done + 1, p.total, p.current);
        }
    }
    if f.on_demand {
        return format!("{} · {}", if s.stats.is_empty() { "starting" } else { &s.stats }, pretty(&f.local));
    }
    let mut out = pretty(&f.local);
    if let Some(ago) = &f.ago {
        out = format!("{out} · {ago}");
    }
    if f.read_only {
        out += " · only comes down";
    }
    out
}

fn sync_section(w: &mut Window, ui: &mut egui::Ui, state: &State) {
    let online = state.status.state == "ok";
    ui.horizontal(|ui| {
        heading(ui, "Sync folders");
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if quiet(ui, "Add folder", online).clicked() {
                w.open(Dialog::AddFolder);
            }
            if !state.sync.folders.is_empty() && quiet(ui, "Sync now", online).clicked() {
                w.ask(Request::SyncNow, Pending::Plain(Some("Syncing.".into())));
            }
        });
    });
    if !state.sync.line.is_empty() {
        muted(ui, state.sync.line.clone());
    }
    for f in state.sync.folders.iter().filter(|f| f.status.state == "ask") {
        card(ui, |ui| {
            ui.add(egui::Label::new(format!(
                "{}: {} files were deleted, here or on the NAS. Delete them on the other side too? They go into the trash.",
                f.label, f.status.ask
            )).wrap());
            ui.horizontal(|ui| {
                if secondary(ui, "Bring them back", true).clicked() {
                    w.ask(Request::SyncAnswer { id: f.id.clone(), delete: false }, Pending::Plain(Some("They come back with the next round.".into())));
                }
                if danger(ui, "Delete them too").clicked() {
                    w.ask(Request::SyncAnswer { id: f.id.clone(), delete: true }, Pending::Plain(Some("Deleting them on the other side too.".into())));
                }
            });
        });
    }
    if state.sync.folders.is_empty() {
        card(ui, |ui| {
            muted(ui, "Keep a folder of the NAS on this computer, also offline.");
        });
        return;
    }
    card(ui, |ui| {
        for (i, f) in state.sync.folders.iter().enumerate() {
            if i > 0 {
                ui.separator();
            }
            folder_row(w, ui, f);
        }
    });
}

fn folder_row(w: &mut Window, ui: &mut egui::Ui, f: &Folder) {
    let p = palette(ui);
    ui.horizontal(|ui| {
        ui.add(egui::Label::new(RichText::new(&f.label).family(strong())).truncate());
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            let more = ui.add(egui::Button::new("⋯").frame_when_inactive(false).min_size(Vec2::new(32.0, 28.0))).on_hover_text("Options and what happened");
            more.widget_info(|| egui::WidgetInfo::labeled(egui::Role::Button, true, format!("Options of {}", f.label)));
            if more.clicked() {
                w.open(Dialog::Folder { id: f.id.clone(), exclude: f.exclude.join("\n"), keep: f.keep.join("\n") });
            }
            let color = match f.status.state.as_str() {
                "ok" => p.ok,
                "problem" | "ask" => p.warn,
                "syncing" => p.accent,
                _ => p.muted,
            };
            ui.label(RichText::new(state_word(&f.status.state)).small().color(color));
            if !f.conflicts.is_empty() {
                let n = f.conflicts.len();
                ui.label(RichText::new(format!("{n} {}", if n == 1 { "copy" } else { "copies" })).small().color(p.warn))
                    .on_hover_text("Both versions were kept");
            }
        });
    });
    let text = detail(f);
    let color = if f.status.state == "problem" { p.warn } else { p.muted };
    ui.add(egui::Label::new(RichText::new(&text).small().color(color)).truncate()).on_hover_text(&text);
    if let (true, Some(progress)) = (f.status.state == "syncing", &f.status.progress) {
        if progress.total > 0 {
            meter(ui, progress.done as f32 / progress.total as f32);
        }
    }
}

// ── Dialogs ───────────────────────────────────────────────────────────────────

fn modal(ctx: &egui::Context, name: &str, content: impl FnOnce(&mut egui::Ui)) -> bool {
    let screen = ctx.content_rect();
    let response = egui::Modal::new(Id::unique(("dialog", name)))
        .backdrop_color(if ctx.global_style().visuals.dark_mode { super::theme::DARK.scrim } else { super::theme::LIGHT.scrim })
        .frame(egui::Frame::popup(&ctx.global_style()).inner_margin(16).corner_radius(14))
        .show(ctx, |ui| {
            ui.set_width((screen.width() - 72.0).min(380.0));
            // An area starts 400 high until told otherwise.
            ui.set_max_height(screen.height() - 40.0);
            egui::ScrollArea::vertical().max_height(screen.height() - 40.0).show(ui, content);
        });
    response.should_close()
}

fn dialogs(w: &mut Window, ctx: &egui::Context) {
    let Some(dialog) = w.dialog.take() else { return };
    // The dialog is given back unless something closes it or opens another one.
    let mut close = false;
    let kept = match dialog {
        Dialog::Settings => {
            close |= modal(ctx, "settings", |ui| settings(w, ui, &mut close));
            Dialog::Settings
        }
        Dialog::AddFolder => {
            close |= modal(ctx, "add", |ui| add_folder(w, ui, &mut close));
            Dialog::AddFolder
        }
        Dialog::Folder { id, mut exclude, mut keep } => {
            close |= modal(ctx, "folder", |ui| folder_dialog(w, ui, &id, &mut exclude, &mut keep, &mut close));
            Dialog::Folder { id, exclude, keep }
        }
        Dialog::SignOut => {
            close |= modal(ctx, "signout", |ui| {
                title(ui, "Sign out this computer?");
                ui.add(egui::Label::new("It is removed on the NAS too. Your sync folders stay here.").wrap());
                ui.horizontal(|ui| {
                    let cancel = secondary(ui, "Cancel", true);
                    cancel.request_focus();
                    close |= cancel.clicked();
                    if danger(ui, "Sign out").clicked() {
                        close = true;
                        w.in_setup = false;
                        w.plain(Request::SignOut);
                    }
                });
            });
            Dialog::SignOut
        }
        Dialog::StopSync(id) => {
            close |= modal(ctx, "stop", |ui| {
                title(ui, "Stop syncing this folder?");
                ui.add(egui::Label::new("The files on this computer and on the NAS stay as they are.").wrap());
                ui.horizontal(|ui| {
                    let cancel = secondary(ui, "Cancel", true);
                    cancel.request_focus();
                    close |= cancel.clicked();
                    if danger(ui, "Stop syncing").clicked() {
                        close = true;
                        w.plain(Request::RemoveSync { id: id.clone() });
                    }
                });
            });
            Dialog::StopSync(id)
        }
    };
    // A dialog opened from inside this one (sign out, stop syncing) takes its place.
    if w.dialog.is_none() && !close {
        w.dialog = Some(kept);
    }
}

fn settings(w: &mut Window, ui: &mut egui::Ui, close: &mut bool) {
    let state = w.state();
    let online = state.status.state == "ok";
    title(ui, "Settings");
    let mut connected = state.connected;
    if switch_row(ui, "Connected to the NAS", "", &mut connected, true) {
        w.plain(Request::SetConnected { on: connected });
    }
    let mut paused = state.sync.paused;
    if switch_row(ui, "Pause syncing", "", &mut paused, true) {
        w.plain(Request::PauseSync { paused });
    }
    let mut drive = state.status.drive;
    let drive_text = if state.drive_supported { "" } else { "Not possible on this computer." };
    if switch_row(ui, "Files as a drive", drive_text, &mut drive, state.drive_supported && online) {
        w.ask(Request::Drive { on: drive }, Pending::Drive(drive));
    }
    let mut window = state.use_window;
    let mut autostart = state.autostart;
    let mut changed = switch_row(ui, "The Hub in a window", "", &mut window, true);
    changed |= switch_row(ui, "Start with the computer", "", &mut autostart, true);
    if changed {
        w.plain(Request::Choose { use_window: window, use_drive: state.use_drive, autostart });
    }
    ui.separator();
    ui.horizontal(|ui| {
        ui.label("Address");
        ui.label(RichText::new(&state.hub_url).monospace()).on_hover_text("The Hub's address on this computer");
        if quiet(ui, "Copy", true).clicked() {
            ui.ctx().copy_text(state.hub_url.clone());
            w.say("Address copied.");
        }
    });
    error(w, ui);
    ui.horizontal(|ui| {
        if secondary(ui, "Close", true).clicked() {
            *close = true;
        }
        if danger(ui, "Sign out…").clicked() {
            w.open(Dialog::SignOut);
        }
        if quiet(ui, "Licences", true).clicked() {
            w.plain(Request::Licences);
        }
    });
    let system = match state.platform.as_str() {
        "windows" => "Windows",
        "macos" => "macOS",
        _ => "Linux",
    };
    let link = if state.link { "AlvaOS Link" } else { "at home only" };
    muted(ui, format!("AlvaOS {} for {system} · {link}", state.version));
}

fn add_folder(w: &mut Window, ui: &mut egui::Ui, close: &mut bool) {
    title(ui, "Add a sync folder");
    let chosen = picker(w, ui);
    error(w, ui);
    let busy = w.busy(|p| matches!(p, Pending::AddSync));
    ui.horizontal(|ui| {
        if secondary(ui, "Cancel", true).clicked() {
            *close = true;
        }
        if primary(ui, "Keep it here", chosen && !busy, None).clicked() {
            if let Some((request, _)) = w.chosen() {
                w.error.clear();
                w.ask(request, Pending::AddSync);
            }
        }
    });
}

fn patterns(ui: &mut egui::Ui, label: &str, text: &mut String, hint: &str) {
    let name = ui.label(RichText::new(label).family(strong()));
    let edit = egui::TextEdit::multiline(text).hint_text(hint).desired_rows(3).desired_width(f32::INFINITY);
    ui.add(edit).labelled_by(name.id);
}

fn folder_dialog(w: &mut Window, ui: &mut egui::Ui, id: &str, exclude: &mut String, keep: &mut String, close: &mut bool) {
    let state = w.state();
    let Some(f) = state.sync.folders.iter().find(|f| f.id == id) else {
        *close = true;
        return;
    };
    title(ui, &f.label);
    muted(ui, pretty(&f.local));
    if !f.conflicts.is_empty() {
        note(ui, &format!("Changed on both sides, so both were kept: {}. Delete the one you do not need.", f.conflicts.join(", ")));
    }
    patterns(ui, "Don't sync", exclude, "*.mov\nnode_modules\nVideos/");
    muted(ui, "One per line: a name in any folder, or a path from the top.");
    let on_demand = f.on_demand && !state.sync.on_demand_forced;
    if on_demand {
        patterns(ui, "Always keep on this computer", keep, "Documents/\n*.pdf");
        ui.horizontal(|ui| {
            if secondary(ui, "Free up space", true).clicked() {
                w.ask(Request::FreeSpace { id: id.to_string() }, Pending::Free);
            }
            muted(ui, f.status.stats.clone());
        });
    }
    if !f.status.recent.is_empty() {
        egui::CollapsingHeader::new("Recent").show(ui, |ui| {
            for a in f.status.recent.iter().take(15) {
                ui.add(egui::Label::new(RichText::new(format!("{} · {}", a.text, ago(a.at))).small()).truncate());
            }
        });
    }
    error(w, ui);
    ui.horizontal(|ui| {
        if secondary(ui, "Open folder", true).clicked() {
            w.plain(Request::OpenSync { id: Some(id.to_string()) });
        }
        if danger(ui, "Stop syncing…").clicked() {
            w.open(Dialog::StopSync(id.to_string()));
        }
    });
    ui.horizontal(|ui| {
        if secondary(ui, "Cancel", true).clicked() {
            *close = true;
        }
        if primary(ui, "Save", true, None).clicked() {
            w.plain(Request::SetExclude { id: id.to_string(), text: exclude.clone() });
            if on_demand {
                w.plain(Request::SetKeep { id: id.to_string(), text: keep.clone() });
            }
            *close = true;
            w.say("Saved.");
        }
    });
}

fn ago(at: i64) -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    crate::syncing::ago((now - at).max(0))
}

fn toast(w: &mut Window, ctx: &egui::Context) {
    let Some((text, since)) = &w.toast else { return };
    if since.elapsed() > std::time::Duration::from_secs(4) {
        w.toast = None;
        return;
    }
    egui::Area::new(Id::unique("toast"))
        .order(egui::Order::Foreground)
        .anchor(egui::Align2::CENTER_BOTTOM, Vec2::new(0.0, -16.0))
        .show(ctx, |ui| {
            egui::Frame::popup(ui.style()).inner_margin(12).show(ui, |ui| {
                ui.set_max_width(340.0);
                ui.add(egui::Label::new(text.as_str()).wrap());
            });
        });
}
