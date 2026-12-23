//! Opt-in Grafana LGTMP + Alloy observability and continuous CPU profiling.
//!
//! When neither `SHITATEYA_OTEL_ENDPOINT` nor `SHITATEYA_PYROSCOPE_URL` is set
//! to a valid, policy-allowed URL, zero background threads, timers, sockets, or
//! signal handlers are created and every hot-path hook returns immediately via
//! a single relaxed `AtomicBool` load.
//!
//! Contract source of truth: `docs/observability-lgtmp.md`.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

pub const ENV_OTEL_ENDPOINT: &str = "SHITATEYA_OTEL_ENDPOINT";
pub const ENV_PYROSCOPE_URL: &str = "SHITATEYA_PYROSCOPE_URL";
pub const ENV_ALLOW_REMOTE: &str = "SHITATEYA_OBS_ALLOW_REMOTE";

pub const SERVICE_NAME_DESKTOP: &str = "shitateya-desktop";
pub const SERVICE_NAME_CLI: &str = "shitateya-cli";
pub const DEPLOYMENT_ENVIRONMENT: &str = "development";

// Exact metric names matching `docs/observability-lgtmp.md` and
// `ops/observability/grafana/provisioning/dashboards/shitateya-studio-performance.json`.
pub const METRIC_PROCESS_CPU_RATIO: &str = "shitateya_process_cpu_ratio";
pub const METRIC_PROCESS_MEMORY_RSS_BYTES: &str = "shitateya_process_memory_rss_bytes";
pub const METRIC_FRAME_RENDER_DURATION_MS: &str = "shitateya_frame_render_duration_ms";
pub const METRIC_AUDIO_CHUNK_LATENCY_MS: &str = "shitateya_audio_chunk_latency_ms";
pub const METRIC_AUDIO_UNDERRUNS_TOTAL: &str = "shitateya_audio_underruns_total";
pub const METRIC_IPC_DURATION_MS: &str = "shitateya_ipc_duration_ms";
pub const METRIC_CACHE_REQUESTS_TOTAL: &str = "shitateya_cache_requests_total";
pub const METRIC_FFMPEG_ACTIVE_PROCESSES: &str = "shitateya_ffmpeg_active_processes";
pub const METRIC_ERRORS_TOTAL: &str = "shitateya_errors_total";
pub const METRIC_WARNINGS_TOTAL: &str = "shitateya_warnings_total";

const FRAME_RENDER_BOUNDS_MS: &[f64] = &[
    1.0, 2.0, 4.0, 8.0, 16.6, 33.3, 50.0, 100.0, 250.0, 500.0, 1000.0, 2500.0, 5000.0,
];
const AUDIO_LATENCY_BOUNDS_MS: &[f64] = &[
    0.5, 1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0, 250.0, 500.0, 1000.0,
];
const IPC_DURATION_BOUNDS_MS: &[f64] = &[
    0.5, 1.0, 2.0, 5.0, 10.0, 25.0, 50.0, 100.0, 250.0, 1000.0, 2500.0,
];

const MAX_QUEUED_SPANS: usize = 1024;
const MAX_QUEUED_LOGS: usize = 1024;
const DEFAULT_OTEL_EXPORT_INTERVAL: Duration = Duration::from_secs(2);
const DEFAULT_PYROSCOPE_INTERVAL: Duration = Duration::from_secs(10);
const DEFAULT_PYROSCOPE_SAMPLE_RATE_HZ: u32 = 99;
const CONNECT_TIMEOUT: Duration = Duration::from_millis(500);
const IO_TIMEOUT: Duration = Duration::from_millis(1000);
const SHUTDOWN_FLUSH_TIMEOUT: Duration = Duration::from_millis(2000);
const BACKOFF_INITIAL: Duration = Duration::from_secs(1);
const BACKOFF_MAX: Duration = Duration::from_secs(30);
const MAX_HTTP_RESPONSE_BYTES: usize = 4096;

const MAX_CLIENT_FIELD_LEN: usize = 64;
const MAX_CLIENT_MESSAGE_LEN: usize = 512;
const MAX_CLIENT_DURATION_MS: f64 = 600_000.0;

static OTEL_ENABLED: AtomicBool = AtomicBool::new(false);
static PYROSCOPE_ENABLED: AtomicBool = AtomicBool::new(false);
static ANY_ENABLED: AtomicBool = AtomicBool::new(false);
static ID_SEQUENCE: AtomicU64 = AtomicU64::new(1);

static GLOBAL_RUNTIME: OnceLock<Mutex<Option<ObservabilityRuntime>>> = OnceLock::new();

fn global_runtime_slot() -> &'static Mutex<Option<ObservabilityRuntime>> {
    GLOBAL_RUNTIME.get_or_init(|| Mutex::new(None))
}

/// Fast-path relaxed check (`AtomicBool` only) for hot paths.
#[inline]
pub fn is_enabled() -> bool {
    ANY_ENABLED.load(Ordering::Relaxed)
}

#[inline]
pub fn is_otel_enabled() -> bool {
    OTEL_ENABLED.load(Ordering::Relaxed)
}

#[inline]
pub fn is_pyroscope_enabled() -> bool {
    PYROSCOPE_ENABLED.load(Ordering::Relaxed)
}

/// Validated, SSRF-hardened HTTP endpoint with resolved pinned socket addresses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedEndpoint {
    pub host_header: String,
    pub base_path: String,
    pub addrs: Vec<SocketAddr>,
    pub allow_remote: bool,
}

impl ValidatedEndpoint {
    fn join_path(&self, suffix: &str) -> String {
        let base = self.base_path.trim_end_matches('/');
        let suf = if suffix.starts_with('/') {
            suffix
        } else {
            return format!("{base}/{suffix}");
        };
        if base.is_empty() {
            suf.to_string()
        } else {
            format!("{base}{suf}")
        }
    }
}

/// Errors produced when rejecting an unsafe or malformed telemetry endpoint URL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EndpointValidationError {
    Empty,
    ControlCharacter,
    UnsupportedScheme,
    ContainsUserInfo,
    ContainsQueryOrFragment,
    InvalidHostOrPort,
    RemoteHostForbidden,
    ResolveFailed(String),
}

impl std::fmt::Display for EndpointValidationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Empty => write!(f, "endpoint URL is empty"),
            Self::ControlCharacter => write!(f, "endpoint URL contains control characters"),
            Self::UnsupportedScheme => write!(f, "only http:// endpoints are supported"),
            Self::ContainsUserInfo => write!(f, "endpoint URL must not contain userinfo (@)"),
            Self::ContainsQueryOrFragment => {
                write!(f, "endpoint URL must not contain query (?) or fragment (#)")
            }
            Self::InvalidHostOrPort => write!(f, "endpoint URL has invalid host or port"),
            Self::RemoteHostForbidden => write!(
                f,
                "non-loopback endpoint rejected (set {ENV_ALLOW_REMOTE}=1 to allow)"
            ),
            Self::ResolveFailed(msg) => write!(f, "failed to resolve endpoint host: {msg}"),
        }
    }
}

/// Parses the exact `SHITATEYA_OBS_ALLOW_REMOTE` policy flag (`"1"` only).
pub fn parse_allow_remote(raw: Option<&str>) -> bool {
    matches!(raw, Some("1"))
}

fn contains_disallowed_control(s: &str) -> bool {
    s.bytes()
        .any(|b| b < 0x20 || b == 0x7f || b == b'\r' || b == b'\n' || b == b'\0')
}

fn is_exact_loopback_hostname(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    matches!(lower.as_str(), "127.0.0.1" | "localhost" | "::1")
}

fn is_strict_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => {
            if v6.to_ipv4_mapped().is_some() {
                // Reject IPv4-mapped IPv6 addresses (e.g. ::ffff:169.254.169.254)
                false
            } else {
                v6.is_loopback()
            }
        }
    }
}

