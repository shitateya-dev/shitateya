//! Parallel background Smart Render Cache adapter for 2-second H.264 preview segments.
//!
//! Reuses [`FfmpegVideoExporter::export_preview_segment_with_model3d`] and the authoritative
//! [`TimelineRenderPlan`] pipeline so 9-up stacked grids, 3D clips, transitions, adjustment
//! clips, and burned-in subtitles render identically to final export.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::UNIX_EPOCH;

use super::ffmpeg_exporter::FfmpegVideoExporter;
use crate::features::timeline::application::ports::TimelineModel3dRendererPort;
use crate::features::timeline::domain::{
    collect_visual_source_paths, is_safe_cache_identifier, is_valid_mp4_header_bytes,
    parse_mp4_box_header, resolve_preview_cache_dimensions, slice_sequence_for_preview_segment,
    AudioMixPreset, ContentFingerprintHasher, PreviewCachePlan, PreviewCachePlanner,
    PreviewCacheScale, PreviewCacheSegmentState, SourceFileFingerprint, TimelineError,
    TimelineRenderPlan, TimelineSequence, VideoExportSpec, DEFAULT_PREVIEW_CACHE_MAX_BYTES,
    PREVIEW_CACHE_SEGMENT_DURATION_MS,
};

/// Maximum file size (4 MiB) hashed in full; larger video files hash head + mid + tail slices
/// (1 MiB each) plus total byte length for deterministic O(1) fingerprinting.
const FULL_HASH_MAX_BYTES: u64 = 4 * 1024 * 1024;
const SAMPLE_SLICE_BYTES: usize = 1024 * 1024;
const HASH_CHUNK_BYTES: usize = 64 * 1024;

/// Result of enforcing disk budget / pruning orphaned preview cache files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviewCachePruneOutcome {
    pub removed_files: usize,
    pub reclaimed_bytes: u64,
    pub remaining_bytes: u64,
}

#[derive(Default)]
struct ProjectJobState {
    generation: Arc<AtomicU64>,
    rendering_hashes: HashSet<String>,
    failed_hashes: HashMap<String, String>,
}

struct SegmentRenderJob {
    project_id: String,
    hash: String,
    start_ms: u32,
    end_ms: u32,
    output_path: PathBuf,
}

/// Manages per-project Smart Render Cache directories, parallel background workers,
/// cancellation/superseding, and bounded disk eviction.
pub struct PreviewCacheManager {
    root_dir: PathBuf,
    max_bytes_per_project: u64,
    model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
    jobs: Arc<Mutex<HashMap<String, ProjectJobState>>>,
}

impl Default for PreviewCacheManager {
    fn default() -> Self {
        Self::new(default_preview_cache_root_dir())
    }
}

