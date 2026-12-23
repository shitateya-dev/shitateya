//! Loopback-only HTTP/1.1 streaming server with RFC 7233 `Range` support.
//!
//! Linux WebKitGTK (GStreamer) and macOS WKWebView handle standard
//! `http://127.0.0.1:<port>/<token>/...` responses far more reliably than custom
//! URI schemes for MP4 segment seeking, WAV/MP3 auditioning, and rapid JPEG
//! frame scrubbing. Every request is authenticated with a per-process CSPRNG
//! token using constant-time comparison and strict Host/Origin/path checks.

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::timeline::domain::{
    encode_audio_chunk_binary, AudioMixPreset, TimelineFrameImageFormat, AUDIO_SAMPLE_RATE,
    DEFAULT_PREVIEW_CHUNK_FRAMES, MAX_PREVIEW_CHUNK_FRAMES,
};

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_HEADER_LINES: usize = 64;
const MAX_CONCURRENT_CONNECTIONS: usize = 32;
const STREAM_CHUNK_BYTES: usize = 64 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
const PREVIEW_MAX_EDGE_PX: u32 = 1600;
const MIN_FRAME_WIDTH: u32 = 64;
const MAX_FRAME_WIDTH: u32 = 3840;
const DEFAULT_FRAME_WIDTH: u32 = 960;
const DEFAULT_JPEG_QUALITY: u8 = 82;

const ALLOWED_CORS_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:1420",
    "http://127.0.0.1:1420",
];

/// Running loopback media streaming server handle.
pub struct MediaHttpServer {
    port: u16,
    token: String,
    base_url: String,
    _active_connections: Arc<AtomicUsize>,
}

impl MediaHttpServer {
    /// Binds exclusively to `127.0.0.1:0` and spawns the accept loop.
    pub fn start(core: Arc<ShitateyaApp>) -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|err| {
            format!("ローカルメディア配信サーバーのバインドに失敗しました: {err}")
        })?;
        let port = listener
            .local_addr()
            .map_err(|err| format!("ローカルメディア配信ポートの取得に失敗しました: {err}"))?
            .port();
        let token = generate_access_token();
        let base_url = format!("http://127.0.0.1:{port}/{token}");
        let active_connections = Arc::new(AtomicUsize::new(0));
        let token_clone = token.clone();
        let active_clone = Arc::clone(&active_connections);

        thread::Builder::new()
            .name("shitateya-media-http".to_string())
            .spawn(move || {
                for stream in listener.incoming() {
                    let Ok(stream) = stream else {
                        continue;
                    };
                    if active_clone.load(Ordering::Acquire) >= MAX_CONCURRENT_CONNECTIONS {
                        drop(stream);
                        continue;
                    }
                    active_clone.fetch_add(1, Ordering::AcqRel);
                    let core_ref = Arc::clone(&core);
                    let tok_ref = token_clone.clone();
                    let active_ref = Arc::clone(&active_clone);
                    let spawn_res = thread::Builder::new()
                        .name("shitateya-media-conn".to_string())
                        .spawn(move || {
                            let _guard = ConnectionGuard(active_ref);
                            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                handle_connection(stream, port, &tok_ref, &core_ref);
                            }));
                        });
                    if spawn_res.is_err() {
                        active_clone.fetch_sub(1, Ordering::AcqRel);
                    }
                }
            })
            .map_err(|err| format!("ローカルメディア配信スレッドの起動に失敗しました: {err}"))?;

        Ok(Self {
            port,
            token,
            base_url,
            _active_connections: active_connections,
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn has_token(&self) -> bool {
        !self.token.is_empty()
    }
}

struct ConnectionGuard(Arc<AtomicUsize>);

impl Drop for ConnectionGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

#[derive(Debug, Clone)]
struct ParsedRequest {
    method: String,
    target: String,
    host: Option<String>,
    origin: Option<String>,
    range: Option<String>,
}

fn generate_access_token() -> String {
    let mut bytes = [0u8; 32];
    let filled = fill_csprng_bytes(&mut bytes);
    if !filled {
        // Non-Unix fallback mixer (never used on Ubuntu/macOS where /dev/urandom exists)
        use std::collections::hash_map::RandomState;
        use std::hash::{BuildHasher, Hasher};
        use std::time::{SystemTime, UNIX_EPOCH};
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        for chunk in bytes.chunks_mut(8) {
            let mut hasher = RandomState::new().build_hasher();
            hasher.write_u128(nanos);
            hasher.write_u32(std::process::id());
            let val = hasher.finish().to_le_bytes();
            chunk.copy_from_slice(&val[..chunk.len()]);
        }
    }
    let mut hex = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

#[cfg(unix)]
fn fill_csprng_bytes(out: &mut [u8]) -> bool {
    let Ok(mut f) = File::open("/dev/urandom") else {
        return false;
    };
    f.read_exact(out).is_ok()
}

#[cfg(not(unix))]
fn fill_csprng_bytes(_out: &mut [u8]) -> bool {
    false
}

/// Constant-time byte comparison to prevent token timing side channels.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_allowed_host(host: Option<&str>, port: u16) -> bool {
    let Some(raw) = host else {
        return false;
    };
    let lower = raw.trim().to_ascii_lowercase();
    lower == format!("127.0.0.1:{port}") || lower == format!("localhost:{port}")
}

/// Returns `Ok(Some(origin))` for allowlisted CORS origins, `Ok(None)` when
/// `Origin` is omitted (same-origin / non-CORS WebView media request), and
/// `Err(())` for explicit disallowed origins including `Origin: null`.
fn validate_origin(origin: Option<&str>) -> Result<Option<String>, ()> {
    let Some(raw) = origin else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
        return Err(());
    }
    if ALLOWED_CORS_ORIGINS
        .iter()
        .any(|allowed| trimmed.eq_ignore_ascii_case(allowed))
    {
        return Ok(Some(trimmed.to_string()));
    }
    Err(())
}

