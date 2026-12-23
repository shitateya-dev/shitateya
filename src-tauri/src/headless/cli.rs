//! Headless CLI subcommand parsing and execution (`shitateya cli <subcommand>`).

use std::io::{self, Read};
use std::path::Path;

use serde_json::{json, Map, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::agent_bridge::application::ports::McpToolExecutorPort;
use shitateya_core::features::agent_bridge::domain::{
    describe_catalog_op, format_cli_describe_op_text, format_cli_ops_text, search_catalog_tools,
};
use shitateya_core::features::project::domain::hub::is_bare_project_filename;
use shitateya_core::media_binaries::{is_media_binary_available, MediaBinary};

use super::{usage_text, ShitateyaMcpExecutor};

struct CliSubcommandSpec {
    name: &'static str,
    usage: &'static str,
    positional_args: &'static [(usize, &'static str)],
}

const CLI_SUBCOMMANDS: &[CliSubcommandSpec] = &[
    CliSubcommandSpec {
        name: "info",
        usage: "Usage: shitateya cli info\n  Print engine capabilities as JSON",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "tools",
        usage: "Usage: shitateya cli tools\n  List available MCP tool descriptors as JSON",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "list-ops",
        usage: "Usage: shitateya cli list-ops [--category <category>] [--query <keywords>] [--json]\n  List or search all 140 catalog operations without consuming MCP tokens",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "describe-op",
        usage: "Usage: shitateya cli describe-op <operation_name> [--json]\n  Print inputSchema, accepted_keys, required_keys, and usage notes for one operation",
        positional_args: &[(0, "<operation_name>")],
    },
    CliSubcommandSpec {
        name: "create",
        usage: "Usage: shitateya cli create [name_or_file] [--name <name>] [--output <path>] [--width <w>] [--height <h>] [--fps <fps>]",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "init",
        usage: "Usage: shitateya cli init <project.sht> [--name <name>] [--width <w>] [--height <h>] [--fps <fps>]",
        positional_args: &[(0, "<project.sht>")],
    },
    CliSubcommandSpec {
        name: "inspect",
        usage: "Usage: shitateya cli inspect <project.sht>",
        positional_args: &[(0, "<project.sht>")],
    },
    CliSubcommandSpec {
        name: "apply",
        usage: "Usage: shitateya cli apply <project.sht> <operation> ['{\"key\":\"value\"}' | -]",
        positional_args: &[(0, "<project.sht>"), (1, "<operation>")],
    },
    CliSubcommandSpec {
        name: "render-frame",
        usage: "Usage: shitateya cli render-frame <project.sht> <time_ms> <output.png> [--max-width <px>] [--frame <index>]",
        positional_args: &[(0, "<project.sht>"), (2, "<output.png>")],
    },
    CliSubcommandSpec {
        name: "export-image",
        usage: "Usage: shitateya cli export-image <project.sht> <output_path> [--format png|jpeg|webp]",
        positional_args: &[(0, "<project.sht>"), (1, "<output_path>")],
    },
    CliSubcommandSpec {
        name: "export-psd",
        usage: "Usage: shitateya cli export-psd <project.sht> <output.psd>",
        positional_args: &[(0, "<project.sht>"), (1, "<output.psd>")],
    },
    CliSubcommandSpec {
        name: "export-video",
        usage: "Usage: shitateya cli export-video <project.sht> <output.mp4> [--preset full_mix|music_only|voice_only] [--width <w>] [--height <h>] [--fps <fps>] [--no-subtitles] [--quality social_high|balanced|draft] [--crf <0-51>] [--encoder-preset <x264 preset>] [--video-bitrate <kbps>] [--frame-rate-mode project|match_source|blend] [--loudness off|social] [--loudness-target <LUFS>] [--true-peak <dBTP>]",
        positional_args: &[(0, "<project.sht>"), (1, "<output.mp4>")],
    },
    CliSubcommandSpec {
        name: "bundle-projects",
        usage: "Usage: shitateya cli bundle-projects --output <dir> --projects <a.sht> [b.sht ...] [--exclude-non-redistributable <path> ...]",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "extract-bundle-project",
        usage: "Usage: shitateya cli extract-bundle-project --project <bundled.sht> --output <dir>",
        positional_args: &[],
    },
];

