#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        std::process::exit(monocode_lib::mcp_access::run_stdio());
    }
    if let Some(code) = monocode_lib::ssh_askpass::maybe_run() {
        std::process::exit(code);
    }
    if std::env::args().nth(1).as_deref() == Some("control") {
        std::process::exit(monocode_lib::control_cli::run(
            std::env::args().skip(2).collect(),
        ));
    }
    if monocode_lib::monocode_cli::is_cli_invocation(std::env::args().nth(1).as_deref()) {
        std::process::exit(monocode_lib::monocode_cli::run(
            std::env::args().skip(1).collect(),
        ));
    }
    if std::env::args().nth(1).as_deref() == Some("app") {
        std::process::exit(monocode_lib::control_cli::run_app(
            std::env::args().skip(2).collect(),
        ));
    }
    monocode_lib::run()
}
