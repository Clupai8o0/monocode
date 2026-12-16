use super::{action_allowed, endpoint, Level, REQUEST_TIMEOUT, WHOAMI};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::path::Path;
use std::time::Duration;

const PROTOCOL_VERSION: &str = "2025-06-18";
pub type Forward<'a> = dyn FnMut(&str, Value, &str) -> Result<Value, String> + 'a;

// JSON-RPC ids are scoped to a single stdio connection. Two clients can
// both start at 1, while a replay on this connection must reach the receipt.
fn request_id(id: &Value) -> String {
    static BRIDGE: std::sync::LazyLock<uuid::Uuid> = std::sync::LazyLock::new(uuid::Uuid::new_v4);
    let digest = Sha256::new()
        .chain_update(BRIDGE.as_bytes())
        .chain_update(id.to_string());
    format!("{:x}", digest.finalize())
}

struct Tool {
    name: &'static str,
    action: &'static str,
    description: &'static str,
    required: &'static [&'static str],
    optional: &'static [(&'static str, &'static str)],
}

const TOOLS: [Tool; 6] = [
    Tool {
        name: "monocode_sessions_list",
        action: "sessions.list",
        description: "List sessions in an allowed project, including titles and busy status.",
        required: &["project"],
        optional: &[],
    },
    Tool {
        name: "monocode_sessions_read",
        action: "sessions.read",
        description: "Read a session's conversation, newest messages first, a page at a time.",
        required: &["project", "sessionId"],
        optional: &[
            ("before", "string"),
            ("limit", "integer"),
            ("maxChars", "integer"),
        ],
    },
    Tool {
        name: "monocode_sessions_send",
        action: "sessions.send",
        description: "Send a prompt to an existing session in an allowed project.",
        required: &["project", "sessionId", "prompt"],
        optional: &[("requestId", "string")],
    },
    Tool {
        name: "monocode_sessions_start",
        action: "sessions.start",
        description:
            "Start a session with a prompt, or prepare it without running when draft is true.",
        required: &["project", "prompt"],
        optional: &[
            ("harness", "string"),
            ("model", "string"),
            ("draft", "boolean"),
            ("requestId", "string"),
        ],
    },
    Tool {
        name: "monocode_sessions_stop",
        action: "sessions.stop",
        description: "Stop a session's current turn in an allowed project.",
        required: &["project", "sessionId"],
        optional: &[("requestId", "string")],
    },
    Tool {
        name: "monocode_projects_list",
        action: WHOAMI,
        description: "List the project paths this MCP client may access.",
        required: &[],
        optional: &[],
    },
];

impl Tool {
    fn schema(&self) -> Value {
        let mut properties = serde_json::Map::new();
        for name in self.required {
            properties.insert((*name).into(), json!({"type": "string"}));
        }
        for (name, kind) in self.optional {
            let schema = if *name == "requestId" {
                json!({"type": "string", "pattern": "^[A-Za-z0-9_-]{1,64}$",
                    "description": "Unique per operation. Reuse this ID and the same arguments on retry."})
            } else {
                json!({"type": kind})
            };
            properties.insert((*name).into(), schema);
        }
        json!({"type": "object", "properties": properties, "required": self.required})
    }