fn find_cli_subcommand(name: &str) -> Option<&'static CliSubcommandSpec> {
    CLI_SUBCOMMANDS.iter().find(|spec| spec.name == name)
}

fn is_help_flag(arg: &str) -> bool {
    arg == "--help" || arg == "-h"
}

pub fn run_cli(args: &[String]) -> i32 {
    match args.first().map(String::as_str) {
        None | Some("--help") | Some("-h") => {
            print!("{}", usage_text());
            return 0;
        }
        Some("help") => {
            if let Some(target) = args.get(1).map(String::as_str) {
                if let Some(spec) = find_cli_subcommand(target) {
                    println!("{}", spec.usage);
                    return 0;
                }
                eprintln!(
                    "Error: unknown cli subcommand '{target}'.\n\n{}",
                    usage_text()
                );
                return 2;
            }
            print!("{}", usage_text());
            return 0;
        }
        _ => {}
    }

    let subcommand = args[0].as_str();
    let Some(spec) = find_cli_subcommand(subcommand) else {
        eprintln!(
            "Error: unknown cli subcommand '{subcommand}'.\n\n{}",
            usage_text()
        );
        return 2;
    };

    let sub_args = &args[1..];
    if sub_args.iter().any(|arg| is_help_flag(arg)) {
        println!("{}", spec.usage);
        return 0;
    }

    for &(index, label) in spec.positional_args {
        match sub_args.get(index) {
            Some(arg) if arg.starts_with('-') => {
                eprintln!(
                    "Error: missing {label} (got option '{arg}' where {label} is expected).\n{}",
                    spec.usage
                );
                return 2;
            }
            None => {
                eprintln!("Error: missing {label}.\n{}", spec.usage);
                return 2;
            }
            Some(_) => {}
        }
    }

    let app = ShitateyaApp::new();
    let executor = ShitateyaMcpExecutor::new(&app, "headless:cli");

    let obs_start =
        shitateya_core::shared::observability::is_otel_enabled().then(std::time::Instant::now);
    let code = match subcommand {
        "info" => {
            let ffmpeg_available = is_media_binary_available(MediaBinary::Ffmpeg);
            let ffprobe_available = is_media_binary_available(MediaBinary::Ffprobe);
            let default_projects_dir = app.default_projects_dir().unwrap_or_default();
            let payload = json!({
                "name": "Shitateya",
                "version": env!("CARGO_PKG_VERSION"),
                "mode": "headless-cli",
                "project_extension": ".sht",
                "default_projects_dir": default_projects_dir,
                "workspaces": ["photo", "timeline"],
                "mcp_ready": true,
                "ffmpeg_available": ffmpeg_available,
                "ffprobe_available": ffprobe_available,
                "commands": ["info", "tools", "list-ops", "describe-op", "create", "init", "inspect", "apply", "render-frame", "export-image", "export-psd", "export-video", "bundle-projects", "extract-bundle-project"],
            });
            println!("{payload}");
            0
        }
        "tools" => {
            let tools = app.list_mcp_tools();
            print_pretty_json(&json!(tools))
        }
        "list-ops" => run_cli_list_ops(&app, sub_args, spec.usage),
        "describe-op" => run_cli_describe_op(&app, sub_args, spec.usage),
        "create" => run_cli_create(&executor, sub_args),
        "init" => run_cli_init(&executor, sub_args),
        "inspect" => run_cli_inspect(&executor, sub_args),
        "apply" => run_cli_apply(&executor, sub_args),
        "render-frame" => run_cli_render_frame(&executor, sub_args),
        "export-image" => run_cli_export_image(&executor, sub_args),
        "export-psd" => run_cli_export_psd(&executor, sub_args, spec.usage),
        "export-video" => run_cli_export_video(&executor, sub_args),
        "bundle-projects" => run_cli_bundle_projects(&executor, sub_args, spec.usage),
        "extract-bundle-project" => run_cli_extract_bundle_project(&executor, sub_args, spec.usage),
        _ => unreachable!("subcommand validated against CLI_SUBCOMMANDS"),
    };
    if let Some(started) = obs_start {
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        let ok = code == 0;
        shitateya_core::shared::observability::record_ipc(
            &format!("cli.{subcommand}"),
            elapsed_ms,
            ok,
        );
    }
    code
}

