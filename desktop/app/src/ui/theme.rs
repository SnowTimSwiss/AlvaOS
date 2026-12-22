//! The look of the Hub (docs/DESIGN.md, frontend/styles.css) in egui: the same colours, light and
//! dark following the system, the system's own UI font (Segoe UI on Windows).

use std::sync::Arc;

use eframe::egui::{self, Color32, CornerRadius, FontData, FontDefinitions, FontFamily, FontId, Stroke, TextStyle, Theme};

#[derive(Clone, Copy)]
pub struct Palette {
    pub bg: Color32,
    pub card: Color32,
    pub raised: Color32,
    pub hover: Color32,
    pub border: Color32,
    pub text: Color32,
    pub muted: Color32,
    pub accent: Color32,
    pub accent_solid: Color32,
    pub ok: Color32,
    pub warn: Color32,
    pub danger: Color32,
    pub scrim: Color32,
}

const fn hex(rgb: u32) -> Color32 {
    Color32::from_rgb((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8)
}

pub const DARK: Palette = Palette {
    bg: hex(0x0f1115), card: hex(0x171a20), raised: hex(0x1e222a), hover: hex(0x262b34), border: hex(0x2a2f38),
    text: hex(0xe8eaee), muted: hex(0x9aa1ad), accent: hex(0x6ea8fe), accent_solid: hex(0x2f6fed),
    ok: hex(0x4cc38a), warn: hex(0xe6b450), danger: hex(0xf0716f), scrim: Color32::from_black_alpha(184),
};

pub const LIGHT: Palette = Palette {
    bg: hex(0xf5f6f8), card: hex(0xffffff), raised: hex(0xf0f2f5), hover: hex(0xe8ebf0), border: hex(0xe1e4ea),
    text: hex(0x16191f), muted: hex(0x5b6472), accent: hex(0x2563eb), accent_solid: hex(0x2563eb),
    ok: hex(0x1a7f37), warn: hex(0x8a5a00), danger: hex(0xc93434), scrim: Color32::from_black_alpha(100),
};

pub fn palette(ui: &egui::Ui) -> Palette {
    if ui.visuals().dark_mode { DARK } else { LIGHT }
}

/// The family for headings and buttons.
pub fn strong() -> FontFamily {
    FontFamily::Name("strong".into())
}

pub fn apply(ctx: &egui::Context) {
    fonts(ctx);
    for (theme, p) in [(Theme::Dark, DARK), (Theme::Light, LIGHT)] {
        let visuals = if theme == Theme::Dark { egui::Visuals::dark() } else { egui::Visuals::light() };
        let mut style = egui::Style { visuals, ..Default::default() };
        let v = &mut style.visuals;
        v.panel_fill = p.bg;
        v.window_fill = p.card;
        v.window_stroke = Stroke::new(1.0, p.border);
        v.window_corner_radius = CornerRadius::same(14);
        v.extreme_bg_color = if theme == Theme::Dark { p.bg } else { p.card };
        v.faint_bg_color = p.raised;
        v.override_text_color = Some(p.text);
        v.weak_text_color = Some(p.muted);
        v.hyperlink_color = p.accent;
        v.warn_fg_color = p.warn;
        v.error_fg_color = p.danger;
        v.selection.bg_fill = p.accent.gamma_multiply(0.35);
        v.selection.stroke = Stroke::new(1.0, p.accent);
        // A blinking cursor would redraw the window twice a second for as long as it is open.
        v.text_cursor.blink = false;
        for (w, fill) in [
            (&mut v.widgets.noninteractive, p.card),
            (&mut v.widgets.inactive, p.raised),
            (&mut v.widgets.hovered, p.hover),
            (&mut v.widgets.active, p.hover),
            (&mut v.widgets.open, p.raised),
        ] {
            w.bg_fill = fill;
            w.weak_bg_fill = fill;
            w.corner_radius = CornerRadius::same(8);
            w.bg_stroke = Stroke::new(1.0, p.border);
            w.fg_stroke = Stroke::new(1.0, p.text);
        }
        v.widgets.hovered.bg_stroke = Stroke::new(1.0, p.accent.gamma_multiply(0.6));
        style.spacing.item_spacing = egui::vec2(8.0, 8.0);
        style.spacing.button_padding = egui::vec2(14.0, 7.0);
        style.spacing.interact_size.y = 32.0;
        style.spacing.icon_width = 20.0;
        style.animation_time = 0.0;
        style.interaction.selectable_labels = false;
        let font = |size: f32| FontId::new(size, FontFamily::Proportional);
        style.text_styles = [
            (TextStyle::Small, font(13.0)),
            (TextStyle::Body, font(14.5)),
            (TextStyle::Button, font(14.5)),
            (TextStyle::Monospace, FontId::new(13.5, FontFamily::Monospace)),
            (TextStyle::Heading, FontId::new(22.0, strong())),
        ]
        .into();
        ctx.set_style_of(theme, style);
    }
}

/// The system's UI font, when one is found; egui's own otherwise. Characters none of these has
/// (CJK, Arabic, emoji) are fetched from the system's fonts when first needed.
fn fonts(ctx: &egui::Context) {
    let mut fonts = FontDefinitions::default();
    let mut strong_list = fonts.families[&FontFamily::Proportional].clone();
    if let Some(data) = read_first(&candidates(false)) {
        fonts.font_data.insert("ui".into(), Arc::new(FontData::from_owned(data)));
        fonts.families.get_mut(&FontFamily::Proportional).unwrap().insert(0, "ui".into());
        strong_list.insert(0, "ui".into());
    }
    if let Some(data) = read_first(&candidates(true)) {
        fonts.font_data.insert("ui-bold".into(), Arc::new(FontData::from_owned(data)));
        strong_list.insert(0, "ui-bold".into());
    }
    fonts.families.insert(strong(), strong_list);
    ctx.set_fonts(fonts);
}

fn read_first(paths: &[String]) -> Option<Vec<u8>> {
    paths.iter().find_map(|p| std::fs::read(p).ok())
}

fn candidates(bold: bool) -> Vec<String> {
    let mut out = Vec::new();
    if cfg!(windows) {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
        out.push(format!(r"{windir}\Fonts\{}", if bold { "seguisb.ttf" } else { "segoeui.ttf" }));
    } else if cfg!(target_os = "macos") {
        out.push(if bold { "/System/Library/Fonts/Supplemental/Arial Bold.ttf" } else { "/System/Library/Fonts/Supplemental/Arial.ttf" }.into());
    } else {
        let weight = if bold { "SemiBold" } else { "Regular" };
        let noto = if bold { "Bold" } else { "Regular" };
        // In a Flatpak the computer's fonts are under /run/host/fonts.
        for base in ["/usr/share/fonts", "/run/host/fonts"] {
            for dir in ["truetype/inter", "opentype/inter", "inter", "TTF"] {
                out.push(format!("{base}/{dir}/Inter-{weight}.ttf"));
                out.push(format!("{base}/{dir}/Inter-{weight}.otf"));
            }
            for dir in ["truetype/noto", "noto", "google-noto"] {
                out.push(format!("{base}/{dir}/NotoSans-{noto}.ttf"));
            }
            let dejavu = if bold { "DejaVuSans-Bold.ttf" } else { "DejaVuSans.ttf" };
            out.push(format!("{base}/truetype/dejavu/{dejavu}"));
            out.push(format!("{base}/dejavu/{dejavu}"));
        }
    }
    out
}

/// Linux: whether the desktop asks for dark, and every change of that. (Windows and macOS tell the
/// window themselves.)
#[cfg(target_os = "linux")]
pub fn follow_system(ctx: egui::Context) {
    std::thread::spawn(move || {
        let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return };
        runtime.block_on(async {
            use ashpd::desktop::settings::{ColorScheme, Settings};
            use std::future::poll_fn;
            let Ok(settings) = Settings::new().await else { return };
            let apply = |scheme: ColorScheme| {
                ctx.set_theme(match scheme {
                    ColorScheme::PreferDark => egui::ThemePreference::Dark,
                    _ => egui::ThemePreference::Light,
                });
                ctx.request_repaint();
            };
            if let Ok(scheme) = settings.color_scheme().await {
                apply(scheme);
            }
            let Ok(changes) = settings.receive_color_scheme_changed().await else { return };
            let mut changes = std::pin::pin!(changes);
            while let Some(scheme) = poll_fn(|cx| futures_core::Stream::poll_next(changes.as_mut(), cx)).await {
                apply(scheme);
            }
        });
    });
}
