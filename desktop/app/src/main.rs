//! AlvaOS for the computer (docs/DESKTOP.md). One program, two processes:
//!
//! - the background app (`alvaos`, `alvaos --hidden`): the tray icon, the connection to the NAS,
//!   the sync folders. It draws nothing.
//! - the window (`alvaos --window`): started when something is to be seen, gone when closed.
//!
//! Starting `alvaos` while it runs only tells the running one.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent;
mod ipc;
mod licences;
mod platform;
mod syncing;
mod tray;
mod ui;

use std::fs::File;
use std::path::Path;
use std::sync::Arc;

use alvaos_core::config::Store;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let hidden = args.iter().any(|a| a == "--hidden");
    let store = Store::open();
    if args.iter().any(|a| a == "--window") {
        if let Err(err) = ui::run(store.dir()) {
            eprintln!("the window could not be opened: {err}");
            std::process::exit(1);
        }
        return;
    }
    let lock = match only_one(store.dir()) {
        Ok(Some(lock)) => lock,
        Ok(None) => {
            // Running already. Started by the person (not at login): show it.
            if !hidden {
                tell_running(store.dir());
            }
            return;
        }
        Err(err) => {
            eprintln!("AlvaOS cannot use its folder {}: {err}", store.dir().display());
            std::process::exit(1);
        }
    };
    #[cfg(target_os = "linux")]
    platform::end_replaced_instances();
    run_agent(store, hidden);
    drop(lock);
}

/// The one background app of this person: a lock on a file in the app's folder, which the system
/// releases when the process ends, however it ends. `None`: another holds it.
fn only_one(dir: &Path) -> std::io::Result<Option<File>> {
    std::fs::create_dir_all(dir)?;
    let file = File::options().create(true).truncate(false).write(true).open(dir.join("instance.lock"))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

fn tell_running(dir: &Path) {
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return };
    runtime.block_on(async {
        // It may be starting this very moment.
        for _ in 0..20 {
            if let Ok((mut reader, mut writer)) = ipc::connect(dir).await {
                if writer.write(&ipc::Envelope { id: 1, request: ipc::Request::Open }).await.is_ok() {
                    let _ = reader.read::<ipc::Message>().await;
                }
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    });
}

/// Takes the windows' requests; each connection in its own task.
async fn serve(agent: Arc<agent::Agent>, server: ipc::Server) {
    loop {
        let Ok(stream) = server.accept().await else {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            continue;
        };
        let handshake = server.handshake(stream);
        let agent = agent.clone();
        tokio::spawn(async move {
            let Ok((reader, writer)) = handshake.await else { return };
            talk(agent, reader, writer).await;
        });
    }
}

async fn talk(agent: Arc<agent::Agent>, mut reader: ipc::Reader, mut writer: ipc::Writer) {
    let (out, mut outgoing) = tokio::sync::mpsc::unbounded_channel::<ipc::Message>();
    tokio::spawn(async move {
        while let Some(message) = outgoing.recv().await {
            if writer.write(&message).await.is_err() {
                break;
            }
        }
    });
    while let Ok(envelope) = reader.read::<ipc::Envelope>().await {
        if matches!(envelope.request, ipc::Request::Subscribe) {
            agent.add_window(out.clone());
            tokio::spawn(push_state(agent.clone(), out.clone()));
        }
        let (agent, out) = (agent.clone(), out.clone());
        // Each in its own task: a slow one (connecting) holds nothing else up.
        tokio::spawn(async move {
            let result = agent.handle(envelope.request).await;
            let (ok, error) = match result {
                Ok(value) => (Some(value), None),
                Err(error) => (None, Some(error)),
            };
            let _ = out.send(ipc::Message::Reply { id: envelope.id, ok, error });
        });
    }
}

/// The state, and again only when something in it changed: the window draws nothing otherwise.
async fn push_state(agent: Arc<agent::Agent>, out: tokio::sync::mpsc::UnboundedSender<ipc::Message>) {
    let mut changes = agent.subscribe();
    let mut last = None;
    loop {
        let state = agent.state();
        if last.as_ref() != Some(&state) {
            if out.send(ipc::Message::State { state: Box::new(state.clone()) }).is_err() {
                return;
            }
            last = Some(state);
        }
        tokio::select! {
            _ = out.closed() => return,
            changed = changes.changed() => if changed.is_err() { return },
        }
        // Many changes in a row (a sync round) become one.
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        changes.borrow_and_update();
    }
}

fn run_agent(store: Store, hidden: bool) {
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("a runtime");
    let agent = Arc::new(agent::Agent::new(store));
    let server = match runtime.block_on(ipc::Server::start(agent.store.dir())) {
        Ok(server) => server,
        Err(err) => {
            eprintln!("AlvaOS could not start: {err:#}");
            std::process::exit(1);
        }
    };
    let (clicks, mut clicked) = tokio::sync::mpsc::unbounded_channel::<tray::Item>();
    runtime.spawn(serve(agent.clone(), server));
    runtime.spawn({
        let agent = agent.clone();
        async move {
            while let Some(item) = clicked.recv().await {
                let agent = agent.clone();
                tokio::spawn(async move { agent.on_menu(item).await });
            }
        }
    });
    runtime.spawn(agent.clone().run(hidden));
    // The tray lives on this thread (Windows and macOS need it there) until Quit ends the process.
    tray::run(&runtime, agent, clicks);
}
