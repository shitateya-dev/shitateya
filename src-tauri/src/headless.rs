//! Headless entrypoints invoked from `main.rs` before Tauri/WebView initialization.

use std::io::{self, BufRead, Write};

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;

pub fn version_line() -> String {
    format!("shitateya {}", env!("CARGO_PKG_VERSION"))
}

pub fn usage_text() -> &'static str {
    "Shitateya — Non-destructive photo, composite & timeline video studio\n\
\n\
Usage:\n\
  shitateya                    Launch desktop GUI\n\
  shitateya --version | -V     Print version and exit\n\
  shitateya --help | -h        Show this help message\n\
  shitateya cli <subcommand>   Run headless CLI against shitateya-core\n\
  shitateya mcp                Run headless stdio MCP server for AI agents\n\
\n\
CLI subcommands:\n\
  shitateya cli info           Print engine capabilities as JSON\n\
  shitateya cli tools          List available MCP tool descriptors as JSON\n\
  shitateya cli init <path>    Create a starter non-destructive project JSON\n"
}

pub fn run_cli(args: &[String]) -> i32 {
    let app = ShitateyaApp::new();
    match args.first().map(String::as_str) {
        None | Some("--help") | Some("-h") | Some("help") => {
            print!("{}", usage_text());
            0
        }
        Some("info") => {
            let payload = json!({
                "name": "Shitateya",
                "version": env!("CARGO_PKG_VERSION"),
                "mode": "headless-cli",
                "workspaces": ["photo", "timeline"],
                "mcp_ready": true,
            });
            println!("{payload}");
            0
        }
        Some("tools") => {
            let tools = app.list_mcp_tools();
            match serde_json::to_string_pretty(&tools) {
                Ok(text) => {
                    println!("{text}");
                    0
                }
                Err(err) => {
                    eprintln!("Error serializing tools: {err}");
                    1
                }
            }
        }
        Some("init") => {
            let Some(path) = args.get(1) else {
                eprintln!("Error: missing output path. Usage: shitateya cli init <path>");
                return 2;
            };
            let created = app.create_project(
                "Untitled Project".to_string(),
                CanvasSpec {
                    width: 1920,
                    height: 1080,
                    fps: 30,
                    background_hex: "#18191c".to_string(),
                },
                "headless:cli",
            );
            match created.and_then(|snap| app.save_project_to_path(&snap.document.id, path)) {
                Ok(saved) => {
                    println!(
                        "{}",
                        json!({
                            "project_id": saved.document.id,
                            "path": path,
                            "revision": saved.document.revision,
                        })
                    );
                    0
                }
                Err(err) => {
                    eprintln!("Error creating project: {err}");
                    1
                }
            }
        }
        Some(other) => {
            eprintln!(
                "Error: unknown cli subcommand '{other}'.\n\n{}",
                usage_text()
            );
            2
        }
    }
}

/// Minimal stdio JSON-RPC 2.0 MCP walking-skeleton loop.
/// Issue #4 extends this with full tool execution and GUI live sync transport.
pub fn run_mcp() -> i32 {
    let app = ShitateyaApp::new();
    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line in stdin.lock().lines() {
        let Ok(raw) = line else {
            break;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let response = handle_mcp_json_line(&app, trimmed);
        if writeln!(stdout, "{response}").is_err() || stdout.flush().is_err() {
            return 1;
        }
    }
    0
}

pub fn handle_mcp_json_line(app: &ShitateyaApp, raw: &str) -> Value {
    let parsed: Result<Value, _> = serde_json::from_str(raw);
    let Ok(req) = parsed else {
        return json!({
            "jsonrpc": "2.0",
            "id": Value::Null,
            "error": { "code": -32700, "message": "Parse error" }
        });
    };

    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");

    match method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2024-11-05",
                "serverInfo": {
                    "name": "shitateya",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "capabilities": {
                    "tools": {}
                }
            }
        }),
        "tools/list" => {
            let tools: Vec<Value> = app
                .list_mcp_tools()
                .into_iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description,
                        "inputSchema": { "type": "object", "properties": {} }
                    })
                })
                .collect();
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": tools }
            })
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": format!("Method not implemented in v0 skeleton: {method}")
            }
        }),
    }
}
