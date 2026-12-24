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
        usage: "Usage: shitateya cli list-ops [--category <category>] [--query <keywords>] [--json]\n  List or search all 147 catalog operations without consuming MCP tokens",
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
        usage: "Usage: shitateya cli export-image <project.sht> <output_path> [--format png|jpeg|webp|avif] [--quality <1-100>] [--speed <1-10>]",
        positional_args: &[(0, "<project.sht>"), (1, "<output_path>")],
    },
    CliSubcommandSpec {
        name: "compare-export-candidates",
        usage: "Usage: shitateya cli compare-export-candidates <project.sht> [--max-bytes <N>] [--crop <x,y,w,h>] [--require-alpha <true|false>] [--out-dir <dir>] [--no-preview-base64] [--json]",
        positional_args: &[(0, "<project.sht>")],
    },
    CliSubcommandSpec {
        name: "export-psd",
        usage: "Usage: shitateya cli export-psd <project.sht> <output.psd>",
        positional_args: &[(0, "<project.sht>"), (1, "<output.psd>")],
    },
    CliSubcommandSpec {
        name: "export-video",
        usage: "Usage: shitateya cli export-video <project.sht> <output.mp4> [--preset full_mix|music_only|voice_only] [--width <w>] [--height <h>] [--fps <fps>] [--no-subtitles] [--quality social_high|balanced|draft|master] [--crf <0-51>] [--encoder-preset <x264 preset>] [--video-bitrate <kbps>] [--frame-rate-mode project|match_source|blend] [--loudness off|social] [--loudness-target <LUFS>] [--true-peak <dBTP>]",
        positional_args: &[(0, "<project.sht>"), (1, "<output.mp4>")],
    },
    CliSubcommandSpec {
        name: "export-audio-stems",
        usage: "Usage: shitateya [cli] export-audio-stems --project <project.sht> --output-dir <dir> [--preset broadcast|program|web|me_international] [--stems dialogue,bgm,sfx,ambience,full_mix,me_mix] [--bit-depth 16|24] [--sample-rate <hz>] [--solo-policy ignore|respect] [--ducking-mode post|pre] [--target-lufs <db>] [--ceiling-dbtp <db>] [--no-normalize] [--no-limiter] [--role-override <track_id=role>] [--filename-template <tpl>] [--checksheet-base-name <name>] [--json]",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "restore-voice",
        usage: "Usage: shitateya [cli] restore-voice --input <in.wav> --output <out.wav> [--bit-depth pcm16|pcm24|float32|16|24|32] [--noise-start <sec> --noise-end <sec>] [--no-denoise] [--fft-size <256..4096>] [--reduction-db <0..36>] [--sensitivity <0.5..4.0>] [--smoothing <0..0.98>] [--spectral-floor-db <-60..0>] [--no-auto-noise] [--auto-noise-percentile <0.05..0.5>] [--no-link-channels] [--hum-removal] [--hum-hz 50|60] [--hum-harmonics <1..5>] [--hum-q <5..100>] [--hum-stages <1..4>] [--de-plosive] [--de-plosive-cutoff-hz <60..200>] [--de-plosive-threshold-db <-60..0>] [--de-plosive-max-reduction-db <0..36>] [--de-plosive-attack-ms <0.2..30>] [--de-plosive-release-ms <5..300>] [--de-esser] [--de-esser-low-hz <2000..10000>] [--de-esser-high-hz <3000..16000>] [--de-esser-threshold-db <-60..0>] [--de-esser-ratio <1..12>] [--de-esser-max-reduction-db <0..36>] [--de-esser-attack-ms <0.1..20>] [--de-esser-release-ms <5..250>] [--overwrite] [--json]",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "pitch-time-stretch",
        usage: "Usage: shitateya [cli] pitch-time-stretch --input <in.wav> --output <out.wav> [--mode auto|speech_wsola|wsola|music_phase_vocoder|phase_vocoder_locked] [--time-ratio <0.25..4.0>] [--pitch-semitones <-24..24>] [--fft-size 1024|2048|4096] [--no-preserve-transients] [--transient-sensitivity <0.5..5.0>] [--dry-wet-mix <0..1>] [--limiter-ceiling-linear <0<v<=1>] [--bit-depth pcm16|pcm24|float32|16|24|32] [--overwrite] [--json]",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "content-aware-fill",
        usage: "Usage: shitateya [cli] content-aware-fill --input <in.png> --output <out.png> [--fill-mask <mask.png>] [--exclusion-mask <ex.png>] [--fill-rect x,y,w,h]... [--exclude-rect x,y,w,h]... [--patch-radius <2-15>] [--search-radius <8-256>] [--color-adaptation <0-1>] [--feather <0-8>] [--seed <u64>] [--max-iterations <n>] [--overwrite] [--json]",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "photo-restore",
        usage: "Usage: shitateya [cli] photo-restore --input <in.img> --output <out.img> [--preset night_iso|portrait_skin|haze_backlight|arch_sharp|product_macro|film_clean] [--luma-denoise <0..1>] [--chroma-denoise <0..1>] [--patch-radius <1..3>] [--search-radius <2..10>] [--dehaze <0..1>] [--clarity <-1..1>] [--sharpen-amount <0..2>] [--sharpen-radius <0.5..5>] [--sharpen-threshold <0..0.25>] [--strength <0..1>] [--format png|jpeg|webp|avif] [--quality <1..100>] [--speed <1..10>] [--overwrite] [--json]",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "alpha-matting",
        usage: "Usage: shitateya [cli] alpha-matting --input <in.img> --trimap <trimap.img> --output <out.png> [--output-matte <matte.png>] [--radius <1..32>] [--epsilon <1e-8..1.0>] [--iterations <1..8>] [--edge-shift <-1.0..1.0>] [--feather-radius <0..16>] [--contrast-boost <0.0..1.0>] [--decontaminate-strength <0.0..1.0>] [--overwrite] [--json]",
        positional_args: &[],
    },
    CliSubcommandSpec {
        name: "color-transfer",
        usage: "Usage: shitateya [cli] color-transfer --source <in.img> (--reference <ref.img> | --apply-cube <in.cube>) --output <out.img> [--method optimal_transport|reinhard_diagonal] [--strength <0..1>] [--preserve-luminance] [--max-gain <1..16>] [--covariance-eps <1e-12..100>] [--lut-grid-size <2..65>] [--output-cube <out.cube>] [--lut-title <title>] [--format png|jpeg|webp|avif] [--quality <1..100>] [--speed <1..10>] [--overwrite] [--json]",
        positional_args: &[],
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
                "commands": ["info", "tools", "list-ops", "describe-op", "create", "init", "inspect", "apply", "render-frame", "export-image", "compare-export-candidates", "export-psd", "export-video", "export-audio-stems", "restore-voice", "pitch-time-stretch", "content-aware-fill", "photo-restore", "alpha-matting", "color-transfer", "bundle-projects", "extract-bundle-project"],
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
        "compare-export-candidates" => {
            run_cli_compare_export_candidates(&executor, sub_args, spec.usage)
        }
        "export-psd" => run_cli_export_psd(&executor, sub_args, spec.usage),
        "export-video" => run_cli_export_video(&executor, sub_args),
        "export-audio-stems" => run_cli_export_audio_stems(&executor, sub_args, spec.usage),
        "restore-voice" => run_cli_restore_voice(&executor, sub_args, spec.usage),
        "pitch-time-stretch" => run_cli_pitch_time_stretch(&executor, sub_args, spec.usage),
        "content-aware-fill" => run_cli_content_aware_fill(&executor, sub_args, spec.usage),
        "photo-restore" => run_cli_photo_restore(&executor, sub_args, spec.usage),
        "alpha-matting" => run_cli_alpha_matting(&executor, sub_args, spec.usage),
        "color-transfer" => run_cli_color_transfer(&executor, sub_args, spec.usage),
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
        match args[idx].as_str() {
            "--format" if idx + 1 < args.len() => {
                payload.insert("format".to_string(), Value::String(args[idx + 1].clone()));
                idx += 2;
            }
            "--quality" if idx + 1 < args.len() => match args[idx + 1].parse::<u64>() {
                Ok(q) if (1..=100).contains(&q) => {
                    payload.insert("quality".to_string(), Value::Number(q.into()));
                    idx += 2;
                }
                _ => {
                    eprintln!(
                        "Error: invalid --quality '{}' (expected integer 1..=100)",
                        args[idx + 1]
                    );
                    return 2;
                }
            },
            "--speed" if idx + 1 < args.len() => match args[idx + 1].parse::<u64>() {
                Ok(s) if (1..=10).contains(&s) => {
                    payload.insert("speed".to_string(), Value::Number(s.into()));
                    idx += 2;
                }
                _ => {
                    eprintln!(
                        "Error: invalid --speed '{}' (expected integer 1..=10)",
                        args[idx + 1]
                    );
                    return 2;
                }
            },
            other => {
                eprintln!("Error: unrecognized option '{other}' for export-image");
                return 2;
            }
        }
    }
    execute_cli_tool(executor, "export_image", Value::Object(payload))
}

