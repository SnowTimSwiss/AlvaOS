//! The background app (docs/DESKTOP.md): the icon in the tray that keeps the computer connected to
//! the NAS through AlvaOS Link, from anywhere. The NAS then has addresses on this computer
//! (`http://127.0.0.1:18090` for the Hub, `:18091` for Files over WebDAV), for the browser and
//! every other program. It draws nothing itself: the window is a process of its own that asks it
//! (ipc.rs).

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use alvaos_core::config::{Config, Store, LINK_KEY, PROOF_KEY, SESSION};
use alvaos_core::nas_proof::{Gate, ProofKey};
use alvaos_core::hub::{Hub, NeedsCode, SignedOut};
use alvaos_core::link::{self, Link, NotPaired};
use alvaos_core::pairlink::{self, PairLink};
use alvaos_core::proxy::{Proxy, Way};
use alvaos_core::{drive, DeviceInfo, Paired};
use serde_json::{json, Value};
use tokio::sync::{mpsc, watch};

use crate::ipc::{Connect, Message, Request, State, Status};
use crate::syncing::{self, Syncing};
use crate::{platform, tray};

const CHECK_SECONDS: u64 = 20;

/// Tests against a NAS on the same machine (ALVAOS_LINK_HINTS: its addresses): no relay, loopback only.
pub fn hints() -> Vec<String> {
    std::env::var("ALVAOS_LINK_HINTS").map(|h| h.split(',').map(str::to_string).filter(|h| !h.is_empty()).collect()).unwrap_or_default()
}

fn direct_only() -> bool {
    !hints().is_empty()
}

#[derive(Default)]
pub struct Net {
    link: Option<Arc<Link>>,
    pub hub: Option<Proxy>,
    pub dav: Option<Proxy>,
    /// At home without Link: the NAS proves itself before anything goes there.
    gate: Option<Arc<Gate>>,
    /// Files over HTTPS (Windows' network drive), handing on to `dav`.
    tls: Option<alvaos_core::tls::Front>,
    /// The apps that open in the Hub's window, each on its own port here (the same as on the NAS).
    apps: alvaos_core::proxy::AppPorts,
}

/// Straight to `address` at home, behind the check of the NAS when there is a key for it.
fn direct(gate: &Option<Arc<Gate>>, address: String) -> Way {
    match gate {
        Some(gate) => Way::Proven(address, gate.clone()),
        None => Way::Direct(address),
    }
}

pub struct Agent {
    pub store: Store,
    config: Mutex<Config>,
    pub net: tokio::sync::Mutex<Net>,
    pub status: Mutex<Status>,
    refused: AtomicU32,
    pub syncing: Syncing,
    /// Bumped on every change: the window and the tray are told.
    changed: watch::Sender<u64>,
    windows: Mutex<Vec<mpsc::UnboundedSender<Message>>>,
    child: Mutex<Option<std::process::Child>>,
}

pub fn text(err: impl std::fmt::Display) -> String {
    err.to_string()
}

impl Agent {
    pub fn new(store: Store) -> Self {
        let config = store.load();
        Self {
            store,
            config: Mutex::new(config),
            net: tokio::sync::Mutex::new(Net::default()),
            status: Mutex::new(Status { state: "setup".into(), ..Status::default() }),
            refused: AtomicU32::new(0),
            syncing: Syncing::default(),
            changed: watch::channel(0).0,
            windows: Mutex::new(Vec::new()),
            child: Mutex::new(None),
        }
    }

    pub fn config(&self) -> Config {
        self.config.lock().unwrap().clone()
    }

    pub fn save(&self, config: Config) -> Result<(), String> {
        self.store.save(&config).map_err(text)?;
        *self.config.lock().unwrap() = config;
        self.changed();
        Ok(())
    }

    pub fn token(&self) -> Option<String> {
        self.store.secret(SESSION)
    }

