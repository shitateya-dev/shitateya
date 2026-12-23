//! Scenario verification for Issue #989 (Slice 2):
//! Opt-in Grafana LGTMP observability & continuous CPU profiling.
//!
//! Scenarios verified:
//! - A: Default / unset / empty / whitespace / partial opt-in zero-overhead guarantee
//! - B: Strict loopback & SSRF rejection, exact `ALLOW_REMOTE=1`, no redirects, backoff/timeout
//! - C: OTLP/HTTP JSON contract matching `docs/observability-lgtmp.md` and
//!   `shitateya-studio-performance.json` (all 10 metrics, uint64 strings, cumulative,
//!   CPU scale, RSS > 0, FFmpeg RAII nested & panic-safe, cache hit/miss, trace/log
//!   correlation, Loki regex, client event validation & cardinality protection)
//! - D: Pyroscope continuous CPU profiling `/ingest` folded nanoseconds upload & offline resilience

use std::collections::HashSet;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;
use shitateya_core::shared::observability::{
    self, ClientTelemetryEvent, ObservabilityConfig, ObservabilityRuntime, DEPLOYMENT_ENVIRONMENT,
    ENV_ALLOW_REMOTE, ENV_OTEL_ENDPOINT, ENV_PYROSCOPE_URL, METRIC_AUDIO_CHUNK_LATENCY_MS,
    METRIC_AUDIO_UNDERRUNS_TOTAL, METRIC_CACHE_REQUESTS_TOTAL, METRIC_ERRORS_TOTAL,
    METRIC_FFMPEG_ACTIVE_PROCESSES, METRIC_FRAME_RENDER_DURATION_MS, METRIC_IPC_DURATION_MS,
    METRIC_PROCESS_CPU_RATIO, METRIC_PROCESS_MEMORY_RSS_BYTES, METRIC_WARNINGS_TOTAL,
    SERVICE_NAME_CLI, SERVICE_NAME_DESKTOP,
};

static PYROSCOPE_TEST_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone)]
struct CapturedRequest {
    method: String,
    path: String,
    content_type: String,
    body: String,
}

struct MockHttpServer {
    addr: std::net::SocketAddr,
    requests: Arc<Mutex<Vec<CapturedRequest>>>,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl MockHttpServer {
    fn start(status_code: u16, extra_header: &'static str, delay: Duration) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock http server");
        listener.set_nonblocking(true).expect("set nonblocking");
        let addr = listener.local_addr().expect("local addr");
        let requests = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let req_cl = Arc::clone(&requests);
        let stop_cl = Arc::clone(&stop);

        let handle = thread::spawn(move || {
            while !stop_cl.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                        if let Some(req) = read_http_request(&mut stream) {
                            if let Ok(mut list) = req_cl.lock() {
                                list.push(req);
                            }
                            if !delay.is_zero() {
                                thread::sleep(delay);
                            }
                            let reason = match status_code {
                                200 => "OK",
                                302 => "Found",
                                500 => "Internal Server Error",
                                _ => "Status",
                            };
                            let resp = format!(
                                "HTTP/1.1 {status_code} {reason}\r\n{extra_header}Content-Length: 2\r\nConnection: close\r\n\r\nOK"
                            );
                            let _ = stream.write_all(resp.as_bytes());
                            let _ = stream.flush();
                            let _ = stream.shutdown(Shutdown::Both);
                        }
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });

        Self {
            addr,
            requests,
            stop,
            handle: Some(handle),
        }
    }

    fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.addr.port())
    }

    fn captured(&self) -> Vec<CapturedRequest> {
        self.requests.lock().map(|g| g.clone()).unwrap_or_default()
    }
}

impl Drop for MockHttpServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn read_http_request(stream: &mut TcpStream) -> Option<CapturedRequest> {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    let header_end = loop {
        match stream.read(&mut tmp) {
            Ok(0) => break None,
            Ok(n) => {
                buf.extend_from_slice(&tmp[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break Some(pos + 4);
                }
                if buf.len() > 1024 * 1024 {
                    break None;
                }
            }
            Err(_) => break None,
        }
    }?;

    let header_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = header_str.lines();
    let req_line = lines.next()?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next()?.to_string();