fn run_cli_create(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    let mut payload = Map::new();
    let mut positional: Option<String> = None;
    let mut explicit_name: Option<String> = None;
    let mut explicit_output: Option<String> = None;

    let mut idx = 0;
    while idx < args.len() {
        match args[idx].as_str() {
            "--name" if idx + 1 < args.len() => {
                explicit_name = Some(args[idx + 1].clone());
                idx += 2;
            }
            "--output" | "-o" if idx + 1 < args.len() => {
                explicit_output = Some(args[idx + 1].clone());
                idx += 2;
            }
            "--width" if idx + 1 < args.len() => {
                if let Ok(val) = args[idx + 1].parse::<u32>() {
                    payload.insert("width".to_string(), json!(val));
                } else {
                    eprintln!("Error: invalid --width value");
                    return 2;
                }
                idx += 2;
            }
            "--height" if idx + 1 < args.len() => {
                if let Ok(val) = args[idx + 1].parse::<u32>() {
                    payload.insert("height".to_string(), json!(val));
                } else {
                    eprintln!("Error: invalid --height value");
                    return 2;
                }
                idx += 2;
            }
            "--fps" if idx + 1 < args.len() => {
                if let Ok(val) = args[idx + 1].parse::<u32>() {
                    payload.insert("fps".to_string(), json!(val));
                } else {
                    eprintln!("Error: invalid --fps value");
                    return 2;
                }
                idx += 2;
            }
            flag if flag.starts_with('-') => {
                eprintln!("Error: unrecognized option '{flag}' for create");
                return 2;
            }
            arg if positional.is_none() => {
                positional = Some(arg.to_string());
                idx += 1;
            }
            extra => {
                eprintln!("Error: unexpected extra argument '{extra}' for create");
                return 2;
            }
        }
    }

    if let Some(output) = explicit_output.or(positional.clone()) {
        payload.insert("project_path".to_string(), Value::String(output));
    }

    let name = explicit_name
        .or_else(|| {
            positional.as_deref().map(|raw| {
                Path::new(raw)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(raw)
                    .to_string()
            })
        })
        .unwrap_or_else(|| "Untitled Project".to_string());
    payload.insert("name".to_string(), Value::String(name));

    execute_cli_tool(executor, "create_project", Value::Object(payload))
}

fn run_cli_init(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    let raw_path = &args[0];
    let explicit_path = if is_bare_project_filename(raw_path) {
        format!("./{raw_path}")
    } else {
        raw_path.clone()
    };
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(explicit_path));
    let mut idx = 1;
    while idx < args.len() {
        match args[idx].as_str() {
            "--name" if idx + 1 < args.len() => {
                payload.insert("name".to_string(), Value::String(args[idx + 1].clone()));
                idx += 2;
            }
            "--width" if idx + 1 < args.len() => {
                if let Ok(val) = args[idx + 1].parse::<u32>() {
                    payload.insert("width".to_string(), json!(val));
                } else {
                    eprintln!("Error: invalid --width value");
                    return 2;
                }
                idx += 2;
            }
            "--height" if idx + 1 < args.len() => {
                if let Ok(val) = args[idx + 1].parse::<u32>() {
                    payload.insert("height".to_string(), json!(val));
                } else {
                    eprintln!("Error: invalid --height value");
                    return 2;
                }
                idx += 2;
            }
            "--fps" if idx + 1 < args.len() => {
                if let Ok(val) = args[idx + 1].parse::<u32>() {
                    payload.insert("fps".to_string(), json!(val));
                } else {
                    eprintln!("Error: invalid --fps value");
                    return 2;
                }
                idx += 2;
            }
            flag => {
                eprintln!("Error: unrecognized option '{flag}' for init");
                return 2;
            }
        }
    }
    if !payload.contains_key("name") {
        let inferred_name = Path::new(raw_path)
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Untitled Project")
            .to_string();
        payload.insert("name".to_string(), Value::String(inferred_name));
    }
    execute_cli_tool(executor, "create_project", Value::Object(payload))
}

