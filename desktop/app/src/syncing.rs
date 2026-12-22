//! The sync folders in the app (the engine is alvaos_core::sync): a round every minute, and
//! a few seconds after something changed in a sync folder on this computer. One round at a
//! time, one folder after the other.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use alvaos_core::config::{default_sync_root, SyncFolder};
use alvaos_core::hub::Hub;
use alvaos_core::link;
use alvaos_core::ondemand::{Cache, Volume};
use alvaos_core::sync::{self, DavRemote, ManyDeletions, Options};
use alvaos_core::DeviceInfo;
use notify::{RecursiveMode, Watcher};
use serde_json::Value;

use crate::agent::{text, Agent};
use crate::ipc::{Activity, Folder, FolderStatus, Progress, SyncState};

const EVERY: Duration = Duration::from_secs(60);
const SETTLE: Duration = Duration::from_secs(3);

const RECENT: usize = 40;

/// A folder of files on demand that is mounted: its volume, and (Linux) the mount that shows it.
pub struct Mounted {
    volume: Arc<Volume<DavRemote>>,
    #[cfg(target_os = "linux")]
    _session: fuser::BackgroundSession,
    /// Windows: the cloud folder Windows asks when a file is opened, deleted or renamed.
    #[cfg(windows)]
    cloud: Arc<alvaos_core::cloudfiles::Mount<DavRemote>>,
    path: PathBuf,
}

/// Can this system show a folder of files on demand?
pub fn on_demand_supported() -> bool {
    // A Flatpak's sandbox has no FUSE.
    cfg!(any(target_os = "linux", windows)) && !crate::platform::flatpak()
}

/// Windows has no other kind of sync folder: a new one always shows the files and fetches them
/// when they are opened (a plain copy of everything is what the cloud files API is for avoiding).
pub fn on_demand_forced() -> bool {
    // ALVAOS_CLASSIC_SYNC=1: the way out if the cloud files do not work on a computer.
    cfg!(windows) && std::env::var_os("ALVAOS_CLASSIC_SYNC").is_none()
}

/// How much an on-demand folder may hold here before the oldest copies are freed.
const CACHE_LIMIT: u64 = 5 * 1024 * 1024 * 1024;

fn human(bytes: u64) -> String {
    match bytes {
        b if b >= 1 << 30 => format!("{:.1} GB", b as f64 / (1u64 << 30) as f64),
        b if b >= 1 << 20 => format!("{:.0} MB", b as f64 / (1u64 << 20) as f64),
        b => format!("{} KB", b / 1024),
    }
}