fn read_http_request(stream: &mut TcpStream) -> Result<Option<ParsedRequest>, ()> {
    let _ = stream.set_read_timeout(Some(READ_TIMEOUT));
    let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));

    let mut reader = BufReader::new(stream.try_clone().map_err(|_| ())?);
    let mut total_bytes = 0usize;
    let mut request_line = String::new();
    let n = reader
        .by_ref()
        .take((MAX_HEADER_BYTES + 1) as u64)
        .read_line(&mut request_line)
        .map_err(|_| ())?;
    if n == 0 {
        return Ok(None);
    }
    total_bytes += n;
    if total_bytes > MAX_HEADER_BYTES || !request_line.ends_with('\n') {
        return Err(());
    }

    let mut parts = request_line
        .trim_end_matches(['\r', '\n'])
        .split_whitespace();
    let method = parts.next().ok_or(())?.to_string();
    let target = parts.next().ok_or(())?.to_string();
    let version = parts.next().ok_or(())?;
    if parts.next().is_some() || (!version.eq("HTTP/1.1") && !version.eq("HTTP/1.0")) {
        return Err(());
    }

    let mut host = None;
    let mut origin = None;
    let mut range = None;
    let mut line_count = 0usize;

    loop {
        let mut line = String::new();
        let remaining = (MAX_HEADER_BYTES + 1).saturating_sub(total_bytes);
        if remaining == 0 {
            return Err(());
        }
        let read = reader
            .by_ref()
            .take(remaining as u64)
            .read_line(&mut line)
            .map_err(|_| ())?;
        if read == 0 {
            return Err(());
        }
        total_bytes += read;
        line_count += 1;
        if total_bytes > MAX_HEADER_BYTES || line_count > MAX_HEADER_LINES {
            return Err(());
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        let (name, value) = trimmed.split_once(':').ok_or(())?;
        let val = value.trim();
        if name.eq_ignore_ascii_case("host") {
            host = Some(val.to_string());
        } else if name.eq_ignore_ascii_case("origin") {
            origin = Some(val.to_string());
        } else if name.eq_ignore_ascii_case("range") {
            range = Some(val.to_string());
        }
    }

    Ok(Some(ParsedRequest {
        method,
        target,
        host,
        origin,
        range,
    }))
}