fn run_cli_inspect(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    execute_cli_tool(
        executor,
        "inspect_project",
        json!({ "project_path": args[0] }),
    )
}

fn run_cli_apply(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    let project_path = &args[0];
    let operation = &args[1];
    let raw_json = match args.get(2).map(String::as_str) {
        None => "{}".to_string(),
        Some("-") => {
            let mut buf = String::new();
            if let Err(err) = io::stdin().read_to_string(&mut buf) {
                eprintln!("Error reading JSON from stdin: {err}");
                return 1;
            }
            buf
        }
        Some(text) => text.to_string(),
    };

    let mut payload: Value = match serde_json::from_str::<Value>(&raw_json) {
        Ok(val) if val.is_object() => val,
        Ok(_) => {
            eprintln!("Error: apply JSON payload must be a JSON object");
            return 2;
        }
        Err(err) => {
            eprintln!("Error parsing apply JSON payload: {err}");
            return 2;
        }
    };

    let accepts_project_path = executor
        .app
        .list_mcp_tools()
        .into_iter()
        .find(|tool| tool.name == *operation)
        .and_then(|tool| {
            tool.input_schema
                .get("properties")
                .and_then(Value::as_object)
                .map(|props| props.contains_key("project_path"))
        })
        .unwrap_or(true);

    if accepts_project_path {
        if let Value::Object(ref mut map) = payload {
            map.insert(
                "project_path".to_string(),
                Value::String(project_path.clone()),
            );
        }
    }

    execute_cli_tool(executor, operation, payload)
}

fn run_cli_render_frame(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    let Ok(time_ms) = args[1].parse::<u32>() else {
        eprintln!("Error: invalid time_ms value '{}'", args[1]);
        return 2;
    };
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(args[0].clone()));
    payload.insert("time_ms".to_string(), json!(time_ms));
    payload.insert("output_path".to_string(), Value::String(args[2].clone()));

    let mut idx = 3;
    while idx < args.len() {
        if args[idx] == "--max-width" && idx + 1 < args.len() {
            if let Ok(v) = args[idx + 1].parse::<u32>() {
                payload.insert("max_width".to_string(), json!(v));
            } else {
                eprintln!("Error: invalid --max-width value");
                return 2;
            }
            idx += 2;
        } else if args[idx] == "--frame" && idx + 1 < args.len() {
            if let Ok(v) = args[idx + 1].parse::<u64>() {
                payload.insert("frame_index".to_string(), json!(v));
            } else {
                eprintln!("Error: invalid --frame value");
                return 2;
            }
            idx += 2;
        } else {
            eprintln!(
                "Error: unrecognized option '{}' for render-frame",
                args[idx]
            );
            return 2;
        }
    }
    execute_cli_tool(executor, "render_timeline_frame", Value::Object(payload))
}

fn run_cli_export_image(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(args[0].clone()));
    payload.insert("output_path".to_string(), Value::String(args[1].clone()));

    let mut idx = 2;
    while idx < args.len() {
        if args[idx] == "--format" && idx + 1 < args.len() {
            payload.insert("format".to_string(), Value::String(args[idx + 1].clone()));
            idx += 2;
        } else {
            eprintln!(
                "Error: unrecognized option '{}' for export-image",
                args[idx]
            );
            return 2;
        }
    }
    execute_cli_tool(executor, "export_image", Value::Object(payload))
}

