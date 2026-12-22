// Windows: the icon and version of alvaos.exe (shown by Explorer, the installers and Task Manager).
fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("icons/icon.ico").set("ProductName", "AlvaOS").set("FileDescription", "AlvaOS");
        res.compile().expect("the Windows resources");
    }
}
