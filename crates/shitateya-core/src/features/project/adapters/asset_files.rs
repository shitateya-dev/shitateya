use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use crate::features::project::application::ports::AssetFileStorePort;
use crate::features::project::domain::asset_links::normalize_lexically;
use crate::features::project::domain::ProjectError;

/// 手元のファイルシステム上の素材ファイル。
#[derive(Default)]
pub struct LocalAssetFileStore {
    copy_seq: AtomicU32,
}

impl AssetFileStorePort for LocalAssetFileStore {
    fn absolute_path(&self, path: &str) -> Result<String, ProjectError> {
        let raw = Path::new(path.trim());
        let joined = if raw.is_absolute() {
            raw.to_path_buf()
        } else {
            std::env::current_dir()
                .map_err(|err| ProjectError::Storage(format!("Current directory unknown: {err}")))?
                .join(raw)
        };
        Ok(canonical_or_lexical(&joined).to_string_lossy().into_owned())
    }

    fn is_file(&self, path: &str) -> bool {
        Path::new(path).is_file()
    }

    fn file_size(&self, path: &str) -> Option<u64> {
        fs::metadata(path)
            .ok()
            .filter(|m| m.is_file())
            .map(|m| m.len())
    }

    fn same_content(&self, left: &str, right: &str) -> Result<bool, ProjectError> {
        let (Ok(left_meta), Ok(right_meta)) = (fs::metadata(left), fs::metadata(right)) else {
            return Ok(false);
        };
        if left_meta.len() != right_meta.len() {
            return Ok(false);
        }
        let mut left_file = fs::File::open(left).map_err(read_error(left))?;
        let mut right_file = fs::File::open(right).map_err(read_error(right))?;
        let mut left_buf = vec![0u8; 64 * 1024];
        let mut right_buf = vec![0u8; 64 * 1024];
        loop {
            let read = left_file.read(&mut left_buf).map_err(read_error(left))?;
            if read == 0 {
                return Ok(true);
            }
            right_file
                .read_exact(&mut right_buf[..read])
                .map_err(read_error(right))?;
            if left_buf[..read] != right_buf[..read] {
                return Ok(false);
            }
        }
    }

    fn copy_file(&self, from: &str, to: &str) -> Result<(), ProjectError> {
        let target = Path::new(to);
        let parent = target.parent().filter(|p| !p.as_os_str().is_empty());
        if let Some(dir) = parent {
            fs::create_dir_all(dir).map_err(|err| {
                ProjectError::Storage(format!(
                    "Create assets folder '{}' failed: {err}",
                    dir.display()
                ))
            })?;
        }
        let file_name = target
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "asset".to_string());
        let seq = self.copy_seq.fetch_add(1, Ordering::Relaxed);
        let staging = target.with_file_name(format!(
            ".{file_name}.shitateya-copy-{}-{seq}",
            std::process::id()
        ));
        let result = fs::copy(from, &staging).and_then(|copied| {
            let source_len = fs::metadata(from)?.len();
            if copied != source_len {
                return Err(io::Error::other(format!(
                    "copied {copied} of {source_len} bytes"
                )));
            }
            fs::rename(&staging, target)
        });
        if let Err(err) = result {
            let _ = fs::remove_file(&staging);
            return Err(ProjectError::Storage(format!(
                "Copy '{from}' to '{to}' failed: {err}"
            )));
        }
        Ok(())
    }

    fn read_bytes(&self, path: &str) -> Result<Vec<u8>, ProjectError> {
        fs::read(path).map_err(read_error(path))
    }

    fn list_files(&self, dir: &str, limit: usize) -> Result<Vec<(String, u64)>, ProjectError> {
        let root = PathBuf::from(dir);
        if !root.is_dir() {
            return Err(ProjectError::InvalidSpec(format!(
                "Search folder does not exist: {dir}"
            )));
        }
        let mut found = Vec::new();
        let mut pending = vec![root];
        while let Some(current) = pending.pop() {
            let Ok(entries) = fs::read_dir(&current) else {
                continue;
            };
            for entry in entries.flatten() {
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                let path = entry.path();
                if file_type.is_dir() {
                    pending.push(path);
                } else if let Ok(meta) = fs::metadata(&path) {
                    if meta.is_file() {
                        if found.len() >= limit {
                            return Err(ProjectError::InvalidSpec(format!(
                                "Search folder '{dir}' has more than {limit} files; choose a narrower folder"
                            )));
                        }
                        found.push((path.to_string_lossy().into_owned(), meta.len()));
                    }
                }
            }
        }
        found.sort();
        Ok(found)
    }
}

/// 実在する部分まではシンボリックリンクをたどり、残り（まだ無いファイル名）は文字の上で足す。
fn canonical_or_lexical(path: &Path) -> PathBuf {
    let normalized = normalize_lexically(path);
    if let Ok(real) = fs::canonicalize(&normalized) {
        return real;
    }
    match (normalized.parent(), normalized.file_name()) {
        (Some(parent), Some(name)) if !parent.as_os_str().is_empty() => {
            canonical_or_lexical(parent).join(name)
        }
        _ => normalized,
    }
}

fn read_error(path: &str) -> impl Fn(io::Error) -> ProjectError + '_ {
    move |err| ProjectError::Storage(format!("Read '{path}' failed: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_files_allows_exact_limit_and_rejects_limit_plus_one() {
        let root =
            std::env::temp_dir().join(format!("shitateya_list_files_limit_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("a.png"), b"1").unwrap();
        fs::write(root.join("b.png"), b"2").unwrap();
        fs::write(root.join("sub/c.png"), b"3").unwrap();

        let store = LocalAssetFileStore::default();
        let exact = store
            .list_files(root.to_str().unwrap(), 3)
            .expect("exact limit of 3 files must succeed");
        assert_eq!(exact.len(), 3);

        fs::write(root.join("sub/d.png"), b"4").unwrap();
        assert!(store.list_files(root.to_str().unwrap(), 3).is_err());

        let _ = fs::remove_dir_all(&root);
    }
}