#[derive(Default)]
pub struct Syncing {
    pub mounts: Mutex<BTreeMap<String, Mounted>>,
    pub folders: Mutex<BTreeMap<String, FolderStatus>>,
    pub kick: tokio::sync::Notify,
    round: tokio::sync::Mutex<()>,
    allow_once: Mutex<BTreeSet<String>>,
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// The line for the tray and the window.
pub fn summary(agent: &Agent) -> String {
    let config = agent.config();
    if config.sync.is_empty() {
        return String::new();
    }
    if config.sync_paused {
        return "Sync paused".into();
    }
    let folders = agent.syncing.folders.lock().unwrap();
    let states: Vec<&FolderStatus> = config.sync.iter().filter_map(|f| folders.get(&f.id)).collect();
    if states.iter().any(|s| s.state == "syncing") {
        return "Syncing…".into();
    }
    if let Some(ask) = states.iter().find(|s| s.state == "ask") {
        return format!("Sync waits for you: {} deletions", ask.ask);
    }
    let problems: usize = states.iter().map(|s| s.problems.len() + usize::from(s.state == "problem")).sum();
    if problems > 0 {
        return format!("Synced, with {problems} problem{}", if problems == 1 { "" } else { "s" });
    }
    match states.iter().filter_map(|s| s.last).min() {
        Some(at) => format!("Synced {}", ago(now() - at)),
        None => "Sync starts…".into(),
    }
}

pub fn ago(seconds: i64) -> String {
    match seconds {
        s if s < 60 => "just now".into(),
        s if s < 3600 => format!("{} min ago", s / 60),
        s if s < 86400 => format!("{} h ago", s / 3600),
        s => format!("{} days ago", s / 86400),
    }
}

/// What the window shows about the sync folders.
pub fn state(agent: &Agent) -> SyncState {
    let config = agent.config();
    let folders = agent.syncing.folders.lock().unwrap();
    let list: Vec<Folder> = config
        .sync
        .iter()
        .map(|f| {
            let status = folders.get(&f.id).cloned().unwrap_or(FolderStatus { state: "waiting".into(), ..Default::default() });
            let conflicts = status.conflicts.iter().filter(|c| f.local.join(c.as_str()).exists()).cloned().collect();
            Folder {
                id: f.id.clone(),
                label: f.label(),
                local: f.local.clone(),
                read_only: f.read_only,
                exclude: f.exclude.clone(),
                conflicts,
                on_demand: f.on_demand,
                keep: f.keep.clone(),
                ago: status.last.map(|at| ago(now() - at)),
                status,
            }
        })
        .collect();
    drop(folders);
    SyncState {
        folders: list,
        paused: config.sync_paused,
        root: default_sync_root(),
        line: summary(agent),
        on_demand_supported: on_demand_supported(),
        on_demand_forced: on_demand_forced(),
    }
}

/// The loop: a round every minute, or soon after a change here.
pub async fn run(agent: Arc<Agent>) {
    loop {
        tokio::select! {
            _ = agent.syncing.kick.notified() => tokio::time::sleep(SETTLE).await,
            _ = tokio::time::sleep(EVERY) => {}
        }
        round(&agent).await;
        agent.changed(); // "2 min ago" moves on
    }
}

fn set(agent: &Agent, id: &str, change: impl FnOnce(&mut FolderStatus)) {
    {
        let mut folders = agent.syncing.folders.lock().unwrap();
        change(folders.entry(id.to_string()).or_default());
    }
    agent.changed();
}

/// One round over every sync folder, when connected and not paused.
pub async fn round(agent: &Arc<Agent>) {
    let Ok(_one) = agent.syncing.round.try_lock() else { return };
    let config = agent.config();
    if config.sync.is_empty() || !config.is_set_up() || !config.connected {
        return;
    }
    if config.sync_paused {
        for f in &config.sync {
            set(agent, &f.id, |s| s.state = "paused".into());
        }
        return;
    }
    if agent.status.lock().unwrap().state != "ok" {
        return; // not connected right now: the next round
    }
    let (hub, dav) = {
        let net = agent.net.lock().await;
        (net.hub.as_ref().map(|p| p.url()), net.dav.as_ref().map(|p| p.url()))
    };
    let (Some(hub), Some(dav), Some(token)) = (hub, dav, agent.token()) else { return };
    let computer = DeviceInfo::this_computer().name;
    for folder in &config.sync {
        if folder.on_demand {
            set(agent, &folder.id, |s| s.state = "syncing".into());
            let result = on_demand_round(agent, folder, &hub, &dav, &config.user, &token).await;
            set(agent, &folder.id, |s| match result {
                Ok(stats) => {
                    s.state = "ok".into();
                    s.last = Some(now());
                    s.message = String::new();
                    s.stats = stats;
                }
                Err(err) => {
                    s.state = "problem".into();
                    s.message = format!("{err:#}");
                }
            });
            continue;
        }
        set(agent, &folder.id, |s| { s.state = "syncing".into(); s.progress = None; });
        let remote = DavRemote::new(&hub, &dav, &folder.share, &folder.folder, &config.user, &token, folder.read_only);
        let allow = agent.syncing.allow_once.lock().unwrap().remove(&folder.id);
        let tell = {
            let (handle, id) = (agent.clone(), folder.id.clone());
            Arc::new(move |p: sync::Progress| {
                let p = Progress { done: p.done, total: p.total, current: p.current };
                set(&handle, &id, |s| s.progress = Some(p))
            })
        };
        let options = Options { computer: computer.clone(), allow_many_deletions: allow, trash: None,
                                exclude: folder.exclude.clone(), progress: Some(tell) };
        let result = sync::sync_once(&folder.local, &remote, &agent.store.sync_state(&folder.id), &options).await;
        set(agent, &folder.id, |s| match result {
            Ok(report) => {
                let mut recent: Vec<Activity> = report.log.iter().rev().map(|text| Activity { at: now(), text: text.clone() }).collect();
                recent.extend(std::mem::take(&mut s.recent));
                recent.truncate(RECENT);
                let mut conflicts = std::mem::take(&mut s.conflicts);
                conflicts.extend(report.conflict_files.iter().cloned());
                *s = FolderStatus {
                    state: if report.problems.is_empty() { "ok" } else { "problem" }.into(),
                    last: Some(now()),
                    message: String::new(),
                    ask: 0,
                    changed: report.changed(),
                    problems: report.problems.into_iter().take(20).collect(),
                    stats: String::new(),
                    progress: None,
                    conflicts,
                    recent,
                };
            }
            Err(err) if err.is::<ManyDeletions>() => {
                s.progress = None;
                s.state = "ask".into();
                s.ask = err.downcast_ref::<ManyDeletions>().map(|m| m.count).unwrap_or(0);
                s.message = err.to_string();
            }
            Err(err) => {
                s.progress = None;
                s.state = "problem".into();
                s.message = format!("{err:#}");
            }
        });
    }
}

/// One round of a folder of files on demand: mounted if it is not yet; the NAS's tree looked at
/// again, what was changed here sent, what is to be kept fetched.
#[cfg(windows)]
async fn on_demand_round(agent: &Agent, folder: &SyncFolder, hub: &str, dav: &str, user: &str, token: &str) -> anyhow::Result<String> {
    let existing = agent.syncing.mounts.lock().unwrap().get(&folder.id).map(|m| (m.volume.clone(), m.cloud.clone()));
    let (volume, cloud) = match existing {
        Some(found) => found,
        None => {
            let remote = Arc::new(DavRemote::new(hub, dav, &folder.share, &folder.folder, user, token, folder.read_only));
            let cache = Cache::open(&agent.store.dir().join("ondemand").join(&folder.id))?;
            let volume = Arc::new(Volume::new(remote, cache, CACHE_LIMIT));
            volume.refresh().await?;
            let computer = DeviceInfo::this_computer().name;
            let cloud = Arc::new(alvaos_core::cloudfiles::mount(
                volume.clone(), tokio::runtime::Handle::current(), &folder.local, &folder.label(), &folder.id, &folder.exclude, &computer,
            )?);
            agent.syncing.mounts.lock().unwrap().insert(folder.id.clone(), Mounted { volume: volume.clone(), cloud: cloud.clone(), path: folder.local.clone() });
            (volume, cloud)
        }
    };
    let sent = cloud.round().await?;
    let (files, _) = volume.counts();
    Ok(if sent > 0 { format!("{files} files · {sent} sent") } else { format!("{files} files") })
}

#[cfg(not(windows))]
async fn on_demand_round(agent: &Agent, folder: &SyncFolder, hub: &str, dav: &str, user: &str, token: &str) -> anyhow::Result<String> {
    let existing = agent.syncing.mounts.lock().unwrap().get(&folder.id).map(|m| m.volume.clone());
    let volume = match existing {
        Some(v) => v,
        None => {
            let remote = Arc::new(DavRemote::new(hub, dav, &folder.share, &folder.folder, user, token, folder.read_only));
            let cache = Cache::open(&agent.store.dir().join("ondemand").join(&folder.id))?;
            cache.set_keep(&folder.keep);
            let volume = Arc::new(Volume::new(remote, cache, CACHE_LIMIT));
            volume.refresh().await?;
            #[cfg(target_os = "linux")]
            {
                let session = alvaos_core::fusefs::mount(volume.clone(), tokio::runtime::Handle::current(), &folder.local)?;
                agent.syncing.mounts.lock().unwrap().insert(folder.id.clone(), Mounted { volume: volume.clone(), _session: session, path: folder.local.clone() });
            }
            #[cfg(not(target_os = "linux"))]
            anyhow::bail!("Files on demand are not possible on this system yet.");
            #[allow(unreachable_code)]
            volume
        }
    };
    volume.cache.set_keep(&folder.keep);
    volume.refresh().await?;
    volume.flush().await;
    volume.keep_up().await;
    let (files, held) = volume.counts();
    Ok(format!("{files} files · {} here", human(held)))
}

/// A mounted folder is let go (its files stay on the NAS; what was kept here stays in the cache).
pub fn unmount(agent: &Agent, id: &str) {
    let gone = agent.syncing.mounts.lock().unwrap().remove(id);
    if let Some(m) = gone {
        #[cfg(target_os = "linux")]
        alvaos_core::fusefs::unmount(&m.path);
        let _ = &m.path;
    }
}

pub fn unmount_all(agent: &Agent) {
    let ids: Vec<String> = agent.syncing.mounts.lock().unwrap().keys().cloned().collect();
    for id in ids {
        unmount(agent, &id);
    }
}

/// Watches the sync folders here: a change starts a round a few seconds later.
pub fn watch(agent: &Arc<Agent>) {
    let folders: Vec<PathBuf> = agent.config().sync.iter().filter(|f| !f.on_demand).map(|f| f.local.clone()).collect();
    let handle = Arc::downgrade(agent);
    let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let (Ok(event), Some(agent)) = (event, handle.upgrade()) else { return };
        // Our own half-done downloads do not count.
        let ours = event.paths.iter().all(|p| p.file_name().map(|n| sync::ignored(&n.to_string_lossy())).unwrap_or(false));
        if !ours && !matches!(event.kind, notify::EventKind::Access(_)) {
            agent.syncing.kick.notify_one();
        }
    });
    let mut slot = agent.syncing.watcher.lock().unwrap();
    *slot = None;
    if let Ok(mut watcher) = watcher {
        for folder in folders {
            let _ = std::fs::create_dir_all(&folder);
            let _ = watcher.watch(&folder, RecursiveMode::Recursive);
        }
        *slot = Some(watcher);
    }
}