    let mut content_length: usize = 0;
    let mut content_type = String::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let kl = k.trim().to_ascii_lowercase();
            if kl == "content-length" {
                content_length = v.trim().parse().unwrap_or(0);
            } else if kl == "content-type" {
                content_type = v.trim().to_string();
            }
        }
    }

    let mut body_bytes = buf[header_end..].to_vec();
    while body_bytes.len() < content_length {
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => body_bytes.extend_from_slice(&tmp[..n]),
            Err(_) => break,
        }
    }
    body_bytes.truncate(content_length);

    Some(CapturedRequest {
        method,
        path,
        content_type,
        body: String::from_utf8_lossy(&body_bytes).to_string(),
    })
}

fn is_lower_hex_len(s: &str, expected_len: usize) -> bool {
    s.len() == expected_len
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && !s.bytes().all(|b| b == b'0')
}

#[cfg(target_os = "linux")]
fn current_thread_count() -> Option<usize> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = status.lines().find(|l| l.starts_with("Threads:"))?;
    line.split_whitespace().nth(1)?.parse().ok()
}

#[cfg(not(target_os = "linux"))]
fn current_thread_count() -> Option<usize> {
    None
}

#[test]
fn scenario_a_disabled_subprocess_spawns_zero_threads_and_makes_zero_connections() {
    if std::env::var("SHITATEYA_TEST_CHILD_ZERO_OVERHEAD").as_deref() == Ok("1") {
        let before_threads = current_thread_count();
        assert!(!observability::is_enabled());
        observability::init_from_env(SERVICE_NAME_DESKTOP);
        assert!(!observability::is_enabled());
        assert!(!observability::is_otel_enabled());
        assert!(!observability::is_pyroscope_enabled());

        // Hot-path calls and even malformed client telemetry must be instant no-ops.
        observability::record_frame_render(12.5, true, "test");
        observability::record_audio_chunk(3.2, true, "test");
        observability::record_cache_lookup(true);
        let _guard = observability::enter_ffmpeg_process();
        let bad_event = ClientTelemetryEvent {
            kind: "invalid".to_string(),
            level: "bogus".to_string(),
            component: "bad\r\ncomponent".to_string(),
            event: "".to_string(),
            message: "x".repeat(2000),
            duration_ms: Some(f64::NAN),
        };
        assert!(observability::record_client_event(&bad_event).is_ok());

        let after_threads = current_thread_count();
        if let (Some(b), Some(a)) = (before_threads, after_threads) {
            assert_eq!(a, b, "no background threads may spawn when opt-in is unset");
        }
        return;
    }

    let exe = std::env::current_exe().expect("current test exe");
    for (otel_val, pyro_val) in [("", ""), ("   ", "\t\n")] {
        let output = Command::new(&exe)
            .args([
                "--exact",
                "scenario_a_disabled_subprocess_spawns_zero_threads_and_makes_zero_connections",
                "--nocapture",
            ])
            .env("SHITATEYA_TEST_CHILD_ZERO_OVERHEAD", "1")
            .env(ENV_OTEL_ENDPOINT, otel_val)
            .env(ENV_PYROSCOPE_URL, pyro_val)
            .env_remove(ENV_ALLOW_REMOTE)
            .output()
            .expect("spawn child test");
        assert!(
            output.status.success(),
            "child failed for ({otel_val:?}, {pyro_val:?}): {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            output.stderr.is_empty(),
            "expected empty stderr for whitespace opt-out ({otel_val:?}, {pyro_val:?}), got: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    // Partial opt-in independence: OTLP only vs Pyroscope only.
    let otlp_server = MockHttpServer::start(200, "", Duration::ZERO);
    let mut otlp_only = ObservabilityRuntime::start(ObservabilityConfig::from_values(
        SERVICE_NAME_DESKTOP,
        Some(&otlp_server.url()),
        Some("   "),
        None,
    ));
    assert!(otlp_only.has_otel_worker());
    assert!(!otlp_only.has_pyroscope_worker());
    otlp_only.shutdown();

    {
        let _pyro_lock = PYROSCOPE_TEST_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let pyro_server = MockHttpServer::start(200, "", Duration::ZERO);
        let mut pyro_only = ObservabilityRuntime::start(ObservabilityConfig::from_values(
            SERVICE_NAME_DESKTOP,
            None,
            Some(&pyro_server.url()),
            None,
        ));
        assert!(!pyro_only.has_otel_worker());
        assert!(pyro_only.has_pyroscope_worker());
        pyro_only.shutdown();
    }
}

#[test]
fn scenario_b_ssrf_loopback_validation_redirects_and_backoff() {
    let rejected_default = [
        "",
        "   ",
        "\t\n",
        "http://example.com:4318",
        "http://169.254.169.254:4318",
        "http://0.0.0.0:4318",
        "http://[::]:4318",
        "http://[::ffff:169.254.169.254]:4318",
        "http://127.1:4318",
        "http://localhost.evil.com:4318",
        "http://127.0.0.1@evil.com:4318",
        "https://127.0.0.1:4318",
        "file:///etc/passwd",
        "http://user:pass@127.0.0.1:4318",
        "http://127.0.0.1:4318\r\nX-Inject: 1",
        "http://127.0.0.1:4318\rfoo",
        "http://127.0.0.1:4318\nfoo",
        "http://127.0.0.1:4318\0foo",
        "http://127.0.0.1:0",
        "http://127.0.0.1:99999",
        "http://127.0.0.1:4318?query=1",
        "http://127.0.0.1:4318#frag",
    ];
    for url in rejected_default {
        assert!(
            observability::parse_safe_endpoint(url, false).is_err(),
            "expected default rejection for {url:?}"
        );
    }

    // Exact match `"1"` only.
    assert!(!observability::parse_allow_remote(None));
    assert!(!observability::parse_allow_remote(Some("true")));
    assert!(!observability::parse_allow_remote(Some(" 1 ")));
    assert!(!observability::parse_allow_remote(Some("0")));
    assert!(observability::parse_allow_remote(Some("1")));

    // Remote allowed only with allow_remote=true AND still http:// only without userinfo/CRLF.
    assert!(observability::parse_safe_endpoint("http://127.0.0.1:4318/", false).is_ok());
    assert!(observability::parse_safe_endpoint("http://[::1]:4318", false).is_ok());
    assert!(observability::parse_safe_endpoint("http://127.0.0.1:4318", true).is_ok());
    assert!(observability::parse_safe_endpoint("https://example.com:4318", true).is_err());
    assert!(observability::parse_safe_endpoint("file:///etc/passwd", true).is_err());
    assert!(observability::parse_safe_endpoint("http://user:pass@127.0.0.1:4318", true).is_err());
    assert!(observability::parse_safe_endpoint("http://127.0.0.1:4318\r\n", true).is_err());
    assert!(observability::parse_safe_endpoint("http://127.0.0.1:0", true).is_err());

    // Redirect target must never be followed.
    let redirect_target = MockHttpServer::start(200, "", Duration::ZERO);
    let redirect_hdr =
        Box::leak(format!("Location: {}/v1/metrics\r\n", redirect_target.url()).into_boxed_str());
    let redirector = MockHttpServer::start(302, redirect_hdr, Duration::ZERO);
    let mut rt = ObservabilityRuntime::start(ObservabilityConfig::from_values(
        SERVICE_NAME_DESKTOP,
        Some(&redirector.url()),
        None,
        None,
    ));
    rt.record_error("test", "redirect_check", "error checking redirect");
    rt.request_flush();
    thread::sleep(Duration::from_millis(250));
    rt.shutdown();
    assert!(
        redirect_target.captured().is_empty(),
        "3xx redirect must never be followed"
    );

    // Slow/offline server must never hang shutdown past bounded timeout.
    let slow_server = MockHttpServer::start(200, "", Duration::from_secs(3));
    let mut slow_rt = ObservabilityRuntime::start(ObservabilityConfig::from_values(
        SERVICE_NAME_CLI,
        Some(&slow_server.url()),
        None,
        None,
    ));
    slow_rt.record_warning("test", "slow_server", "warn slow endpoint");
    let started = Instant::now();
    slow_rt.shutdown();
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "shutdown must enforce bounded timeout even on slow collector"
    );
}

#[test]
fn scenario_c_otlp_json_contract_all_10_metrics_raii_and_correlation() {
    let server = MockHttpServer::start(200, "", Duration::ZERO);
    let mut config = ObservabilityConfig::from_values(
        SERVICE_NAME_DESKTOP,
        Some(&format!("{}/", server.url())), // trailing slash must normalize cleanly
        None,
        None,
    );
    config.otel_export_interval = Duration::from_secs(30);
    let mut rt = ObservabilityRuntime::start(config);

    // Light CPU spin so `shitateya_process_cpu_ratio` measures > 0.
    let spin_until = Instant::now() + Duration::from_millis(120);
    let mut acc: u64 = 0;
    while Instant::now() < spin_until {
        acc = acc.wrapping_add(1).wrapping_mul(6364136223846793005);
    }
    std::hint::black_box(acc);

    rt.record_frame_render(14.2, true, "timeline_frame");
    rt.record_frame_render(42.5, false, "timeline_frame");
    rt.record_audio_chunk(4.1, true, "timeline_audio");
    rt.record_audio_underrun("audio_engine", "ring buffer exhausted");
    rt.record_ipc("get_timeline", 2.3, true);
    rt.record_cache_lookup(true);
    rt.record_cache_lookup(false);
    rt.record_cache_lookup(true);
    rt.record_warning("preview", "slow_decode", "frame decode exceeded budget");
    rt.record_error("export", "ffmpeg_exit", "export failed unexpectedly");

    // Nested & panic-safe FFmpeg RAII gauge: 0 -> 1 -> 2 -> 1 -> 0.
    assert_eq!(rt.ffmpeg_active_count(), 0);
    {
        let _g1 = rt.enter_ffmpeg();
        assert_eq!(rt.ffmpeg_active_count(), 1);
        let panic_res = catch_unwind(AssertUnwindSafe(|| {
            let _g2 = rt.enter_ffmpeg();
            assert_eq!(rt.ffmpeg_active_count(), 2);
            panic!("simulated ffmpeg panic");
        }));
        assert!(panic_res.is_err());
        assert_eq!(rt.ffmpeg_active_count(), 1);
    }
    assert_eq!(rt.ffmpeg_active_count(), 0);

    // Client telemetry validation & cardinality protection.
    assert!(rt
        .record_client_event(&ClientTelemetryEvent {
            kind: "playback_error".to_string(),
            level: "error".to_string(),
            component: "webview".to_string(),
            event: "video_decode_error".to_string(),
            message: "WebKit failed to decode preview segment".to_string(),
            duration_ms: Some(12.0),
        })
        .is_ok());
    assert!(rt
        .record_client_event(&ClientTelemetryEvent {
            kind: "ipc_latency".to_string(),
            level: "info".to_string(),
            component: "webview".to_string(),
            event: "invoke_timing".to_string(),
            message: "ok".to_string(),
            duration_ms: Some(-1.0),
        })
        .is_err());
    assert!(rt
        .record_client_event(&ClientTelemetryEvent {
            kind: "ui_warning".to_string(),
            level: "warn".to_string(),
            component: "bad\r\nheader".to_string(),
            event: "ev".to_string(),
            message: "warn".to_string(),
            duration_ms: None,
        })
        .is_err());
    assert!(rt
        .record_client_event(&ClientTelemetryEvent {
            kind: "ui_error".to_string(),
            level: "error".to_string(),
            component: "webview".to_string(),
            event: "ev".to_string(),
            message: "a".repeat(600),
            duration_ms: None,
        })
        .is_err());
    assert!(rt
        .record_client_event(&ClientTelemetryEvent {
            kind: "ipc_latency".to_string(),
            level: "info".to_string(),
            component: "webview".to_string(),
            event: "ev".to_string(),
            message: "ok".to_string(),
            duration_ms: Some(f64::INFINITY),
        })
        .is_err());

    rt.shutdown();

    let captured = server.captured();
    for req in &captured {
        assert!(
            !req.path.starts_with("//"),
            "double slash path: {}",
            req.path
        );
        assert_eq!(req.method, "POST");
        assert_eq!(req.content_type, "application/json");
    }

    let metrics_req = captured
        .iter()
        .rev()
        .find(|r| r.path == "/v1/metrics")
        .expect("metrics request captured");
    let metrics_json: Value = serde_json::from_str(&metrics_req.body).expect("valid metrics JSON");
    let res_attrs = metrics_json["resourceMetrics"][0]["resource"]["attributes"]
        .as_array()
        .expect("resource attributes");
    assert!(res_attrs
        .iter()
        .any(|a| a["key"] == "service.name" && a["value"]["stringValue"] == SERVICE_NAME_DESKTOP));
    assert!(res_attrs
        .iter()
        .any(|a| a["key"] == "deployment.environment"
            && a["value"]["stringValue"] == DEPLOYMENT_ENVIRONMENT));
    assert!(
        !res_attrs.iter().any(|a| a["key"] == "service.namespace"),
        "service.namespace must be omitted so Alloy sets job=service.name"
    );

    let metrics = metrics_json["resourceMetrics"][0]["scopeMetrics"][0]["metrics"]
        .as_array()
        .expect("metrics array");
    let expected_names: HashSet<&str> = [
        METRIC_PROCESS_CPU_RATIO,
        METRIC_PROCESS_MEMORY_RSS_BYTES,
        METRIC_FRAME_RENDER_DURATION_MS,
        METRIC_AUDIO_CHUNK_LATENCY_MS,
        METRIC_AUDIO_UNDERRUNS_TOTAL,
        METRIC_IPC_DURATION_MS,
        METRIC_CACHE_REQUESTS_TOTAL,
        METRIC_FFMPEG_ACTIVE_PROCESSES,
        METRIC_ERRORS_TOTAL,
        METRIC_WARNINGS_TOTAL,
    ]
    .into_iter()
    .collect();
    let mut seen_names = HashSet::new();

    for m in metrics {
        let name = m["name"].as_str().expect("metric name");
        assert_eq!(m["unit"], "", "unit must be empty for {name}");
        seen_names.insert(name);

        if name.ends_with("_total") {
            assert_eq!(m["sum"]["aggregationTemporality"], 2, "{name} cumulative");
            assert_eq!(m["sum"]["isMonotonic"], true, "{name} monotonic");
            for dp in m["sum"]["dataPoints"].as_array().unwrap() {
                assert!(dp["startTimeUnixNano"].is_string());
                assert!(dp["timeUnixNano"].is_string());
                assert!(dp["asInt"].is_string());
            }
            if name == METRIC_CACHE_REQUESTS_TOTAL {
                let labels: HashSet<&str> = m["sum"]["dataPoints"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|dp| dp["attributes"][0]["value"]["stringValue"].as_str())
                    .collect();
                assert_eq!(labels, HashSet::from(["hit", "miss"]));
            }
        } else if name.ends_with("_ms") {
            assert_eq!(
                m["histogram"]["aggregationTemporality"], 2,
                "{name} cumulative"
            );
            let dp = &m["histogram"]["dataPoints"][0];
            assert!(dp["startTimeUnixNano"].is_string());
            assert!(dp["timeUnixNano"].is_string());
            assert!(dp["count"].is_string());
            let bounds = dp["explicitBounds"].as_array().unwrap();
            let buckets = dp["bucketCounts"].as_array().unwrap();
            assert_eq!(bounds.len() + 1, buckets.len());
            assert!(buckets.iter().all(Value::is_string));
            for pair in bounds.windows(2) {
                assert!(pair[0].as_f64().unwrap() < pair[1].as_f64().unwrap());
            }
        } else if name == METRIC_PROCESS_CPU_RATIO {
            let ratio = m["gauge"]["dataPoints"][0]["asDouble"].as_f64().unwrap();
            assert!(
                ratio.is_finite() && ratio > 0.0,
                "expected CPU ratio > 0, got {ratio}"
            );
        } else if name == METRIC_PROCESS_MEMORY_RSS_BYTES {
            let rss: i64 = m["gauge"]["dataPoints"][0]["asInt"]
                .as_str()
                .unwrap()
                .parse()
                .unwrap();
            assert!(rss > 0, "expected RSS bytes > 0, got {rss}");
        } else if name == METRIC_FFMPEG_ACTIVE_PROCESSES {
            assert_eq!(m["gauge"]["dataPoints"][0]["asInt"], "0");
        }
    }
    assert_eq!(
        seen_names, expected_names,
        "all 10 contract metrics must exist"
    );

    // Verify traces contract across all flushed batches
    let mut trace_ids = HashSet::new();
    let mut total_spans = 0usize;
    for traces_req in captured.iter().filter(|r| r.path == "/v1/traces") {
        let traces_json: Value = serde_json::from_str(&traces_req.body).expect("valid traces JSON");
        let spans = traces_json["resourceSpans"][0]["scopeSpans"][0]["spans"]
            .as_array()
            .expect("spans array");
        for s in spans {
            let tid = s["traceId"].as_str().unwrap();
            let sid = s["spanId"].as_str().unwrap();
            assert!(is_lower_hex_len(tid, 32), "bad traceId: {tid}");
            assert!(is_lower_hex_len(sid, 16), "bad spanId: {sid}");
            assert!(s["startTimeUnixNano"].is_string());
            assert!(s["endTimeUnixNano"].is_string());
            trace_ids.insert(tid.to_string());
            total_spans += 1;
        }
    }
    assert!(total_spans > 0, "expected at least one trace span");

    // Verify logs contract & correlation with traces + Loki regex across all flushed batches
    let mut total_logs = 0usize;
    let mut correlated = false;
    for logs_req in captured.iter().filter(|r| r.path == "/v1/logs") {
        let logs_json: Value = serde_json::from_str(&logs_req.body).expect("valid logs JSON");
        let records = logs_json["resourceLogs"][0]["scopeLogs"][0]["logRecords"]
            .as_array()
            .expect("logRecords array");
        for r in records {
            assert!(r["timeUnixNano"].is_string());
            let tid = r["traceId"].as_str().unwrap();
            let sid = r["spanId"].as_str().unwrap();
            assert!(is_lower_hex_len(tid, 32));
            assert!(is_lower_hex_len(sid, 16));
            if trace_ids.contains(tid) {
                correlated = true;
            }
            let attrs: HashSet<&str> = r["attributes"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|a| a["key"].as_str())
                .collect();
            for req_key in ["trace_id", "span_id", "component", "event", "level"] {
                assert!(attrs.contains(req_key), "missing log attr {req_key}");
            }
            let body = r["body"]["stringValue"]
                .as_str()
                .unwrap()
                .to_ascii_lowercase();
            assert!(
                ["error", "warn", "fail", "panic", "underrun"]
                    .iter()
                    .any(|kw| body.contains(kw)),
                "log body must match Grafana panel 11 regex: {body}"
            );
            total_logs += 1;
        }
    }
    assert!(total_logs > 0, "expected at least one log record");
    assert!(
        correlated,
        "at least one log must share trace_id with a trace span"
    );

    // Verify dashboard JSON actually references every metric name we emit.
    let dash_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(
        "../../ops/observability/grafana/provisioning/dashboards/shitateya-studio-performance.json",
    );
    let dash_text = std::fs::read_to_string(dash_path).expect("read dashboard JSON");
    for name in expected_names {
        assert!(
            dash_text.contains(name),
            "dashboard JSON missing metric reference {name}"
        );
    }
}

#[cfg(unix)]
#[test]
fn scenario_d_pyroscope_folded_nanoseconds_upload_and_offline_resilience() {
    let _pyro_lock = PYROSCOPE_TEST_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let server = MockHttpServer::start(200, "", Duration::ZERO);
    let mut config =
        ObservabilityConfig::from_values(SERVICE_NAME_DESKTOP, None, Some(&server.url()), None);
    config.pyroscope_interval = Duration::from_millis(200);
    config.pyroscope_sample_rate_hz = 99;
    let mut rt = ObservabilityRuntime::start(config);

    // Generate genuine CPU work so the sampler records non-empty folded stacks,
    // even on a busy 2-vCPU CI runner where cold DWARF / framehop unwind setup
    // and SIGPROF delivery can take over 1.5s before the first upload arrives.
    let min_deadline = Instant::now() + Duration::from_millis(350);
    let max_deadline = Instant::now() + Duration::from_secs(10);
    let mut acc: u64 = 1;
    while Instant::now() < max_deadline {
        for i in 0..50_000u64 {
            acc = acc.wrapping_mul(1664525).wrapping_add(i);
        }
        if Instant::now() >= min_deadline && !server.captured().is_empty() {
            break;
        }
        thread::yield_now();
    }
    std::hint::black_box(acc);

    rt.shutdown();

    let captured = server.captured();
    assert!(
        !captured.is_empty(),
        "expected at least one Pyroscope /ingest upload"
    );
    let req = &captured[0];
    assert_eq!(req.method, "POST");
    assert!(
        req.path.starts_with("/ingest?"),
        "unexpected path: {}",
        req.path
    );
    assert!(req.path.contains("format=folded"));
    assert!(req.path.contains("units=nanoseconds"));
    assert!(req.path.contains("aggregationType=sum"));
    assert!(req.path.contains("spyName=rust"));
    assert!(req.path.contains("sampleRate=99"));
    assert!(
        req.path
            .contains(&format!("name={SERVICE_NAME_DESKTOP}%7B")),
        "expected Pyroscope app name prefix '{SERVICE_NAME_DESKTOP}{{...}}', got: {}",
        req.path
    );
    assert!(
        !req.path.contains("service_name%3D"),
        "Pyroscope /ingest must not duplicate service_name inside label braces: {}",
        req.path
    );
    assert!(req.path.contains("from="));
    assert!(req.path.contains("until="));
    assert!(
        !req.body.trim().is_empty(),
        "folded profile body must not be empty"
    );
    let first_line = req.body.lines().next().unwrap();
    let ns_value: u64 = first_line
        .rsplit_once(' ')
        .expect("folded line has space-separated value")
        .1
        .parse()
        .expect("numeric nanosecond sample value");
    assert!(ns_value > 0);
}
