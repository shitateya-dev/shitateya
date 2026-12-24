#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::Path;

fn normalize_launch_project_arg(raw: &str) -> Option<String> {
    let candidate = raw.strip_prefix("file://").unwrap_or(raw).trim();
    if candidate.is_empty() || candidate.starts_with('-') {
        return None;
    }
    let lower = candidate.to_ascii_lowercase();
    if lower.ends_with(".sht") || lower.ends_with(".json") || Path::new(candidate).is_file() {
        Some(candidate.to_string())
    } else {
        None
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        None => shitateya_lib::run(),
        Some("--version") | Some("-V") => {
            println!("{}", shitateya_lib::headless::version_line());
        }
        Some("--help") | Some("-h") => {
            print!("{}", shitateya_lib::headless::usage_text());
        }
        Some("cli") => {
            shitateya_lib::observability::init_cli();
            let code = shitateya_lib::headless::run_cli(&args[2..]);
            shitateya_lib::observability::shutdown();
            std::process::exit(code);
        }
        Some("export-audio-stems")
        | Some("restore-voice")
        | Some("pitch-time-stretch")
        | Some("content-aware-fill")
        | Some("photo-restore")
        | Some("alpha-matting")
        | Some("color-transfer") => {
            shitateya_lib::observability::init_cli();
            let code = shitateya_lib::headless::run_cli(&args[1..]);
            shitateya_lib::observability::shutdown();
            std::process::exit(code);
        }
        Some("mcp") => {
            shitateya_lib::observability::init_cli();
            let code = shitateya_lib::headless::run_mcp_with_args(&args[2..]);
            shitateya_lib::observability::shutdown();
            std::process::exit(code);
        }
        Some(other) => {
            if let Some(project_path) = normalize_launch_project_arg(other) {
                shitateya_lib::run_with_launch_path(Some(project_path));
                return;
            }
            eprintln!(
                "Error: unrecognized argument '{other}'.\n\n{}",
                shitateya_lib::headless::usage_text()
            );
            std::process::exit(2);
        }
    }
}