fn cors_headers(allowed_origin: Option<&str>) -> String {
    let mut h = String::new();
    if let Some(origin) = allowed_origin {
        h.push_str("Access-Control-Allow-Origin: ");
        h.push_str(origin);
        h.push_str("\r\n");
    }
    h.push_str("Vary: Origin\r\n");
    h.push_str("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n");
    h.push_str("Access-Control-Allow-Headers: Range\r\n");
    h.push_str("Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\n");
    h.push_str("X-Content-Type-Options: nosniff\r\n");
    h
}

struct SimpleResponse<'a> {
    status: u16,
    reason: &'a str,
    content_type: &'a str,
    cache_control: &'a str,
    allowed_origin: Option<&'a str>,
    body: &'a [u8],
    is_head: bool,
}

fn send_simple(stream: &mut TcpStream, resp: SimpleResponse<'_>) {
    let extra = cors_headers(resp.allowed_origin);
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: {}\r\nConnection: close\r\n{extra}\r\n",
        resp.status,
        resp.reason,
        resp.content_type,
        resp.body.len(),
        resp.cache_control
    );
    let _ = stream.write_all(head.as_bytes());
    if !resp.is_head && !resp.body.is_empty() {
        let _ = stream.write_all(resp.body);
    }
    let _ = stream.flush();
}

fn send_text(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    allowed_origin: Option<&str>,
    body: &[u8],
    is_head: bool,
) {
    send_simple(
        stream,
        SimpleResponse {
            status,
            reason,
            content_type: "text/plain; charset=utf-8",
            cache_control: "no-store",
            allowed_origin,
            body,
            is_head,
        },
    );
}