fn run_cli_export_psd(executor: &ShitateyaMcpExecutor<'_>, args: &[String], usage: &str) -> i32 {
    if args.len() != 2 {
        eprintln!("Error: unexpected extra arguments for export-psd.\n{usage}");
        return 2;
    }
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(args[0].clone()));
    payload.insert("output_path".to_string(), Value::String(args[1].clone()));
    execute_cli_tool(executor, "export_psd", Value::Object(payload))
}

fn run_cli_export_video(executor: &ShitateyaMcpExecutor<'_>, args: &[String]) -> i32 {
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(args[0].clone()));
    payload.insert("output_path".to_string(), Value::String(args[1].clone()));

    let mut idx = 2;
    while idx < args.len() {
        match args[idx].as_str() {
            "--preset" if idx + 1 < args.len() => {
                payload.insert(
                    "mix_preset".to_string(),
                    Value::String(args[idx + 1].clone()),
                );
                idx += 2;
            }
            "--width" if idx + 1 < args.len() => {
                if let Ok(v) = args[idx + 1].parse::<u32>() {
                    payload.insert("width".to_string(), json!(v));
                } else {
                    eprintln!("Error: invalid --width value");
                    return 2;
                }
                idx += 2;
            }
            "--height" if idx + 1 < args.len() => {
                if let Ok(v) = args[idx + 1].parse::<u32>() {
                    payload.insert("height".to_string(), json!(v));
                } else {
                    eprintln!("Error: invalid --height value");
                    return 2;
                }
                idx += 2;
            }
            "--fps" if idx + 1 < args.len() => {
                if let Ok(v) = args[idx + 1].parse::<u32>() {
                    payload.insert("fps".to_string(), json!(v));
                } else {
                    eprintln!("Error: invalid --fps value");
                    return 2;
                }
                idx += 2;
            }
            "--no-subtitles" => {
                payload.insert("include_subtitles".to_string(), Value::Bool(false));
                idx += 1;
            }
            flag if idx + 1 < args.len() && export_encoding_flag_key(flag).is_some() => {
                let (key, kind) = export_encoding_flag_key(flag).expect("checked above");
                let raw = &args[idx + 1];
                let value = match kind {
                    CliValueKind::Text => Value::String(raw.clone()),
                    CliValueKind::Unsigned => match raw.parse::<u64>() {
                        Ok(v) => json!(v),
                        Err(_) => {
                            eprintln!("Error: {flag} expects a non-negative integer (got '{raw}')");
                            return 2;
                        }
                    },
                    CliValueKind::Number => match raw.parse::<f64>() {
                        Ok(v) if v.is_finite() => json!(v),
                        _ => {
                            eprintln!("Error: {flag} expects a number (got '{raw}')");
                            return 2;
                        }
                    },
                };
                payload.insert(key.to_string(), value);
                idx += 2;
            }
            flag if export_encoding_flag_key(flag).is_some() => {
                eprintln!("Error: {flag} needs a value");
                return 2;
            }
            flag => {
                eprintln!("Error: unrecognized option '{flag}' for export-video");
                return 2;
            }
        }
    }
    execute_cli_tool(executor, "export_video", Value::Object(payload))
}