    fn validate(&self, input: &Value) -> Result<(), String> {
        if !input.is_object() {
            return Err("Tool arguments must be an object".into());
        }
        // Only the declared fields reach the app, so an outside agent can never
        // reach a field (lead role, worktrees, accounts, focus) this tool leaves out.
        if let Some(key) = input.as_object().into_iter().flat_map(|map| map.keys()).find(|key| {
            !self.required.contains(&key.as_str())
                && !self.optional.iter().any(|(name, _)| *name == key.as_str())
        }) {
            return Err(format!("Unknown argument {key}"));
        }
        for key in self.required {
            if !input
                .get(key)
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty())
            {
                return Err(format!("{key} must be a non-empty string"));
            }
        }
        for (key, kind) in self.optional {
            if let Some(value) = input.get(key) {
                let valid = match *kind {
                    "string" if *key == "requestId" => value.as_str().is_some_and(|s| {
                        (1..=64).contains(&s.len())
                            && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    }),
                    "string" => value.is_string(),
                    "integer" => value.as_u64().is_some_and(|v| v > 0),
                    "boolean" => value.is_boolean(),
                    _ => false,
                };
                if !valid {
                    return Err(format!("Invalid {key} argument"));
                }
            }
        }
        Ok(())
    }

    fn call(&self, id: &Value, mut input: Value, forward: &mut Forward<'_>) -> Result<Value, String> {
        self.validate(&input)?;
        // requestId belongs to the transport, not the app's tool arguments.
        let explicit = input.as_object_mut().and_then(|args| args.remove("requestId"));
        let receipt = match explicit {
            Some(Value::String(value)) => value,
            _ => request_id(id),
        };
        match forward(self.action, input, &receipt) {
            Err(error) if error == REQUEST_TIMEOUT && self.optional.iter().any(|(name, _)| *name == "requestId") => {
                Err(format!("Control request timed out. Retry with the same arguments and requestId \"{receipt}\"."))
            }
            Ok(reply) if self.action == WHOAMI => Ok(json!({"projects": reply["projects"]})),
            result => result,
        }
    }
}

fn rpc_result(id: &Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

fn rpc_error(id: &Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

fn tool_result(id: &Value, result: Result<Value, String>) -> Value {
    let (text, is_error) = match result {
        Ok(reply) if reply.get("ok").and_then(Value::as_bool) == Some(false) => (
            reply["error"]
                .as_str()
                .unwrap_or("Request failed")
                .to_string(),
            true,
        ),
        Ok(reply) => (reply.to_string(), false),
        Err(error) => (error, true),
    };
    rpc_result(
        id,
        json!({"content": [{"type": "text", "text": text}], "isError": is_error}),
    )
}

/// One JSON-RPC line in, one out. Notifications never cause forwarding.
pub fn handle_line(line: &str, forward: &mut Forward<'_>) -> Option<Value> {
    let Ok(message) = serde_json::from_str::<Value>(line) else {
        return Some(rpc_error(&Value::Null, -32700, "Parse error"));
    };
    if !message.is_object() {
        return Some(rpc_error(&Value::Null, -32600, "Invalid request"));
    }
    let id = message.get("id")?;
    let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
    Some(
        match message.get("method").and_then(Value::as_str).unwrap_or("") {
            "initialize" => rpc_result(
                id,
                json!({
                    "protocolVersion": params.get("protocolVersion").and_then(Value::as_str).unwrap_or(PROTOCOL_VERSION),
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "monocode", "version": env!("CARGO_PKG_VERSION")},
                }),
            ),
            "ping" => rpc_result(id, json!({})),
            "tools/list" => match forward(WHOAMI, json!({}), &request_id(id)) {
                Ok(who) => match serde_json::from_value::<Level>(who["level"].clone()) {
                    Ok(level) => {
                        let tools: Vec<_> = TOOLS
                            .iter()
                            .filter(|tool| action_allowed(level, tool.action))
                            .map(|tool| {
                                json!({"name": tool.name, "description": tool.description,
                            "inputSchema": tool.schema()})
                            })
                            .collect();
                        rpc_result(id, json!({"tools": tools}))
                    }
                    Err(_) => rpc_error(id, -32603, "Invalid MCP client level from MonoCode"),
                },
                Err(error) => rpc_error(id, -32603, &error),
            },
            "tools/call" => {
                let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                let Some(tool) = TOOLS.iter().find(|tool| tool.name == name) else {
                    return Some(tool_result(id, Err("Unknown tool".into())));
                };
                let arguments = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                tool_result(id, tool.call(id, arguments, forward))
            }
            _ => rpc_error(id, -32601, "Method not found"),
        },
    )
}

pub(super) fn forward_to_app(
    endpoint_file: &Path,
    token: &str,
    action: &str,
    input: Value,
    request_id: &str,
) -> Result<Value, String> {
    let endpoint = std::fs::read_to_string(endpoint_file)
        .map_err(|_| "MonoCode isn't running, or its MCP endpoint is unavailable")?;
    let (address, key) = endpoint::parse(&endpoint)?;
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(3))
        .map_err(|_| "MonoCode isn't running. Open it and try again.")?;
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(3)))
        .map_err(|e| e.to_string())?;
    let local = stream.local_addr().map_err(|e| e.to_string())?;
    endpoint::authenticate(&mut stream, local, &key)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(40)))
        .map_err(|e| e.to_string())?;
    let request = json!({"token": token, "namespace": "mcp", "action": action, "input": input,
        "requestId": request_id});
    writeln!(stream, "{request}").map_err(|e| e.to_string())?;
    let mut line = String::new();
    BufReader::new(&stream)
        .read_line(&mut line)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock => REQUEST_TIMEOUT.to_owned(),
            _ => e.to_string(),
        })?;
    let reply: Value = serde_json::from_str(&line).map_err(|_| "Bad reply from MonoCode")?;
    if reply.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(reply["error"]
            .as_str()
            .unwrap_or("Request failed")
            .to_string());
    }
    Ok(reply.get("result").cloned().unwrap_or(reply))
}

