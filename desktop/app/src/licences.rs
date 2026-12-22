//! The licences of what the app is built from and carries (app/package/licences.py makes the file).
//! It is inside the program, so it comes with every package; the packages also install it.

use std::path::{Path, PathBuf};

const TEXT: &str = include_str!("../package/LICENCES.txt");

/// The file in the app's folder, written anew so that it is this version's.
pub fn write(dir: &Path) -> Result<PathBuf, String> {
    let path = dir.join("licences.txt");
    std::fs::create_dir_all(dir)
        .and_then(|()| std::fs::write(&path, TEXT))
        .map_err(|e| format!("The licences cannot be written: {e}"))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::TEXT;

    #[test]
    fn every_crate_of_cargo_lock_and_the_fonts_are_named() {
        let lock = include_str!("../../Cargo.lock");
        let lines: Vec<&str> = TEXT.lines().collect();
        let missing: Vec<String> = lock
            .split("[[package]]")
            .filter(|block| block.lines().any(|l| l.starts_with("source = ")))
            .filter_map(|block| {
                let field = |key: &str| block.lines().find_map(|l| l.strip_prefix(key)?.strip_suffix('"'));
                Some(format!("{} {}:", field("name = \"")?, field("version = \"")?))
            })
            .filter(|start| !lines.iter().any(|line| line.starts_with(start.as_str())))
            .collect();
        assert!(missing.is_empty(), "run app/package/licences.py, missing: {missing:?}");
        for font in ["UBUNTU FONT LICENCE Version 1.0", "SIL OPEN FONT LICENSE Version 1.1", "Bitstream"] {
            assert!(TEXT.contains(font), "{font}");
        }
    }
}