fn parse_host_and_port(authority: &str) -> Result<(String, u16, String), EndpointValidationError> {
    if authority.is_empty() || authority.contains('@') {
        return Err(EndpointValidationError::ContainsUserInfo);
    }
    if authority.chars().any(char::is_whitespace) || authority.contains('\\') {
        return Err(EndpointValidationError::InvalidHostOrPort);
    }

    if let Some(rest) = authority.strip_prefix('[') {
        let Some((ipv6_host, after_bracket)) = rest.split_once(']') else {
            return Err(EndpointValidationError::InvalidHostOrPort);
        };
        if ipv6_host.is_empty() {
            return Err(EndpointValidationError::InvalidHostOrPort);
        }
        let port = if let Some(port_str) = after_bracket.strip_prefix(':') {
            parse_port(port_str)?
        } else if after_bracket.is_empty() {
            80
        } else {
            return Err(EndpointValidationError::InvalidHostOrPort);
        };
        // Require valid IPv6 literal inside brackets
        if ipv6_host.parse::<std::net::Ipv6Addr>().is_err() {
            return Err(EndpointValidationError::InvalidHostOrPort);
        }
        let host_header = if port == 80 {
            format!("[{ipv6_host}]")
        } else {
            format!("[{ipv6_host}]:{port}")
        };
        return Ok((ipv6_host.to_string(), port, host_header));
    }

    if let Some((host, port_str)) = authority.rsplit_once(':') {
        if host.contains(':') || host.is_empty() {
            return Err(EndpointValidationError::InvalidHostOrPort);
        }
        let port = parse_port(port_str)?;
        let host_header = if port == 80 {
            host.to_string()
        } else {
            format!("{host}:{port}")
        };
        Ok((host.to_string(), port, host_header))
    } else {
        let host_header = authority.to_string();
        Ok((authority.to_string(), 80, host_header))
    }
}

fn parse_port(port_str: &str) -> Result<u16, EndpointValidationError> {
    if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return Err(EndpointValidationError::InvalidHostOrPort);
    }
    let port: u16 = port_str
        .parse()
        .map_err(|_| EndpointValidationError::InvalidHostOrPort)?;
    if port == 0 {
        return Err(EndpointValidationError::InvalidHostOrPort);
    }
    Ok(port)
}

/// Validates an HTTP endpoint URL strictly according to the loopback/SSRF contract
/// and pins its resolved `SocketAddr` list to eliminate DNS rebinding TOCTOU.
pub fn parse_safe_endpoint(
    raw: &str,
    allow_remote: bool,
) -> Result<ValidatedEndpoint, EndpointValidationError> {
    if contains_disallowed_control(raw) {
        return Err(EndpointValidationError::ControlCharacter);
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(EndpointValidationError::Empty);
    }
    if trimmed.contains('?') || trimmed.contains('#') {
        return Err(EndpointValidationError::ContainsQueryOrFragment);
    }

    let Some(after_scheme) = trimmed.strip_prefix("http://") else {
        return Err(EndpointValidationError::UnsupportedScheme);
    };
    let (authority, base_path) = match after_scheme.find('/') {
        Some(idx) => {
            let auth = &after_scheme[..idx];
            let path = after_scheme[idx..].trim_end_matches('/');
            (auth, path.to_string())
        }
        None => (after_scheme, String::new()),
    };
    if authority.contains('@') {
        return Err(EndpointValidationError::ContainsUserInfo);
    }
    if base_path.chars().any(char::is_whitespace) || base_path.contains('\\') {
        return Err(EndpointValidationError::InvalidHostOrPort);
    }

    let (host, port, host_header) = parse_host_and_port(authority)?;
    if !allow_remote && !is_exact_loopback_hostname(&host) {
        return Err(EndpointValidationError::RemoteHostForbidden);
    }

    let resolved: Vec<SocketAddr> = (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|err| EndpointValidationError::ResolveFailed(err.to_string()))?
        .collect();
    if resolved.is_empty() {
        return Err(EndpointValidationError::ResolveFailed(
            "no addresses returned".to_string(),
        ));
    }

    let addrs = if allow_remote {
        resolved
    } else {
        if resolved
            .iter()
            .any(|addr| !is_strict_loopback_ip(addr.ip()))
        {
            return Err(EndpointValidationError::RemoteHostForbidden);
        }
        resolved
    };

    Ok(ValidatedEndpoint {
        host_header,
        base_path,
        addrs,
        allow_remote,
    })
}

/// Validates an environment variable value without panicking; empty/whitespace means opt-out (`None`).
fn parse_optional_env_endpoint(
    var_name: &str,
    raw: Option<&str>,
    allow_remote: bool,
) -> Option<ValidatedEndpoint> {
    let val = raw?;
    // Pure whitespace (including tabs/newlines, without NUL) is treated as explicit opt-out.
    if val.chars().all(|c| matches!(c, ' ' | '\t' | '\n' | '\r')) {
        return None;
    }
    if contains_disallowed_control(val) {
        eprintln!(
            "[shitateya-observability] ignoring {var_name}: endpoint URL contains control characters"
        );
        return None;
    }
    let trimmed = val.trim();
    match parse_safe_endpoint(trimmed, allow_remote) {
        Ok(ep) => Some(ep),
        Err(err) => {
            eprintln!("[shitateya-observability] ignoring {var_name}: {err}");
            None
        }
    }
}

/// Runtime configuration used by both production env initialization and isolated tests.
#[derive(Debug, Clone)]
pub struct ObservabilityConfig {
    pub service_name: String,
    pub deployment_environment: String,
    pub otel_endpoint: Option<ValidatedEndpoint>,
    pub pyroscope_endpoint: Option<ValidatedEndpoint>,
    pub otel_export_interval: Duration,
    pub pyroscope_interval: Duration,
    pub pyroscope_sample_rate_hz: u32,
}

impl ObservabilityConfig {
    pub fn from_values(
        service_name: impl Into<String>,
        otel_raw: Option<&str>,
        pyroscope_raw: Option<&str>,
        allow_remote_raw: Option<&str>,
    ) -> Self {
        let allow_remote = parse_allow_remote(allow_remote_raw);
        let otel_endpoint = parse_optional_env_endpoint(ENV_OTEL_ENDPOINT, otel_raw, allow_remote);
        let pyroscope_endpoint =
            parse_optional_env_endpoint(ENV_PYROSCOPE_URL, pyroscope_raw, allow_remote);
        Self {
            service_name: service_name.into(),
            deployment_environment: DEPLOYMENT_ENVIRONMENT.to_string(),
            otel_endpoint,
            pyroscope_endpoint,
            otel_export_interval: DEFAULT_OTEL_EXPORT_INTERVAL,
            pyroscope_interval: DEFAULT_PYROSCOPE_INTERVAL,
            pyroscope_sample_rate_hz: DEFAULT_PYROSCOPE_SAMPLE_RATE_HZ,
        }
    }
}

#[derive(Debug)]
struct HistogramState {
    bounds: &'static [f64],
    bucket_counts: Vec<u64>,
    count: u64,
    sum: f64,
    min: f64,
    max: f64,
}

impl HistogramState {
    fn new(bounds: &'static [f64]) -> Self {
        Self {
            bounds,
            bucket_counts: vec![0; bounds.len() + 1],
            count: 0,
            sum: 0.0,
            min: f64::INFINITY,
            max: f64::NEG_INFINITY,
        }
    }

    fn record(&mut self, value_ms: f64) {
        if !value_ms.is_finite() || value_ms < 0.0 {
            return;
        }
        let idx = self
            .bounds
            .iter()
            .position(|&upper| value_ms <= upper)
            .unwrap_or(self.bounds.len());
        self.bucket_counts[idx] = self.bucket_counts[idx].saturating_add(1);
        self.count = self.count.saturating_add(1);
        self.sum += value_ms;
        if value_ms < self.min {
            self.min = value_ms;
        }
        if value_ms > self.max {
            self.max = value_ms;
        }
    }