fn run_cli_bundle_projects(
    executor: &ShitateyaMcpExecutor<'_>,
    args: &[String],
    usage: &str,
) -> i32 {
    let mut output_dir: Option<String> = None;
    let mut project_files: Vec<String> = Vec::new();
    let mut excluded: Vec<String> = Vec::new();

    let mut idx = 0;
    while idx < args.len() {
        match args[idx].as_str() {
            "--output" | "-o" => {
                if output_dir.is_some() {
                    eprintln!("Error: duplicate --output option for bundle-projects.\n{usage}");
                    return 2;
                }
                let Some(val) = args.get(idx + 1).filter(|v| !v.starts_with('-')) else {
                    eprintln!("Error: --output requires a directory path.\n{usage}");
                    return 2;
                };
                output_dir = Some(val.clone());
                idx += 2;
            }
            "--projects" => {
                idx += 1;
                let start_len = project_files.len();
                while let Some(arg) = args.get(idx) {
                    if arg.starts_with('-') {
                        break;
                    }
                    project_files.push(arg.clone());
                    idx += 1;
                }
                if project_files.len() == start_len {
                    eprintln!("Error: --projects requires at least one .sht path.\n{usage}");
                    return 2;
                }
            }
            "--exclude-non-redistributable" => {
                idx += 1;
                let start_len = excluded.len();
                while let Some(arg) = args.get(idx) {
                    if arg.starts_with('-') {
                        break;
                    }
                    excluded.push(arg.clone());
                    idx += 1;
                }
                if excluded.len() == start_len {
                    eprintln!(
                        "Error: --exclude-non-redistributable requires at least one path.\n{usage}"
                    );
                    return 2;
                }
            }
            flag if flag.starts_with('-') => {
                eprintln!("Error: unrecognized option '{flag}' for bundle-projects.\n{usage}");
                return 2;
            }
            extra => {
                eprintln!(
                    "Error: unexpected positional argument '{extra}' for bundle-projects.\n{usage}"
                );
                return 2;
            }
        }
    }

    let Some(output_dir) = output_dir else {
        eprintln!("Error: missing required --output <dir>.\n{usage}");
        return 2;
    };
    if project_files.is_empty() {
        eprintln!("Error: missing required --projects <a.sht> [...].\n{usage}");
        return 2;
    }

    let mut payload = Map::new();
    payload.insert("project_files".to_string(), json!(project_files));
    payload.insert("output_dir".to_string(), json!(output_dir));
    if !excluded.is_empty() {
        payload.insert(
            "excluded_non_redistributable_paths".to_string(),
            json!(excluded),
        );
    }
    execute_cli_tool(executor, "bundle_projects", Value::Object(payload))
}

fn run_cli_extract_bundle_project(
    executor: &ShitateyaMcpExecutor<'_>,
    args: &[String],
    usage: &str,
) -> i32 {
    let mut project_path: Option<String> = None;
    let mut output_dir: Option<String> = None;

    let mut idx = 0;
    while idx < args.len() {
        match args[idx].as_str() {
            "--project" => {
                if project_path.is_some() {
                    eprintln!(
                        "Error: duplicate --project option for extract-bundle-project.\n{usage}"
                    );
                    return 2;
                }
                let Some(val) = args.get(idx + 1).filter(|v| !v.starts_with('-')) else {
                    eprintln!("Error: --project requires a bundled .sht path.\n{usage}");
                    return 2;
                };
                project_path = Some(val.clone());
                idx += 2;
            }
            "--output" | "-o" => {
                if output_dir.is_some() {
                    eprintln!(
                        "Error: duplicate --output option for extract-bundle-project.\n{usage}"
                    );
                    return 2;
                }
                let Some(val) = args.get(idx + 1).filter(|v| !v.starts_with('-')) else {
                    eprintln!("Error: --output requires a directory path.\n{usage}");
                    return 2;
                };
                output_dir = Some(val.clone());
                idx += 2;
            }
            flag if flag.starts_with('-') => {
                eprintln!(
                    "Error: unrecognized option '{flag}' for extract-bundle-project.\n{usage}"
                );
                return 2;
            }
            extra => {
                eprintln!(
                    "Error: unexpected positional argument '{extra}' for extract-bundle-project.\n{usage}"
                );
                return 2;
            }
        }
    }

    let Some(bundled_project_path) = project_path else {
        eprintln!("Error: missing required --project <bundled.sht>.\n{usage}");
        return 2;
    };
    let Some(output_dir) = output_dir else {
        eprintln!("Error: missing required --output <dir>.\n{usage}");
        return 2;
    };

    execute_cli_tool(
        executor,
        "extract_bundle_project",
        json!({
            "bundled_project_path": bundled_project_path,
            "output_dir": output_dir,
        }),
    )
}

#[derive(Clone, Copy)]
enum CliValueKind {
    Text,
    Unsigned,
    Number,
}

