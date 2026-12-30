//! Paths in the repository. Every path from outside goes through here.

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::{fs, io};

/// The folder for what the canvas keeps while it runs. Git ignores it.
pub const STATE_DIR: &str = ".doc-canvas";
const SIDE_FOLDER: &str = ".canvas";

#[derive(Clone, Debug)]
pub struct Workspace {
    root: PathBuf,
}

/// A path that cannot be used, in words.
#[derive(Debug)]
pub struct PathError(String);

impl std::fmt::Display for PathError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for PathError {}

type Result<T> = std::result::Result<T, PathError>;

fn outside<T>(path: &str) -> Result<T> {
    Err(PathError(format!("Path is outside the repo: {path}")))
}

/// Whether a path names a Markdown file.
pub fn is_markdown(path: &str) -> bool {
    let end = path.rsplit_once('.').map(|(_, end)| end.to_ascii_lowercase());
    matches!(end.as_deref(), Some("md" | "markdown"))
}

impl Workspace {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn state_dir(&self) -> PathBuf {
        self.root.join(STATE_DIR)
    }

    /// A path in the repository, with `/` and without `.` and `..`. Refuses what is outside it, and
    /// what is git's or the canvas's own, in any case, because some file systems ignore that.
    pub fn relative(&self, path: &str) -> Result<String> {
        if path.contains('\0') {
            return Err(PathError("Invalid path".into()));
        }
        let path_with_slashes = path.replace('\\', "/");
        let is_absolute = path_with_slashes.starts_with('/');
        let mut parts: Vec<&str> = Vec::new();
        for part in path_with_slashes.split('/') {
            match part {
                "" | "." => {}
                ".." if parts.pop().is_none() && !is_absolute => return outside(path),
                ".." => {}
                part => parts.push(part),
            }
        }
        let is_state = parts.first().is_some_and(|part| part.eq_ignore_ascii_case(STATE_DIR));
        if is_state || parts.iter().any(|part| part.eq_ignore_ascii_case(".git")) {
            return Err(PathError(format!("Path is not available: {path}")));
        }
        Ok(parts.join("/"))
    }

    pub fn resolve(&self, path: &str) -> Result<PathBuf> {
        Ok(self.root.join(self.relative(path)?))
    }

    /// Also follows links: the file, or the nearest folder that is there, must be in the repository.
    pub fn resolve_real(&self, path: &str) -> Result<PathBuf> {
        let full = self.resolve(path)?;
        let Ok(root) = self.root.canonicalize() else { return outside(path) };
        match full.ancestors().find_map(|folder| folder.canonicalize().ok()) {
            Some(real) if real.starts_with(&root) => Ok(full),
            _ => outside(path),
        }
    }

    /// The real path of a file that can be shown, or `None` when it is not there or is hidden, such as
    /// `.env`, by its own name or by that of what it links to.
    pub fn servable(&self, path: &str) -> Result<Option<PathBuf>> {
        let full = self.resolve_real(path)?;
        let is_shown = |root: &Path, path: &Path| {
            let inside = path.strip_prefix(root).ok().filter(|path| !path.as_os_str().is_empty());
            let is_hidden = |part: Component| part.as_os_str().to_string_lossy().starts_with('.');
            inside.is_some_and(|path| !path.components().any(is_hidden))
        };
        let (Ok(root), Ok(real)) = (self.root.canonicalize(), full.canonicalize()) else {
            return Ok(None);
        };
        Ok(Some(real).filter(|real| is_shown(&self.root, &full) && is_shown(&root, real)))
    }

    /// The path of a document as it is named everywhere.
    pub fn document(&self, path: &str) -> Result<String> {
        let relative = self.relative(path)?;
        if !is_markdown(&relative) {
            return Err(PathError(format!("Not a Markdown file: {path}")));
        }
        Ok(relative)
    }

    /// The folder of the side files of a document: `docs/plan.canvas` for `docs/plan.md`. Another
    /// ending stays, so that no two documents have the same folder.
    pub fn side_folder(&self, document: &str) -> PathBuf {
        let name = document.strip_suffix(".md").unwrap_or(document);
        self.root.join(format!("{name}{SIDE_FOLDER}"))
    }

    /// The path in the repository of a file in it.
    pub fn name(&self, path: &Path) -> String {
        path.strip_prefix(&self.root).unwrap_or(path).to_string_lossy().replace('\\', "/")
    }

