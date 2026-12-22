//! How the window and the background app talk: the window runs as a process of its own, so that
//! closing it frees all of its memory, and the background app (tray, connection, sync) stays
//! small. One JSON message per line over a loopback connection. Where to connect and the key that
//! proves both sides are the same person's are in `ipc.json` in the app's folder, which only that
//! person can read.

use std::path::{Path, PathBuf};

use anyhow::{anyhow, bail, Context, Result};
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{TcpListener, TcpStream};

use alvaos_core::link::{hex, new_key, unhex};

// ── What the window shows ────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    pub set_up: bool,
    pub nas: String,
    pub user: String,
    /// The NAS has AlvaOS Link on.
    pub link: bool,
    pub use_window: bool,
    pub use_drive: bool,
    pub connected: bool,
    pub autostart: bool,
    pub hub_url: String,
    pub status: Status,
    pub platform: String,
    pub drive_supported: bool,
    pub version: String,
    pub computer: String,
    pub sync: SyncState,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Status {
    /// `setup`, `off`, `connecting`, `ok`, `offline`, `signed_out`.
    pub state: String,
    /// `direct`, `relay` or `home` (a NAS without Link, at home).
    pub route: String,
    pub ms: u64,
    pub message: String,
    pub drive: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SyncState {
    pub folders: Vec<Folder>,
    pub paused: bool,
    pub root: PathBuf,
    /// "Syncing…", "Synced 2 min ago".
    pub line: String,
    pub on_demand_supported: bool,
    /// Windows: every new folder downloads files when they are opened.
    pub on_demand_forced: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Folder {
    pub id: String,
    pub label: String,
    pub local: PathBuf,
    pub read_only: bool,
    pub exclude: Vec<String>,
    pub conflicts: Vec<String>,
    pub on_demand: bool,
    pub keep: Vec<String>,
    pub status: FolderStatus,
    pub ago: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FolderStatus {
    /// `waiting`, `syncing`, `ok`, `problem`, `ask` (many deletions), `paused`.
    pub state: String,
    /// When the last round of this folder ended (seconds since 1970).
    pub last: Option<i64>,
    pub message: String,
    /// Files a round would delete, waiting for a yes.
    pub ask: usize,
    pub problems: Vec<String>,
    pub changed: usize,
    /// On-demand folders: "1,204 files · 3.2 GB here".
    pub stats: String,
    /// While a round runs: which file, and how far.
    pub progress: Option<Progress>,
    /// Conflict copies made here (shown while they are still there).
    pub conflicts: Vec<String>,
    /// What was done lately, the newest first.
    pub recent: Vec<Activity>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
    pub current: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Activity {
    pub at: i64,
    pub text: String,
}

// ── Messages ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "how", rename_all = "lowercase")]
pub enum Connect {
    Link { text: String },
    Code { code: String, address: String },
    Password { address: String, user: String, password: String, code: String },
}

/// What the window (or a second start of the app) asks of the background app.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum Request {
    /// The window: send the state now and whenever it changes.
    Subscribe,
    /// The app was started again: show what opening AlvaOS means.
    Open,
    ParseLink { text: String },
    Connect { how: Connect },
    Choose { use_window: bool, use_drive: bool, autostart: bool },
    OpenHub,
    OpenBrowser,
    Drive { on: bool },
    /// Mounts the drive if needed, and shows it in the file manager.
    OpenDrive,
    SetConnected { on: bool },
    SignOut,
    RemoteShares,
    RemoteFolders { share: String, path: String },
    AddSync { share: String, folder: String, read_only: bool, local: Option<PathBuf>, on_demand: bool },
    RemoveSync { id: String },
    SyncNow,
    SyncAnswer { id: String, delete: bool },
    PauseSync { paused: bool },
    OpenSync { id: Option<String> },
    Licences,
    SetExclude { id: String, text: String },
    SetKeep { id: String, text: String },
    FreeSpace { id: String },
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Envelope {
    pub id: u64,
    #[serde(flatten)]
    pub request: Request,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Message {
    Reply { id: u64, ok: Option<Value>, error: Option<String> },
    State { state: Box<State> },
    /// Bring the window to the front.
    Focus,
    /// The background app is quitting.
    Quit,
}

// ── Finding and proving each other ────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
struct Address {
    port: u16,
    key: String,
}

#[derive(Serialize, Deserialize)]
struct Hello {
    nonce: String,
    #[serde(default)]
    proof: String,
}

fn nonce() -> String {
    hex(&new_key())
}

fn proof(key: &[u8], side: &str, nonce: &str) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, key);
    let tag = hmac::sign(&key, format!("{side}:{nonce}").as_bytes());
    tag.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

fn check(key: &[u8], side: &str, nonce: &str, given: &str) -> bool {
    let want = proof(key, side, nonce);
    // Every byte is looked at, whatever the first difference.
    want.len() == given.len() && want.bytes().zip(given.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

pub struct Reader(BufReader<OwnedReadHalf>);
pub struct Writer(OwnedWriteHalf);

/// A message is small; anything longer is not one of ours.
const MAX_LINE: usize = 4 * 1024 * 1024;

impl Reader {
    pub async fn read<T: for<'a> Deserialize<'a>>(&mut self) -> Result<T> {
        let mut line = Vec::new();
        loop {
            let chunk = self.0.fill_buf().await?;
            if chunk.is_empty() {
                bail!("the connection ended");
            }
            let end = chunk.iter().position(|b| *b == b'\n');
            line.extend_from_slice(&chunk[..end.unwrap_or(chunk.len())]);
            let used = end.map(|e| e + 1).unwrap_or(chunk.len());
            self.0.consume(used);
            if line.len() > MAX_LINE {
                bail!("the message is too long");
            }
            if end.is_some() {
                return Ok(serde_json::from_slice(&line)?);
            }
        }
    }
}

impl Writer {
    pub async fn write<T: Serialize>(&mut self, message: &T) -> Result<()> {
        let mut line = serde_json::to_vec(message)?;
        line.push(b'\n');
        self.0.write_all(&line).await?;
        Ok(())
    }
}

fn split(stream: TcpStream) -> (Reader, Writer) {
    let _ = stream.set_nodelay(true);
    let (r, w) = stream.into_split();
    (Reader(BufReader::new(r)), Writer(w))
}

pub struct Server {
    listener: TcpListener,
    key: [u8; 32],
}

impl Server {
    /// Listens on a free loopback port and writes where and with which key into `dir`.
    pub async fn start(dir: &Path) -> Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.context("no free port on this computer")?;
        let key = new_key();
        let address = Address { port: listener.local_addr()?.port(), key: hex(&key) };
        alvaos_core::config::write_private(dir, "ipc.json", &serde_json::to_string(&address)?)?;
        Ok(Self { listener, key })
    }

    pub async fn accept(&self) -> Result<TcpStream> {
        Ok(self.listener.accept().await?.0)
    }

    /// The other side proves it can read `ipc.json`, and so do we.
    pub fn handshake(&self, stream: TcpStream) -> impl std::future::Future<Output = Result<(Reader, Writer)>> + Send + 'static {
        let key = self.key;
        async move {
            let (mut reader, mut writer) = split(stream);
            let exchange = async {
                let hello: Hello = reader.read().await?;
                let mine = nonce();
                writer.write(&Hello { nonce: mine.clone(), proof: proof(&key, "server", &hello.nonce) }).await?;
                let answer: Hello = reader.read().await?;
                if !check(&key, "client", &mine, &answer.proof) {
                    bail!("not the same person");
                }
                Ok(())
            };
            tokio::time::timeout(std::time::Duration::from_secs(10), exchange).await??;
            Ok((reader, writer))
        }
    }
}

/// Connects to the background app of this person, if it runs.
pub async fn connect(dir: &Path) -> Result<(Reader, Writer)> {
    let text = std::fs::read_to_string(dir.join("ipc.json")).context("AlvaOS is not running")?;
    let address: Address = serde_json::from_str(&text)?;
    let key = unhex(&address.key).ok_or_else(|| anyhow!("ipc.json is damaged"))?;
    let stream = TcpStream::connect(("127.0.0.1", address.port)).await.context("AlvaOS is not running")?;
    let (mut reader, mut writer) = split(stream);
    let mine = nonce();
    writer.write(&Hello { nonce: mine.clone(), proof: String::new() }).await?;
    let answer: Hello = reader.read().await?;
    if !check(&key, "server", &mine, &answer.proof) {
        bail!("something else is listening there");
    }
    writer.write(&Hello { nonce: String::new(), proof: proof(&key, "client", &answer.nonce) }).await?;
    Ok((reader, writer))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        std::env::temp_dir().join(format!("alvaos-ipc-{}", hex(&new_key()[..6])))
    }

    #[tokio::test]
    async fn both_sides_prove_themselves_and_talk() {
        let dir = temp();
        let server = Server::start(&dir).await.unwrap();
        let (client, served) = tokio::join!(connect(&dir), async {
            let stream = server.accept().await.unwrap();
            server.handshake(stream).await
        });
        let ((mut cr, mut cw), (mut sr, mut sw)) = (client.unwrap(), served.unwrap());
        cw.write(&Envelope { id: 7, request: Request::Drive { on: true } }).await.unwrap();
        let got: Envelope = sr.read().await.unwrap();
        assert!(matches!((got.id, got.request), (7, Request::Drive { on: true })));
        sw.write(&Message::Focus).await.unwrap();
        assert!(matches!(cr.read::<Message>().await.unwrap(), Message::Focus));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_stranger_with_the_wrong_key_is_turned_away() {
        let dir = temp();
        let server = Server::start(&dir).await.unwrap();
        let mut address: Address = serde_json::from_str(&std::fs::read_to_string(dir.join("ipc.json")).unwrap()).unwrap();
        address.key = hex(&new_key());
        std::fs::write(dir.join("ipc.json"), serde_json::to_string(&address).unwrap()).unwrap();
        let (client, served) = tokio::join!(connect(&dir), async {
            let stream = server.accept().await.unwrap();
            server.handshake(stream).await
        });
        assert!(client.is_err() && served.is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn only_this_person_can_read_the_key() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp();
        let _server = Server::start(&dir).await.unwrap();
        assert_eq!(std::fs::metadata(dir.join("ipc.json")).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = std::fs::remove_dir_all(dir);
    }
}
