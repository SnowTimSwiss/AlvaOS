//! The few pieces the pages are made of: cards, buttons, switches, rows.

use eframe::egui::{self, Align, Color32, CornerRadius, Layout, Response, RichText, Sense, Stroke, Vec2, WidgetInfo};

use super::theme::{palette, strong};

pub fn card<R>(ui: &mut egui::Ui, content: impl FnOnce(&mut egui::Ui) -> R) -> R {
    let p = palette(ui);
    egui::Frame::new()
        .fill(p.card)
        .stroke(Stroke::new(1.0, p.border))
        .corner_radius(CornerRadius::same(14))
        .inner_margin(16)
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            content(ui)
        })
        .inner
}

/// A warning: what happened, and what now.
pub fn note(ui: &mut egui::Ui, text: &str) {
    let p = palette(ui);
    egui::Frame::new()
        .fill(p.warn.gamma_multiply(0.12))
        .stroke(Stroke::new(1.0, p.warn.gamma_multiply(0.6)))
        .corner_radius(CornerRadius::same(10))
        .inner_margin(12)
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.add(egui::Label::new(text).wrap());
        });
}

pub fn title(ui: &mut egui::Ui, text: &str) {
    ui.add(egui::Label::new(RichText::new(text).heading()).wrap());
}

pub fn muted(ui: &mut egui::Ui, text: impl Into<String>) -> Response {
    let color = palette(ui).muted;
    ui.add(egui::Label::new(RichText::new(text).small().color(color)).wrap())
}

pub fn heading(ui: &mut egui::Ui, text: &str) {
    ui.label(RichText::new(text).family(strong()).size(16.0));
}

/// The one primary action of a view.
pub fn primary(ui: &mut egui::Ui, text: &str, enabled: bool, width: Option<f32>) -> Response {
    let p = palette(ui);
    let button = egui::Button::new(RichText::new(text).family(strong()).color(Color32::WHITE))
        .fill(p.accent_solid)
        .stroke(Stroke::NONE)
        .min_size(Vec2::new(0.0, 40.0));
    match width {
        // Fixed width, with the label in the middle of it.
        Some(width) => ui.allocate_ui_with_layout(Vec2::new(width, 40.0), Layout::centered_and_justified(egui::Direction::LeftToRight), |ui| ui.add_enabled(enabled, button)).inner,
        None => ui.add_enabled(enabled, button),
    }
}

pub fn secondary(ui: &mut egui::Ui, text: &str, enabled: bool) -> Response {
    ui.add_enabled(enabled, egui::Button::new(text).min_size(Vec2::new(0.0, 36.0)))
}

/// Text only, until the pointer is over it.
pub fn quiet(ui: &mut egui::Ui, text: &str, enabled: bool) -> Response {
    let p = palette(ui);
    ui.add_enabled(enabled, egui::Button::new(RichText::new(text).color(p.accent)).frame_when_inactive(false).min_size(Vec2::new(0.0, 32.0)))
}

pub fn danger(ui: &mut egui::Ui, text: &str) -> Response {
    let p = palette(ui);
    ui.add(egui::Button::new(RichText::new(text).color(p.danger)).min_size(Vec2::new(0.0, 36.0)))
}

/// An on/off switch, named for screen readers.
pub fn switch(ui: &mut egui::Ui, on: &mut bool, name: &str, enabled: bool) -> Response {
    let p = palette(ui);
    let size = Vec2::new(40.0, 22.0);
    let sense = if enabled { Sense::click() } else { Sense::hover() };
    let (rect, mut response) = ui.allocate_exact_size(size, sense);
    if response.clicked() {
        *on = !*on;
        response.mark_changed();
    }
    response.widget_info(|| WidgetInfo::selected(egui::Role::CheckBox, enabled, *on, name));
    if ui.is_rect_visible(rect) {
        let fill = if *on { p.accent_solid } else { p.border };
        let fill = if enabled { fill } else { fill.gamma_multiply(0.45) };
        ui.painter().rect_filled(rect, CornerRadius::same(11), fill);
        if response.has_focus() {
            ui.painter().rect_stroke(rect.expand(2.0), CornerRadius::same(13), Stroke::new(1.5, p.accent), egui::StrokeKind::Outside);
        }
        let x = if *on { rect.right() - 11.0 } else { rect.left() + 11.0 };
        ui.painter().circle_filled(egui::pos2(x, rect.center().y), 8.0, Color32::WHITE);
    }
    response
}

/// A title with a line under it, and a switch at the right. True when switched.
pub fn switch_row(ui: &mut egui::Ui, title: &str, sub: &str, on: &mut bool, enabled: bool) -> bool {
    let mut changed = false;
    if sub.is_empty() {
        ui.horizontal(|ui| {
            ui.set_min_height(32.0);
            ui.label(RichText::new(title).family(strong()));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| changed = switch(ui, on, title, enabled).changed());
        });
        return changed;
    }
    ui.horizontal(|ui| {
        ui.set_min_height(32.0);
        let width = ui.available_width() - 52.0;
        ui.vertical(|ui| {
            ui.set_width(width);
            ui.label(RichText::new(title).family(strong()));
            muted(ui, sub);
        });
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            changed = switch(ui, on, title, enabled).changed();
        });
    });
    changed
}

/// A small round dot: the state, next to its word.
pub fn dot(ui: &mut egui::Ui, color: Color32) {
    let (rect, _) = ui.allocate_exact_size(Vec2::new(10.0, 16.0), Sense::hover());
    ui.painter().circle_filled(rect.center(), 4.5, color);
}

/// A thin bar: how far.
pub fn meter(ui: &mut egui::Ui, part: f32) {
    let p = palette(ui);
    let (rect, _) = ui.allocate_exact_size(Vec2::new(ui.available_width(), 4.0), Sense::hover());
    ui.painter().rect_filled(rect, CornerRadius::same(2), p.border);
    let mut done = rect;
    done.set_width(rect.width() * part.clamp(0.0, 1.0));
    ui.painter().rect_filled(done, CornerRadius::same(2), p.accent);
}

/// A row in a list that is clicked as a whole.
pub fn list_button(ui: &mut egui::Ui, text: &str, tail: &str) -> Response {
    let p = palette(ui);
    let mut button = egui::Button::new(text)
        .frame_when_inactive(false)
        .min_size(Vec2::new(ui.available_width(), 36.0))
        .right_text(RichText::new(tail).color(p.muted));
    button = button.truncate();
    ui.add(button)
}