    fn to_otlp_json(&self, name: &str, start_ns: u128, now_ns: u128) -> Value {
        let buckets: Vec<Value> = self
            .bucket_counts
            .iter()
            .map(|c| Value::String(c.to_string()))
            .collect();
        let mut dp = json!({
            "startTimeUnixNano": start_ns.to_string(),
            "timeUnixNano": now_ns.to_string(),
            "count": self.count.to_string(),
            "sum": self.sum,
            "bucketCounts": buckets,
            "explicitBounds": self.bounds,
        });
        if self.count > 0 && self.min.is_finite() && self.max.is_finite() {
            dp["min"] = json!(self.min);
            dp["max"] = json!(self.max);
        }
        json!({
            "name": name,
            "unit": "",
            "histogram": {
                "aggregationTemporality": 2,
                "dataPoints": [dp],
            }
        })
    }
}

#[derive(Debug)]
struct TraceSpanRecord {
    trace_id: String,
    span_id: String,
    name: String,
    start_ns: u128,
    end_ns: u128,
    status_ok: bool,
    attributes: Vec<(&'static str, String)>,
}

#[derive(Debug)]
struct StructuredLogRecord {
    time_ns: u128,
    severity_number: u32,
    level: &'static str,
    component: String,
    event: String,
    body: String,
    trace_id: String,
    span_id: String,
}

struct MetricsState {
    start_ns: u128,
    frame_render_ms: HistogramState,
    audio_chunk_latency_ms: HistogramState,
    ipc_duration_ms: HistogramState,
    audio_underruns_total: u64,
    cache_hits_total: u64,
    cache_misses_total: u64,
    errors_total: u64,
    warnings_total: u64,
    last_cpu_ratio: f64,
    last_rss_bytes: i64,
    cpu_sampler: ProcessCpuSampler,
}

impl MetricsState {
    fn new() -> Self {
        Self {
            start_ns: now_unix_nanos(),
            frame_render_ms: HistogramState::new(FRAME_RENDER_BOUNDS_MS),
            audio_chunk_latency_ms: HistogramState::new(AUDIO_LATENCY_BOUNDS_MS),
            ipc_duration_ms: HistogramState::new(IPC_DURATION_BOUNDS_MS),
            audio_underruns_total: 0,
            cache_hits_total: 0,
            cache_misses_total: 0,
            errors_total: 0,
            warnings_total: 0,
            last_cpu_ratio: 0.0,
            last_rss_bytes: 0,
            cpu_sampler: ProcessCpuSampler::new(),
        }
    }

    fn refresh_process_gauges(&mut self) {
        if let Some(ratio) = self.cpu_sampler.sample_ratio() {
            if ratio.is_finite() && ratio >= 0.0 {
                self.last_cpu_ratio = ratio;
            }
        }
        if let Some(rss) = read_process_rss_bytes() {
            self.last_rss_bytes = rss;
        }
    }

    fn to_otlp_payload(
        &self,
        service_name: &str,
        env_name: &str,
        ffmpeg_active: i64,
        now_ns: u128,
    ) -> Value {
        let start = self.start_ns;
        let now_str = now_ns.to_string();
        let start_str = start.to_string();
        let metrics = vec![
            json!({
                "name": METRIC_PROCESS_CPU_RATIO,
                "unit": "",
                "gauge": {
                    "dataPoints": [{
                        "timeUnixNano": now_str,
                        "asDouble": self.last_cpu_ratio,
                    }]
                }
            }),
            json!({
                "name": METRIC_PROCESS_MEMORY_RSS_BYTES,
                "unit": "",
                "gauge": {
                    "dataPoints": [{
                        "timeUnixNano": now_str,
                        "asInt": self.last_rss_bytes.max(0).to_string(),
                    }]
                }
            }),
            self.frame_render_ms
                .to_otlp_json(METRIC_FRAME_RENDER_DURATION_MS, start, now_ns),
            self.audio_chunk_latency_ms
                .to_otlp_json(METRIC_AUDIO_CHUNK_LATENCY_MS, start, now_ns),
            json!({
                "name": METRIC_AUDIO_UNDERRUNS_TOTAL,
                "unit": "",
                "sum": {
                    "aggregationTemporality": 2,
                    "isMonotonic": true,
                    "dataPoints": [{
                        "startTimeUnixNano": start_str,
                        "timeUnixNano": now_str,
                        "asInt": self.audio_underruns_total.to_string(),
                    }]
                }
            }),
            self.ipc_duration_ms
                .to_otlp_json(METRIC_IPC_DURATION_MS, start, now_ns),
            json!({
                "name": METRIC_CACHE_REQUESTS_TOTAL,
                "unit": "",
                "sum": {
                    "aggregationTemporality": 2,
                    "isMonotonic": true,
                    "dataPoints": [
                        {
                            "startTimeUnixNano": start_str,
                            "timeUnixNano": now_str,
                            "asInt": self.cache_hits_total.to_string(),
                            "attributes": [{
                                "key": "result",
                                "value": { "stringValue": "hit" }
                            }]
                        },
                        {
                            "startTimeUnixNano": start_str,
                            "timeUnixNano": now_str,
                            "asInt": self.cache_misses_total.to_string(),
                            "attributes": [{
                                "key": "result",
                                "value": { "stringValue": "miss" }
                            }]
                        }
                    ]
                }
            }),
            json!({
                "name": METRIC_FFMPEG_ACTIVE_PROCESSES,
                "unit": "",
                "gauge": {
                    "dataPoints": [{
                        "timeUnixNano": now_str,
                        "asInt": ffmpeg_active.max(0).to_string(),
                    }]
                }
            }),
            json!({
                "name": METRIC_ERRORS_TOTAL,
                "unit": "",
                "sum": {
                    "aggregationTemporality": 2,
                    "isMonotonic": true,
                    "dataPoints": [{
                        "startTimeUnixNano": start_str,
                        "timeUnixNano": now_str,
                        "asInt": self.errors_total.to_string(),
                    }]
                }
            }),
            json!({
                "name": METRIC_WARNINGS_TOTAL,
                "unit": "",
                "sum": {
                    "aggregationTemporality": 2,
                    "isMonotonic": true,
                    "dataPoints": [{
                        "startTimeUnixNano": start_str,
                        "timeUnixNano": now_str,
                        "asInt": self.warnings_total.to_string(),
                    }]
                }
            }),
        ];

        json!({
            "resourceMetrics": [{
                "resource": resource_attributes_json(service_name, env_name),
                "scopeMetrics": [{
                    "scope": { "name": "shitateya.observability" },
                    "metrics": metrics,
                }]
            }]
        })
    }
}

fn resource_attributes_json(service_name: &str, env_name: &str) -> Value {
    // Intentionally omit `service.namespace` so Alloy's Prometheus exporter sets
    // `job` strictly equal to `service.name` (`shitateya-desktop` / `shitateya-cli`).
    json!({
        "attributes": [
            { "key": "service.name", "value": { "stringValue": service_name } },
            { "key": "deployment.environment", "value": { "stringValue": env_name } },
        ]
    })
}

fn spans_to_otlp_payload(service_name: &str, env_name: &str, spans: Vec<TraceSpanRecord>) -> Value {
    let span_values: Vec<Value> = spans
        .into_iter()
        .map(|s| {
            let attrs: Vec<Value> = s
                .attributes
                .into_iter()
                .map(|(k, v)| json!({ "key": k, "value": { "stringValue": v } }))
                .collect();
            json!({
                "traceId": s.trace_id,
                "spanId": s.span_id,
                "name": s.name,
                "kind": 1,
                "startTimeUnixNano": s.start_ns.to_string(),
                "endTimeUnixNano": s.end_ns.to_string(),
                "attributes": attrs,
                "status": {
                    "code": if s.status_ok { 1 } else { 2 }
                }
            })
        })
        .collect();

    json!({
        "resourceSpans": [{
            "resource": resource_attributes_json(service_name, env_name),
            "scopeSpans": [{
                "scope": { "name": "shitateya.observability" },
                "spans": span_values,
            }]
        }]
    })
}

fn logs_to_otlp_payload(
    service_name: &str,
    env_name: &str,
    logs: Vec<StructuredLogRecord>,
) -> Value {
    let log_values: Vec<Value> = logs
        .into_iter()
        .map(|l| {
            json!({
                "timeUnixNano": l.time_ns.to_string(),
                "observedTimeUnixNano": l.time_ns.to_string(),
                "severityNumber": l.severity_number,
                "severityText": l.level.to_ascii_uppercase(),
                "body": { "stringValue": l.body },
                "traceId": l.trace_id,
                "spanId": l.span_id,
                "attributes": [
                    { "key": "trace_id", "value": { "stringValue": l.trace_id } },
                    { "key": "span_id", "value": { "stringValue": l.span_id } },
                    { "key": "component", "value": { "stringValue": l.component } },
                    { "key": "event", "value": { "stringValue": l.event } },
                    { "key": "level", "value": { "stringValue": l.level } },
                ],
            })
        })
        .collect();

    json!({
        "resourceLogs": [{
            "resource": resource_attributes_json(service_name, env_name),
            "scopeLogs": [{
                "scope": { "name": "shitateya.observability" },
                "logRecords": log_values,
            }]
        }]
    })
}

struct SharedState {
    metrics: Mutex<MetricsState>,
    spans: Mutex<VecDeque<TraceSpanRecord>>,
    logs: Mutex<VecDeque<StructuredLogRecord>>,
    ffmpeg_active: AtomicI64,
    dropped_spans: AtomicU64,
    dropped_logs: AtomicU64,
    stop: AtomicBool,
    flush_requested: AtomicBool,
    notify_lock: Mutex<()>,
    notify: Condvar,
}

impl SharedState {
    fn new() -> Self {
        Self {
            metrics: Mutex::new(MetricsState::new()),
            spans: Mutex::new(VecDeque::new()),
            logs: Mutex::new(VecDeque::new()),
            ffmpeg_active: AtomicI64::new(0),
            dropped_spans: AtomicU64::new(0),
            dropped_logs: AtomicU64::new(0),
            stop: AtomicBool::new(false),
            flush_requested: AtomicBool::new(false),
            notify_lock: Mutex::new(()),
            notify: Condvar::new(),
        }
    }

