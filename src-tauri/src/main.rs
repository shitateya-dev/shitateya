#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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
            let code = shitateya_lib::headless::run_cli(&args[2..]);
            std::process::exit(code);
        }
        Some("mcp") => {
            let code = shitateya_lib::headless::run_mcp();
            std::process::exit(code);
        }
        Some(other) => {
            eprintln!(
                "Error: unrecognized argument '{other}'.\n\n{}",
                shitateya_lib::headless::usage_text()
            );
            std::process::exit(2);
        }
    }
}
