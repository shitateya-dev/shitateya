//! Bounded LRU cache of full-resolution composited sRGB RGBA8 frames for O(1) eyedropper
//! sampling that stays bit-for-bit identical to full-resolution PNG exports.

use std::collections::VecDeque;
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use crate::features::render::application::ports::CompositeFrameCachePort;
use crate::features::render::domain::{
    compute_svg_content_hash, is_svg_path, RenderError, RetouchRenderRequest, MAX_SVG_BYTES,
};

/// Keep at most 4 full-resolution frames (~33 MB for four 1080x1920 RGBA8 frames).
const DEFAULT_MAX_ENTRIES: usize = 4;
/// Soft memory ceiling across cached entries (at least the single most recent frame is always kept).
const DEFAULT_MAX_BYTES: usize = 48 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
struct SourceFileStamp {
    path: String,
    state: FileMetadataStamp,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum FileMetadataStamp {
    Missing,
    Present {
        len: u64,
        modified_ns: Option<u128>,
        /// Content fingerprint computed only for visible `.svg` layers so same-length
        /// rapid overwrites invalidate cached frames reliably.
        svg_content_hash: Option<[u64; 2]>,
        #[cfg(unix)]
        dev: u64,
        #[cfg(unix)]
        ino: u64,
        #[cfg(unix)]
        ctime: i64,
        #[cfg(unix)]
        ctime_nsec: i64,
    },
}

#[derive(Debug, Clone, PartialEq)]
struct CompositeFrameKey {
    request: RetouchRenderRequest,
    font_fingerprint: u64,
    file_stamps: Vec<SourceFileStamp>,
}

impl CompositeFrameKey {
    fn matches(
        &self,
        request: &RetouchRenderRequest,
        font_fingerprint: u64,
        file_stamps: &[SourceFileStamp],
    ) -> bool {
        // Fast-path reject on cheap scalars before walking the layer tree.
        self.request.revision == request.revision
            && self.request.width == request.width
            && self.request.height == request.height
            && self.font_fingerprint == font_fingerprint
            && self.request.project_id == request.project_id
            && self.file_stamps == file_stamps
            && self.request == *request
    }
}

struct CachedCompositeFrame {
    key: CompositeFrameKey,
    width: u32,
    height: u32,
    rgba8: Vec<u8>,
}

impl CachedCompositeFrame {
    fn sample_pixel(&self, x: u32, y: u32) -> Result<[u8; 4], RenderError> {
        if x >= self.width || y >= self.height {
            return Err(RenderError::InvalidRequest(format!(
                "Sample coordinate ({x}, {y}) is outside rendered canvas {}x{}",
                self.width, self.height
            )));
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        Ok([
            self.rgba8[idx],
            self.rgba8[idx + 1],
            self.rgba8[idx + 2],
            self.rgba8[idx + 3],
        ])
    }
}

#[derive(Default)]
struct LruFrameStore {
    entries: VecDeque<CachedCompositeFrame>,
    total_bytes: usize,
}

/// Thread-safe bounded LRU cache of full-resolution composited sRGB RGBA8 frames.
pub struct InMemoryCompositeFrameCache {
    max_entries: usize,
    max_bytes: usize,
    store: Mutex<LruFrameStore>,
}

impl Default for InMemoryCompositeFrameCache {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_ENTRIES, DEFAULT_MAX_BYTES)
    }
}

impl InMemoryCompositeFrameCache {
    pub fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            max_entries: max_entries.max(1),
            max_bytes,
            store: Mutex::new(LruFrameStore::default()),
        }
    }
}

impl CompositeFrameCachePort for InMemoryCompositeFrameCache {
    fn sample_cached_pixel(
        &self,
        request: &RetouchRenderRequest,
        font_fingerprint: u64,
        x: u32,
        y: u32,
    ) -> Option<Result<[u8; 4], RenderError>> {
        let file_stamps = collect_visible_raster_stamps(request);
        let mut store = self.store.lock().ok()?;
        let hit_idx = store
            .entries
            .iter()
            .position(|entry| entry.key.matches(request, font_fingerprint, &file_stamps))?;

        if hit_idx > 0 {
            if let Some(entry) = store.entries.remove(hit_idx) {
                store.entries.push_front(entry);
            }
        }
        let sampled = store.entries.front()?.sample_pixel(x, y);
        Some(sampled)
    }