/// Parses a single RFC 7233 byte range (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`).
/// Rejects multi-range specifications, reversed ranges, zero-length suffixes, and out-of-bounds starts.
pub fn parse_single_byte_range(header_value: &str, total_len: u64) -> Option<(u64, u64)> {
    if total_len == 0 {
        return None;
    }
    let spec = header_value.trim().strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (start_str, end_str) = spec.trim().split_once('-')?;
    let start_str = start_str.trim();
    let end_str = end_str.trim();

    if start_str.is_empty() {
        let suffix_len = end_str.parse::<u64>().ok()?;
        if suffix_len == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix_len);
        return Some((start, total_len - 1));
    }

    let start = start_str.parse::<u64>().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if end_str.is_empty() {
        total_len - 1
    } else {
        end_str.parse::<u64>().ok()?.min(total_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn stream_file_with_range(
    stream: &mut TcpStream,
    file_path: &Path,
    content_type: &str,
    cache_control: &str,
    range_header: Option<&str>,
    allowed_origin: Option<&str>,
    is_head: bool,
) {
    let Ok(mut file) = File::open(file_path) else {
        send_text(
            stream,
            404,
            "Not Found",
            allowed_origin,
            b"media resource not found",
            is_head,
        );
        return;
    };
    let Ok(meta) = file.metadata() else {
        send_text(
            stream,
            500,
            "Internal Server Error",
            allowed_origin,
            b"media metadata error",
            is_head,
        );
        return;
    };
    if !meta.is_file() {
        send_text(
            stream,
            404,
            "Not Found",
            allowed_origin,
            b"media resource not found",
            is_head,
        );
        return;
    }
    let total_len = meta.len();
    let extra = cors_headers(allowed_origin);

    let (status, reason, start, end) = if let Some(raw_range) = range_header {
        let Some((s, e)) = parse_single_byte_range(raw_range, total_len) else {
            let head = format!(
                "HTTP/1.1 416 Range Not Satisfiable\r\nAccept-Ranges: bytes\r\nContent-Range: bytes */{total_len}\r\nContent-Length: 0\r\nConnection: close\r\n{extra}\r\n"
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.flush();
            return;
        };
        (206u16, "Partial Content", s, e)
    } else {
        if total_len == 0 {
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nAccept-Ranges: bytes\r\nContent-Length: 0\r\nCache-Control: {cache_control}\r\nConnection: close\r\n{extra}\r\n"
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.flush();
            return;
        }
        (200u16, "OK", 0, total_len - 1)
    };

    let chunk_len = end - start + 1;
    let range_hdr = if status == 206 {
        format!("Content-Range: bytes {start}-{end}/{total_len}\r\n")
    } else {
        String::new()
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nAccept-Ranges: bytes\r\n{range_hdr}Content-Length: {chunk_len}\r\nCache-Control: {cache_control}\r\nConnection: close\r\n{extra}\r\n"
    );
    if stream.write_all(head.as_bytes()).is_err() {
        return;
    }

    if !is_head {
        if file.seek(SeekFrom::Start(start)).is_err() {
            return;
        }
        let mut remaining = chunk_len;
        let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
        while remaining > 0 {
            let to_read = (remaining as usize).min(STREAM_CHUNK_BYTES);
            let Ok(read) = file.read(&mut buf[..to_read]) else {
                break;
            };
            if read == 0 {
                break;
            }
            if stream.write_all(&buf[..read]).is_err() {
                break;
            }
            remaining = remaining.saturating_sub(read as u64);
        }
    }
    let _ = stream.flush();
}

/// Decodes a URL path segment and rejects traversal characters (`/`, `\`, `\0`, `..`).
pub fn decode_safe_segment(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_nibble(bytes[i + 1])?;
            let lo = hex_nibble(bytes[i + 2])?;
            decoded.push((hi << 4) | lo);
            i += 3;
        } else {
            decoded.push(bytes[i]);
            i += 1;
        }
    }
    let s = String::from_utf8(decoded).ok()?;
    if s.is_empty()
        || s == "."
        || s == ".."
        || s.contains("..")
        || s.contains('/')
        || s.contains('\\')
        || s.contains('\0')
    {
        return None;
    }
    Some(s)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn content_type_for_media_path(path: &Path) -> Option<&'static str> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)?;
    match ext.as_str() {
        "wav" => Some("audio/wav"),
        "mp3" => Some("audio/mpeg"),
        "m4a" | "aac" => Some("audio/mp4"),
        "ogg" | "opus" => Some("audio/ogg"),
        "flac" => Some("audio/flac"),
        "aiff" | "aif" => Some("audio/aiff"),
        "caf" => Some("audio/x-caf"),
        "mp4" | "m4v" => Some("video/mp4"),
        "mov" => Some("video/quicktime"),
        "webm" => Some("video/webm"),
        "mkv" => Some("video/x-matroska"),
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn parse_query_param<'a>(query: Option<&'a str>, key: &str) -> Option<&'a str> {
    query?.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k == key {
            Some(v)
        } else {
            None
        }
    })
}

fn parse_query_u32(query: Option<&str>, key: &str) -> Option<u32> {
    parse_query_param(query, key)?.parse::<u32>().ok()
}

fn parse_query_u64(query: Option<&str>, key: &str) -> Option<u64> {
    parse_query_param(query, key)?.parse::<u64>().ok()
}

fn parse_query_mix_preset(query: Option<&str>, key: &str) -> Option<AudioMixPreset> {
    match parse_query_param(query, key)? {
        "full_mix" => Some(AudioMixPreset::FullMix),
        "music_only" => Some(AudioMixPreset::MusicOnly),
        "voice_only" => Some(AudioMixPreset::VoiceOnly),
        _ => None,
    }
}

pub fn parse_frame_format_query(query: Option<&str>) -> TimelineFrameImageFormat {
    let fmt = parse_query_param(query, "format").map(str::to_ascii_lowercase);
    match fmt.as_deref() {
        Some("jpeg" | "jpg") => {
            let quality = parse_query_u32(query, "quality")
                .map_or(DEFAULT_JPEG_QUALITY, |q| q.clamp(10, 95) as u8);
            TimelineFrameImageFormat::Jpeg { quality }
        }
        _ => TimelineFrameImageFormat::Png,
    }
}

fn canonical_path_within(root: &Path, candidate: &Path) -> bool {
    let (Ok(canon_root), Ok(canon_target)) = (
        std::fs::canonicalize(root),
        std::fs::canonicalize(candidate),
    ) else {
        return false;
    };
    canon_target.starts_with(&canon_root)
}

