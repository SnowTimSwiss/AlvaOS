//! What differs between systems: the window as a process of its own, opening things, starting with
//! the computer.

use std::process::{Child, Command, Stdio};

/// Inside a Flatpak's sandbox.
pub fn flatpak() -> bool {
    cfg!(target_os = "linux") && std::path::Path::new("/.flatpak-info").exists()
}

/// The program to start again: an AppImage is run by its file, not by what is mounted from it.
fn program() -> std::io::Result<std::path::PathBuf> {
    match std::env::var_os("APPIMAGE") {
        Some(image) if !flatpak() => Ok(image.into()),
        _ => std::env::current_exe(),
    }
}

/// Starts the window's process (this program with `--window`).
pub fn spawn_window() -> Option<Child> {
    // The mounted AppImage stays as long as this process: no need to mount it again.
    let exe = std::env::current_exe().ok()?;
    match Command::new(exe).arg("--window").stdin(Stdio::null()).spawn() {
        Ok(child) => Some(child),
        Err(err) => {
            eprintln!("the window cannot be opened: {err}");
            None
        }
    }
}

/// A web address or a folder, in the program the system has for it.
pub fn open(what: &str) -> Result<(), String> {
    open::that_detached(what).map_err(|e| format!("That cannot be opened: {e}"))
}

/// The Hub in a window of its own: a browser that can show a page as an app (no tabs, no address
/// bar) does; else the page opens in the default browser.
pub fn open_app_window(url: &str) -> Result<(), String> {
    if let Some(browser) = app_browser() {
        let mut command = Command::new(browser);
        command.arg(format!("--app={url}")).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        if let Ok(mut child) = command.spawn() {
            std::thread::spawn(move || child.wait()); // no defunct process
            return Ok(());
        }
    }
    open(url)
}

#[cfg(windows)]
fn app_browser() -> Option<std::path::PathBuf> {
    // Edge is part of Windows 10 and 11.
    let places = ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"].iter().filter_map(std::env::var_os);
    for base in places {
        for rest in [r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"] {
            let path = std::path::Path::new(&base).join(rest);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn app_browser() -> Option<std::path::PathBuf> {
    // A Flatpak cannot start the browsers of the computer: the default browser, through the portal.
    if flatpak() {
        return None;
    }
    let path = std::env::var_os("PATH")?;
    ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"]
        .iter()
        .flat_map(|name| std::env::split_paths(&path).map(move |dir| dir.join(name)))
        .find(|p| p.is_file())
}

#[cfg(target_os = "macos")]
fn app_browser() -> Option<std::path::PathBuf> {
    ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
        .iter()
        .map(std::path::PathBuf::from)
        .find(|p| p.is_file())
}

// ── Start with the computer ──────────────────────────────────────────────────

/// The same entry as the app before had (name "AlvaOS", `--hidden`): turning it on rewrites that one.
pub async fn set_autostart(on: bool) -> Result<(), String> {
    // Tests and portable use (ALVAOS_DESKTOP_DIR) do not touch the system's start.
    if std::env::var_os("ALVAOS_DESKTOP_DIR").is_some() {
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    if flatpak() {
        return portal_autostart(on).await;
    }
    let program = program().map_err(|e| e.to_string())?;
    // macOS starts the bundle, not the program inside it.
    #[cfg(target_os = "macos")]
    let program = program.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).map(|p| p.to_path_buf()).unwrap_or(program);
    let launch = auto_launch::AutoLaunchBuilder::new()
        .set_app_name("AlvaOS")
        .set_app_path(&program.to_string_lossy())
        .set_args(&["--hidden"])
        .build()
        .map_err(|e| e.to_string())?;
    if on {
        launch.enable().map_err(|e| e.to_string())
    } else if launch.is_enabled().unwrap_or(false) {
        launch.disable().map_err(|e| e.to_string())
    } else {
        Ok(())
    }
}

/// A sandbox may not write into the computer's autostart folder: the desktop is asked (it may ask
/// the person).
#[cfg(target_os = "linux")]
async fn portal_autostart(on: bool) -> Result<(), String> {
    let answer = ashpd::desktop::background::Background::request()
        .reason("Keep the NAS reachable and the sync folders up to date")
        .auto_start(on)
        .command(["alvaos", "--hidden"])
        .send()
        .await
        .map_err(|e| e.to_string())?;
    answer.response().map(|_| ()).map_err(|e| e.to_string())
}

// ── The version before ───────────────────────────────────────────────────────

/// After a package update the old program may still run from the tray (its file replaced): it holds
/// the ports of the NAS, so it is ended. Only our own program, only the same person's.
#[cfg(target_os = "linux")]
pub fn end_replaced_instances() {
    let Ok(me) = std::env::current_exe() else { return };
    let gone = format!("{} (deleted)", me.display());
    let Ok(processes) = std::fs::read_dir("/proc") else { return };
    for entry in processes.flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|n| n.parse::<libc::pid_t>().ok()) else { continue };
        if std::fs::read_link(entry.path().join("exe")).is_ok_and(|exe| exe.to_string_lossy() == gone) {
            // SAFETY: a signal to another process; fails harmlessly for one of another person.
            unsafe { libc::kill(pid, libc::SIGTERM) };
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    }
}