    /// This computer's Link key: made once, kept in the key store.
    fn key(&self) -> Result<[u8; 32], String> {
        if let Some(key) = self.store.secret(LINK_KEY).and_then(|hex| link::unhex(&hex)) {
            return Ok(key);
        }
        let key = link::new_key();
        self.store.set_secret(LINK_KEY, &link::hex(&key)).map_err(text)?;
        Ok(key)
    }

    pub async fn hub_url(&self) -> Option<String> {
        self.net.lock().await.hub.as_ref().map(Proxy::url)
    }

    pub fn changed(&self) {
        self.changed.send_modify(|n| *n += 1);
    }

    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changed.subscribe()
    }

    // ── The state shown ───────────────────────────────────────────────────

    fn set_status(&self, state: &str, route: &str, ms: u64, message: &str) {
        {
            let mut status = self.status.lock().unwrap();
            *status = Status { state: state.into(), route: route.into(), ms, message: message.into(), drive: status.drive };
        }
        self.changed();
    }

    pub fn state(&self) -> State {
        let config = self.config();
        let status = self.status.lock().unwrap().clone();
        // While the connection is being set up the addresses are not there yet.
        let hub = self.net.try_lock().ok().and_then(|net| net.hub.as_ref().map(Proxy::url));
        State {
            set_up: config.is_set_up(),
            nas: config.nas_name.clone(),
            user: config.user.clone(),
            link: config.link.is_some(),
            use_window: config.use_window,
            use_drive: config.use_drive,
            connected: config.connected,
            autostart: config.autostart,
            hub_url: hub.unwrap_or_else(|| format!("http://127.0.0.1:{}", config.hub_port)),
            status,
            platform: alvaos_core::platform().into(),
            drive_supported: drive::supported(),
            version: alvaos_core::VERSION.into(),
            computer: DeviceInfo::this_computer().name,
            sync: syncing::state(self),
        }
    }

    pub fn status_line(state: &State) -> String {
        let nas = if state.nas.is_empty() { "the NAS".to_string() } else { state.nas.clone() };
        match state.status.state.as_str() {
            "ok" => match state.status.route.as_str() {
                "relay" => format!("Connected to {nas} · through a relay"),
                "home" => format!("Connected to {nas} · at home"),
                _ => format!("Connected to {nas} · direct · {} ms", state.status.ms),
            },
            "connecting" => format!("Connecting to {nas}…"),
            "offline" => format!("{nas} cannot be reached"),
            "off" => "Not connected (switched off)".into(),
            "signed_out" => "Signed out: connect this computer again".into(),
            _ => "Not set up yet".into(),
        }
    }

    fn proof_key(&self) -> Option<ProofKey> {
        serde_json::from_str(&self.store.secret(PROOF_KEY)?).ok()
    }

    /// Without Link the computer talks plain http at home: the key to check the NAS with is
    /// fetched now, while the person has just shown it the way there. An older NAS has none.
    async fn fetch_proof_key(&self, token: &str) {
        let config = self.config();
        let (None, Some(home)) = (&config.link, config.home()) else {
            return;
        };
        if let Ok(key) = Hub::new(&format!("http://{home}")).proof_key(token).await {
            if let Ok(json) = serde_json::to_string(&key) {
                if let Err(e) = self.store.set_secret(PROOF_KEY, &json) {
                    eprintln!("the key to check the NAS with cannot be kept: {e:#}");
                }
            }
        }
    }

    // ── Connected or not ──────────────────────────────────────────────────

    /// Starts the way to the NAS: Link (or, for a NAS without Link, its address at home) and the
    /// NAS's addresses on this computer.
    pub async fn go_online(self: &Arc<Self>) -> Result<(), String> {
        let mut config = self.config();
        if !config.is_set_up() {
            return Err("This computer is not connected to a NAS yet.".into());
        }
        self.set_status("connecting", "", 0, "");
        let mut net = self.net.lock().await;
        net.hub = None;
        net.dav = None;
        net.gate = None;
        net.apps = Default::default();
        let (hub_way, dav_way) = if let Some(nas) = config.link.clone() {
            let link = match net.link.clone() {
                Some(link) => link,
                None => Arc::new(Link::start(&self.key()?, direct_only()).await.map_err(text)?),
            };
            net.link = Some(link.clone());
            let way = |service: &str| Way::Link { link: link.clone(), nas: nas.clone(), service: service.into(), hints: hints() };
            (way("hub"), way("dav"))
        } else if let Some(home) = config.home() {
            let host = home.rsplit_once(':').map(|(h, _)| h.to_string()).unwrap_or_else(|| home.clone());
            // Pairings from before the check have no key and go straight there, as they did.
            net.gate = self.proof_key().map(|key| Arc::new(Gate::new(home.clone(), key)));
            (
                direct(&net.gate, home),
                direct(&net.gate, format!("{host}:8091")),
            )
        } else {
            return Err("The NAS has no address this computer can use.".into());
        };
        let hub = Proxy::start(config.hub_port, hub_way).await.map_err(text)?;
        let dav = Proxy::start(config.dav_port, dav_way).await.map_err(text)?;
        net.tls = None;
        let mut tls_port = config.dav_tls_port;
        if cfg!(windows) {
            let cert = alvaos_core::tls::LocalCert::load_or_create(self.store.dir()).map_err(text)?;
            let front = alvaos_core::tls::Front::start(&cert, config.dav_tls_port, dav.port).await.map_err(text)?;
            tls_port = front.port;
            net.tls = Some(front);
        }
        if (hub.port, dav.port, tls_port) != (config.hub_port, config.dav_port, config.dav_tls_port) {
            config.hub_port = hub.port;
            config.dav_port = dav.port;
            config.dav_tls_port = tls_port;
            self.save(config)?;
        }
        net.hub = Some(hub);
        net.dav = Some(dav);
        drop(net);
        self.check().await;
        Ok(())
    }

    async fn go_offline(&self) {
        let mut net = self.net.lock().await;
        net.hub = None;
        net.dav = None;
        net.tls = None;
        net.gate = None;
        net.apps = Default::default();
        if let Some(link) = net.link.take() {
            link.close().await;
        }
    }

    /// The apps that open in the Hub's window get their ports on this computer, the way the Hub's own does
    /// (through Link as the service `app:<port>`, or straight to the NAS at home).
    async fn sync_apps(&self, hub_me: &Value) {
        let config = self.config();
        let wanted = alvaos_core::proxy::embed_ports(hub_me);
        let mut net = self.net.lock().await;
        let link = net.link.clone();
        let gate = net.gate.clone();
        let host = config.home().and_then(|h| h.rsplit_once(':').map(|(h, _)| h.to_string()));
        let way = |port: u16| match (&link, &config.link, &host) {
            (Some(link), Some(nas), _) => Way::Link { link: link.clone(), nas: nas.clone(), service: format!("app:{port}"), hints: hints() },
            (_, _, Some(host)) => direct(&gate, format!("{host}:{port}")),
            _ => Way::Direct(format!("127.0.0.1:{port}")),
        };
        net.apps.sync(&wanted, way).await;
    }

    /// Is the NAS there, which way, and does it still know this computer?
    pub async fn check(self: &Arc<Self>) {
        let config = self.config();
        if !config.is_set_up() {
            let signed_out = self.status.lock().unwrap().state == "signed_out";
            self.set_status(if signed_out { "signed_out" } else { "setup" }, "", 0, "");
            return;
        }
        if !config.connected {
            self.set_status("off", "", 0, "");
            return;
        }
        let (link, url) = {
            let net = self.net.lock().await;
            (net.link.clone(), net.hub.as_ref().map(Proxy::url))
        };
        let Some(url) = url else { return };
        let token = self.token().unwrap_or_default();
        let reached = match (&link, &config.link) {
            (Some(link), Some(nas)) => match link.ping(nas, &hints()).await {
                Ok(route) => Ok((route.kind, route.ms)),
                Err(err) if err.is::<NotPaired>() => Err((true, err.to_string())),
                Err(err) => Err((false, err.to_string())),
            },
            _ => match Hub::new(&url).me(&token).await {
                Ok(_) => Ok(("home".to_string(), 0)),
                Err(err) if err.is::<SignedOut>() => Err((true, err.to_string())),
                Err(err) => Err((false, err.to_string())),
            },
        };
        match reached {
            Ok((route, ms)) => {
                // Signed out on the NAS (a new password ends the session, Link may still know the key)?
                let answer = Hub::new(&url).me(&token).await;
                let out = matches!(answer, Err(ref e) if e.is::<SignedOut>());
                if let Ok(hub_me) = &answer {
                    self.sync_apps(hub_me).await;
                }
                if out {
                    self.refused().await;
                } else {
                    self.refused.store(0, Ordering::Relaxed);
                    self.set_status("ok", &route, ms, "");
                }
            }
            // Once can be a moment (the NAS restarting): only the second time in a row counts.
            Err((true, _)) => self.refused().await,
            Err((false, message)) => {
                self.refused.store(0, Ordering::Relaxed);
                self.set_status("offline", "", 0, &message);
            }
        }
    }

    async fn refused(self: &Arc<Self>) {
        if self.refused.fetch_add(1, Ordering::Relaxed) == 0 {
            return;
        }
        self.refused.store(0, Ordering::Relaxed);
        self.forget().await;
        self.set_status("signed_out", "", 0, "This computer was signed out on the NAS. Connect it again.");
        self.show_window();
    }

    /// Back to the start on this computer (the Link key stays: it is this computer's).
    async fn forget(self: &Arc<Self>) {
        let config = self.config();
        if self.status.lock().unwrap().drive {
            let _ = drive::unmount(config.dav_port, &config.user, config.dav_tls_port).await;
            self.status.lock().unwrap().drive = false;
        }
        self.go_offline().await;
        syncing::unmount_all(self);
        let _ = self.store.forget();
        *self.config.lock().unwrap() = self.store.load();
        self.syncing.folders.lock().unwrap().clear();
        syncing::watch(self);
        self.changed();
    }

    // ── The window ────────────────────────────────────────────────────────

    /// The window, in front: the one that is open, else a new process.
    pub fn show_window(&self) {
        let open = {
            let mut windows = self.windows.lock().unwrap();
            windows.retain(|w| !w.is_closed());
            for window in windows.iter() {
                let _ = window.send(Message::Focus);
            }
            !windows.is_empty()
        };
        if open {
            return;
        }
        let mut child = self.child.lock().unwrap();
        // One that was started just now and has not connected yet is left to do so.
        if child.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None))) {
            return;
        }
        *child = platform::spawn_window();
    }

    pub fn add_window(&self, window: mpsc::UnboundedSender<Message>) {
        self.windows.lock().unwrap().push(window);
    }

    /// Collects a window process that has ended (no defunct process left behind).
    fn reap(&self) {
        let mut child = self.child.lock().unwrap();
        if child.as_mut().is_some_and(|c| !matches!(c.try_wait(), Ok(None))) {
            *child = None;
        }
    }

    /// What opening AlvaOS means: the Hub apps in their window; the small window when that is
    /// not possible (not set up, the window switched off, the NAS not reached).
    pub async fn open_interface(&self) {
        let config = self.config();
        if config.is_set_up() && config.use_window && config.connected && self.open_hub().await.is_ok() {
            return;
        }
        self.show_window();
    }

    /// A code that works once, for a minute: the Hub opened with it is signed in, with a session
    /// of its own (the app's token never reaches a page).
    async fn signed_in_url(&self) -> Result<String, String> {
        let url = self.hub_url().await.ok_or("Not connected to the NAS. Switch it on in the tray.")?;
        let token = self.token().ok_or("This computer is not signed in.")?;
        let code = Hub::new(&url).handoff(&token).await.map_err(text)?;
        Ok(format!("{url}/?handoff={code}"))
    }

    async fn open_hub(&self) -> Result<(), String> {
        platform::open_app_window(&self.signed_in_url().await?)
    }

    async fn open_browser(&self) -> Result<(), String> {
        platform::open(&self.signed_in_url().await?)
    }

    // ── What is asked for ─────────────────────────────────────────────────

    /// Connects this computer: trades the link, the code, or name and password for a session of
    /// its own, and tells the NAS its Link key.
    async fn connect(self: &Arc<Self>, how: Connect) -> Result<(), String> {
        let device = DeviceInfo::this_computer();
        let key = self.key()?;
        let public = link::public_of(&key);
        let (paired, link_id, addresses) = match how {
            Connect::Link { text: pasted } => {
                let pair = PairLink::parse(&pasted).ok_or(NOT_A_LINK)?;
                let mut result = Err(String::new());
                if let Some(nas) = &pair.link {
                    // Through Link: works at home and away, and the NAS learns this computer's key at once.
                    let link = Arc::new(Link::start(&key, direct_only()).await.map_err(text)?);
                    result = link.pair(nas, &pair.code, &device, &hints()).await.map_err(text);
                    if result.is_ok() {
                        self.net.lock().await.link = Some(link);
                    } else {
                        link.close().await;
                    }
                }
                match result {
                    Ok(paired) => (paired, pair.link.clone(), pair.addresses.clone()),
                    Err(first) => {
                        // At home: the address of the Hub, if the link has one.
                        let address = pair.addresses.first().cloned().ok_or_else(|| first.clone())?;
                        let paired = Hub::new(&address).pair(&pair.code, &device).await.map_err(|e| if first.is_empty() { text(e) } else { first.clone() })?;
                        let link_id = Hub::new(&address).register_link(&paired.token, &public).await.ok().filter(|l| pairlink::is_link_address(l));
                        (paired, link_id.or(pair.link.clone()), pair.addresses.clone())
                    }
                }
            }
            Connect::Code { code, address } => {
                let pair = PairLink::typed(&code, &address).ok_or("Type the code of the Hub (8 letters and digits) and the address of the NAS.")?;
                let hub = Hub::new(&pair.addresses[0]);
                let paired = hub.pair(&pair.code, &device).await.map_err(text)?;
                let link_id = hub.register_link(&paired.token, &public).await.ok().filter(|l| pairlink::is_link_address(l));
                (paired, link_id, pair.addresses)
            }
            Connect::Password { address, user, password, code } => {
                let address = pairlink::address(&address);
                if address.is_empty() {
                    return Err("Type the address of the NAS, as in the browser (like 192.168.1.20:8090).".into());
                }
                let hub = Hub::new(&address);
                let token = hub.sign_in(user.trim(), &password, code.trim(), &device).await.map_err(|e| {
                    if e.is::<NeedsCode>() { "needs_code".to_string() } else { text(e) }
                })?;
                let me = hub.me(&token).await.unwrap_or(Value::Null);
                let link_id = hub.register_link(&token, &public).await.ok().filter(|l| pairlink::is_link_address(l));
                let paired = Paired {
                    user: me["user"].as_str().unwrap_or(user.trim()).to_string(),
                    token,
                    device: String::new(),
                    nas_name: me["nas_name"].as_str().unwrap_or("").to_string(),
                };
                (paired, link_id, vec![address])
            }
        };
        self.store.set_secret(SESSION, &paired.token).map_err(text)?;
        let mut config = self.config();
        config.user = paired.user.clone();
        config.nas_name = paired.nas_name.clone();
        config.device_id = paired.device.clone();
        config.link = link_id;
        config.addresses = addresses;
        config.connected = true;
        self.save(config)?;
        // The key of an earlier pairing is for that NAS only.
        self.store.drop_secret(PROOF_KEY).map_err(text)?;
        self.fetch_proof_key(&paired.token).await;
        self.refused.store(0, Ordering::Relaxed);
        self.go_online().await?;
        // The name of the NAS, when the pairing did not say it.
        if self.config().nas_name.is_empty() {
            if let (Some(url), Some(token)) = (self.hub_url().await, self.token()) {
                if let Ok(me) = Hub::new(&url).me(&token).await {
                    let mut config = self.config();
                    config.nas_name = me["nas_name"].as_str().unwrap_or("").to_string();
                    self.save(config)?;
                }
            }
        }
        Ok(())
    }

    async fn choose(&self, use_window: bool, use_drive: bool, autostart: bool) -> Result<(), String> {
        let mut config = self.config();
        config.use_window = use_window;
        config.use_drive = use_drive && drive::supported();
        config.autostart = autostart;
        self.save(config.clone())?;
        if let Err(err) = platform::set_autostart(config.autostart).await {
            eprintln!("start with the computer: {err}");
        }
        let (mounted, ok) = {
            let status = self.status.lock().unwrap();
            (status.drive, status.state == "ok")
        };
        if config.use_drive != mounted && ok {
            let _ = self.set_drive(config.use_drive).await;
        }
        Ok(())
    }

    async fn set_drive(&self, on: bool) -> Result<String, String> {
        let config = self.config();
        let result = if on {
            let token = self.token().ok_or("This computer is not signed in.")?;
            let cert = self.store.dir().join("local-cert.pem");
            drive::mount(config.dav_port, &config.user, &token, config.dav_tls_port, &cert).await.map_err(text)
        } else {
            drive::unmount(config.dav_port, &config.user, config.dav_tls_port).await.map(|_| String::new()).map_err(text)
        };
        if result.is_ok() {
            self.status.lock().unwrap().drive = on;
            self.changed();
        }
        result
    }

    async fn set_connected(self: &Arc<Self>, on: bool) -> Result<(), String> {
        let mut config = self.config();
        config.connected = on;
        self.save(config)?;
        if on {
            self.go_online().await?;
        } else {
            if self.status.lock().unwrap().drive {
                let _ = self.set_drive(false).await;
            }
            self.go_offline().await;
            self.set_status("off", "", 0, "");
        }
        Ok(())
    }

    /// Signs this computer out: on the NAS (Devices) and here.
    async fn sign_out(self: &Arc<Self>) {
        let config = self.config();
        if let (Some(url), Some(token)) = (self.hub_url().await, self.token()) {
            if !config.device_id.is_empty() {
                let _ = Hub::new(&url).remove_device(&token, &config.device_id).await;
            }
        }
        self.forget().await;
        self.set_status("setup", "", 0, "");
    }

    /// One request of the window. `Ok` is its answer.
    pub async fn handle(self: &Arc<Self>, request: Request) -> Result<Value, String> {
        match request {
            Request::Subscribe => {}
            Request::Open => self.open_interface().await,
            Request::ParseLink { text } => {
                let link = PairLink::parse(&text).ok_or(NOT_A_LINK)?;
                return Ok(json!({"nas": link.nas, "user": link.user, "away": link.link.is_some()}));
            }
            Request::Connect { how } => self.connect(how).await?,
            Request::Choose { use_window, use_drive, autostart } => self.choose(use_window, use_drive, autostart).await?,
            Request::OpenHub => self.open_hub().await?,
            Request::OpenBrowser => self.open_browser().await?,
            Request::Drive { on } => {
                let place = self.set_drive(on).await?;
                let mut config = self.config();
                config.use_drive = on;
                self.save(config)?;
                return Ok(json!(place));
            }
            Request::OpenDrive => {
                let place = self.set_drive(true).await?;
                let mut config = self.config();
                config.use_drive = true;
                self.save(config)?;
                platform::open(&place)?;
            }
            Request::SetConnected { on } => self.set_connected(on).await?,
            Request::SignOut => self.sign_out().await,
            Request::RemoteShares => return syncing::remote_shares(self).await,
            Request::RemoteFolders { share, path } => return syncing::remote_folders(self, share, path).await,
            Request::AddSync { share, folder, read_only, local, on_demand } => syncing::add(self, share, folder, read_only, local, on_demand)?,
            Request::RemoveSync { id } => syncing::remove(self, &id)?,
            Request::SyncNow => syncing::start_round(self),
            Request::SyncAnswer { id, delete } => syncing::answer(self, id, delete),
            Request::PauseSync { paused } => syncing::pause(self, paused)?,
            Request::OpenSync { id } => syncing::open(self, id)?,
            Request::Licences => platform::open(&crate::licences::write(self.store.dir())?.to_string_lossy())?,
            Request::SetExclude { id, text } => syncing::set_exclude(self, &id, &text)?,
            Request::SetKeep { id, text } => syncing::set_keep(self, &id, &text)?,
            Request::FreeSpace { id } => return syncing::free_space(self, &id).map(|s| json!(s)),
        }
        Ok(Value::Null)
    }

    /// A choice in the tray's menu.
    pub async fn on_menu(self: &Arc<Self>, id: tray::Item) {
        use tray::Item;
        let set_up = self.config().is_set_up();
        match id {
            Item::Show => self.show_window(),
            Item::OpenHub if set_up && self.config().use_window => {
                if self.open_hub().await.is_err() {
                    self.show_window();
                }
            }
            Item::OpenHub => self.show_window(),
            Item::Browser if set_up => {
                if self.open_browser().await.is_err() {
                    self.show_window();
                }
            }
            Item::Browser => self.show_window(),
            Item::SyncOpen => {
                let _ = syncing::open(self, None);
            }
            Item::SyncNow => syncing::start_round(self),
            Item::Drive => {
                let on = !self.status.lock().unwrap().drive;
                let _ = self.set_drive(on).await;
            }
            Item::Connected => {
                let on = !self.config().connected;
                let _ = self.set_connected(on).await;
            }
            Item::Quit => self.quit().await,
        }
    }

    pub async fn quit(&self) -> ! {
        for window in self.windows.lock().unwrap().iter() {
            let _ = window.send(Message::Quit);
        }
        if self.status.lock().unwrap().drive {
            let config = self.config();
            let _ = drive::unmount(config.dav_port, &config.user, config.dav_tls_port).await;
        }
        syncing::unmount_all(self);
        self.go_offline().await;
        std::process::exit(0);
    }

    /// Everything that runs for as long as the app does.
    pub async fn run(self: Arc<Self>, hidden: bool) {
        let config = self.config();
        // Started by the person (not quietly at login): the interface opens once the NAS is there.
        let open_now = !hidden && config.is_set_up() && config.use_window && config.connected;
        if !hidden && !open_now || !config.is_set_up() {
            self.show_window();
        }
        syncing::watch(&self);
        tokio::spawn(syncing::run(self.clone()));
        if config.is_set_up() && config.connected {
            let online = self.go_online().await.is_ok();
            // The first round now, not only in a minute.
            self.syncing.kick.notify_one();
            if open_now {
                self.open_interface().await;
            }
            if online && config.use_drive && self.status.lock().unwrap().state == "ok" {
                let _ = self.set_drive(true).await;
            }
        } else {
            self.check().await;
        }
        loop {
            tokio::time::sleep(Duration::from_secs(CHECK_SECONDS)).await;
            self.reap();
            self.check().await;
        }
    }
}

const NOT_A_LINK: &str = "That is not a link of AlvaOS. Copy it in the Hub: Devices › Connect a computer.";