    fn store_full_res_frame(
        &self,
        request: &RetouchRenderRequest,
        font_fingerprint: u64,
        width: u32,
        height: u32,
        rgba8: Vec<u8>,
    ) {
        let Some(expected_bytes) = (width as usize)
            .checked_mul(height as usize)
            .and_then(|pixels| pixels.checked_mul(4))
        else {
            return;
        };
        if width == 0 || height == 0 || rgba8.len() != expected_bytes {
            return;
        }

        let file_stamps = collect_visible_raster_stamps(request);
        let Ok(mut store) = self.store.lock() else {
            return;
        };

        if let Some(existing_idx) = store
            .entries
            .iter()
            .position(|entry| entry.key.matches(request, font_fingerprint, &file_stamps))
        {
            if let Some(removed) = store.entries.remove(existing_idx) {
                store.total_bytes = store.total_bytes.saturating_sub(removed.rgba8.len());
            }
        }

        store.total_bytes = store.total_bytes.saturating_add(rgba8.len());
        store.entries.push_front(CachedCompositeFrame {
            key: CompositeFrameKey {
                request: request.clone(),
                font_fingerprint,
                file_stamps,
            },
            width,
            height,
            rgba8,
        });

        while store.entries.len() > self.max_entries
            || (store.entries.len() > 1 && store.total_bytes > self.max_bytes)
        {
            let Some(evicted) = store.entries.pop_back() else {
                break;
            };
            store.total_bytes = store.total_bytes.saturating_sub(evicted.rgba8.len());
        }
    }
}

/// Captures filesystem metadata stamps for every visible raster layer's external source path so
/// external on-disk modifications invalidate cached frames immediately.
fn collect_visible_raster_stamps(request: &RetouchRenderRequest) -> Vec<SourceFileStamp> {
    let mut stamps = Vec::new();
    for layer in &request.layers {
        let shown = layer.base.visible && layer.base.opacity > 0.0;
        let is_raster_source = !layer.is_adjustment && layer.vector.is_none();
        if !shown || !is_raster_source {
            continue;
        }
        let Some(path) = layer
            .base
            .source_path
            .as_deref()
            .filter(|p| !p.trim().is_empty())
        else {
            continue;
        };
        if stamps
            .iter()
            .any(|existing: &SourceFileStamp| existing.path == path)
        {
            continue;
        }
        stamps.push(SourceFileStamp {
            path: path.to_string(),
            state: read_file_stamp(path),
        });
    }
    stamps
}

fn read_file_stamp(path: &str) -> FileMetadataStamp {
    let fs_path = Path::new(path);
    let Ok(meta) = fs::metadata(fs_path) else {
        return FileMetadataStamp::Missing;
    };
    if !meta.is_file() {
        return FileMetadataStamp::Missing;
    }
    let svg_content_hash = if is_svg_path(fs_path) && meta.len() <= MAX_SVG_BYTES as u64 {
        fs::read(fs_path)
            .ok()
            .map(|bytes| compute_svg_content_hash(&bytes))
    } else {
        None
    };
    let modified_ns = meta
        .modified()
        .ok()
        .and_then(|ts| ts.duration_since(UNIX_EPOCH).ok())
        .map(|dur| dur.as_nanos());

    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        FileMetadataStamp::Present {
            len: meta.len(),
            modified_ns,
            svg_content_hash,
            dev: meta.dev(),
            ino: meta.ino(),
            ctime: meta.ctime(),
            ctime_nsec: meta.ctime_nsec(),
        }
    }
    #[cfg(not(unix))]
    {
        FileMetadataStamp::Present {
            len: meta.len(),
            modified_ns,
            svg_content_hash,
        }
    }
}