    fn push_span(&self, span: TraceSpanRecord) {
        if let Ok(mut queue) = self.spans.try_lock() {
            if queue.len() >= MAX_QUEUED_SPANS {
                queue.pop_front();
                self.dropped_spans.fetch_add(1, Ordering::Relaxed);
            }
            queue.push_back(span);
        } else {
            self.dropped_spans.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn push_log(&self, log: StructuredLogRecord) {
        if let Ok(mut queue) = self.logs.try_lock() {
            if queue.len() >= MAX_QUEUED_LOGS {
                queue.pop_front();
                self.dropped_logs.fetch_add(1, Ordering::Relaxed);
            }
            queue.push_back(log);
        } else {
            self.dropped_logs.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn wake(&self) {
        let _guard = self.notify_lock.lock();
        self.notify.notify_all();
    }
}

/// Owned runtime handle allowing isolated scenario tests without polluting global state.
pub struct ObservabilityRuntime {
    state: Arc<SharedState>,
    otel_worker: Option<JoinHandle<()>>,
    pyroscope_worker: Option<JoinHandle<()>>,
    pyroscope_stop: Arc<(Mutex<bool>, Condvar)>,
}

impl ObservabilityRuntime {
    /// Starts only the workers whose validated endpoints are present in `config`.
    pub fn start(config: ObservabilityConfig) -> Self {
        let state = Arc::new(SharedState::new());
        let pyroscope_stop = Arc::new((Mutex::new(false), Condvar::new()));

        let otel_worker = config.otel_endpoint.clone().and_then(|endpoint| {
            let state_cl = Arc::clone(&state);
            let service_name = config.service_name.clone();
            let env_name = config.deployment_environment.clone();
            let interval = config.otel_export_interval;
            thread::Builder::new()
                .name("shitateya-otel-exporter".to_string())
                .spawn(move || {
                    run_otel_exporter_loop(state_cl, endpoint, service_name, env_name, interval);
                })
                .ok()
        });

        let pyroscope_worker = config.pyroscope_endpoint.clone().and_then(|endpoint| {
            let stop_cl = Arc::clone(&pyroscope_stop);
            let service_name = config.service_name.clone();
            let env_name = config.deployment_environment.clone();
            let interval = config.pyroscope_interval;
            let sample_rate_hz = config.pyroscope_sample_rate_hz.max(1);
            spawn_pyroscope_worker(
                endpoint,
                service_name,
                env_name,
                interval,
                sample_rate_hz,
                stop_cl,
            )
        });

        Self {
            state,
            otel_worker,
            pyroscope_worker,
            pyroscope_stop,
        }
    }

    pub fn has_otel_worker(&self) -> bool {
        self.otel_worker.is_some()
    }

    pub fn has_pyroscope_worker(&self) -> bool {
        self.pyroscope_worker.is_some()
    }

    pub fn dropped_counts(&self) -> (u64, u64) {
        (
            self.state.dropped_spans.load(Ordering::Relaxed),
            self.state.dropped_logs.load(Ordering::Relaxed),
        )
    }

    pub fn ffmpeg_active_count(&self) -> i64 {
        self.state.ffmpeg_active.load(Ordering::Relaxed)
    }

    pub fn record_frame_render(&self, duration_ms: f64, ok: bool, component: &'static str) {
        let now_ns = now_unix_nanos();
        let dur_ns = (duration_ms.max(0.0) * 1_000_000.0) as u128;
        if let Ok(mut m) = self.state.metrics.lock() {
            m.frame_render_ms.record(duration_ms);
            if !ok {
                m.errors_total = m.errors_total.saturating_add(1);
            }
        }
        let (trace_id, span_id) = (next_trace_id(), next_span_id());
        self.state.push_span(TraceSpanRecord {
            trace_id: trace_id.clone(),
            span_id: span_id.clone(),
            name: "frame_render".to_string(),
            start_ns: now_ns.saturating_sub(dur_ns),
            end_ns: now_ns,
            status_ok: ok,
            attributes: vec![("component", component.to_string())],
        });
        if !ok {
            self.state.push_log(StructuredLogRecord {
                time_ns: now_ns,
                severity_number: 17,
                level: "error",
                component: component.to_string(),
                event: "frame_render_failed".to_string(),
                body: format!("error: frame render failed in {component} ({duration_ms:.2}ms)"),
                trace_id,
                span_id,
            });
        }
    }

    pub fn record_audio_chunk(&self, duration_ms: f64, ok: bool, component: &'static str) {
        let now_ns = now_unix_nanos();
        let dur_ns = (duration_ms.max(0.0) * 1_000_000.0) as u128;
        if let Ok(mut m) = self.state.metrics.lock() {
            m.audio_chunk_latency_ms.record(duration_ms);
            if !ok {
                m.errors_total = m.errors_total.saturating_add(1);
            }
        }
        let (trace_id, span_id) = (next_trace_id(), next_span_id());
        self.state.push_span(TraceSpanRecord {
            trace_id: trace_id.clone(),
            span_id: span_id.clone(),
            name: "audio_chunk_render".to_string(),
            start_ns: now_ns.saturating_sub(dur_ns),
            end_ns: now_ns,
            status_ok: ok,
            attributes: vec![("component", component.to_string())],
        });
        if !ok {
            self.state.push_log(StructuredLogRecord {
                time_ns: now_ns,
                severity_number: 17,
                level: "error",
                component: component.to_string(),
                event: "audio_chunk_failed".to_string(),
                body: format!(
                    "error: audio chunk render failed in {component} ({duration_ms:.2}ms)"
                ),
                trace_id,
                span_id,
            });
        }
    }

    pub fn record_audio_underrun(&self, component: &str, detail: &str) {
        let now_ns = now_unix_nanos();
        if let Ok(mut m) = self.state.metrics.lock() {
            m.audio_underruns_total = m.audio_underruns_total.saturating_add(1);
            m.warnings_total = m.warnings_total.saturating_add(1);
        }
        let (trace_id, span_id) = (next_trace_id(), next_span_id());
        self.state.push_log(StructuredLogRecord {
            time_ns: now_ns,
            severity_number: 13,
            level: "warn",
            component: component.to_string(),
            event: "audio_underrun".to_string(),
            body: format!("warn: audio underrun in {component}: {detail}"),
            trace_id,
            span_id,
        });
    }

    pub fn record_ipc(&self, command: &str, duration_ms: f64, ok: bool) {
        let now_ns = now_unix_nanos();
        let dur_ns = (duration_ms.max(0.0) * 1_000_000.0) as u128;
        if let Ok(mut m) = self.state.metrics.lock() {
            m.ipc_duration_ms.record(duration_ms);
            if !ok {
                m.errors_total = m.errors_total.saturating_add(1);
            }
        }
        let (trace_id, span_id) = (next_trace_id(), next_span_id());
        self.state.push_span(TraceSpanRecord {
            trace_id: trace_id.clone(),
            span_id: span_id.clone(),
            name: format!("ipc.{command}"),
            start_ns: now_ns.saturating_sub(dur_ns),
            end_ns: now_ns,
            status_ok: ok,
            attributes: vec![("component", "ipc".to_string())],
        });
        if !ok {
            self.state.push_log(StructuredLogRecord {
                time_ns: now_ns,
                severity_number: 17,
                level: "error",
                component: "ipc".to_string(),
                event: "ipc_failed".to_string(),
                body: format!("error: ipc command {command} failed ({duration_ms:.2}ms)"),
                trace_id,
                span_id,
            });
        }
    }

    pub fn record_cache_lookup(&self, hit: bool) {
        if let Ok(mut m) = self.state.metrics.lock() {
            if hit {
                m.cache_hits_total = m.cache_hits_total.saturating_add(1);
            } else {
                m.cache_misses_total = m.cache_misses_total.saturating_add(1);
            }
        }
    }

    pub fn record_operation_span(
        &self,
        name: &str,
        component: &str,
        duration_ms: f64,
        ok: bool,
        message: Option<&str>,
    ) {
        let now_ns = now_unix_nanos();
        let dur_ns = (duration_ms.max(0.0) * 1_000_000.0) as u128;
        let (trace_id, span_id) = (next_trace_id(), next_span_id());
        self.state.push_span(TraceSpanRecord {
            trace_id: trace_id.clone(),
            span_id: span_id.clone(),
            name: name.to_string(),
            start_ns: now_ns.saturating_sub(dur_ns),
            end_ns: now_ns,
            status_ok: ok,
            attributes: vec![("component", component.to_string())],
        });
        if !ok {
            if let Ok(mut m) = self.state.metrics.lock() {
                m.errors_total = m.errors_total.saturating_add(1);
            }
            let detail = message.unwrap_or("operation failed");
            self.state.push_log(StructuredLogRecord {
                time_ns: now_ns,
                severity_number: 17,
                level: "error",
                component: component.to_string(),
                event: "operation_failed".to_string(),
                body: format!("error: {name} failed in {component}: {detail}"),
                trace_id,
                span_id,
            });
        }
    }

    pub fn record_error(&self, component: &str, event: &str, message: &str) {
        let now_ns = now_unix_nanos();
        if let Ok(mut m) = self.state.metrics.lock() {
            m.errors_total = m.errors_total.saturating_add(1);
        }
        let (trace_id, span_id) = (next_trace_id(), next_span_id());
        let body = if contains_loki_alert_keyword(message) {
            message.to_string()
        } else {
            format!("error: {message}")
        };
        self.state.push_log(StructuredLogRecord {
            time_ns: now_ns,
            severity_number: 17,
            level: "error",
            component: component.to_string(),
            event: event.to_string(),
            body,
            trace_id,
            span_id,
        });
    }

    pub fn record_warning(&self, component: &str, event: &str, message: &str) {
        let now_ns = now_unix_nanos();
        if let Ok(mut m) = self.state.metrics.lock() {
            m.warnings_total = m.warnings_total.saturating_add(1);
        }
        let (trace_id, span_id) = (next_trace_id(), next_span_id());
        let body = if contains_loki_alert_keyword(message) {
            message.to_string()
        } else {
            format!("warn: {message}")
        };
        self.state.push_log(StructuredLogRecord {
            time_ns: now_ns,
            severity_number: 13,
            level: "warn",
            component: component.to_string(),
            event: event.to_string(),
            body,
            trace_id,
            span_id,
        });
    }

    /// Records a WebView telemetry event after strict validation and cardinality protection.
    pub fn record_client_event(&self, event: &ClientTelemetryEvent) -> Result<(), &'static str> {
        validate_client_event(event)?;
        match event.kind.as_str() {
            "audio_underrun" => self.record_audio_underrun(&event.component, &event.message),
            "frame_drop" => {
                if let Some(dur) = event.duration_ms {
                    self.record_frame_render(dur, false, "webview");
                } else {
                    self.record_warning(&event.component, &event.event, &event.message);
                }
            }
            "ipc_latency" => {
                if let Some(dur) = event.duration_ms {
                    if let Ok(mut m) = self.state.metrics.lock() {
                        m.ipc_duration_ms.record(dur);
                    }
                }
                if event.level == "error" {
                    self.record_error(&event.component, &event.event, &event.message);
                } else if event.level == "warn" {
                    self.record_warning(&event.component, &event.event, &event.message);
                }
            }
            "playback_error" | "audio_error" | "ui_error" => {
                self.record_error(&event.component, &event.event, &event.message);
            }
            "ui_warning" => {
                self.record_warning(&event.component, &event.event, &event.message);
            }
            _ => return Err("unsupported client telemetry kind"),
        }
        Ok(())
    }

    /// Acquires a RAII guard that increments `shitateya_ffmpeg_active_processes` on entry
    /// and unconditionally decrements it on drop (including early returns and panics).
    pub fn enter_ffmpeg(&self) -> FfmpegProcessGuard {
        self.state.ffmpeg_active.fetch_add(1, Ordering::Relaxed);
        FfmpegProcessGuard {
            counter: Some(Arc::clone(&self.state)),
        }
    }

    /// Triggers an immediate flush wake-up on the OTLP exporter thread.
    pub fn request_flush(&self) {
        self.state.flush_requested.store(true, Ordering::Release);
        self.state.wake();
    }

    /// Signals workers to stop, performs a bounded final flush, and joins threads.
    pub fn shutdown(&mut self) {
        self.state.stop.store(true, Ordering::Release);
        self.state.flush_requested.store(true, Ordering::Release);
        self.state.wake();

        {
            let (lock, cvar) = &*self.pyroscope_stop;
            if let Ok(mut stopped) = lock.lock() {
                *stopped = true;
                cvar.notify_all();
            }
        }

        if let Some(handle) = self.otel_worker.take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.pyroscope_worker.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for ObservabilityRuntime {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Validated event payload submitted from the WebView IPC bridge.
#[derive(Debug, Clone)]
pub struct ClientTelemetryEvent {
    pub kind: String,
    pub level: String,
    pub component: String,
    pub event: String,
    pub message: String,
    pub duration_ms: Option<f64>,
}

fn validate_client_event(event: &ClientTelemetryEvent) -> Result<(), &'static str> {
    if !matches!(event.level.as_str(), "info" | "warn" | "error") {
        return Err("invalid telemetry level");
    }
    if !matches!(
        event.kind.as_str(),
        "playback_error"
            | "frame_drop"
            | "audio_error"
            | "audio_underrun"
            | "ipc_latency"
            | "ui_warning"
            | "ui_error"
    ) {
        return Err("invalid telemetry kind");
    }
    if event.component.is_empty()
        || event.component.len() > MAX_CLIENT_FIELD_LEN
        || contains_disallowed_control(&event.component)
    {
        return Err("invalid telemetry component");
    }
    if event.event.is_empty()
        || event.event.len() > MAX_CLIENT_FIELD_LEN
        || contains_disallowed_control(&event.event)
    {
        return Err("invalid telemetry event name");
    }
    if event.message.len() > MAX_CLIENT_MESSAGE_LEN || contains_disallowed_control(&event.message) {
        return Err("invalid telemetry message");
    }
    if let Some(dur) = event.duration_ms {
        if !dur.is_finite() || !(0.0..=MAX_CLIENT_DURATION_MS).contains(&dur) {
            return Err("invalid telemetry duration_ms");
        }
    }
    Ok(())
}

fn contains_loki_alert_keyword(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    ["error", "warn", "fail", "panic", "underrun"]
        .iter()
        .any(|kw| lower.contains(kw))
}

/// RAII guard tracking concurrent FFmpeg subprocess execution.
pub struct FfmpegProcessGuard {
    counter: Option<Arc<SharedState>>,
}

impl std::fmt::Debug for FfmpegProcessGuard {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FfmpegProcessGuard")
            .field("active", &self.counter.is_some())
            .finish()
    }
}

impl FfmpegProcessGuard {
    #[inline]
    pub const fn noop() -> Self {
        Self { counter: None }
    }
}

impl Drop for FfmpegProcessGuard {
    fn drop(&mut self) {
        if let Some(state) = self.counter.take() {
            let prev = state.ffmpeg_active.fetch_sub(1, Ordering::Relaxed);
            if prev <= 0 {
                state.ffmpeg_active.store(0, Ordering::Relaxed);
            }
        }
    }
}

/// Initializes the global observability runtime strictly from process environment variables.
///
/// Safe to call repeatedly; subsequent calls are no-ops when already active.
/// When neither env var is set to a valid URL, leaves `is_enabled() == false` and
/// spawns zero threads, zero timers, zero sockets, and zero signal handlers.
pub fn init_from_env(service_name: &str) {
    let otel_raw = std::env::var(ENV_OTEL_ENDPOINT).ok();
    let pyroscope_raw = std::env::var(ENV_PYROSCOPE_URL).ok();
    let allow_remote_raw = std::env::var(ENV_ALLOW_REMOTE).ok();

    let config = ObservabilityConfig::from_values(
        service_name,
        otel_raw.as_deref(),
        pyroscope_raw.as_deref(),
        allow_remote_raw.as_deref(),
    );
    if config.otel_endpoint.is_none() && config.pyroscope_endpoint.is_none() {
        return;
    }

    let Ok(mut slot) = global_runtime_slot().lock() else {
        return;
    };
    if slot.is_some() {
        return;
    }

    let runtime = ObservabilityRuntime::start(config);
    let otel_on = runtime.has_otel_worker();
    let pyro_on = runtime.has_pyroscope_worker();
    OTEL_ENABLED.store(otel_on, Ordering::Release);
    PYROSCOPE_ENABLED.store(pyro_on, Ordering::Release);
    ANY_ENABLED.store(otel_on || pyro_on, Ordering::Release);
    *slot = Some(runtime);
}

/// Performs a bounded final flush and tears down global workers (CLI/MCP/GUI exit).
pub fn shutdown() {
    if !is_enabled() {
        return;
    }
    OTEL_ENABLED.store(false, Ordering::Release);
    PYROSCOPE_ENABLED.store(false, Ordering::Release);
    ANY_ENABLED.store(false, Ordering::Release);
    let runtime = global_runtime_slot()
        .lock()
        .ok()
        .and_then(|mut slot| slot.take());
    if let Some(mut runtime) = runtime {
        runtime.shutdown();
    }
}

fn with_global_otel<F: FnOnce(&ObservabilityRuntime)>(f: F) {
    if !is_otel_enabled() {
        return;
    }
    if let Ok(slot) = global_runtime_slot().lock() {
        if let Some(rt) = slot.as_ref() {
            f(rt);
        }
    }
}

pub fn record_frame_render(duration_ms: f64, ok: bool, component: &'static str) {
    if !is_otel_enabled() {
        return;
    }
    with_global_otel(|rt| rt.record_frame_render(duration_ms, ok, component));
}

pub fn record_audio_chunk(duration_ms: f64, ok: bool, component: &'static str) {
    if !is_otel_enabled() {
        return;
    }
    with_global_otel(|rt| rt.record_audio_chunk(duration_ms, ok, component));
}

pub fn record_audio_underrun(component: &str, detail: &str) {
    if !is_otel_enabled() {
        return;
    }
    with_global_otel(|rt| rt.record_audio_underrun(component, detail));
}

pub fn record_ipc(command: &str, duration_ms: f64, ok: bool) {
    if !is_otel_enabled() {
        return;
    }
    with_global_otel(|rt| rt.record_ipc(command, duration_ms, ok));
}

pub fn record_cache_lookup(hit: bool) {
    if !is_otel_enabled() {
        return;
    }
    with_global_otel(|rt| rt.record_cache_lookup(hit));
}

pub fn record_operation_span(
    name: &str,
    component: &str,
    duration_ms: f64,
    ok: bool,
    message: Option<&str>,
) {
    if !is_otel_enabled() {
        return;
    }
    with_global_otel(|rt| rt.record_operation_span(name, component, duration_ms, ok, message));
}

pub fn record_error(component: &str, event: &str, message: &str) {
    if !is_otel_enabled() {
        return;
    }
    with_global_otel(|rt| rt.record_error(component, event, message));
}

pub fn record_warning(component: &str, event: &str, message: &str) {
    if !is_otel_enabled() {
        return;
    }
    with_global_otel(|rt| rt.record_warning(component, event, message));
}

pub fn record_client_event(event: &ClientTelemetryEvent) -> Result<(), &'static str> {
    // When disabled, even malformed inputs are ignored cleanly with zero work.
    if !is_otel_enabled() {
        return Ok(());
    }
    let mut outcome = Ok(());
    with_global_otel(|rt| {
        outcome = rt.record_client_event(event);
    });
    outcome
}

pub fn enter_ffmpeg_process() -> FfmpegProcessGuard {
    if !is_otel_enabled() {
        return FfmpegProcessGuard::noop();
    }
    if let Ok(slot) = global_runtime_slot().lock() {
        if let Some(rt) = slot.as_ref() {
            return rt.enter_ffmpeg();
        }
    }
    FfmpegProcessGuard::noop()
}

pub fn request_flush() {
    if !is_otel_enabled() {
        return;
    }
    with_global_otel(|rt| rt.request_flush());
}

fn run_otel_exporter_loop(
    state: Arc<SharedState>,
    endpoint: ValidatedEndpoint,
    service_name: String,
    env_name: String,
    interval: Duration,
) {
    let mut backoff = Duration::ZERO;
    let mut next_attempt = Instant::now();

    loop {
        let stop_now = state.stop.load(Ordering::Acquire);
        let flush_now = state.flush_requested.swap(false, Ordering::AcqRel);
        let now = Instant::now();

        if stop_now {
            // Bounded final flush so short-lived CLI/MCP processes deliver telemetry
            // without hanging if the collector is offline.
            let _ = flush_otel_once(
                &state,
                &endpoint,
                &service_name,
                &env_name,
                SHUTDOWN_FLUSH_TIMEOUT,
            );
            break;
        }

        if flush_now || now >= next_attempt {
            let ok = flush_otel_once(&state, &endpoint, &service_name, &env_name, IO_TIMEOUT);
            if ok {
                backoff = Duration::ZERO;
                next_attempt = Instant::now() + interval;
            } else {
                backoff = if backoff.is_zero() {
                    BACKOFF_INITIAL
                } else {
                    (backoff * 2).min(BACKOFF_MAX)
                };
                next_attempt = Instant::now() + backoff;
            }
        }

        let wait_dur = next_attempt.saturating_duration_since(Instant::now());
        if let Ok(guard) = state.notify_lock.lock() {
            let _ = state.notify.wait_timeout(guard, wait_dur);
        }
    }
}

fn flush_otel_once(
    state: &SharedState,
    endpoint: &ValidatedEndpoint,
    service_name: &str,
    env_name: &str,
    timeout: Duration,
) -> bool {
    let deadline = Instant::now() + timeout;
    let now_ns = now_unix_nanos();
    let ffmpeg_active = state.ffmpeg_active.load(Ordering::Relaxed);

    let metrics_payload = {
        let Ok(mut m) = state.metrics.lock() else {
            return false;
        };
        m.refresh_process_gauges();
        m.to_otlp_payload(service_name, env_name, ffmpeg_active, now_ns)
    };

    let spans_batch: Vec<TraceSpanRecord> = {
        let Ok(mut q) = state.spans.lock() else {
            return false;
        };
        q.drain(..).collect()
    };

    let logs_batch: Vec<StructuredLogRecord> = {
        let Ok(mut q) = state.logs.lock() else {
            return false;
        };
        q.drain(..).collect()
    };

    let mut all_ok = true;
    let metrics_body = metrics_payload.to_string();
    if !post_http_pinned(
        endpoint,
        "/v1/metrics",
        "application/json",
        metrics_body.as_bytes(),
        remaining_timeout(deadline),
    ) {
        all_ok = false;
    }

    if !spans_batch.is_empty() && Instant::now() < deadline {
        let body = spans_to_otlp_payload(service_name, env_name, spans_batch).to_string();
        if !post_http_pinned(
            endpoint,
            "/v1/traces",
            "application/json",
            body.as_bytes(),
            remaining_timeout(deadline),
        ) {
            all_ok = false;
        }
    }

    if !logs_batch.is_empty() && Instant::now() < deadline {
        let body = logs_to_otlp_payload(service_name, env_name, logs_batch).to_string();
        if !post_http_pinned(
            endpoint,
            "/v1/logs",
            "application/json",
            body.as_bytes(),
            remaining_timeout(deadline),
        ) {
            all_ok = false;
        }
    }

    all_ok
}

fn remaining_timeout(deadline: Instant) -> Duration {
    deadline
        .saturating_duration_since(Instant::now())
        .clamp(Duration::from_millis(50), IO_TIMEOUT)
}

/// Sends an HTTP/1.1 POST strictly to a pinned `SocketAddr`, without following redirects.
fn post_http_pinned(
    endpoint: &ValidatedEndpoint,
    path_suffix: &str,
    content_type: &str,
    body: &[u8],
    io_timeout: Duration,
) -> bool {
    let target_path = endpoint.join_path(path_suffix);
    if contains_disallowed_control(&target_path)
        || contains_disallowed_control(&endpoint.host_header)
    {
        return false;
    }

    let connect_budget = io_timeout.min(CONNECT_TIMEOUT);
    let mut stream = None;
    for addr in &endpoint.addrs {
        if !endpoint.allow_remote && !is_strict_loopback_ip(addr.ip()) {
            return false;
        }
        if let Ok(s) = TcpStream::connect_timeout(addr, connect_budget) {
            stream = Some(s);
            break;
        }
    }
    let Some(mut stream) = stream else {
        return false;
    };

    let _ = stream.set_read_timeout(Some(io_timeout));
    let _ = stream.set_write_timeout(Some(io_timeout));

    let header = format!(
        "POST {target_path} HTTP/1.1\r\nHost: {}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        endpoint.host_header,
        body.len()
    );
    if stream.write_all(header.as_bytes()).is_err() || stream.write_all(body).is_err() {
        return false;
    }
    let _ = stream.flush();

    let mut resp = [0u8; MAX_HTTP_RESPONSE_BYTES];
    let n = match stream.read(&mut resp) {
        Ok(n) if n > 0 => n,
        _ => return false,
    };
    let head = String::from_utf8_lossy(&resp[..n]);
    let status_line = head.lines().next().unwrap_or("");
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    // Strict 2xx only: never follow 3xx redirects.
    (200..300).contains(&code)
}

#[cfg(unix)]
fn spawn_pyroscope_worker(
    endpoint: ValidatedEndpoint,
    service_name: String,
    env_name: String,
    interval: Duration,
    sample_rate_hz: u32,
    stop_signal: Arc<(Mutex<bool>, Condvar)>,
) -> Option<JoinHandle<()>> {
    thread::Builder::new()
        .name("shitateya-pyroscope-profiler".to_string())
        .spawn(move || {
            run_pyroscope_loop(
                endpoint,
                service_name,
                env_name,
                interval,
                sample_rate_hz,
                stop_signal,
            );
        })
        .ok()
}

#[cfg(not(unix))]
fn spawn_pyroscope_worker(
    _endpoint: ValidatedEndpoint,
    _service_name: String,
    _env_name: String,
    _interval: Duration,
    _sample_rate_hz: u32,
    _stop_signal: Arc<(Mutex<bool>, Condvar)>,
) -> Option<JoinHandle<()>> {
    None
}

#[cfg(unix)]
fn try_acquire_profiler_guard(
    freq: i32,
    stop_signal: &Arc<(Mutex<bool>, Condvar)>,
) -> Option<pprof::ProfilerGuard<'static>> {
    loop {
        if let Ok(guard) = pprof::ProfilerGuardBuilder::default()
            .frequency(freq)
            .build()
        {
            return Some(guard);
        }
        let (lock, cvar) = &**stop_signal;
        let Ok(mut stopped) = lock.lock() else {
            return None;
        };
        if *stopped {
            return None;
        }
        if let Ok((s, _)) = cvar.wait_timeout(stopped, Duration::from_millis(25)) {
            stopped = s;
        } else {
            return None;
        }
        if *stopped {
            return None;
        }
    }
}

#[cfg(unix)]
fn run_pyroscope_loop(
    endpoint: ValidatedEndpoint,
    service_name: String,
    env_name: String,
    interval: Duration,
    sample_rate_hz: u32,
    stop_signal: Arc<(Mutex<bool>, Condvar)>,
) {
    let freq = sample_rate_hz.clamp(1, 1000) as i32;
    let Some(mut guard) = try_acquire_profiler_guard(freq, &stop_signal) else {
        return;
    };

    let mut backoff = Duration::ZERO;
    let mut window_start = now_unix_secs();

    loop {
        let wait_dur = if backoff.is_zero() { interval } else { backoff };
        let should_stop = {
            let (lock, cvar) = &*stop_signal;
            let Ok(mut stopped) = lock.lock() else {
                break;
            };
            if !*stopped {
                let res = cvar.wait_timeout(stopped, wait_dur);
                if let Ok((s, _)) = res {
                    stopped = s;
                } else {
                    break;
                }
            }
            *stopped
        };

        let window_end = now_unix_secs().max(window_start + 1);
        if let Ok(report) = guard.report().build() {
            let folded = format_folded_nanoseconds(&report, sample_rate_hz);
            if !folded.is_empty() {
                let path = build_pyroscope_ingest_path(
                    &service_name,
                    &env_name,
                    window_start,
                    window_end,
                    sample_rate_hz,
                );
                let ok = post_http_pinned(
                    &endpoint,
                    &path,
                    "text/plain",
                    folded.as_bytes(),
                    IO_TIMEOUT,
                );
                if ok {
                    backoff = Duration::ZERO;
                } else {
                    backoff = if backoff.is_zero() {
                        BACKOFF_INITIAL
                    } else {
                        (backoff * 2).min(BACKOFF_MAX)
                    };
                }
            }
        }
        window_start = window_end;

        if should_stop {
            break;
        }
        // Reset sampler window cleanly so each uploaded slice contains fresh samples only.
        drop(guard);
        guard = match try_acquire_profiler_guard(freq, &stop_signal) {
            Some(next) => next,
            None => break,
        };
    }
}

#[cfg(unix)]
fn format_folded_nanoseconds(report: &pprof::Report, sample_rate_hz: u32) -> String {
    let ns_per_sample = 1_000_000_000u64 / u64::from(sample_rate_hz.max(1));
    let mut out = String::new();
    for (frames, &count) in &report.data {
        if count <= 0 {
            continue;
        }
        let mut names: Vec<String> = Vec::new();
        // Root with the sanitized thread name (matching standard pprof flamegraphs),
        // which both groups CPU time per thread in Pyroscope and prevents dropping
        // samples whose inner frames lack symbol names on stripped system libraries.
        let thread_label = frames
            .thread_name_or_id()
            .replace([';', '\r', '\n', ' '], "_");
        if !thread_label.is_empty() {
            names.push(thread_label);
        }
        // `pprof` stores frames leaf-first; Pyroscope folded expects root-first (`root;mid;leaf`).
        for frame in frames.frames.iter().rev() {
            for symbol in frame.iter().rev() {
                let name = symbol.name();
                let sanitized = name.replace([';', '\r', '\n'], "_");
                if !sanitized.is_empty() {
                    names.push(sanitized);
                }
            }
        }
        if names.is_empty() {
            continue;
        }
        let value_ns = (count as u64).saturating_mul(ns_per_sample);
        out.push_str(&names.join(";"));
        out.push(' ');
        out.push_str(&value_ns.to_string());
        out.push('\n');
    }
    out
}

/// Builds the Pyroscope 1.x `/ingest` query path.
///
/// Pyroscope automatically expands the app prefix before `{...}` into the
/// `service_name` label, so we MUST NOT duplicate `service_name` inside `{...}`
/// (which can trigger HTTP 422 duplicate label errors on Pyroscope 1.x).
pub fn build_pyroscope_ingest_path(
    service_name: &str,
    env_name: &str,
    from_unix: u64,
    until_unix: u64,
    sample_rate_hz: u32,
) -> String {
    let raw_name = format!("{service_name}{{deployment_environment=\"{env_name}\"}}");
    let encoded_name = percent_encode_query_value(&raw_name);
    format!(
        "/ingest?name={encoded_name}&from={from_unix}&until={until_unix}&format=folded&spyName=rust&units=nanoseconds&aggregationType=sum&sampleRate={sample_rate_hz}"
    )
}

fn percent_encode_query_value(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

struct ProcessCpuSampler {
    last_wall: Instant,
    last_cpu_secs: Option<f64>,
}

impl ProcessCpuSampler {
    fn new() -> Self {
        Self {
            last_wall: Instant::now(),
            last_cpu_secs: read_process_cpu_seconds(),
        }
    }

    fn sample_ratio(&mut self) -> Option<f64> {
        let now_wall = Instant::now();
        let now_cpu = read_process_cpu_seconds()?;
        let wall_delta = now_wall.duration_since(self.last_wall).as_secs_f64();
        let prev_cpu = self.last_cpu_secs.replace(now_cpu)?;
        self.last_wall = now_wall;
        if wall_delta <= 0.001 {
            return None;
        }
        let cpu_delta = (now_cpu - prev_cpu).max(0.0);
        Some(cpu_delta / wall_delta)
    }
}

#[cfg(target_os = "linux")]
fn read_process_cpu_seconds() -> Option<f64> {
    let stat = std::fs::read_to_string("/proc/self/stat").ok()?;
    let after_comm = stat.rsplit_once(')')?.1;
    let fields: Vec<&str> = after_comm.split_whitespace().collect();
    // Fields after `(comm)` start at index 0 = state (field 3):
    // utime = field 14 (index 11), stime = field 15 (index 12).
    let utime: u64 = fields.get(11)?.parse().ok()?;
    let stime: u64 = fields.get(12)?.parse().ok()?;
    let ticks_per_sec = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    let hz = if ticks_per_sec > 0 {
        ticks_per_sec as f64
    } else {
        100.0
    };
    Some((utime.saturating_add(stime)) as f64 / hz)
}

#[cfg(all(unix, not(target_os = "linux")))]
fn read_process_cpu_seconds() -> Option<f64> {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    let rc = unsafe { libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) };
    if rc != 0 {
        return None;
    }
    let usage = unsafe { usage.assume_init() };
    let user = usage.ru_utime.tv_sec as f64 + (usage.ru_utime.tv_usec as f64 / 1_000_000.0);
    let sys = usage.ru_stime.tv_sec as f64 + (usage.ru_stime.tv_usec as f64 / 1_000_000.0);
    Some((user + sys).max(0.0))
}

#[cfg(not(unix))]
fn read_process_cpu_seconds() -> Option<f64> {
    None
}

#[cfg(target_os = "linux")]
fn read_process_rss_bytes() -> Option<i64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = status.lines().find(|l| l.starts_with("VmRSS:"))?;
    let kb: i64 = line.split_whitespace().nth(1)?.parse().ok()?;
    (kb > 0).then(|| kb.saturating_mul(1024))
}

#[cfg(target_os = "macos")]
#[allow(deprecated)]
fn read_process_rss_bytes() -> Option<i64> {
    let mut info = std::mem::MaybeUninit::<libc::mach_task_basic_info>::zeroed();
    let mut count = libc::MACH_TASK_BASIC_INFO_COUNT;
    let kr = unsafe {
        libc::task_info(
            libc::mach_task_self(),
            libc::MACH_TASK_BASIC_INFO,
            info.as_mut_ptr() as libc::task_info_t,
            &mut count,
        )
    };
    if kr == libc::KERN_SUCCESS {
        let info = unsafe { info.assume_init() };
        if info.resident_size > 0 {
            return Some(info.resident_size.min(i64::MAX as u64) as i64);
        }
    }
    // Fallback to rusage high-water mark (bytes on macOS) if task_info fails.
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    let rc = unsafe { libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) };
    if rc == 0 {
        let usage = unsafe { usage.assume_init() };
        if usage.ru_maxrss > 0 {
            return Some(usage.ru_maxrss);
        }
    }
    None
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn read_process_rss_bytes() -> Option<i64> {
    None
}

fn now_unix_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos())
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn mix_u64(mut x: u64) -> u64 {
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^= x >> 31;
    if x == 0 {
        1
    } else {
        x
    }
}

fn next_trace_id() -> String {
    let seq = ID_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let ts = now_unix_nanos() as u64;
    let pid = u64::from(std::process::id());
    let hi = mix_u64(ts ^ (pid << 16) ^ seq.wrapping_mul(0x9e37_79b9_7f4a_7c15));
    let lo = mix_u64(seq ^ ts.rotate_left(17) ^ pid);
    format!("{hi:016x}{lo:016x}")
}

fn next_span_id() -> String {
    let seq = ID_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let ts = now_unix_nanos() as u64;
    let id = mix_u64(ts.rotate_right(11) ^ seq.wrapping_mul(0x517c_c1b7_2722_0a95));
    format!("{id:016x}")
}