fn resolve_preview_cache_file(
    core: &ShitateyaApp,
    project_id: &str,
    segment_name: &str,
) -> Option<PathBuf> {
    let hash = segment_name.strip_suffix(".mp4")?;
    let path = core.resolve_preview_cache_segment_path(project_id, hash)?;
    let root = core.preview_cache_root_dir();
    canonical_path_within(&root, &path).then_some(path)
}

fn handle_connection(mut stream: TcpStream, port: u16, expected_token: &str, core: &ShitateyaApp) {
    let Ok(Some(req)) = read_http_request(&mut stream) else {
        send_text(&mut stream, 400, "Bad Request", None, b"bad request", false);
        return;
    };

    if !is_allowed_host(req.host.as_deref(), port) {
        send_text(
            &mut stream,
            403,
            "Forbidden",
            None,
            b"forbidden",
            req.method == "HEAD",
        );
        return;
    }

    let Ok(allowed_origin) = validate_origin(req.origin.as_deref()) else {
        send_text(
            &mut stream,
            403,
            "Forbidden",
            None,
            b"forbidden",
            req.method == "HEAD",
        );
        return;
    };
    let origin_ref = allowed_origin.as_deref();

    if req.method == "OPTIONS" {
        send_text(&mut stream, 204, "No Content", origin_ref, b"", true);
        return;
    }

    if req.method != "GET" && req.method != "HEAD" {
        send_text(
            &mut stream,
            405,
            "Method Not Allowed",
            origin_ref,
            b"method not allowed",
            false,
        );
        return;
    }
    let is_head = req.method == "HEAD";

    let (raw_path, query) = match req.target.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (req.target.as_str(), None),
    };
    if !raw_path.starts_with('/') {
        send_text(
            &mut stream,
            400,
            "Bad Request",
            origin_ref,
            b"bad request",
            is_head,
        );
        return;
    }

    let raw_segments: Vec<&str> = raw_path.trim_start_matches('/').split('/').collect();
    if raw_segments.len() < 3 {
        send_text(
            &mut stream,
            403,
            "Forbidden",
            origin_ref,
            b"forbidden",
            is_head,
        );
        return;
    }

    if !constant_time_eq(raw_segments[0].as_bytes(), expected_token.as_bytes()) {
        send_text(
            &mut stream,
            403,
            "Forbidden",
            origin_ref,
            b"forbidden",
            is_head,
        );
        return;
    }

    let mut segments = Vec::with_capacity(raw_segments.len() - 1);
    for seg in &raw_segments[1..] {
        let Some(decoded) = decode_safe_segment(seg) else {
            send_text(
                &mut stream,
                400,
                "Bad Request",
                origin_ref,
                b"invalid path segment",
                is_head,
            );
            return;
        };
        segments.push(decoded);
    }

    match segments.first().map(String::as_str) {
        Some("preview-cache") if segments.len() == 3 => {
            if let Some(file_path) = resolve_preview_cache_file(core, &segments[1], &segments[2]) {
                stream_file_with_range(
                    &mut stream,
                    &file_path,
                    "video/mp4",
                    "public, max-age=31536000, immutable",
                    req.range.as_deref(),
                    origin_ref,
                    is_head,
                );
                return;
            }
        }
        Some("library-media") if segments.len() == 2 => {
            if let Ok((_entry, file_path)) = core.resolve_asset_library_file_by_id(&segments[1]) {
                if let Some(mime) = content_type_for_media_path(&file_path) {
                    stream_file_with_range(
                        &mut stream,
                        &file_path,
                        mime,
                        "private, max-age=60",
                        req.range.as_deref(),
                        origin_ref,
                        is_head,
                    );
                    return;
                }
            }
        }
        Some("library-thumb") if segments.len() == 2 => {
            if let Ok(Some(png_bytes)) = core.read_asset_library_thumbnail(&segments[1]) {
                send_simple(
                    &mut stream,
                    SimpleResponse {
                        status: 200,
                        reason: "OK",
                        content_type: "image/png",
                        cache_control: "private, max-age=300",
                        allowed_origin: origin_ref,
                        body: &png_bytes,
                        is_head,
                    },
                );
                return;
            }
        }
        Some("media-thumb") if segments.len() == 3 => {
            if let Ok(png_bytes) = core.render_media_thumbnail(&segments[1], &segments[2], 320, 180)
            {
                send_simple(
                    &mut stream,
                    SimpleResponse {
                        status: 200,
                        reason: "OK",
                        content_type: "image/png",
                        cache_control: "private, max-age=300",
                        allowed_origin: origin_ref,
                        body: &png_bytes,
                        is_head,
                    },
                );
                return;
            }
        }
        Some("preview") if segments.len() >= 2 => {
            if let Ok(rendered) =
                core.render_project_preview_bounded(&segments[1], PREVIEW_MAX_EDGE_PX)
            {
                send_simple(
                    &mut stream,
                    SimpleResponse {
                        status: 200,
                        reason: "OK",
                        content_type: &rendered.mime_type,
                        cache_control: "no-store",
                        allowed_origin: origin_ref,
                        body: &rendered.bytes,
                        is_head,
                    },
                );
                return;
            }
        }
        Some("timeline-frame") if segments.len() >= 2 => {
            let frame_index = parse_query_u64(query, "frameIndex");
            let time_ms = parse_query_u32(query, "timeMs")
                .or_else(|| parse_query_u32(query, "time_ms"))
                .unwrap_or(0);
            let max_width = parse_query_u32(query, "maxWidth")
                .or_else(|| parse_query_u32(query, "width"))
                .map_or(DEFAULT_FRAME_WIDTH, |w| {
                    w.clamp(MIN_FRAME_WIDTH, MAX_FRAME_WIDTH)
                });
            let format = parse_frame_format_query(query);
            let rendered = match frame_index {
                Some(idx) => core.render_timeline_frame_at_index_with_format(
                    &segments[1],
                    idx,
                    Some(max_width),
                    format,
                ),
                None => core.render_timeline_frame_with_format(
                    &segments[1],
                    time_ms,
                    Some(max_width),
                    format,
                ),
            };
            if let Ok(frame) = rendered {
                send_simple(
                    &mut stream,
                    SimpleResponse {
                        status: 200,
                        reason: "OK",
                        content_type: &frame.mime_type,
                        cache_control: "no-store",
                        allowed_origin: origin_ref,
                        body: &frame.bytes,
                        is_head,
                    },
                );
                return;
            }
        }
        Some("timeline-audio") if segments.len() >= 2 => {
            let start_frame = parse_query_u64(query, "startFrame").unwrap_or_else(|| {
                let start_ms = parse_query_u64(query, "start_ms").unwrap_or(0);
                (start_ms.saturating_mul(u64::from(AUDIO_SAMPLE_RATE))) / 1_000
            });
            let frame_count = parse_query_u32(query, "frames")
                .map(|v| v as usize)
                .or_else(|| {
                    parse_query_u32(query, "duration_ms").map(|ms| {
                        ((u64::from(ms).saturating_mul(u64::from(AUDIO_SAMPLE_RATE))) / 1_000)
                            as usize
                    })
                })
                .unwrap_or(DEFAULT_PREVIEW_CHUNK_FRAMES)
                .clamp(1, MAX_PREVIEW_CHUNK_FRAMES);
            let mix_preset = parse_query_mix_preset(query, "preset");
            if let Ok(chunk) =
                core.render_timeline_audio_chunk(&segments[1], start_frame, frame_count, mix_preset)
            {
                let payload = encode_audio_chunk_binary(&chunk);
                send_simple(
                    &mut stream,
                    SimpleResponse {
                        status: 200,
                        reason: "OK",
                        content_type: "application/octet-stream",
                        cache_control: "no-store",
                        allowed_origin: origin_ref,
                        body: &payload,
                        is_head,
                    },
                );
                return;
            }
        }
        _ => {}
    }

    send_text(
        &mut stream,
        404,
        "Not Found",
        origin_ref,
        b"media resource not found",
        is_head,
    );
}