impl PreviewCacheManager {
    pub fn new(root_dir: impl Into<PathBuf>) -> Self {
        Self {
            root_dir: root_dir.into(),
            max_bytes_per_project: DEFAULT_PREVIEW_CACHE_MAX_BYTES,
            model3d_renderer: None,
            jobs: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn with_model3d_renderer(mut self, renderer: Arc<dyn TimelineModel3dRendererPort>) -> Self {
        self.model3d_renderer = Some(renderer);
        self
    }

    pub fn with_max_bytes_per_project(mut self, max_bytes: u64) -> Self {
        self.max_bytes_per_project = max_bytes.max(1);
        self
    }

    pub fn root_dir(&self) -> &Path {
        &self.root_dir
    }

    pub fn project_cache_dir(&self, project_id: &str) -> Option<PathBuf> {
        if !is_safe_cache_identifier(project_id) {
            return None;
        }
        Some(self.root_dir.join(project_id))
    }

    /// Resolves a validated, existing cached MP4 segment path inside the cache root.
    /// Rejects any invalid, symlink-escaping, or path-traversal identifiers.
    pub fn resolve_segment_file(&self, project_id: &str, hash: &str) -> Option<PathBuf> {
        if !is_safe_cache_identifier(project_id) || !is_safe_cache_identifier(hash) {
            return None;
        }
        let path = self.root_dir.join(project_id).join(format!("{hash}.mp4"));
        let canonical_root = std::fs::canonicalize(&self.root_dir).ok()?;
        let canonical_path = std::fs::canonicalize(&path).ok()?;
        if !canonical_path.starts_with(&canonical_root) {
            return None;
        }
        is_valid_cached_mp4_file(&canonical_path).then_some(canonical_path)
    }

    /// Computes the current [`PreviewCachePlan`] without spawning background work.
    pub fn inspect_plan(
        &self,
        sequence: &TimelineSequence,
        scale: PreviewCacheScale,
        background_hex: Option<&str>,
    ) -> PreviewCachePlan {
        let (width, height) =
            resolve_preview_cache_dimensions(sequence.width, sequence.height, scale);
        let fingerprints = collect_source_fingerprints(sequence);
        let project_dir = self.project_cache_dir(&sequence.project_id);
        let (rendering_hashes, failed_hashes) = self.snapshot_job_status(&sequence.project_id);

        PreviewCachePlanner::build_plan(
            sequence,
            width,
            height,
            background_hex,
            PREVIEW_CACHE_SEGMENT_DURATION_MS,
            &fingerprints,
            |hash| {
                if let Some(ref dir) = project_dir {
                    let candidate = dir.join(format!("{hash}.mp4"));
                    if is_valid_cached_mp4_file(&candidate) {
                        return PreviewCacheSegmentState::Ready;
                    }
                }
                if rendering_hashes.contains(hash) {
                    PreviewCacheSegmentState::Rendering
                } else if failed_hashes.contains_key(hash) {
                    PreviewCacheSegmentState::Error
                } else {
                    PreviewCacheSegmentState::Pending
                }
            },
        )
    }

    /// Cancels any in-flight background render jobs for `project_id` cleanly.
    pub fn cancel(&self, project_id: &str) -> bool {
        let Ok(mut guard) = self.jobs.lock() else {
            return false;
        };
        if let Some(job) = guard.get_mut(project_id) {
            job.generation.fetch_add(1, Ordering::SeqCst);
            job.rendering_hashes.clear();
            true
        } else {
            false
        }
    }

    /// Kicks off non-blocking parallel background rendering for dirty segments prioritized
    /// from `priority_ms` forward, superseding any stale in-flight render generation.
    pub fn prepare_async(
        &self,
        sequence: TimelineSequence,
        scale: PreviewCacheScale,
        background_hex: Option<String>,
        priority_ms: u32,
    ) -> PreviewCachePlan {
        let plan = self.inspect_plan(&sequence, scale, background_hex.as_deref());
        let dirty_indices = PreviewCachePlanner::prioritize_dirty_indices(&plan, priority_ms);
        let Some(project_dir) = self.project_cache_dir(&sequence.project_id) else {
            return plan;
        };

        let active_hashes: HashSet<String> =
            plan.segments.iter().map(|seg| seg.hash.clone()).collect();
        if dirty_indices.is_empty() {
            let _ = enforce_project_cache_budget(
                &project_dir,
                &active_hashes,
                self.max_bytes_per_project,
            );
            return plan;
        }

        let (gen_arc, target_gen) =
            self.bump_project_generation(&sequence.project_id, &dirty_indices, &plan);
        let work_queue = Arc::new(Mutex::new(build_work_queue(
            &plan,
            &dirty_indices,
            &project_dir,
        )));

        let worker_count = resolve_worker_thread_count(dirty_indices.len());
        let sequence_arc = Arc::new(sequence);
        let bg_arc = Arc::new(background_hex);
        let width = plan.width;
        let height = plan.height;
        let jobs_ref = Arc::clone(&self.jobs);
        let model3d = self.model3d_renderer.clone();
        let max_bytes = self.max_bytes_per_project;
        let active_hashes_arc = Arc::new(active_hashes);
        let completed_workers = Arc::new(AtomicU64::new(0));

        for worker_idx in 0..worker_count {
            let queue = Arc::clone(&work_queue);
            let seq = Arc::clone(&sequence_arc);
            let bg = Arc::clone(&bg_arc);
            let gen_token = Arc::clone(&gen_arc);
            let jobs_map = Arc::clone(&jobs_ref);
            let renderer3d = model3d.clone();
            let dir_for_prune = project_dir.clone();
            let active_set = Arc::clone(&active_hashes_arc);
            let done_counter = Arc::clone(&completed_workers);
            let total_workers = worker_count as u64;

            let _ = thread::Builder::new()
                .name(format!("shitateya-preview-cache-{worker_idx}"))
                .spawn(move || {
                    run_worker_loop(
                        &queue,
                        &seq,
                        width,
                        height,
                        bg.as_deref(),
                        &gen_token,
                        target_gen,
                        &jobs_map,
                        renderer3d,
                    );
                    if done_counter.fetch_add(1, Ordering::AcqRel) + 1 == total_workers
                        && gen_token.load(Ordering::SeqCst) == target_gen
                    {
                        let _ =
                            enforce_project_cache_budget(&dir_for_prune, &active_set, max_bytes);
                    }
                });
        }

        self.inspect_plan(&sequence_arc, scale, bg_arc.as_deref())
    }

    /// Synchronously renders all dirty segments in parallel across the bounded worker pool,
    /// enforcing the disk cache budget upon completion. Useful for deterministic scenario tests.
    pub fn render_all_dirty_blocking(
        &self,
        sequence: &TimelineSequence,
        scale: PreviewCacheScale,
        background_hex: Option<&str>,
        priority_ms: u32,
    ) -> Result<PreviewCachePlan, TimelineError> {
        let plan = self.inspect_plan(sequence, scale, background_hex);
        let dirty_indices = PreviewCachePlanner::prioritize_dirty_indices(&plan, priority_ms);
        let project_dir = self
            .project_cache_dir(&sequence.project_id)
            .ok_or_else(|| {
                TimelineError::InvalidSpec(format!(
                    "Invalid project_id for preview cache: {}",
                    sequence.project_id
                ))
            })?;
        let active_hashes: HashSet<String> =
            plan.segments.iter().map(|seg| seg.hash.clone()).collect();

        if !dirty_indices.is_empty() {
            let (gen_arc, target_gen) =
                self.bump_project_generation(&sequence.project_id, &dirty_indices, &plan);
            let work_queue = Arc::new(Mutex::new(build_work_queue(
                &plan,
                &dirty_indices,
                &project_dir,
            )));
            let worker_count = resolve_worker_thread_count(dirty_indices.len());
            let seq_arc = Arc::new(sequence.clone());
            let bg_owned = Arc::new(background_hex.map(str::to_string));
            let width = plan.width;
            let height = plan.height;

            let mut handles = Vec::with_capacity(worker_count);
            for worker_idx in 0..worker_count {
                let queue = Arc::clone(&work_queue);
                let seq = Arc::clone(&seq_arc);
                let bg = Arc::clone(&bg_owned);
                let gen_token = Arc::clone(&gen_arc);
                let jobs_map = Arc::clone(&self.jobs);
                let renderer3d = self.model3d_renderer.clone();
                let handle = thread::Builder::new()
                    .name(format!("shitateya-preview-cache-sync-{worker_idx}"))
                    .spawn(move || {
                        run_worker_loop(
                            &queue,
                            &seq,
                            width,
                            height,
                            bg.as_deref(),
                            &gen_token,
                            target_gen,
                            &jobs_map,
                            renderer3d,
                        );
                    })
                    .map_err(|err| {
                        TimelineError::Export(format!(
                            "プレビューキャッシュワーカーを起動できませんでした: {err}"
                        ))
                    })?;
                handles.push(handle);
            }
            for handle in handles {
                let _ = handle.join();
            }
        }

        let _ =
            enforce_project_cache_budget(&project_dir, &active_hashes, self.max_bytes_per_project);
        Ok(self.inspect_plan(sequence, scale, background_hex))
    }

    /// Prunes orphaned `.mp4` cache files not in the active plan and enforces `max_bytes`.
    pub fn prune_project_cache(
        &self,
        sequence: &TimelineSequence,
        scale: PreviewCacheScale,
        background_hex: Option<&str>,
        max_bytes: u64,
    ) -> Result<PreviewCachePruneOutcome, TimelineError> {
        let project_dir = self
            .project_cache_dir(&sequence.project_id)
            .ok_or_else(|| {
                TimelineError::InvalidSpec(format!(
                    "Invalid project_id for preview cache: {}",
                    sequence.project_id
                ))
            })?;
        let plan = self.inspect_plan(sequence, scale, background_hex);
        let active_hashes: HashSet<String> =
            plan.segments.iter().map(|seg| seg.hash.clone()).collect();
        prune_orphans_and_enforce_budget(&project_dir, &active_hashes, max_bytes)
    }

    fn snapshot_job_status(&self, project_id: &str) -> (HashSet<String>, HashMap<String, String>) {
        let Ok(guard) = self.jobs.lock() else {
            return (HashSet::new(), HashMap::new());
        };
        guard
            .get(project_id)
            .map(|job| (job.rendering_hashes.clone(), job.failed_hashes.clone()))
            .unwrap_or_default()
    }

    fn bump_project_generation(
        &self,
        project_id: &str,
        dirty_indices: &[usize],
        plan: &PreviewCachePlan,
    ) -> (Arc<AtomicU64>, u64) {
        let Ok(mut guard) = self.jobs.lock() else {
            return (Arc::new(AtomicU64::new(1)), 1);
        };
        let entry = guard.entry(project_id.to_string()).or_default();
        let next_gen = entry.generation.fetch_add(1, Ordering::SeqCst) + 1;
        entry.rendering_hashes.clear();
        for &idx in dirty_indices {
            if let Some(seg) = plan.segments.get(idx) {
                entry.failed_hashes.remove(&seg.hash);
                entry.rendering_hashes.insert(seg.hash.clone());
            }
        }
        (Arc::clone(&entry.generation), next_gen)
    }
}

fn default_preview_cache_root_dir() -> PathBuf {
    if let Ok(explicit) = std::env::var("SHITATEYA_PREVIEW_CACHE_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    std::env::temp_dir().join("shitateya-preview-cache")
}

fn resolve_worker_thread_count(dirty_count: usize) -> usize {
    let cpus = thread::available_parallelism()
        .map(std::num::NonZeroUsize::get)
        .unwrap_or(2);
    let max_workers = (cpus / 2).clamp(1, 4);
    dirty_count.clamp(1, max_workers)
}

fn build_work_queue(
    plan: &PreviewCachePlan,
    dirty_indices: &[usize],
    project_dir: &Path,
) -> VecDeque<SegmentRenderJob> {
    let mut queue = VecDeque::with_capacity(dirty_indices.len());
    for &idx in dirty_indices {
        if let Some(seg) = plan.segments.get(idx) {
            queue.push_back(SegmentRenderJob {
                project_id: plan.project_id.clone(),
                hash: seg.hash.clone(),
                start_ms: seg.start_ms,
                end_ms: seg.end_ms,
                output_path: project_dir.join(format!("{}.mp4", seg.hash)),
            });
        }
    }
    queue
}

#[allow(clippy::too_many_arguments)]
fn run_worker_loop(
    queue: &Arc<Mutex<VecDeque<SegmentRenderJob>>>,
    sequence: &TimelineSequence,
    width: u32,
    height: u32,
    background_hex: Option<&str>,
    generation_token: &Arc<AtomicU64>,
    expected_generation: u64,
    jobs_map: &Arc<Mutex<HashMap<String, ProjectJobState>>>,
    model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
) {
    loop {
        if generation_token.load(Ordering::SeqCst) != expected_generation {
            break;
        }
        let next_job = {
            let Ok(mut guard) = queue.lock() else {
                break;
            };
            guard.pop_front()
        };
        let Some(job) = next_job else {
            break;
        };

        // Another worker or previous run may have already produced this exact valid content hash.
        if is_valid_cached_mp4_file(&job.output_path) {
            mark_job_finished(jobs_map, &job.project_id, &job.hash, Ok(()));
            continue;
        }

        let result = render_single_segment(
            sequence,
            width,
            height,
            background_hex,
            job.start_ms,
            job.end_ms,
            &job.output_path,
            model3d_renderer.clone(),
        );
        mark_job_finished(jobs_map, &job.project_id, &job.hash, result);
    }
}

#[allow(clippy::too_many_arguments)]
fn render_single_segment(
    sequence: &TimelineSequence,
    width: u32,
    height: u32,
    background_hex: Option<&str>,
    start_ms: u32,
    end_ms: u32,
    output_path: &Path,
    model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
) -> Result<(), TimelineError> {
    let sliced = slice_sequence_for_preview_segment(sequence, start_ms, end_ms);
    let spec = VideoExportSpec {
        output_path: output_path.to_string_lossy().to_string(),
        width,
        height,
        fps: sequence.fps.max(1),
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: true,
    };
    let render_plan = TimelineRenderPlan::from_sequence_for_preview_segment(
        &sliced.sequence,
        &spec,
        sliced.local_range_start_ms,
        sliced.local_range_end_ms,
        background_hex,
    )?;
    FfmpegVideoExporter.export_preview_segment_with_model3d(
        &render_plan,
        output_path,
        model3d_renderer,
    )
}

fn mark_job_finished(
    jobs_map: &Arc<Mutex<HashMap<String, ProjectJobState>>>,
    project_id: &str,
    hash: &str,
    result: Result<(), TimelineError>,
) {
    let Ok(mut guard) = jobs_map.lock() else {
        return;
    };
    if let Some(entry) = guard.get_mut(project_id) {
        entry.rendering_hashes.remove(hash);
        match result {
            Ok(()) => {
                entry.failed_hashes.remove(hash);
            }
            Err(err) => {
                entry
                    .failed_hashes
                    .insert(hash.to_string(), err.to_string());
            }
        }
    }
}

/// Computes a deterministic 128-bit content fingerprint for `path` on disk.
/// Shared across preview segment cache, still-image frame cache, and audio decode cache
/// so even same-name, same-byte-length, same-mtime overwrites invalidate immediately.
pub(crate) fn compute_file_content_fingerprint_hex(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    let len = meta.len();
    let mut hasher = ContentFingerprintHasher::new();
    hasher.update_u64(len);

    if len <= FULL_HASH_MAX_BYTES {
        let mut buf = [0_u8; HASH_CHUNK_BYTES];
        loop {
            let n = file.read(&mut buf).ok()?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
    } else {
        let mut slice_buf = vec![0_u8; SAMPLE_SLICE_BYTES];
        let offsets = [
            0_u64,
            len.saturating_sub(SAMPLE_SLICE_BYTES as u64) / 2,
            len.saturating_sub(SAMPLE_SLICE_BYTES as u64),
        ];
        for offset in offsets {
            file.seek(SeekFrom::Start(offset)).ok()?;
            let mut remaining = SAMPLE_SLICE_BYTES;
            let mut filled = 0_usize;
            while remaining > 0 {
                let n = file.read(&mut slice_buf[filled..filled + remaining]).ok()?;
                if n == 0 {
                    break;
                }
                filled += n;
                remaining -= n;
            }
            hasher.update_u64(offset);
            hasher.update(&slice_buf[..filled]);
        }
    }

    Some(hasher.finish_hex())
}

/// Validates top-level ISO BMFF box structure of a cached `.mp4` segment:
/// starts with `ftyp`, every box length matches file bounds cleanly to exact EOF (rejecting
/// truncated mid-file writes), and both `moov` and `mdat` boxes are present.
fn is_valid_cached_mp4_file(path: &Path) -> bool {
    const MAX_TOP_LEVEL_BOXES: usize = 64;
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let Ok(meta) = file.metadata() else {
        return false;
    };
    let file_len = meta.len();
    if !meta.is_file() || file_len < 32 {
        return false;
    }

    let mut head = [0_u8; 16];
    if file.read_exact(&mut head).is_err() || !is_valid_mp4_header_bytes(&head) {
        return false;
    }

    let mut offset = 0_u64;
    let mut saw_ftyp = false;
    let mut saw_moov = false;
    let mut saw_mdat = false;

    for box_idx in 0..MAX_TOP_LEVEL_BOXES {
        if offset == file_len {
            break;
        }
        let remaining = file_len.saturating_sub(offset);
        if remaining < 8 {
            return false;
        }
        if file.seek(SeekFrom::Start(offset)).is_err() {
            return false;
        }
        let read_len = remaining.min(16) as usize;
        let mut header_buf = [0_u8; 16];
        if file.read_exact(&mut header_buf[..read_len]).is_err() {
            return false;
        }
        let Some((fourcc, box_size)) = parse_mp4_box_header(&header_buf[..read_len], remaining)
        else {
            return false;
        };
        if box_idx == 0 && &fourcc != b"ftyp" {
            return false;
        }
        match &fourcc {
            b"ftyp" => saw_ftyp = true,
            b"moov" => saw_moov = true,
            b"mdat" => saw_mdat = true,
            _ => {}
        }
        offset = offset.saturating_add(box_size);
    }

    offset == file_len && saw_ftyp && saw_moov && saw_mdat
}

/// Measures the current OS process resident set size (RSS) in MiB without unsafe code.
pub fn measure_current_process_rss_mb() -> f64 {
    #[cfg(target_os = "linux")]
    if let Ok(status) = fs::read_to_string("/proc/self/status") {
        for key in ["VmHWM:", "VmRSS:"] {
            if let Some(line) = status.lines().find(|l| l.starts_with(key)) {
                if let Some(kb_str) = line.split_whitespace().nth(1) {
                    if let Ok(kb) = kb_str.parse::<f64>() {
                        if kb > 0.0 {
                            return kb / 1024.0;
                        }
                    }
                }
            }
        }
    }

    let pid = std::process::id().to_string();
    if let Ok(output) = Command::new("ps").args(["-o", "rss=", "-p", &pid]).output() {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            if let Ok(kb) = text.trim().parse::<f64>() {
                if kb > 0.0 {
                    return kb / 1024.0;
                }
            }
        }
    }

    0.0
}

fn collect_source_fingerprints(
    sequence: &TimelineSequence,
) -> BTreeMap<String, SourceFileFingerprint> {
    let mut map = BTreeMap::new();
    for path in collect_visual_source_paths(sequence) {
        if let Ok(meta) = fs::metadata(&path) {
            let modified_unix_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            let content_hash =
                compute_file_content_fingerprint_hex(Path::new(&path)).unwrap_or_default();
            map.insert(
                path.clone(),
                SourceFileFingerprint {
                    path,
                    byte_len: meta.len(),
                    modified_unix_ms,
                    content_hash,
                },
            );
        }
    }
    map
}

struct CachedFileEntry {
    path: PathBuf,
    hash: String,
    byte_len: u64,
    modified_unix_ms: u64,
    is_orphan: bool,
}

fn scan_project_cache_entries(
    project_dir: &Path,
    active_hashes: &HashSet<String>,
) -> Vec<CachedFileEntry> {
    let Ok(read_dir) = fs::read_dir(project_dir) else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for entry in read_dir.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') && name.contains(".shitateya-partial-") {
            continue;
        }
        let Some(hash_str) = name.strip_suffix(".mp4") else {
            continue;
        };
        let hash = hash_str.to_string();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let modified_unix_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        let is_orphan = !active_hashes.contains(&hash);
        entries.push(CachedFileEntry {
            path,
            hash,
            byte_len: meta.len(),
            modified_unix_ms,
            is_orphan,
        });
    }
    entries
}

/// Automatically enforces `max_bytes` after rendering by evicting oldest orphaned segments first,
/// then oldest active segments only if active segments alone exceed `max_bytes`.
fn enforce_project_cache_budget(
    project_dir: &Path,
    active_hashes: &HashSet<String>,
    max_bytes: u64,
) -> Result<PreviewCachePruneOutcome, TimelineError> {
    let mut entries = scan_project_cache_entries(project_dir, active_hashes);
    let mut total_bytes: u64 = entries.iter().map(|e| e.byte_len).sum();
    if total_bytes <= max_bytes {
        return Ok(PreviewCachePruneOutcome {
            removed_files: 0,
            reclaimed_bytes: 0,
            remaining_bytes: total_bytes,
        });
    }

    // Evict orphans oldest-first, then active files oldest-first only if still over budget.
    entries.sort_by_key(|e| (!e.is_orphan, e.modified_unix_ms, e.hash.clone()));

    let mut removed_files = 0_usize;
    let mut reclaimed_bytes = 0_u64;
    for entry in entries {
        if total_bytes <= max_bytes {
            break;
        }
        if fs::remove_file(&entry.path).is_ok() {
            removed_files += 1;
            reclaimed_bytes = reclaimed_bytes.saturating_add(entry.byte_len);
            total_bytes = total_bytes.saturating_sub(entry.byte_len);
        }
    }

    Ok(PreviewCachePruneOutcome {
        removed_files,
        reclaimed_bytes,
        remaining_bytes: total_bytes,
    })
}

/// Explicitly prunes ALL orphaned segment MP4 files (hashes not in `active_hashes`)
/// and then enforces `max_bytes` LRU eviction if remaining active files still exceed budget.
fn prune_orphans_and_enforce_budget(
    project_dir: &Path,
    active_hashes: &HashSet<String>,
    max_bytes: u64,
) -> Result<PreviewCachePruneOutcome, TimelineError> {
    let mut entries = scan_project_cache_entries(project_dir, active_hashes);
    let mut total_bytes: u64 = entries.iter().map(|e| e.byte_len).sum();
    let mut removed_files = 0_usize;
    let mut reclaimed_bytes = 0_u64;

    // 1. Always prune orphaned cache files.
    let mut remaining_active = Vec::new();
    for entry in entries.drain(..) {
        if entry.is_orphan {
            if fs::remove_file(&entry.path).is_ok() {
                removed_files += 1;
                reclaimed_bytes = reclaimed_bytes.saturating_add(entry.byte_len);
                total_bytes = total_bytes.saturating_sub(entry.byte_len);
            }
        } else {
            remaining_active.push(entry);
        }
    }

    // 2. If active segments still exceed `max_bytes`, evict oldest-mtime active files (LRU).
    if total_bytes > max_bytes {
        remaining_active.sort_by_key(|e| (e.modified_unix_ms, e.hash.clone()));
        for entry in remaining_active {
            if total_bytes <= max_bytes {
                break;
            }
            if fs::remove_file(&entry.path).is_ok() {
                removed_files += 1;
                reclaimed_bytes = reclaimed_bytes.saturating_add(entry.byte_len);
                total_bytes = total_bytes.saturating_sub(entry.byte_len);
            }
        }
    }

    Ok(PreviewCachePruneOutcome {
        removed_files,
        reclaimed_bytes,
        remaining_bytes: total_bytes,
    })
}
