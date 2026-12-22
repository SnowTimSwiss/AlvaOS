//! The check of the NAS at home against the real endpoint (backend/hub_proof.py, in a small Flask
//! app of its own), and against strangers at the same address. The first needs python3 with
//! `pip install flask`; skipped (with a note) where there is none.

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

use alvaos_core::hub::Hub;
use alvaos_core::nas_proof::{check, Gate, ProofKey};
use alvaos_core::proxy::{Proxy, Way};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// The NAS: the real blueprint, a session "tok" standing in for the sign-in.
const NAS: &str = r#"
import sys, tempfile
sys.path.insert(0, sys.argv[1])
from flask import Flask, jsonify, request
from werkzeug.serving import make_server
import hub_data, hub_proof
state = tempfile.mkdtemp()
def need_session(app_id):
    if 'alvaos_files=tok' in request.headers.get('Cookie', ''):
        return {'user': 'anna'}, None
    return None, (jsonify({'error': 'Sign in first.'}), 401)
hub_data.init(need_session=need_session, state_dir=lambda: state)
app = Flask('nas')
app.register_blueprint(hub_proof.bp)
@app.get('/api/me')
def me():
    return jsonify({'cookie': request.headers.get('Cookie', '')})
server = make_server('127.0.0.1', 0, app, threaded=True)
print(server.server_port, flush=True)
server.serve_forever()
"#;

struct Nas(Child, String);

impl Drop for Nas {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn nas() -> Option<Nas> {
    let backend = concat!(env!("CARGO_MANIFEST_DIR"), "/../../backend");
    let mut child = ["python3", "python"].iter().find_map(|python| {
        let found = Command::new(python).args(["-c", "import flask"]).stderr(Stdio::null()).status();
        found.ok().filter(|s| s.success())?;
        Command::new(python).args(["-B", "-c", NAS, backend]).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()
    })?;
    let mut port = String::new();
    BufReader::new(child.stdout.take()?).read_line(&mut port).ok()?;
    Some(Nas(child, format!("127.0.0.1:{}", port.trim().parse::<u16>().ok()?)))
}

#[tokio::test]
async fn the_real_nas_proves_itself_and_only_with_the_key_it_gave() {
    let Some(nas) = nas() else {
        eprintln!("skipped: needs python3 with flask");
        return;
    };
    let address = nas.1.clone();
    let hub = Hub::new(&format!("http://{address}"));
    assert!(hub.proof_key("someone else").await.is_err(), "only a signed-in computer gets a key");
    let key = hub.proof_key("tok").await.unwrap();
    assert!(check(&address, &key).await);
    let other = ProofKey { id: key.id.clone(), key: "00".repeat(32) };
    assert!(!check(&address, &other).await);
    assert!(!check(&address, &ProofKey::default()).await);

    // Through the address on this computer: the session arrives once the NAS has proven itself.
    let gate = Arc::new(Gate::new(address.clone(), key));
    let proxy = Proxy::start(0, Way::Proven(address.clone(), gate)).await.unwrap();
    let me = Hub::new(&proxy.url()).me("tok").await.unwrap();
    assert_eq!(me["cookie"], "alvaos_files=tok");

    // With a key of another NAS nothing goes through.
    let gate = Arc::new(Gate::new(address.clone(), other));
    let proxy = Proxy::start(0, Way::Proven(address, gate)).await.unwrap();
    assert!(Hub::new(&proxy.url()).me("tok").await.is_err());
}

/// Another device that has the NAS's address: it answers everything, and notes what it was sent.
async fn stranger(reply: String) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let note = seen.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else { continue };
            let mut chunk = [0u8; 4096];
            let n = socket.read(&mut chunk).await.unwrap_or(0);
            note.lock().unwrap().push(String::from_utf8_lossy(&chunk[..n]).into_owned());
            let _ = socket.write_all(reply.as_bytes()).await;
            let _ = socket.shutdown().await;
        }
    });
    (address, seen)
}

#[tokio::test]
async fn a_stranger_at_the_nas_address_gets_the_question_and_nothing_else() {
    let body = format!(r#"{{"client":"127.0.0.1","proof":"{}","success":true}}"#, "a".repeat(64));
    let ok = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let (elsewhere, followed) = stranger(ok.clone()).await;
    let moved = format!(
        "HTTP/1.1 302 Found\r\nLocation: http://{elsewhere}/x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    for reply in [ok, moved] {
        let (address, seen) = stranger(reply).await;
        let key = ProofKey { id: "0".repeat(24), key: "11".repeat(32) };
        let proxy = Proxy::start(0, Way::Proven(address.clone(), Arc::new(Gate::new(address, key)))).await.unwrap();
        assert!(Hub::new(&proxy.url()).me("secret-session").await.is_err());
        let seen = seen.lock().unwrap();
        assert!(!seen.is_empty(), "it was asked");
        for request in seen.iter() {
            assert!(request.starts_with("GET /api/nas-proof?"), "{request}");
            assert!(!request.contains("secret-session") && !request.to_lowercase().contains("cookie"), "{request}");
        }
    }
    assert!(followed.lock().unwrap().is_empty(), "no redirect is followed");
}