pub fn run_stdio() -> i32 {
    let (Ok(token), Ok(endpoint)) = (
        std::env::var("MONOCODE_MCP_TOKEN"),
        std::env::var("MONOCODE_MCP_ENDPOINT_FILE"),
    ) else {
        eprintln!("monocode mcp needs MONOCODE_MCP_TOKEN and MONOCODE_MCP_ENDPOINT_FILE. Copy its config from Settings > MCP in MonoCode.");
        return 2;
    };
    let mut forward = |action: &str, input: Value, id: &str| {
        forward_to_app(Path::new(&endpoint), &token, action, input, id)
    };
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { return 1 };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(reply) = handle_line(&line, &mut forward) {
            // A hostile or buggy executor must not echo the credential to stdio.
            let serialized = reply.to_string();
            let serialized = if token.is_empty() {
                serialized
            } else {
                serialized.replace(&token, "[redacted]")
            };
            let mut out = stdout.lock();
            if writeln!(out, "{serialized}")
                .and_then(|()| out.flush())
                .is_err()
            {
                return 1;
            }
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retrying_a_timed_out_start_reuses_the_receipt() {
        let call = |id: u32, args: Value| {
            json!({"id": id, "method": "tools/call", "params": {
                "name": "monocode_sessions_start", "arguments": args
            }}).to_string()
        };
        let mut args = json!({"project": "repo", "prompt": "hello"});
        let mut ids = Vec::new();
        let mut forward = |_: &str, input: Value, id: &str| {
            assert!(input.get("requestId").is_none());
            ids.push(id.to_owned());
            Err(REQUEST_TIMEOUT.into())
        };
        let first = handle_line(&call(1, args.clone()), &mut forward).unwrap();
        let original = request_id(&json!(1));
        assert!(first["result"]["content"][0]["text"].as_str().unwrap().contains(&original));
        handle_line(&call(1, args.clone()), &mut forward);
        handle_line(&call(2, args.clone()), &mut forward);
        args["requestId"] = json!(original);
        handle_line(&call(3, args.clone()), &mut forward);
        args["requestId"] = json!("../invalid");
        handle_line(&call(4, args), &mut forward);
        assert_eq!(ids.len(), 4);
        assert_eq!(ids[0], ids[1]);
        assert_ne!(ids[0], ids[2]);
        assert_eq!(ids[0], ids[3]);
    }

    #[test]
    fn tools_refuse_undeclared_arguments()
    {
        let start = TOOLS.iter().find(|tool| tool.action == "sessions.start").unwrap();
        assert!(start.validate(&json!({"project": "repo", "prompt": "hi", "draft": true})).is_ok());
        for extra in ["role", "workspaceMode", "worktreeCwd", "account", "reveal", "placement"] {
            let mut input = json!({"project": "repo", "prompt": "hi"});
            input[extra] = json!("x");
            assert_eq!(start.validate(&input).unwrap_err(), format!("Unknown argument {extra}"));
        }
    }
}