// ── What the window asks for ──────────────────────────────────────────────────

/// The shares of the person (to choose a sync folder).
pub async fn remote_shares(agent: &Agent) -> Result<Value, String> {
    let url = agent.hub_url().await.ok_or("Not connected to the NAS.")?;
    let token = agent.token().ok_or("This computer is not signed in.")?;
    let me = Hub::new(&url).me(&token).await.map_err(text)?;
    Ok(me["shares"].clone())
}

/// The folders in a folder of a share.
pub async fn remote_folders(agent: &Agent, share: String, path: String) -> Result<Value, String> {
    let url = agent.hub_url().await.ok_or("Not connected to the NAS.")?;
    let token = agent.token().ok_or("This computer is not signed in.")?;
    Ok(serde_json::json!(Hub::new(&url).folders(&token, &share, &path).await.map_err(text)?))
}

fn overlaps(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

/// A new sync folder: a folder of a share, kept here (by default in ~/AlvaOS/<share>/<folder>).
pub fn add(agent: &Arc<Agent>, share: String, folder: String, read_only: bool, local: Option<PathBuf>, on_demand: bool) -> Result<(), String> {
    let on_demand = (on_demand || on_demand_forced()) && on_demand_supported();
    let folder = folder.trim_matches('/').to_string();
    let mut config = agent.config();
    let place = match local.filter(|l| !l.as_os_str().is_empty()) {
        Some(chosen) => chosen,
        None => {
            let mut p = default_sync_root().join(&share);
            for part in folder.split('/').filter(|p| !p.is_empty()) {
                p = p.join(part);
            }
            p
        }
    };
    if let Some(other) = config.sync.iter().find(|f| overlaps(&f.local, &place)) {
        return Err(format!("{} is already kept in {}. Choose another place.", other.label(), other.local.display()));
    }
    if config.sync.iter().any(|f| f.share == share && (f.folder == folder || f.folder.is_empty() || folder.starts_with(&format!("{}/", f.folder)))) {
        return Err("This folder (or the folder around it) is already a sync folder.".into());
    }
    // Files there already are fine: the first round puts both together (a conflict keeps both).
    let id = link::hex(&link::new_key()[..5]);
    config.sync.push(SyncFolder { id, share, folder, local: place, read_only, exclude: Vec::new(), on_demand, keep: Vec::new() });
    agent.save(config)?;
    watch(agent);
    agent.syncing.kick.notify_one();
    Ok(())
}

fn change(agent: &Agent, id: &str, change: impl FnOnce(&mut SyncFolder)) -> Result<(), String> {
    let mut config = agent.config();
    let folder = config.sync.iter_mut().find(|f| f.id == id).ok_or("This sync folder is not there any more.")?;
    change(folder);
    agent.save(config)?;
    agent.syncing.kick.notify_one();
    Ok(())
}

fn lines(text: &str) -> Vec<String> {
    text.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect()
}

/// What a sync folder leaves out ("Don't sync"), one pattern per line.
pub fn set_exclude(agent: &Agent, id: &str, text: &str) -> Result<(), String> {
    change(agent, id, |f| f.exclude = lines(text))
}

/// What an on-demand folder always keeps on this computer, one pattern per line.
pub fn set_keep(agent: &Agent, id: &str, text: &str) -> Result<(), String> {
    change(agent, id, |f| f.keep = lines(text))
}

/// "Free up space": the copies that are neither to be kept nor waiting to go up. Returns how much was freed.
pub fn free_space(agent: &Agent, id: &str) -> Result<String, String> {
    if on_demand_forced() {
        return Err("Free up space in Explorer: right-click the folder or a file, then \"Free up space\".".into());
    }
    let volume = agent.syncing.mounts.lock().unwrap().get(id).map(|m| m.volume.clone()).ok_or("This folder is not mounted right now.")?;
    Ok(human(volume.cache.free_all()))
}

/// No more sync for a folder: the files here stay where they are.
pub fn remove(agent: &Arc<Agent>, id: &str) -> Result<(), String> {
    let mut config = agent.config();
    config.sync.retain(|f| f.id != id);
    agent.save(config)?;
    unmount(agent, id);
    #[cfg(windows)]
    alvaos_core::cloudfiles::unregister(id);
    let _ = std::fs::remove_dir_all(agent.store.dir().join("ondemand").join(id));
    let _ = std::fs::remove_file(agent.store.sync_state(id));
    agent.syncing.folders.lock().unwrap().remove(id);
    watch(agent);
    agent.changed();
    Ok(())
}

pub fn start_round(agent: &Arc<Agent>) {
    let agent = agent.clone();
    tokio::spawn(async move { round(&agent).await });
}

/// The answer to "many files would be deleted": yes (delete them, into the trash), or no
/// (bring them back: the next round starts as the first one did, and copies what is missing).
pub fn answer(agent: &Arc<Agent>, id: String, delete: bool) {
    if delete {
        agent.syncing.allow_once.lock().unwrap().insert(id);
    } else {
        let _ = std::fs::remove_file(agent.store.sync_state(&id));
    }
    start_round(agent);
}

pub fn pause(agent: &Arc<Agent>, paused: bool) -> Result<(), String> {
    let mut config = agent.config();
    config.sync_paused = paused;
    agent.save(config)?;
    if !paused {
        agent.syncing.kick.notify_one();
    } else {
        start_round(agent); // marks every folder as paused
    }
    Ok(())
}

pub fn open(agent: &Agent, id: Option<String>) -> Result<(), String> {
    let config = agent.config();
    let place = id
        .and_then(|id| config.sync.iter().find(|f| f.id == id).map(|f| f.local.clone()))
        .unwrap_or_else(default_sync_root);
    let _ = std::fs::create_dir_all(&place);
    crate::platform::open(&place.to_string_lossy())
}