fn run_cli_compare_export_candidates(
    executor: &ShitateyaMcpExecutor<'_>,
    args: &[String],
    usage: &str,
) -> i32 {
    let mut payload = Map::new();
    payload.insert("project_path".to_string(), Value::String(args[0].clone()));
    let mut as_json = false;

    let mut idx = 1;
    while idx < args.len() {
        match args[idx].as_str() {
            "--max-bytes" if idx + 1 < args.len() => match args[idx + 1].parse::<u64>() {
                Ok(n) => {
                    payload.insert("target_max_bytes".to_string(), Value::Number(n.into()));
                    idx += 2;
                }
                Err(_) => {
                    eprintln!(
                        "Error: invalid --max-bytes '{}' (expected non-negative integer)\n{usage}",
                        args[idx + 1]
                    );
                    return 2;
                }
            },
            "--crop" if idx + 1 < args.len() => {
                let parts: Vec<&str> = args[idx + 1].split(',').collect();
                if parts.len() != 4 {
                    eprintln!(
                        "Error: invalid --crop '{}' (expected x,y,w,h)\n{usage}",
                        args[idx + 1]
                    );
                    return 2;
                }
                let parsed: Result<Vec<u64>, _> =
                    parts.iter().map(|p| p.trim().parse::<u64>()).collect();
                match parsed {
                    Ok(nums) if nums[2] > 0 && nums[3] > 0 => {
                        payload.insert(
                            "crop".to_string(),
                            json!({
                                "x": nums[0],
                                "y": nums[1],
                                "width": nums[2],
                                "height": nums[3],
                            }),
                        );
                        idx += 2;
                    }
                    _ => {
                        eprintln!(
                            "Error: invalid --crop '{}' (expected non-negative x,y and positive w,h)\n{usage}",
                            args[idx + 1]
                        );
                        return 2;
                    }
                }
            }
            "--require-alpha" if idx + 1 < args.len() => {
                match args[idx + 1].to_ascii_lowercase().as_str() {
                    "true" | "1" | "yes" => {
                        payload.insert("require_alpha".to_string(), Value::Bool(true));
                        idx += 2;
                    }
                    "false" | "0" | "no" => {
                        payload.insert("require_alpha".to_string(), Value::Bool(false));
                        idx += 2;
                    }
                    other => {
                        eprintln!(
                            "Error: invalid --require-alpha '{other}' (expected true|false)\n{usage}"
                        );
                        return 2;
                    }
                }
            }
            "--out-dir" if idx + 1 < args.len() => {
                payload.insert("out_dir".to_string(), Value::String(args[idx + 1].clone()));
                idx += 2;
            }
            "--no-preview-base64" => {
                payload.insert("include_preview_base64".to_string(), Value::Bool(false));
                idx += 1;
            }
            "--json" => {
                as_json = true;
                idx += 1;
            }
            other => {
                eprintln!(
                    "Error: unrecognized option '{other}' for compare-export-candidates\n{usage}"
                );
                return 2;
            }
        }
    }

    if as_json {
        return execute_cli_tool(
            executor,
            "compare_image_export_candidates",
            Value::Object(payload),
        );
    }

    match executor.execute_tool("compare_image_export_candidates", &Value::Object(payload)) {
        Ok(val) => {
            print_compare_candidates_table(&val);
            0
        }
        Err(err) => {
            eprintln!("Error: {err}");
            1
        }
    }
}

