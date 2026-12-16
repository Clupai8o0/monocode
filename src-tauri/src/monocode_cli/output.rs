use serde_json::json;

use super::CliError;
use super::commands::Outcome;

pub fn render(json: bool, result: Result<Outcome, CliError>) -> (String, String, i32) {
    match result {
        Ok(outcome) => {
            if json {
                let line = match serde_json::to_string(&json!({ "ok": true, "result": outcome.value })) {
                    Ok(line) => line,
                    Err(_) => r#"{"ok":false,"error":"could not encode result","code":"failed"}"#.into(),
                };
                (line, String::new(), outcome.exit_code)
            } else {
                (outcome.text, String::new(), outcome.exit_code)
            }
        }
        Err(error) => {
            let code = error.kind.exit_code();
            if json {
                let line = match serde_json::to_string(&json!({
                    "ok": false,
                    "error": error.message,
                    "code": error.kind.code(),
                })) {
                    Ok(line) => line,
                    Err(_) => r#"{"ok":false,"error":"could not encode error","code":"failed"}"#.into(),
                };
                (line, String::new(), code)
            } else {
                (String::new(), format!("monocode: {}", error.message), code)
            }
        }
    }
}