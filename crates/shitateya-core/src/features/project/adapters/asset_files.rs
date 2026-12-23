use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::features::project::application::ports::AssetFileStorePort;
use crate::features::project::domain::asset_links::normalize_lexically;
use crate::features::project::domain::ProjectError;

static GLOBAL_ASSET_COPY_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_ASSET_COPY_ATTEMPTS: usize = 32;

struct StagingCopyGuard {
    path: PathBuf,
    published: bool,
}

impl Drop for StagingCopyGuard {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn create_unique_staging_file(target: &Path) -> Result<(fs::File, StagingCopyGuard), ProjectError> {
    let file_name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "asset".to_string());
    let pid = std::process::id();
    for _ in 0..MAX_ASSET_COPY_ATTEMPTS {
        let seq = GLOBAL_ASSET_COPY_SEQ.fetch_add(1, Ordering::Relaxed);
        let staging = target.with_file_name(format!(".{file_name}.shitateya-copy-{pid}-{seq}"));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staging)
        {
            Ok(file) => {
                return Ok((
                    file,
                    StagingCopyGuard {
                        path: staging,
                        published: false,
                    },
                ));
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(ProjectError::Storage(format!(
                    "Create staging file '{}' failed: {err}",
                    staging.display()
                )));
            }
        }
    }
    Err(ProjectError::Storage(format!(
        "Failed to allocate a unique staging copy path for '{}'",
        target.display()
    )))
}

/// 手元のファイルシステム上の素材ファイル。
#[derive(Default)]
pub struct LocalAssetFileStore {
    _private: (),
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
        let (mut dst_file, mut guard) = create_unique_staging_file(target)?;
        let result = (|| -> io::Result<()> {
            let mut src_file = fs::File::open(from)?;
            let source_len = src_file.metadata()?.len();
            let copied = io::copy(&mut src_file, &mut dst_file)?;
            if copied != source_len {
                return Err(io::Error::other(format!(
                    "copied {copied} of {source_len} bytes"
                )));
            }
            dst_file.flush()?;
            drop(dst_file);
            fs::rename(&guard.path, target)
        })();
        if let Err(err) = result {
            return Err(ProjectError::Storage(format!(
                "Copy '{from}' to '{to}' failed: {err}"
            )));
        }
        guard.published = true;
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

    #[test]
    fn copy_file_cleans_up_staging_on_rename_failure() {
        let root = std::env::temp_dir().join(format!(
            "shitateya_copy_rename_fail_916_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let src = root.join("src.bin");
        let dst_dir = root.join("dst");
        let blocking_target = dst_dir.join("target.bin");
        fs::create_dir_all(&blocking_target).unwrap();
        fs::write(&src, b"payload").unwrap();

        let store = LocalAssetFileStore::default();
        let res = store.copy_file(src.to_str().unwrap(), blocking_target.to_str().unwrap());
        let leftovers: Vec<String> = fs::read_dir(&dst_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(".shitateya-copy-"))
            .collect();
        let _ = fs::remove_dir_all(&root);

        assert!(res.is_err(), "rename onto directory must fail");
        assert!(
            leftovers.is_empty(),
            "staging copy files must be removed on rename failure: {leftovers:?}"
        );
    }
}