fn print_compare_candidates_table(val: &Value) {
    let width = val["width"].as_u64().unwrap_or(0);
    let height = val["height"].as_u64().unwrap_or(0);
    let region = &val["compared_region"];
    let baseline = val["baseline_png_bytes"].as_u64().unwrap_or(0);
    let src_alpha = val["source_has_alpha"].as_bool().unwrap_or(false);
    let req_alpha = val["require_alpha_effective"].as_bool().unwrap_or(false);
    let rec = val["recommended_index"].as_u64();
    let max_bytes = val["target_max_bytes"].as_u64();
    println!(
        "Image: {}x{}  Region: {},{} {}x{}  Baseline PNG: {} B  SourceAlpha: {}  RequireAlpha: {}  MaxBytes: {}",
        width,
        height,
        region["x"].as_u64().unwrap_or(0),
        region["y"].as_u64().unwrap_or(0),
        region["width"].as_u64().unwrap_or(0),
        region["height"].as_u64().unwrap_or(0),
        baseline,
        src_alpha,
        req_alpha,
        max_bytes.map_or_else(|| "none".to_string(), |b| format!("{b} B"))
    );
    println!(
        "{:<4} {:<18} {:>9} {:>9} {:>8} {:>7} {:>6} {:>7} {:<8} {:<6}",
        "IDX",
        "CANDIDATE",
        "BYTES",
        "VS_PNG",
        "PSNR_dB",
        "SSIM",
        "MAXERR",
        "ALPHA",
        "BUDGET",
        "REC"
    );
    if let Some(items) = val["candidates"].as_array() {
        for c in items {
            let idx = c["index"].as_u64().unwrap_or(0);
            let label = c["label"].as_str().unwrap_or("-");
            let bytes = c["byte_size"].as_u64().unwrap_or(0);
            let savings = c["savings_vs_png_percent"].as_f64().unwrap_or(0.0);
            let psnr = c["psnr_db"].as_f64().unwrap_or(0.0);
            let ssim = c["ssim"].as_f64().unwrap_or(0.0);
            let maxerr = c["max_pixel_error"].as_u64().unwrap_or(0);
            let alpha_lost = c["alpha_lost"].as_bool().unwrap_or(false);
            let alpha_rate = c["alpha_match_rate"].as_f64().unwrap_or(1.0);
            let budget_ok = c["within_target_budget"].as_bool().unwrap_or(true);
            let alpha_col = if alpha_lost {
                "LOST!"
            } else {
                &format!("{:.1}%", alpha_rate * 100.0)
            };
            println!(
                "{:<4} {:<18} {:>9} {:>8.1}% {:>8.2} {:>7.4} {:>6} {:>7} {:<8} {:<6}",
                idx,
                label,
                bytes,
                savings,
                psnr,
                ssim,
                maxerr,
                alpha_col,
                if budget_ok { "OK" } else { "OVER" },
                if rec == Some(idx) { "*" } else { "" }
            );
        }
    }
    if rec.is_none() {
        println!("Recommended: none (no candidate meets budget and alpha constraints)");
    }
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

fn run_cli_export_audio_stems(
    executor: &ShitateyaMcpExecutor<'_>,
    args: &[String],
    usage: &str,
) -> i32 {
    let mut project_path: Option<String> = None;
    let mut output_dir: Option<String> = None;
    let mut preset: Option<String> = None;
    let mut stems_csv: Option<String> = None;
    let mut bit_depth: Option<u64> = None;
    let mut sample_rate: Option<u64> = None;
    let mut solo_policy: Option<String> = None;
    let mut ducking_mode: Option<String> = None;
    let mut target_lufs: Option<f64> = None;
    let mut ceiling_dbtp: Option<f64> = None;
    let mut no_normalize = false;
    let mut no_limiter = false;
    let mut filename_template: Option<String> = None;
    let mut checksheet_base_name: Option<String> = None;
    let mut role_overrides = Map::new();
    let mut json_output = false;

    let parse_flag_value = |idx: &mut usize,
                            raw_arg: &str,
                            flag: &str,
                            allow_negative_num: bool|
     -> Result<String, String> {
        if let Some((_, val)) = raw_arg.split_once('=') {
            *idx += 1;
            if val.trim().is_empty() {
                return Err(format!("{flag} requires a non-empty value"));
            }
            return Ok(val.to_string());
        }
        let Some(next) = args.get(*idx + 1) else {
            return Err(format!("{flag} requires a value"));
        };
        if next.starts_with('-') && !(allow_negative_num && next.parse::<f64>().is_ok()) {
            return Err(format!("{flag} requires a value (got option '{next}')"));
        }
        *idx += 2;
        Ok(next.clone())
    };

    let mut idx = 0;
    while idx < args.len() {
        let arg = args[idx].as_str();
        let (flag, _) = arg.split_once('=').unwrap_or((arg, ""));
        match flag {
            "--project" => {
                if project_path.is_some() {
                    eprintln!("Error: duplicate --project option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--project", false) {
                    Ok(v) => project_path = Some(v),
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--output-dir" => {
                if output_dir.is_some() {
                    eprintln!("Error: duplicate --output-dir option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--output-dir", false) {
                    Ok(v) => output_dir = Some(v),
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--preset" => {
                if preset.is_some() {
                    eprintln!("Error: duplicate --preset option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--preset", false) {
                    Ok(v) => preset = Some(v),
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--stems" => {
                if stems_csv.is_some() {
                    eprintln!("Error: duplicate --stems option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--stems", false) {
                    Ok(v) => stems_csv = Some(v),
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--bit-depth" => {
                if bit_depth.is_some() {
                    eprintln!("Error: duplicate --bit-depth option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--bit-depth", false) {
                    Ok(v) => {
                        match v.parse::<u64>() {
                            Ok(n) => bit_depth = Some(n),
                            Err(_) => {
                                eprintln!("Error: invalid --bit-depth '{v}' (expected 16 or 24).\n{usage}");
                                return 2;
                            }
                        }
                    }
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--sample-rate" => {
                if sample_rate.is_some() {
                    eprintln!("Error: duplicate --sample-rate option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--sample-rate", false) {
                    Ok(v) => match v.parse::<u64>() {
                        Ok(n) => sample_rate = Some(n),
                        Err(_) => {
                            eprintln!("Error: invalid --sample-rate '{v}'.\n{usage}");
                            return 2;
                        }
                    },
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--solo-policy" => {
                if solo_policy.is_some() {
                    eprintln!("Error: duplicate --solo-policy option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--solo-policy", false) {
                    Ok(v) => solo_policy = Some(v),
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--ducking-mode" => {
                if ducking_mode.is_some() {
                    eprintln!("Error: duplicate --ducking-mode option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--ducking-mode", false) {
                    Ok(v) => ducking_mode = Some(v),
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--target-lufs" => {
                if target_lufs.is_some() {
                    eprintln!("Error: duplicate --target-lufs option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--target-lufs", true) {
                    Ok(v) => match v.parse::<f64>() {
                        Ok(n) if n.is_finite() => target_lufs = Some(n),
                        _ => {
                            eprintln!("Error: invalid --target-lufs '{v}' (expected finite number).\n{usage}");
                            return 2;
                        }
                    },
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--ceiling-dbtp" => {
                if ceiling_dbtp.is_some() {
                    eprintln!("Error: duplicate --ceiling-dbtp option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--ceiling-dbtp", true) {
                    Ok(v) => match v.parse::<f64>() {
                        Ok(n) if n.is_finite() => ceiling_dbtp = Some(n),
                        _ => {
                            eprintln!("Error: invalid --ceiling-dbtp '{v}' (expected finite number).\n{usage}");
                            return 2;
                        }
                    },
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--no-normalize" => {
                if arg.contains('=') {
                    eprintln!("Error: --no-normalize does not take a value.\n{usage}");
                    return 2;
                }
                if no_normalize {
                    eprintln!("Error: duplicate --no-normalize option.\n{usage}");
                    return 2;
                }
                no_normalize = true;
                idx += 1;
            }
            "--no-limiter" => {
                if arg.contains('=') {
                    eprintln!("Error: --no-limiter does not take a value.\n{usage}");
                    return 2;
                }
                if no_limiter {
                    eprintln!("Error: duplicate --no-limiter option.\n{usage}");
                    return 2;
                }
                no_limiter = true;
                idx += 1;
            }
            "--role-override" => match parse_flag_value(&mut idx, arg, "--role-override", false) {
                Ok(v) => {
                    let Some((tid, role)) = v.split_once('=') else {
                        eprintln!(
                            "Error: --role-override expects <track_id=role>, got '{v}'.\n{usage}"
                        );
                        return 2;
                    };
                    let tid = tid.trim();
                    let role = role.trim();
                    if tid.is_empty() || role.is_empty() {
                        eprintln!("Error: --role-override expects non-empty <track_id=role>, got '{v}'.\n{usage}");
                        return 2;
                    }
                    if role_overrides.contains_key(tid) {
                        eprintln!("Error: duplicate --role-override for track '{tid}'.\n{usage}");
                        return 2;
                    }
                    role_overrides.insert(tid.to_string(), Value::String(role.to_string()));
                }
                Err(e) => {
                    eprintln!("Error: {e}.\n{usage}");
                    return 2;
                }
            },
            "--filename-template" => {
                if filename_template.is_some() {
                    eprintln!("Error: duplicate --filename-template option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--filename-template", false) {
                    Ok(v) => filename_template = Some(v),
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--checksheet-base-name" => {
                if checksheet_base_name.is_some() {
                    eprintln!("Error: duplicate --checksheet-base-name option.\n{usage}");
                    return 2;
                }
                match parse_flag_value(&mut idx, arg, "--checksheet-base-name", false) {
                    Ok(v) => checksheet_base_name = Some(v),
                    Err(e) => {
                        eprintln!("Error: {e}.\n{usage}");
                        return 2;
                    }
                }
            }
            "--json" => {
                if arg.contains('=') {
                    eprintln!("Error: --json does not take a value.\n{usage}");
                    return 2;
                }
                if json_output {
                    eprintln!("Error: duplicate --json option.\n{usage}");
                    return 2;
                }
                json_output = true;
                idx += 1;
            }
            other if other.starts_with('-') => {
                eprintln!("Error: unrecognized option '{other}' for export-audio-stems.\n{usage}");
                return 2;
            }
            extra => {
                eprintln!("Error: unexpected positional argument '{extra}' for export-audio-stems.\n{usage}");
                return 2;
            }
        }
    }

    let Some(project_path) = project_path else {
        eprintln!("Error: missing required --project <project.sht>.\n{usage}");
        return 2;
    };
    let Some(output_dir) = output_dir else {
        eprintln!("Error: missing required --output-dir <dir>.\n{usage}");
        return 2;
    };

    let mut payload = Map::new();
    payload.insert("project_path".to_string(), json!(project_path));
    payload.insert("output_dir".to_string(), json!(output_dir));
    if let Some(p) = preset {
        payload.insert("preset".to_string(), json!(p));
    }
    if let Some(csv) = stems_csv {
        let items: Vec<String> = csv.split(',').map(|s| s.trim().to_string()).collect();
        if items.iter().any(String::is_empty) {
            eprintln!("Error: --stems contains an empty role entry.\n{usage}");
            return 2;
        }
        payload.insert("stems".to_string(), json!(items));
    }
    if let Some(b) = bit_depth {
        payload.insert("bit_depth".to_string(), json!(b));
    }
    if let Some(sr) = sample_rate {
        payload.insert("sample_rate_hz".to_string(), json!(sr));
    }
    if let Some(sp) = solo_policy {
        payload.insert("solo_policy".to_string(), json!(sp));
    }
    if let Some(dm) = ducking_mode {
        payload.insert("ducking_mode".to_string(), json!(dm));
    }
    if let Some(lufs) = target_lufs {
        payload.insert("target_lufs".to_string(), json!(lufs));
    }
    if let Some(dbtp) = ceiling_dbtp {
        payload.insert("ceiling_dbtp".to_string(), json!(dbtp));
    }
    if no_normalize {
        payload.insert("normalize_enabled".to_string(), json!(false));
    }
    if no_limiter {
        payload.insert("limiter_enabled".to_string(), json!(false));
    }
    if let Some(tpl) = filename_template {
        payload.insert("filename_template".to_string(), json!(tpl));
    }
    if let Some(base) = checksheet_base_name {
        payload.insert("checksheet_base_name".to_string(), json!(base));
    }
    if !role_overrides.is_empty() {
        payload.insert("role_overrides".to_string(), Value::Object(role_overrides));
    }

    match executor.execute_tool("export_audio_stems", &Value::Object(payload)) {
        Ok(value) => {
            if json_output {
                print_pretty_json(&value)
            } else {
                let count = value["rendered_wav_count"].as_u64().unwrap_or(0);
                let pass = value["checksheet"]["overall_pass"]
                    .as_bool()
                    .unwrap_or(false);
                let sr = value["checksheet"]["sample_rate_hz"].as_u64().unwrap_or(0);
                let bits = value["checksheet"]["bit_depth"].as_u64().unwrap_or(0);
                println!(
                    "Exported {count} WAV stem(s) ({sr} Hz / {bits}-bit) — overall_pass={pass}"
                );
                if let Some(stems) = value["checksheet"]["stems"].as_array() {
                    for s in stems {
                        let role = s["role"].as_str().unwrap_or("?");
                        let file_name = s["file_name"].as_str().unwrap_or("?");
                        let stem_pass = s["pass"].as_bool().unwrap_or(false);
                        let lufs = s["post_quant_lufs"]
                            .as_f64()
                            .map(|v| format!("{v:.2} LUFS"))
                            .unwrap_or_else(|| "n/a".to_string());
                        let dbtp = s["post_quant_true_peak_dbtp"]
                            .as_f64()
                            .map(|v| format!("{v:.2} dBTP"))
                            .unwrap_or_else(|| "n/a".to_string());
                        println!("  - {role}: {file_name} [{lufs} / {dbtp}] pass={stem_pass}");
                    }
                }
                if let Some(sheets) = value["written_checksheet_paths"].as_array() {
                    for p in sheets {
                        if let Some(s) = p.as_str() {
                            if let Some(name) = Path::new(s).file_name().and_then(|n| n.to_str()) {
                                println!("  checksheet: {name}");
                            }
                        }
                    }
                }
                0
            }
        }
        Err(err) => {
            eprintln!("Error: {err}");
            1
        }
    }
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

fn parse_cli_rect(raw: &str, flag: &str) -> Result<Value, String> {
    let parts: Vec<&str> = raw.split(',').map(str::trim).collect();
    if parts.len() != 4 {
        return Err(format!(
            "{flag} は x,y,w,h の 4 整数で指定してください（指定値: '{raw}'）。"
        ));
    }
    let parse_u32 = |s: &str, name: &str| -> Result<u32, String> {
        s.parse::<u32>().map_err(|_| {
            format!("{flag} の {name} は非負整数で指定してください（指定値: '{s}'）。")
        })
    };
    let x = parse_u32(parts[0], "x")?;
    let y = parse_u32(parts[1], "y")?;
    let width = parse_u32(parts[2], "width")?;
    let height = parse_u32(parts[3], "height")?;
    Ok(json!({ "x": x, "y": y, "width": width, "height": height }))
}

fn run_cli_restore_voice(executor: &ShitateyaMcpExecutor<'_>, args: &[String], usage: &str) -> i32 {
    let mut payload = Map::new();
    let mut input_path: Option<String> = None;
    let mut output_path: Option<String> = None;
    let mut as_json = false;

    let parse_finite = |flag: &str, raw: &str| -> Result<f64, String> {
        raw.parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .ok_or_else(|| format!("{flag} は有限の数値で指定してください（指定値: '{raw}'）。"))
    };
    let parse_u32 = |flag: &str, raw: &str| -> Result<u32, String> {
        raw.parse::<u32>()
            .map_err(|_| format!("{flag} は非負整数で指定してください（指定値: '{raw}'）。"))
    };

    let mut i = 0;
    while i < args.len() {
        let take_val = |idx: &mut usize, flag: &str| -> Result<String, String> {
            *idx += 1;
            args.get(*idx)
                .cloned()
                .ok_or_else(|| format!("{flag} の値が不足しています。\n{usage}"))
        };
        let parsed = match args[i].as_str() {
            "--input" => take_val(&mut i, "--input").map(|v| input_path = Some(v)),
            "--output" => take_val(&mut i, "--output").map(|v| output_path = Some(v)),
            "--bit-depth" => take_val(&mut i, "--bit-depth").map(|v| {
                payload.insert("output_bit_depth".to_string(), Value::String(v));
            }),
            "--noise-start" => take_val(&mut i, "--noise-start")
                .and_then(|v| parse_finite("--noise-start", &v))
                .map(|n| {
                    payload.insert("noise_profile_start_sec".to_string(), json!(n));
                }),
            "--noise-end" => take_val(&mut i, "--noise-end")
                .and_then(|v| parse_finite("--noise-end", &v))
                .map(|n| {
                    payload.insert("noise_profile_end_sec".to_string(), json!(n));
                }),
            "--no-denoise" => {
                payload.insert("denoise_enabled".to_string(), Value::Bool(false));
                Ok(())
            }
            "--fft-size" => take_val(&mut i, "--fft-size")
                .and_then(|v| parse_u32("--fft-size", &v))
                .map(|n| {
                    payload.insert("fft_size".to_string(), json!(n));
                }),
            "--reduction-db" => take_val(&mut i, "--reduction-db")
                .and_then(|v| parse_finite("--reduction-db", &v))
                .map(|n| {
                    payload.insert("reduction_db".to_string(), json!(n));
                }),
            "--sensitivity" => take_val(&mut i, "--sensitivity")
                .and_then(|v| parse_finite("--sensitivity", &v))
                .map(|n| {
                    payload.insert("sensitivity".to_string(), json!(n));
                }),
            "--smoothing" => take_val(&mut i, "--smoothing")
                .and_then(|v| parse_finite("--smoothing", &v))
                .map(|n| {
                    payload.insert("smoothing".to_string(), json!(n));
                }),
            "--spectral-floor-db" => take_val(&mut i, "--spectral-floor-db")
                .and_then(|v| parse_finite("--spectral-floor-db", &v))
                .map(|n| {
                    payload.insert("spectral_floor_db".to_string(), json!(n));
                }),
            "--no-auto-noise" => {
                payload.insert("auto_noise_floor".to_string(), Value::Bool(false));
                Ok(())
            }
            "--auto-noise-percentile" => take_val(&mut i, "--auto-noise-percentile")
                .and_then(|v| parse_finite("--auto-noise-percentile", &v))
                .map(|n| {
                    payload.insert("auto_noise_percentile".to_string(), json!(n));
                }),
            "--no-link-channels" => {
                payload.insert("link_stereo_gain".to_string(), Value::Bool(false));
                Ok(())
            }
            "--hum-removal" => {
                payload.insert("hum_enabled".to_string(), Value::Bool(true));
                Ok(())
            }
            "--hum-hz" => take_val(&mut i, "--hum-hz")
                .and_then(|v| parse_u32("--hum-hz", &v))
                .map(|n| {
                    payload.insert("hum_frequency_hz".to_string(), json!(n));
                }),
            "--hum-harmonics" => take_val(&mut i, "--hum-harmonics")
                .and_then(|v| parse_u32("--hum-harmonics", &v))
                .map(|n| {
                    payload.insert("hum_harmonics".to_string(), json!(n));
                }),
            "--hum-q" => take_val(&mut i, "--hum-q")
                .and_then(|v| parse_finite("--hum-q", &v))
                .map(|n| {
                    payload.insert("hum_q".to_string(), json!(n));
                }),
            "--hum-stages" => take_val(&mut i, "--hum-stages")
                .and_then(|v| parse_u32("--hum-stages", &v))
                .map(|n| {
                    payload.insert("hum_stages".to_string(), json!(n));
                }),
            "--de-plosive" => {
                payload.insert("de_plosive_enabled".to_string(), Value::Bool(true));
                Ok(())
            }
            "--de-plosive-cutoff-hz" => take_val(&mut i, "--de-plosive-cutoff-hz")
                .and_then(|v| parse_finite("--de-plosive-cutoff-hz", &v))
                .map(|n| {
                    payload.insert("de_plosive_cutoff_hz".to_string(), json!(n));
                }),
            "--de-plosive-threshold-db" => take_val(&mut i, "--de-plosive-threshold-db")
                .and_then(|v| parse_finite("--de-plosive-threshold-db", &v))
                .map(|n| {
                    payload.insert("de_plosive_threshold_db".to_string(), json!(n));
                }),
            "--de-plosive-max-reduction-db" => take_val(&mut i, "--de-plosive-max-reduction-db")
                .and_then(|v| parse_finite("--de-plosive-max-reduction-db", &v))
                .map(|n| {
                    payload.insert("de_plosive_max_reduction_db".to_string(), json!(n));
                }),
            "--de-plosive-attack-ms" => take_val(&mut i, "--de-plosive-attack-ms")
                .and_then(|v| parse_finite("--de-plosive-attack-ms", &v))
                .map(|n| {
                    payload.insert("de_plosive_attack_ms".to_string(), json!(n));
                }),
            "--de-plosive-release-ms" => take_val(&mut i, "--de-plosive-release-ms")
                .and_then(|v| parse_finite("--de-plosive-release-ms", &v))
                .map(|n| {
                    payload.insert("de_plosive_release_ms".to_string(), json!(n));
                }),
            "--de-esser" => {
                payload.insert("de_esser_enabled".to_string(), Value::Bool(true));
                Ok(())
            }
            "--de-esser-low-hz" => take_val(&mut i, "--de-esser-low-hz")
                .and_then(|v| parse_finite("--de-esser-low-hz", &v))
                .map(|n| {
                    payload.insert("de_esser_low_hz".to_string(), json!(n));
                }),
            "--de-esser-high-hz" => take_val(&mut i, "--de-esser-high-hz")
                .and_then(|v| parse_finite("--de-esser-high-hz", &v))
                .map(|n| {
                    payload.insert("de_esser_high_hz".to_string(), json!(n));
                }),
            "--de-esser-threshold-db" => take_val(&mut i, "--de-esser-threshold-db")
                .and_then(|v| parse_finite("--de-esser-threshold-db", &v))
                .map(|n| {
                    payload.insert("de_esser_threshold_db".to_string(), json!(n));
                }),
            "--de-esser-ratio" => take_val(&mut i, "--de-esser-ratio")
                .and_then(|v| parse_finite("--de-esser-ratio", &v))
                .map(|n| {
                    payload.insert("de_esser_ratio".to_string(), json!(n));
                }),
            "--de-esser-max-reduction-db" => take_val(&mut i, "--de-esser-max-reduction-db")
                .and_then(|v| parse_finite("--de-esser-max-reduction-db", &v))
                .map(|n| {
                    payload.insert("de_esser_max_reduction_db".to_string(), json!(n));
                }),
            "--de-esser-attack-ms" => take_val(&mut i, "--de-esser-attack-ms")
                .and_then(|v| parse_finite("--de-esser-attack-ms", &v))
                .map(|n| {
                    payload.insert("de_esser_attack_ms".to_string(), json!(n));
                }),
            "--de-esser-release-ms" => take_val(&mut i, "--de-esser-release-ms")
                .and_then(|v| parse_finite("--de-esser-release-ms", &v))
                .map(|n| {
                    payload.insert("de_esser_release_ms".to_string(), json!(n));
                }),
            "--overwrite" => {
                payload.insert("overwrite".to_string(), Value::Bool(true));
                Ok(())
            }
            "--json" => {
                as_json = true;
                Ok(())
            }
            other if other.starts_with('-') => {
                Err(format!("不明なオプション '{other}' です。\n{usage}"))
            }
            extra => Err(format!("想定外の位置引数 '{extra}' です。\n{usage}")),
        };
        if let Err(err) = parsed {
            eprintln!("Error: {err}");
            return 2;
        }
        i += 1;
    }

    let Some(input_path) = input_path else {
        eprintln!("Error: --input <in.wav> が必須です。\n{usage}");
        return 2;
    };
    let Some(output_path) = output_path else {
        eprintln!("Error: --output <out.wav> が必須です。\n{usage}");
        return 2;
    };
    payload.insert("input_path".to_string(), Value::String(input_path));
    payload.insert("output_path".to_string(), Value::String(output_path));

    match executor.execute_tool("restore_voice_audio", &Value::Object(payload)) {
        Ok(result) => {
            if as_json {
                print_pretty_json(&result)
            } else {
                println!(
                    "Voice restoration complete: {} ({} Hz, {} ch, {} frames, {}, stft_frames={}, in={:.2} dBFS, out={:.2} dBFS, peak={:.2} dBFS)",
                    result["output_path"].as_str().unwrap_or(""),
                    result["sample_rate_hz"].as_u64().unwrap_or(0),
                    result["channels"].as_u64().unwrap_or(0),
                    result["frames"].as_u64().unwrap_or(0),
                    result["output_bit_depth"].as_str().unwrap_or(""),
                    result["processed_stft_frames"].as_u64().unwrap_or(0),
                    result["input_rms_db"].as_f64().unwrap_or(0.0),
                    result["output_rms_db"].as_f64().unwrap_or(0.0),
                    result["peak_db"].as_f64().unwrap_or(0.0),
                );
                0
            }
        }
        Err(err) => {
            eprintln!("Error: {err}");
            1
        }
    }
}

fn run_cli_pitch_time_stretch(
    executor: &ShitateyaMcpExecutor<'_>,
    args: &[String],
    usage: &str,
) -> i32 {
    let mut payload = Map::new();
    let mut input_path: Option<String> = None;
    let mut output_path: Option<String> = None;
    let mut seen_flags = std::collections::HashSet::new();
    let mut as_json = false;

    let parse_finite = |flag: &str, raw: &str| -> Result<f64, String> {
        let v = raw
            .parse::<f64>()
            .map_err(|_| format!("{flag} は有限の数値で指定してください: '{raw}'"))?;
        if !v.is_finite() {
            return Err(format!("{flag} は有限の数値で指定してください: '{raw}'"));
        }
        Ok(v)
    };
    let parse_u32 = |flag: &str, raw: &str| -> Result<u32, String> {
        raw.parse::<u32>()
            .map_err(|_| format!("{flag} は非負整数で指定してください: '{raw}'"))
    };

    let mut i = 0usize;
    while i < args.len() {
        let flag = args[i].as_str();
        let take_val = |idx: &mut usize, name: &str| -> Result<String, String> {
            *idx += 1;
            args.get(*idx)
                .cloned()
                .ok_or_else(|| format!("{name} の値が不足しています。\n{usage}"))
        };
        let reject_dup =
            |set: &mut std::collections::HashSet<String>, name: &str| -> Result<(), String> {
                if !set.insert(name.to_string()) {
                    return Err(format!("{name} は複数回指定できません。\n{usage}"));
                }
                Ok(())
            };
        let parsed = match flag {
            "--input" => reject_dup(&mut seen_flags, flag)
                .and_then(|_| take_val(&mut i, flag))
                .map(|v| input_path = Some(v)),
            "--output" => reject_dup(&mut seen_flags, flag)
                .and_then(|_| take_val(&mut i, flag))
                .map(|v| output_path = Some(v)),
            "--mode" => reject_dup(&mut seen_flags, flag)
                .and_then(|_| take_val(&mut i, flag))
                .map(|v| {
                    payload.insert("mode".to_string(), Value::String(v));
                }),
            "--bit-depth" => reject_dup(&mut seen_flags, flag)
                .and_then(|_| take_val(&mut i, flag))
                .map(|v| {
                    payload.insert("output_bit_depth".to_string(), Value::String(v));
                }),
            "--time-ratio" => reject_dup(&mut seen_flags, flag)
                .and_then(|_| take_val(&mut i, flag))
                .and_then(|v| parse_finite(flag, &v))
                .map(|n| {
                    payload.insert("time_ratio".to_string(), json!(n));
                }),
            "--pitch-semitones" => reject_dup(&mut seen_flags, flag)
                .and_then(|_| take_val(&mut i, flag))
                .and_then(|v| parse_finite(flag, &v))
                .map(|n| {
                    payload.insert("pitch_semitones".to_string(), json!(n));
                }),
            "--fft-size" => reject_dup(&mut seen_flags, flag)
                .and_then(|_| take_val(&mut i, flag))
                .and_then(|v| parse_u32(flag, &v))
                .map(|n| {
                    payload.insert("fft_size".to_string(), json!(n));
                }),
            "--no-preserve-transients" => reject_dup(&mut seen_flags, flag).map(|_| {
                payload.insert("preserve_transients".to_string(), Value::Bool(false));
            }),
            "--transient-sensitivity" => reject_dup(&mut seen_flags, flag)
                .and_then(|_| take_val(&mut i, flag))
                .and_then(|v| parse_finite(flag, &v))
                .map(|n| {
                    payload.insert("transient_sensitivity".to_string(), json!(n));
                }),
            "--dry-wet-mix" => reject_dup(&mut seen_flags, flag)
                .and_then(|_| take_val(&mut i, flag))
                .and_then(|v| parse_finite(flag, &v))
                .map(|n| {
                    payload.insert("dry_wet_mix".to_string(), json!(n));
                }),
            "--limiter-ceiling-linear" => reject_dup(&mut seen_flags, flag)
                .and_then(|_| take_val(&mut i, flag))
                .and_then(|v| parse_finite(flag, &v))
                .map(|n| {
                    payload.insert("limiter_ceiling_linear".to_string(), json!(n));
                }),
            "--overwrite" => reject_dup(&mut seen_flags, flag).map(|_| {
                payload.insert("overwrite".to_string(), Value::Bool(true));
            }),
            "--json" => reject_dup(&mut seen_flags, flag).map(|_| {
                as_json = true;
            }),
            other if other.starts_with('-') => {
                Err(format!("不明なオプション '{other}' です。\n{usage}"))
            }
            extra => Err(format!("想定外の位置引数 '{extra}' です。\n{usage}")),
        };
        if let Err(err) = parsed {
            eprintln!("Error: {err}");
            return 2;
        }
        i += 1;
    }

    let Some(input_path) = input_path else {
        eprintln!("Error: --input <in.wav> が必須です。\n{usage}");
        return 2;
    };
    let Some(output_path) = output_path else {
        eprintln!("Error: --output <out.wav> が必須です。\n{usage}");
        return 2;
    };
    payload.insert("input_path".to_string(), Value::String(input_path));
    payload.insert("output_path".to_string(), Value::String(output_path));

    match executor.execute_tool("audio_pitch_time_stretch", &Value::Object(payload)) {
        Ok(result) => {
            if as_json {
                print_pretty_json(&result)
            } else {
                println!(
                    "Pitch/time stretch complete: {} ({} Hz, {} ch, {} -> {} frames, ratio={:.4}, pitch={:+.2} st, mode={} -> {}, {}, in={:.2} dBFS, out={:.2} dBFS, peak={:.2} dBFS)",
                    result["output_path"].as_str().unwrap_or(""),
                    result["sample_rate_hz"].as_u64().unwrap_or(0),
                    result["channels"].as_u64().unwrap_or(0),
                    result["input_frames"].as_u64().unwrap_or(0),
                    result["output_frames"].as_u64().unwrap_or(0),
                    result["actual_time_ratio"].as_f64().unwrap_or(1.0),
                    result["pitch_semitones"].as_f64().unwrap_or(0.0),
                    result["requested_mode"].as_str().unwrap_or(""),
                    result["resolved_algorithm"].as_str().unwrap_or(""),
                    result["output_bit_depth"].as_str().unwrap_or(""),
                    result["input_rms_db"].as_f64().unwrap_or(0.0),
                    result["output_rms_db"].as_f64().unwrap_or(0.0),
                    result["peak_db"].as_f64().unwrap_or(0.0),
                );
                0
            }
        }
        Err(err) => {
            eprintln!("Error: {err}");
            1
        }
    }
}

fn run_cli_content_aware_fill(
    executor: &ShitateyaMcpExecutor<'_>,
    args: &[String],
    usage: &str,
) -> i32 {
    let mut input_path: Option<String> = None;
    let mut output_path: Option<String> = None;
    let mut fill_mask_path: Option<String> = None;
    let mut exclusion_mask_path: Option<String> = None;
    let mut fill_rects: Vec<Value> = Vec::new();
    let mut exclusion_rects: Vec<Value> = Vec::new();
    let mut patch_radius: Option<u32> = None;
    let mut search_radius: Option<u32> = None;
    let mut color_adaptation: Option<f64> = None;
    let mut feather_px: Option<u32> = None;
    let mut seed: Option<u64> = None;
    let mut max_iterations: Option<u32> = None;
    let mut overwrite = false;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        let take_val = |idx: &mut usize, flag: &str| -> Result<String, String> {
            *idx += 1;
            args.get(*idx)
                .cloned()
                .ok_or_else(|| format!("{flag} の値が不足しています。\n{usage}"))
        };
        let parsed = match args[i].as_str() {
            "--input" => take_val(&mut i, "--input").map(|v| input_path = Some(v)),
            "--output" => take_val(&mut i, "--output").map(|v| output_path = Some(v)),
            "--fill-mask" => take_val(&mut i, "--fill-mask").map(|v| fill_mask_path = Some(v)),
            "--exclusion-mask" => {
                take_val(&mut i, "--exclusion-mask").map(|v| exclusion_mask_path = Some(v))
            }
            "--fill-rect" => take_val(&mut i, "--fill-rect")
                .and_then(|v| parse_cli_rect(&v, "--fill-rect"))
                .map(|r| fill_rects.push(r)),
            "--exclude-rect" => take_val(&mut i, "--exclude-rect")
                .and_then(|v| parse_cli_rect(&v, "--exclude-rect"))
                .map(|r| exclusion_rects.push(r)),
            "--patch-radius" => take_val(&mut i, "--patch-radius").and_then(|v| {
                v.parse::<u32>()
                    .map(|n| patch_radius = Some(n))
                    .map_err(|_| format!("--patch-radius は整数で指定してください（指定値: '{v}'）。"))
            }),
            "--search-radius" => take_val(&mut i, "--search-radius").and_then(|v| {
                v.parse::<u32>()
                    .map(|n| search_radius = Some(n))
                    .map_err(|_| format!("--search-radius は整数で指定してください（指定値: '{v}'）。"))
            }),
            "--color-adaptation" => take_val(&mut i, "--color-adaptation").and_then(|v| {
                v.parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .map(|n| color_adaptation = Some(n))
                    .ok_or_else(|| {
                        format!("--color-adaptation は有限の数値（0.0〜1.0）で指定してください（指定値: '{v}'）。")
                    })
            }),
            "--feather" => take_val(&mut i, "--feather").and_then(|v| {
                v.parse::<u32>()
                    .map(|n| feather_px = Some(n))
                    .map_err(|_| format!("--feather は整数で指定してください（指定値: '{v}'）。"))
            }),
            "--seed" => take_val(&mut i, "--seed").and_then(|v| {
                v.parse::<u64>()
                    .map(|n| seed = Some(n))
                    .map_err(|_| format!("--seed は非負整数で指定してください（指定値: '{v}'）。"))
            }),
            "--max-iterations" => take_val(&mut i, "--max-iterations").and_then(|v| {
                v.parse::<u32>()
                    .map(|n| max_iterations = Some(n))
                    .map_err(|_| format!("--max-iterations は整数で指定してください（指定値: '{v}'）。"))
            }),
            "--overwrite" => {
                overwrite = true;
                Ok(())
            }
            "--json" => {
                as_json = true;
                Ok(())
            }
            other if other.starts_with('-') => {
                Err(format!("不明なオプション '{other}' です。\n{usage}"))
            }
            extra => Err(format!("想定外の位置引数 '{extra}' です。\n{usage}")),
        };
        if let Err(err) = parsed {
            eprintln!("Error: {err}");
            return 2;
        }
        i += 1;
    }

    let Some(input_path) = input_path else {
        eprintln!("Error: --input <in.png> が必須です。\n{usage}");
        return 2;
    };
    let Some(output_path) = output_path else {
        eprintln!("Error: --output <out.png> が必須です。\n{usage}");
        return 2;
    };

    let mut payload = Map::new();
    payload.insert("input_path".to_string(), Value::String(input_path));
    payload.insert("output_path".to_string(), Value::String(output_path));
    if let Some(p) = fill_mask_path {
        payload.insert("fill_mask_path".to_string(), Value::String(p));
    }
    if let Some(p) = exclusion_mask_path {
        payload.insert("exclusion_mask_path".to_string(), Value::String(p));
    }
    if !fill_rects.is_empty() {
        payload.insert("fill_rects".to_string(), Value::Array(fill_rects));
    }
    if !exclusion_rects.is_empty() {
        payload.insert("exclusion_rects".to_string(), Value::Array(exclusion_rects));
    }
    if let Some(v) = patch_radius {
        payload.insert("patch_radius".to_string(), json!(v));
    }
    if let Some(v) = search_radius {
        payload.insert("search_radius".to_string(), json!(v));
    }
    if let Some(v) = color_adaptation {
        payload.insert("color_adaptation".to_string(), json!(v));
    }
    if let Some(v) = feather_px {
        payload.insert("feather_px".to_string(), json!(v));
    }
    if let Some(v) = seed {
        payload.insert("seed".to_string(), json!(v));
    }
    if let Some(v) = max_iterations {
        payload.insert("max_iterations".to_string(), json!(v));
    }
    if overwrite {
        payload.insert("overwrite".to_string(), Value::Bool(true));
    }

    match executor.execute_tool("content_aware_fill_image", &Value::Object(payload)) {
        Ok(result) => {
            if as_json {
                print_pretty_json(&result)
            } else {
                println!(
                    "Content-Aware Fill complete: {} ({}x{}, filled={} px, excluded={} px, iterations={})",
                    result["output_path"].as_str().unwrap_or(""),
                    result["width"].as_u64().unwrap_or(0),
                    result["height"].as_u64().unwrap_or(0),
                    result["filled_pixels"].as_u64().unwrap_or(0),
                    result["excluded_pixels"].as_u64().unwrap_or(0),
                    result["iterations"].as_u64().unwrap_or(0),
                );
                0
            }
        }
        Err(err) => {
            eprintln!("Error: {err}");
            1
        }
    }
}

fn run_cli_photo_restore(executor: &ShitateyaMcpExecutor<'_>, args: &[String], usage: &str) -> i32 {
    let mut input_path: Option<String> = None;
    let mut output_path: Option<String> = None;
    let mut preset: Option<String> = None;
    let mut luma_denoise: Option<f64> = None;
    let mut chroma_denoise: Option<f64> = None;
    let mut patch_radius: Option<u32> = None;
    let mut search_radius: Option<u32> = None;
    let mut dehaze: Option<f64> = None;
    let mut clarity: Option<f64> = None;
    let mut sharpen_amount: Option<f64> = None;
    let mut sharpen_radius: Option<f64> = None;
    let mut sharpen_threshold: Option<f64> = None;
    let mut strength: Option<f64> = None;
    let mut output_format: Option<String> = None;
    let mut quality: Option<u32> = None;
    let mut speed: Option<u32> = None;
    let mut overwrite = false;
    let mut as_json = false;

    let parse_finite = |v: &str, flag: &str| -> Result<f64, String> {
        v.parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .ok_or_else(|| format!("{flag} は有限の数値で指定してください（指定値: '{v}'）。"))
    };
    let parse_u32 = |v: &str, flag: &str| -> Result<u32, String> {
        v.parse::<u32>()
            .map_err(|_| format!("{flag} は非負整数で指定してください（指定値: '{v}'）。"))
    };

    let mut i = 0;
    while i < args.len() {
        let take_val = |idx: &mut usize, flag: &str| -> Result<String, String> {
            *idx += 1;
            args.get(*idx)
                .cloned()
                .ok_or_else(|| format!("{flag} の値が不足しています。\n{usage}"))
        };
        let parsed = match args[i].as_str() {
            "--input" => take_val(&mut i, "--input").map(|v| input_path = Some(v)),
            "--output" => take_val(&mut i, "--output").map(|v| output_path = Some(v)),
            "--preset" => take_val(&mut i, "--preset").map(|v| preset = Some(v)),
            "--luma-denoise" => take_val(&mut i, "--luma-denoise")
                .and_then(|v| parse_finite(&v, "--luma-denoise"))
                .map(|n| luma_denoise = Some(n)),
            "--chroma-denoise" => take_val(&mut i, "--chroma-denoise")
                .and_then(|v| parse_finite(&v, "--chroma-denoise"))
                .map(|n| chroma_denoise = Some(n)),
            "--patch-radius" => take_val(&mut i, "--patch-radius")
                .and_then(|v| parse_u32(&v, "--patch-radius"))
                .map(|n| patch_radius = Some(n)),
            "--search-radius" => take_val(&mut i, "--search-radius")
                .and_then(|v| parse_u32(&v, "--search-radius"))
                .map(|n| search_radius = Some(n)),
            "--dehaze" => take_val(&mut i, "--dehaze")
                .and_then(|v| parse_finite(&v, "--dehaze"))
                .map(|n| dehaze = Some(n)),
            "--clarity" => take_val(&mut i, "--clarity")
                .and_then(|v| parse_finite(&v, "--clarity"))
                .map(|n| clarity = Some(n)),
            "--sharpen-amount" => take_val(&mut i, "--sharpen-amount")
                .and_then(|v| parse_finite(&v, "--sharpen-amount"))
                .map(|n| sharpen_amount = Some(n)),
            "--sharpen-radius" => take_val(&mut i, "--sharpen-radius")
                .and_then(|v| parse_finite(&v, "--sharpen-radius"))
                .map(|n| sharpen_radius = Some(n)),
            "--sharpen-threshold" => take_val(&mut i, "--sharpen-threshold")
                .and_then(|v| parse_finite(&v, "--sharpen-threshold"))
                .map(|n| sharpen_threshold = Some(n)),
            "--strength" => take_val(&mut i, "--strength")
                .and_then(|v| parse_finite(&v, "--strength"))
                .map(|n| strength = Some(n)),
            "--format" => take_val(&mut i, "--format").map(|v| output_format = Some(v)),
            "--quality" => take_val(&mut i, "--quality")
                .and_then(|v| parse_u32(&v, "--quality"))
                .map(|n| quality = Some(n)),
            "--speed" => take_val(&mut i, "--speed")
                .and_then(|v| parse_u32(&v, "--speed"))
                .map(|n| speed = Some(n)),
            "--overwrite" => {
                overwrite = true;
                Ok(())
            }
            "--json" => {
                as_json = true;
                Ok(())
            }
            other if other.starts_with('-') => {
                Err(format!("不明なオプション '{other}' です。\n{usage}"))
            }
            extra => Err(format!("想定外の位置引数 '{extra}' です。\n{usage}")),
        };
        if let Err(err) = parsed {
            eprintln!("Error: {err}");
            return 2;
        }
        i += 1;
    }

    let Some(input_path) = input_path else {
        eprintln!("Error: --input <in.img> が必須です。\n{usage}");
        return 2;
    };
    let Some(output_path) = output_path else {
        eprintln!("Error: --output <out.img> が必須です。\n{usage}");
        return 2;
    };

    let mut payload = Map::new();
    payload.insert("input_path".to_string(), Value::String(input_path));
    payload.insert("output_path".to_string(), Value::String(output_path));
    if let Some(v) = preset {
        payload.insert("preset".to_string(), Value::String(v));
    }
    if let Some(v) = luma_denoise {
        payload.insert("luma_denoise".to_string(), json!(v));
    }
    if let Some(v) = chroma_denoise {
        payload.insert("chroma_denoise".to_string(), json!(v));
    }
    if let Some(v) = patch_radius {
        payload.insert("patch_radius".to_string(), json!(v));
    }
    if let Some(v) = search_radius {
        payload.insert("search_radius".to_string(), json!(v));
    }
    if let Some(v) = dehaze {
        payload.insert("dehaze".to_string(), json!(v));
    }
    if let Some(v) = clarity {
        payload.insert("clarity".to_string(), json!(v));
    }
    if let Some(v) = sharpen_amount {
        payload.insert("sharpen_amount".to_string(), json!(v));
    }
    if let Some(v) = sharpen_radius {
        payload.insert("sharpen_radius".to_string(), json!(v));
    }
    if let Some(v) = sharpen_threshold {
        payload.insert("sharpen_threshold".to_string(), json!(v));
    }
    if let Some(v) = strength {
        payload.insert("strength".to_string(), json!(v));
    }
    if let Some(v) = output_format {
        payload.insert("output_format".to_string(), Value::String(v));
    }
    if let Some(v) = quality {
        payload.insert("quality".to_string(), json!(v));
    }
    if let Some(v) = speed {
        payload.insert("speed".to_string(), json!(v));
    }
    if overwrite {
        payload.insert("overwrite".to_string(), Value::Bool(true));
    }

    match executor.execute_tool("shitateya_restore_photo", &Value::Object(payload)) {
        Ok(result) => {
            if as_json {
                print_pretty_json(&result)
            } else {
                println!(
                    "Photo restoration complete: {} ({}x{}, {}->{}, nr={:.2} dB, sharpness_delta={:+.4}, dehaze_gain={:+.4}, transparent={} px, {} ms)",
                    result["output_path"].as_str().unwrap_or(""),
                    result["width"].as_u64().unwrap_or(0),
                    result["height"].as_u64().unwrap_or(0),
                    result["input_format"].as_str().unwrap_or(""),
                    result["output_format"].as_str().unwrap_or(""),
                    result["noise_reduction_db"].as_f64().unwrap_or(0.0),
                    result["sharpness_delta"].as_f64().unwrap_or(0.0),
                    result["dehaze_contrast_gain"].as_f64().unwrap_or(0.0),
                    result["transparent_pixels"].as_u64().unwrap_or(0),
                    result["elapsed_ms"].as_u64().unwrap_or(0),
                );
                0
            }
        }
        Err(err) => {
            eprintln!("Error: {err}");
            1
        }
    }
}

fn run_cli_color_transfer(
    executor: &ShitateyaMcpExecutor<'_>,
    args: &[String],
    usage: &str,
) -> i32 {
    let mut source_path: Option<String> = None;
    let mut reference_path: Option<String> = None;
    let mut apply_cube_lut_path: Option<String> = None;
    let mut output_path: Option<String> = None;
    let mut method: Option<String> = None;
    let mut strength: Option<f64> = None;
    let mut preserve_luminance = false;
    let mut max_gain: Option<f64> = None;
    let mut covariance_eps: Option<f64> = None;
    let mut lut_grid_size: Option<u32> = None;
    let mut output_cube_lut_path: Option<String> = None;
    let mut lut_title: Option<String> = None;
    let mut output_format: Option<String> = None;
    let mut quality: Option<u32> = None;
    let mut speed: Option<u32> = None;
    let mut overwrite = false;
    let mut as_json = false;

    let parse_finite = |v: &str, flag: &str| -> Result<f64, String> {
        v.parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .ok_or_else(|| format!("{flag} は有限の数値で指定してください（指定値: '{v}'）。"))
    };
    let parse_u32 = |v: &str, flag: &str| -> Result<u32, String> {
        v.parse::<u32>()
            .map_err(|_| format!("{flag} は非負整数で指定してください（指定値: '{v}'）。"))
    };

    let mut i = 0;
    while i < args.len() {
        let take_val = |idx: &mut usize, flag: &str| -> Result<String, String> {
            *idx += 1;
            args.get(*idx)
                .cloned()
                .ok_or_else(|| format!("{flag} の値が不足しています。\n{usage}"))
        };
        let parsed = match args[i].as_str() {
            "--source" => take_val(&mut i, "--source").map(|v| source_path = Some(v)),
            "--reference" => take_val(&mut i, "--reference").map(|v| reference_path = Some(v)),
            "--apply-cube" => {
                take_val(&mut i, "--apply-cube").map(|v| apply_cube_lut_path = Some(v))
            }
            "--output" => take_val(&mut i, "--output").map(|v| output_path = Some(v)),
            "--method" => take_val(&mut i, "--method").map(|v| method = Some(v)),
            "--strength" => take_val(&mut i, "--strength")
                .and_then(|v| parse_finite(&v, "--strength"))
                .map(|n| strength = Some(n)),
            "--preserve-luminance" => {
                preserve_luminance = true;
                Ok(())
            }
            "--max-gain" => take_val(&mut i, "--max-gain")
                .and_then(|v| parse_finite(&v, "--max-gain"))
                .map(|n| max_gain = Some(n)),
            "--covariance-eps" => take_val(&mut i, "--covariance-eps")
                .and_then(|v| parse_finite(&v, "--covariance-eps"))
                .map(|n| covariance_eps = Some(n)),
            "--lut-grid-size" => take_val(&mut i, "--lut-grid-size")
                .and_then(|v| parse_u32(&v, "--lut-grid-size"))
                .map(|n| lut_grid_size = Some(n)),
            "--output-cube" => {
                take_val(&mut i, "--output-cube").map(|v| output_cube_lut_path = Some(v))
            }
            "--lut-title" => take_val(&mut i, "--lut-title").map(|v| lut_title = Some(v)),
            "--format" => take_val(&mut i, "--format").map(|v| output_format = Some(v)),
            "--quality" => take_val(&mut i, "--quality")
                .and_then(|v| parse_u32(&v, "--quality"))
                .map(|n| quality = Some(n)),
            "--speed" => take_val(&mut i, "--speed")
                .and_then(|v| parse_u32(&v, "--speed"))
                .map(|n| speed = Some(n)),
            "--overwrite" => {
                overwrite = true;
                Ok(())
            }
            "--json" => {
                as_json = true;
                Ok(())
            }
            other if other.starts_with('-') => {
                Err(format!("不明なオプション '{other}' です。\n{usage}"))
            }
            extra => Err(format!("想定外の位置引数 '{extra}' です。\n{usage}")),
        };
        if let Err(err) = parsed {
            eprintln!("Error: {err}");
            return 2;
        }
        i += 1;
    }

    let Some(source_path) = source_path else {
        eprintln!("Error: --source <in.img> が必須です。\n{usage}");
        return 2;
    };
    let Some(output_path) = output_path else {
        eprintln!("Error: --output <out.img> が必須です。\n{usage}");
        return 2;
    };

    let mut payload = Map::new();
    payload.insert("source_path".to_string(), Value::String(source_path));
    payload.insert("output_path".to_string(), Value::String(output_path));
    if let Some(v) = reference_path {
        payload.insert("reference_path".to_string(), Value::String(v));
    }
    if let Some(v) = apply_cube_lut_path {
        payload.insert("apply_cube_lut_path".to_string(), Value::String(v));
    }
    if let Some(v) = method {
        payload.insert("method".to_string(), Value::String(v));
    }
    if let Some(v) = strength {
        payload.insert("strength".to_string(), json!(v));
    }
    if preserve_luminance {
        payload.insert("preserve_luminance".to_string(), Value::Bool(true));
    }
    if let Some(v) = max_gain {
        payload.insert("max_gain".to_string(), json!(v));
    }
    if let Some(v) = covariance_eps {
        payload.insert("covariance_eps".to_string(), json!(v));
    }
    if let Some(v) = lut_grid_size {
        payload.insert("lut_grid_size".to_string(), json!(v));
    }
    if let Some(v) = output_cube_lut_path {
        payload.insert("output_cube_lut_path".to_string(), Value::String(v));
    }
    if let Some(v) = lut_title {
        payload.insert("lut_title".to_string(), Value::String(v));
    }
    if let Some(v) = output_format {
        payload.insert("output_format".to_string(), Value::String(v));
    }
    if let Some(v) = quality {
        payload.insert("quality".to_string(), json!(v));
    }
    if let Some(v) = speed {
        payload.insert("speed".to_string(), json!(v));
    }
    if overwrite {
        payload.insert("overwrite".to_string(), Value::Bool(true));
    }

    match executor.execute_tool("shitateya_color_transfer_lut", &Value::Object(payload)) {
        Ok(result) => {
            if as_json {
                print_pretty_json(&result)
            } else {
                let op = result["operation"].as_str().unwrap_or("transfer");
                let de_before = result["delta_e_before"].as_f64();
                let de_after = result["delta_e_after"].as_f64();
                let de_pct = result["delta_e_reduction_pct"].as_f64();
                if let (Some(b), Some(a), Some(p)) = (de_before, de_after, de_pct) {
                    println!(
                        "Color transfer complete ({op}): {} ({}x{}, {}->{}, dE={b:.2}->{a:.2} [{p:+.1}%], lut_gen={}, transparent={} px, {} ms)",
                        result["output_path"].as_str().unwrap_or(""),
                        result["width"].as_u64().unwrap_or(0),
                        result["height"].as_u64().unwrap_or(0),
                        result["source_format"].as_str().unwrap_or(""),
                        result["output_format"].as_str().unwrap_or(""),
                        result["lut_generated"].as_bool().unwrap_or(false),
                        result["transparent_pixels"].as_u64().unwrap_or(0),
                        result["elapsed_ms"].as_u64().unwrap_or(0),
                    );
                } else {
                    println!(
                        "LUT apply complete ({op}): {} ({}x{}, {}->{}, grid={}, mean_delta_rgb={:.2}, transparent={} px, {} ms)",
                        result["output_path"].as_str().unwrap_or(""),
                        result["width"].as_u64().unwrap_or(0),
                        result["height"].as_u64().unwrap_or(0),
                        result["source_format"].as_str().unwrap_or(""),
                        result["output_format"].as_str().unwrap_or(""),
                        result["lut_grid_size"].as_u64().unwrap_or(0),
                        result["mean_abs_delta_rgb"].as_f64().unwrap_or(0.0),
                        result["transparent_pixels"].as_u64().unwrap_or(0),
                        result["elapsed_ms"].as_u64().unwrap_or(0),
                    );
                }
                0
            }
        }
        Err(err) => {
            eprintln!("Error: {err}");
            1
        }
    }
}

fn run_cli_alpha_matting(executor: &ShitateyaMcpExecutor<'_>, args: &[String], usage: &str) -> i32 {
    let mut input_path: Option<String> = None;
    let mut trimap_path: Option<String> = None;
    let mut output_path: Option<String> = None;
    let mut output_matte_path: Option<String> = None;
    let mut radius: Option<u32> = None;
    let mut epsilon: Option<f64> = None;
    let mut iterations: Option<u32> = None;
    let mut edge_shift: Option<f64> = None;
    let mut feather_radius: Option<u32> = None;
    let mut contrast_boost: Option<f64> = None;
    let mut decontaminate_strength: Option<f64> = None;
    let mut overwrite = false;
    let mut as_json = false;

    let parse_finite = |v: &str, flag: &str| -> Result<f64, String> {
        v.parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .ok_or_else(|| format!("{flag} は有限の数値で指定してください（指定値: '{v}'）。"))
    };
    let parse_u32 = |v: &str, flag: &str| -> Result<u32, String> {
        v.parse::<u32>()
            .map_err(|_| format!("{flag} は非負整数で指定してください（指定値: '{v}'）。"))
    };
    let set_once = |slot: &mut Option<String>, val: String, flag: &str| -> Result<(), String> {
        if slot.is_some() {
            return Err(format!(
                "オプション '{flag}' が重複して指定されています。\n{usage}"
            ));
        }
        *slot = Some(val);
        Ok(())
    };
    let set_once_num = |slot: &mut Option<f64>, val: f64, flag: &str| -> Result<(), String> {
        if slot.is_some() {
            return Err(format!(
                "オプション '{flag}' が重複して指定されています。\n{usage}"
            ));
        }
        *slot = Some(val);
        Ok(())
    };
    let set_once_u32 = |slot: &mut Option<u32>, val: u32, flag: &str| -> Result<(), String> {
        if slot.is_some() {
            return Err(format!(
                "オプション '{flag}' が重複して指定されています。\n{usage}"
            ));
        }
        *slot = Some(val);
        Ok(())
    };

    let mut i = 0;
    while i < args.len() {
        let raw = args[i].as_str();
        let (flag, inline_val) = match raw.split_once('=') {
            Some((k, v)) if k.starts_with('-') => (k, Some(v)),
            _ => (raw, None),
        };
        let take_val = |idx: &mut usize, flag_name: &str| -> Result<String, String> {
            if let Some(v) = inline_val {
                Ok(v.to_string())
            } else {
                *idx += 1;
                args.get(*idx)
                    .cloned()
                    .ok_or_else(|| format!("{flag_name} の値が不足しています。\n{usage}"))
            }
        };
        let reject_inline = |flag_name: &str| -> Result<(), String> {
            if inline_val.is_some() {
                Err(format!(
                    "{flag_name} は値を取らないオプションです。\n{usage}"
                ))
            } else {
                Ok(())
            }
        };

        let parsed =
            match flag {
                "--input" => take_val(&mut i, "--input")
                    .and_then(|v| set_once(&mut input_path, v, "--input")),
                "--trimap" => take_val(&mut i, "--trimap")
                    .and_then(|v| set_once(&mut trimap_path, v, "--trimap")),
                "--output" => take_val(&mut i, "--output")
                    .and_then(|v| set_once(&mut output_path, v, "--output")),
                "--output-matte" => take_val(&mut i, "--output-matte")
                    .and_then(|v| set_once(&mut output_matte_path, v, "--output-matte")),
                "--radius" => take_val(&mut i, "--radius")
                    .and_then(|v| parse_u32(&v, "--radius"))
                    .and_then(|n| set_once_u32(&mut radius, n, "--radius")),
                "--epsilon" => take_val(&mut i, "--epsilon")
                    .and_then(|v| parse_finite(&v, "--epsilon"))
                    .and_then(|n| set_once_num(&mut epsilon, n, "--epsilon")),
                "--iterations" => take_val(&mut i, "--iterations")
                    .and_then(|v| parse_u32(&v, "--iterations"))
                    .and_then(|n| set_once_u32(&mut iterations, n, "--iterations")),
                "--edge-shift" => take_val(&mut i, "--edge-shift")
                    .and_then(|v| parse_finite(&v, "--edge-shift"))
                    .and_then(|n| set_once_num(&mut edge_shift, n, "--edge-shift")),
                "--feather-radius" => take_val(&mut i, "--feather-radius")
                    .and_then(|v| parse_u32(&v, "--feather-radius"))
                    .and_then(|n| set_once_u32(&mut feather_radius, n, "--feather-radius")),
                "--contrast-boost" => take_val(&mut i, "--contrast-boost")
                    .and_then(|v| parse_finite(&v, "--contrast-boost"))
                    .and_then(|n| set_once_num(&mut contrast_boost, n, "--contrast-boost")),
                "--decontaminate-strength" => take_val(&mut i, "--decontaminate-strength")
                    .and_then(|v| parse_finite(&v, "--decontaminate-strength"))
                    .and_then(|n| {
                        set_once_num(&mut decontaminate_strength, n, "--decontaminate-strength")
                    }),
                "--overwrite" => reject_inline("--overwrite").and_then(|()| {
                    if overwrite {
                        return Err(format!(
                            "オプション '--overwrite' が重複して指定されています。\n{usage}"
                        ));
                    }
                    overwrite = true;
                    Ok(())
                }),
                "--json" => reject_inline("--json").and_then(|()| {
                    if as_json {
                        return Err(format!(
                            "オプション '--json' が重複して指定されています。\n{usage}"
                        ));
                    }
                    as_json = true;
                    Ok(())
                }),
                other if other.starts_with('-') => {
                    Err(format!("不明なオプション '{other}' です。\n{usage}"))
                }
                extra => Err(format!("想定外の位置引数 '{extra}' です。\n{usage}")),
            };
        if let Err(err) = parsed {
            eprintln!("Error: {err}");
            return 2;
        }
        i += 1;
    }

    let Some(input_path) = input_path else {
        eprintln!("Error: --input <in.img> が必須です。\n{usage}");
        return 2;
    };
    let Some(trimap_path) = trimap_path else {
        eprintln!("Error: --trimap <trimap.img> が必須です。\n{usage}");
        return 2;
    };
    let Some(output_path) = output_path else {
        eprintln!("Error: --output <out.png> が必須です。\n{usage}");
        return 2;
    };

    let mut payload = Map::new();
    payload.insert("input_path".to_string(), Value::String(input_path));
    payload.insert("trimap_path".to_string(), Value::String(trimap_path));
    payload.insert("output_path".to_string(), Value::String(output_path));
    if let Some(v) = output_matte_path {
        payload.insert("output_matte_path".to_string(), Value::String(v));
    }
    if let Some(v) = radius {
        payload.insert("radius".to_string(), json!(v));
    }
    if let Some(v) = epsilon {
        payload.insert("epsilon".to_string(), json!(v));
    }
    if let Some(v) = iterations {
        payload.insert("iterations".to_string(), json!(v));
    }
    if let Some(v) = edge_shift {
        payload.insert("edge_shift".to_string(), json!(v));
    }
    if let Some(v) = feather_radius {
        payload.insert("feather_radius".to_string(), json!(v));
    }
    if let Some(v) = contrast_boost {
        payload.insert("contrast_boost".to_string(), json!(v));
    }
    if let Some(v) = decontaminate_strength {
        payload.insert("decontaminate_strength".to_string(), json!(v));
    }
    if overwrite {
        payload.insert("overwrite".to_string(), Value::Bool(true));
    }

    match executor.execute_tool("photo_alpha_matting", &Value::Object(payload)) {
        Ok(result) => {
            if as_json {
                print_pretty_json(&result)
            } else {
                println!(
                    "Alpha matting complete: {} ({}x{}, fg={} bg={} unk={} semi={} decontam={} spill_g={:.4} spill_b={:.4}, {} ms)",
                    result["output_path"].as_str().unwrap_or(""),
                    result["width"].as_u64().unwrap_or(0),
                    result["height"].as_u64().unwrap_or(0),
                    result["foreground_pixels"].as_u64().unwrap_or(0),
                    result["background_pixels"].as_u64().unwrap_or(0),
                    result["unknown_pixels"].as_u64().unwrap_or(0),
                    result["semi_transparent_pixels"].as_u64().unwrap_or(0),
                    result["decontaminated_pixels"].as_u64().unwrap_or(0),
                    result["spill_green_mean_after"].as_f64().unwrap_or(0.0),
                    result["spill_blue_mean_after"].as_f64().unwrap_or(0.0),
                    result["elapsed_ms"].as_u64().unwrap_or(0),
                );
                0
            }
        }
        Err(err) => {
            eprintln!("Error: {err}");
            1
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
