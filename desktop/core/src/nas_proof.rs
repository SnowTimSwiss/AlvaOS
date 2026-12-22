//! The check that a plain http address at home is really the NAS, before the session goes there
//! (backend/hub_proof.py, as the Android app does it): a random number goes out, without cookie or
//! token, and only the NAS can answer it with this computer's key. The key is handed out at pairing
//! and sign-in. AlvaOS Link and HTTPS need no such check.

use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::hub::is_home;

/// How long a good answer counts while the computer keeps the same address: a network change
/// within it, to one that gives the same address, is the gap that remains.
const GOOD_FOR: Duration = Duration::from_secs(10);
/// A bad answer counts this long, so that a stranger is not asked for every connection.
const BAD_FOR: Duration = Duration::from_secs(2);

/// This computer's key to check the NAS with (`/api/devices/proof-key`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ProofKey {
    pub id: String,
    pub key: String,
}

impl ProofKey {
    fn secret(&self) -> Option<Vec<u8>> {
        if !self.id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        unhex(&self.key).filter(|secret| !secret.is_empty())
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.is_ascii() || !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok()).collect()
}

/// Whether `proof` is what only the NAS can answer: this computer's key over the question.
fn answers(key: &[u8], nonce: &str, host: &str, client: &str, proof: &str) -> bool {
    let message = format!("alvaos-proof-1\n{nonce}\n{host}\n{client}");
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, key);
    unhex(proof).is_some_and(|tag| ring::hmac::verify(&key, message.as_bytes(), &tag).is_ok())
}

fn private(ip: IpAddr) -> bool {
    match ip {
        // 100.64/10: carrier networks and Tailscale.
        IpAddr::V4(v4) => is_home(&v4.to_string()) || (v4.octets()[0] == 100 && (v4.octets()[1] & 0xc0) == 64),
        IpAddr::V6(v6) => is_home(&v6.to_string()),
    }
}

/// Asks `address` (`host:port`) to prove that it is the NAS that gave `key`. Nothing but the
/// question goes there.
pub async fn check(address: &str, key: &ProofKey) -> bool {
    ask(address, key).await.unwrap_or(false)
}

async fn ask(address: &str, key: &ProofKey) -> Result<bool> {
    #[derive(Deserialize)]
    struct Answer {
        client: String,
        proof: String,
    }
    let secret = key.secret().context("no key")?;
    let mut nonce = [0u8; 24];
    SystemRandom::new().fill(&mut nonce).map_err(|_| anyhow!("no random numbers"))?;
    let nonce = hex(&nonce);
    let url = url::Url::parse(&format!("http://{address}/api/nas-proof?id={}&nonce={nonce}", key.id))?;
    // As it goes out in the Host header.
    let host = url.host_str().context("no host")?;
    let host = match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    };
    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(6))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()?;
    let response = http.get(url).send().await?;
    if response.status() != reqwest::StatusCode::OK {
        return Ok(false);
    }
    let got: Answer = response.json().await?;
    // As the Android app of a phone without Link: the address the NAS saw this computer at is not
    // compared, because something in between (a VPN) may change it.
    Ok(answers(&secret, &nonce, &host, &got.client, &got.proof))
}

/// The way to the NAS at home, opened only after it has proven itself on this network.
pub struct Gate {
    /// The Hub at home, `host:port`: the one that answers the question.
    address: String,
    key: ProofKey,
    /// The last answer: with which address of this computer, when, and whether it was good.
    last: Mutex<Option<(Option<IpAddr>, Instant, bool)>>,
}

impl Gate {
    pub fn new(address: impl Into<String>, key: ProofKey) -> Self {
        Self { address: address.into(), key, last: Mutex::new(None) }
    }

    /// Ok when a connection may go to the NAS now.
    pub async fn open(&self) -> Result<()> {
        let mut last = self.last.lock().await;
        let targets: Vec<SocketAddr> =
            tokio::net::lookup_host(&self.address).await.map(Iterator::collect).unwrap_or_default();
        // A public address is one of a kind; only in a home network can a stranger have the same.
        if !targets.is_empty() && !targets.iter().any(|a| private(a.ip())) {
            return Ok(());
        }
        let here = match targets.first() {
            Some(target) => local_address(*target).await,
            None => None,
        };
        let good = match *last {
            Some((ip, at, good)) if ip == here && at.elapsed() < if good { GOOD_FOR } else { BAD_FOR } => good,
            _ => {
                let good = check(&self.address, &self.key).await;
                *last = Some((here, Instant::now(), good));
                good
            }
        };
        if good {
            Ok(())
        } else {
            Err(anyhow!("{} did not prove to be your NAS; nothing was sent to it.", self.address))
        }
    }
}

/// The address this computer would use to reach `target`; nothing is sent.
async fn local_address(target: SocketAddr) -> Option<IpAddr> {
    let any = if target.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" };
    let socket = tokio::net::UdpSocket::bind(any).await.ok()?;
    socket.connect(target).await.ok()?;
    Some(socket.local_addr().ok()?.ip())
}