    /// Every Markdown file. Leaves out hidden folders and those with what others made or built.
    pub fn documents(&self) -> Vec<String> {
        const MAX: usize = 5000;
        const SKIP: [&str; 8] =
            ["node_modules", "dist", "build", "out", "coverage", "vendor", "target", ".venv"];
        let is_skipped = |name: &str| {
            SKIP.contains(&name) || name.starts_with('.') || name.ends_with(SIDE_FOLDER)
        };
        let mut found = Vec::new();
        let mut folders = vec![self.root.clone()];
        while let Some(folder) = folders.pop() {
            for (name, entry) in entries(&folder) {
                let Ok(kind) = entry.file_type() else { continue };
                if kind.is_dir() && !is_skipped(&name) {
                    folders.push(entry.path());
                } else if kind.is_file() && is_markdown(&name) && found.len() < MAX {
                    found.push(self.name(&entry.path()));
                }
            }
        }
        found.sort();
        found
    }
}

/// The path that an address in a document leads to: from its folder, or with a `/` from the top. `None`
/// when that is outside the repository.
pub fn linked(document: &str, address: &str) -> Option<String> {
    let folder = document.rsplit_once('/').map_or("", |(folder, _)| folder);
    let folder = if address.starts_with('/') { "" } else { folder };
    let mut parts: Vec<_> = folder.split('/').filter(|part| !part.is_empty()).collect();
    for part in address.split('/') {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()?),
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// What is in a folder, in the order of the names. Nothing when it cannot be read.
pub fn entries(folder: &Path) -> Vec<(String, fs::DirEntry)> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    let name = |entry: &fs::DirEntry| entry.file_name().to_string_lossy().into_owned();
    let mut entries: Vec<_> = entries.map(|entry| (name(&entry), entry)).collect();
    entries.sort_by(|(a, _), (b, _)| a.cmp(b));
    entries
}

/// The JSON files in a folder.
pub fn json_files(folder: &Path) -> Vec<PathBuf> {
    let paths = entries(folder).into_iter().map(|(_, entry)| entry.path());
    paths.filter(|path| path.extension() == Some(OsStr::new("json"))).collect()
}

/// Whether an error says that there is no such file. A name that no file can have, such as an address on
/// Windows, is one of nothing too.
fn is_missing(error: &io::Error) -> bool {
    matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::InvalidFilename)
}

/// The text of a file, or `None` when it is not there.
pub fn read(path: &Path) -> io::Result<Option<String>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(error) if is_missing(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

/// Reads a document. What is not UTF-8 is refused, since saving it would write other characters.
pub fn read_document(path: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(path) {
        Err(error) if is_missing(&error) => Ok(None),
        text => text.map(Some),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_stays_in_the_repository() {
        let workspace = Workspace::new("/repo");
        for (path, name) in [
            ("docs/a.md", "docs/a.md"),
            ("/docs//./x/../a.md", "docs/a.md"),
            (r"docs\a.md", "docs/a.md"),
        ] {
            assert_eq!(workspace.document(path).ok().as_deref(), Some(name));
        }
        for path in [
            "../a.md",
            "docs/../../a.md",
            ".git/a.md",
            "sub/.GIT/a.md",
            ".Doc-Canvas/a.md",
            "a\0.md",
            "a.txt",
        ] {
            assert!(workspace.document(path).is_err(), "{path}");
        }
    }

    #[test]
    fn documents_have_folders_of_their_own() {
        let workspace = Workspace::new("/repo");
        assert_eq!(workspace.side_folder("docs/a.md"), Path::new("/repo/docs/a.canvas"));
        assert_eq!(workspace.side_folder("a.markdown"), Path::new("/repo/a.markdown.canvas"));
    }

    // Windows lets only an administrator make one.
    #[cfg(unix)]
    #[test]
    fn a_link_cannot_lead_out() {
        let folder = std::env::temp_dir().join(doc_live::new_id('w'));
        let (root, other) = (folder.join("repo"), folder.join("other"));
        fs::create_dir_all(&root).expect("a folder");
        fs::create_dir_all(&other).expect("a folder");
        fs::write(root.join(".env"), "SECRET").expect("a file");
        fs::write(root.join("a.md"), "Text").expect("a file");
        std::os::unix::fs::symlink(&other, root.join("link")).expect("a link");
        std::os::unix::fs::symlink(root.join(".env"), root.join("shown")).expect("a link");
        let workspace = Workspace::new(&root);
        assert!(workspace.resolve_real("link/new/a.md").is_err());
        assert!(workspace.resolve_real("docs/new/a.md").is_ok());
        let is_shown = |path: &str| workspace.servable(path).expect("a path").is_some();
        assert!(is_shown("a.md"));
        assert!(!is_shown(".env") && !is_shown("shown") && !is_shown("missing.md"));
        fs::remove_dir_all(&folder).expect("removed");
    }
}