/// `export-video` の仕上げの引数と、MCP `export_video` の項目名・値の型の対応。
fn export_encoding_flag_key(flag: &str) -> Option<(&'static str, CliValueKind)> {
    Some(match flag {
        "--quality" => ("quality", CliValueKind::Text),
        "--crf" => ("crf", CliValueKind::Unsigned),
        "--encoder-preset" => ("encoder_preset", CliValueKind::Text),
        "--video-bitrate" => ("video_bitrate_kbps", CliValueKind::Unsigned),
        "--frame-rate-mode" => ("frame_rate_mode", CliValueKind::Text),
        "--loudness" => ("loudness", CliValueKind::Text),
        "--loudness-target" => ("loudness_target_lufs", CliValueKind::Number),
        "--true-peak" => ("true_peak_dbtp", CliValueKind::Number),
        _ => return None,
    })
}

fn run_cli_list_ops(app: &ShitateyaApp, args: &[String], usage: &str) -> i32 {
    let mut category: Option<&str> = None;
    let mut query: Option<&str> = None;
    let mut as_json = false;

    let mut idx = 0;
    while idx < args.len() {
        let arg = args[idx].as_str();
        match arg {
            "--json" => {
                as_json = true;
                idx += 1;
            }
            "--category" => {
                let Some(val) = args.get(idx + 1).filter(|v| !v.starts_with('-')) else {
                    eprintln!("Error: --category の値が指定されていません。\n{usage}");
                    return 2;
                };
                category = Some(val.as_str());
                idx += 2;
            }
            "--query" => {
                let Some(val) = args.get(idx + 1).filter(|v| !v.starts_with('-')) else {
                    eprintln!("Error: --query の値が指定されていません。\n{usage}");
                    return 2;
                };
                query = Some(val.as_str());
                idx += 2;
            }
            other if other.starts_with("--category=") => {
                category = Some(&other["--category=".len()..]);
                idx += 1;
            }
            other if other.starts_with("--query=") => {
                query = Some(&other["--query=".len()..]);
                idx += 1;
            }
            flag if flag.starts_with('-') => {
                eprintln!("Error: unrecognized option '{flag}' for list-ops.\n{usage}");
                return 2;
            }
            extra => {
                eprintln!("Error: unexpected extra argument '{extra}' for list-ops.\n{usage}");
                return 2;
            }
        }
    }

    let catalog = app.list_mcp_tools();
    match search_catalog_tools(&catalog, query, category, None) {
        Ok(result) => {
            if as_json {
                print_pretty_json(&result)
            } else {
                println!("{}", format_cli_ops_text(&result));
                0
            }
        }
        Err(err) => {
            eprintln!("Error: {err}");
            2
        }
    }
}

fn run_cli_describe_op(app: &ShitateyaApp, args: &[String], usage: &str) -> i32 {
    let op_name = args[0].as_str();
    let mut as_json = false;

    for arg in &args[1..] {
        match arg.as_str() {
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Error: unrecognized option '{flag}' for describe-op.\n{usage}");
                return 2;
            }
            extra => {
                eprintln!("Error: unexpected extra argument '{extra}' for describe-op.\n{usage}");
                return 2;
            }
        }
    }

    let catalog = app.list_mcp_tools();
    match describe_catalog_op(&catalog, op_name) {
        Ok(result) => {
            if as_json {
                print_pretty_json(&result)
            } else {
                println!("{}", format_cli_describe_op_text(&result));
                0
            }
        }
        Err(err) => {
            eprintln!("Error: {err}");
            2
        }
    }
}

fn execute_cli_tool(executor: &ShitateyaMcpExecutor<'_>, name: &str, payload: Value) -> i32 {
    match executor.execute_tool(name, &payload) {
        Ok(result) => print_pretty_json(&result),
        Err(err) => {
            eprintln!("Error: {err}");
            1
        }
    }
}

fn print_pretty_json(value: &Value) -> i32 {
    match serde_json::to_string_pretty(value) {
        Ok(text) => {
            println!("{text}");
            0
        }
        Err(err) => {
            eprintln!("Error serializing JSON: {err}");
            1
        }
    }
}
