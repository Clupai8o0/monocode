use super::*;
use crate::mcp_access;

fn executor(host: &Inner, input: &Value, windows: &[&str]) -> Result<String, String> {
    if let Some(id) = input.get("sessionId").and_then(Value::as_str).map(str::trim) {
        let owner = host.active.get(id).map(|turn| &turn.window).or_else(|| {
            let lead = host.workers.get(id).map(String::as_str).unwrap_or(id);
            host.grants
                .get(lead)
                .or_else(|| host.app_grants.get(id))
                .map(|grant| &grant.window)
        });
        if let Some(owner) = owner {
            if !windows.contains(&owner.as_str()) {
                return Err("The session's window is unavailable. Retry when it is open.".into());
            }
            return Ok(owner.clone());
        }
    }
    windows
        .iter()
        .find(|&&label| label == "main")
        .or_else(|| windows.first())
        .map(|label| label.to_string())
        .ok_or_else(|| "MonoCode has no open window. Open MonoCode and retry.".into())
}

// Other windows' stored sessions look idle to the listing window. Only
// annotate rows the window has already authorized for this caller.
fn mark_active(host: &Inner, reply: &mut Value) {
    let Some(rows) = reply.pointer_mut("/result/sessions").and_then(Value::as_array_mut) else {
        return;
    };
    for row in rows {
        if row.get("id").and_then(Value::as_str).is_some_and(|id| host.active.contains_key(id)) {
            row["busy"] = json!(true);
        }
    }
}

pub(super) fn serve(
    request: Request,
    app: &AppHandle,
    inner: &Arc<Mutex<Inner>>,
) -> Result<Value, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    mcp_access::dispatch(
        &dir,
        &request.token,
        &request.action,
        &request.input,
        |client| {
            let windows = crate::window::workspace_windows(app);
            let labels: Vec<_> = windows.iter().map(|window| window.label()).collect();
            let id = uuid::Uuid::new_v4().to_string();
            let (tx, rx) = mpsc::channel();
            let window = {
                let mut host = inner.lock().map_err(|_| "Control service unavailable")?;
                let window = executor(&host, &request.input, &labels)?;
                if host.pending.len() >= 24 {
                    return Err("Too many pending control requests".into());
                }
                host.pending.insert(
                    id.clone(),
                    Pending {
                        window: window.clone(),
                        reply: tx,
                    },
                );
                window
            };
            let event = Event {
                id: id.clone(),
                namespace: "mcp".into(),
                session_id: client.id.clone(),
                request_id: request.request_id.clone(),
                action: request.action.clone(),
                input: request.input.clone(),
                mcp_caller: Some(client.into()),
            };
            let mut result = if app
                .emit_to(window.as_str(), "monocode-control-request", event)
                .is_err()
            {
                Err("MonoCode executor is unavailable".into())
            } else {
                rx.recv_timeout(Duration::from_secs(35))
                    .map_err(|_| mcp_access::REQUEST_TIMEOUT.into())
            };
            if let Ok(mut host) = inner.lock() {
                host.pending.remove(&id);
                if request.action == "sessions.list" {
                    if let Ok(reply) = &mut result {
                        mark_active(&host, reply);
                    }
                }
            }
            result
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secondary_turn_owns_targeted_calls_and_is_busy_in_main_list() {
        let mut host = Inner::default();
        host.active.insert("s1".into(), ActiveTurn {
            window: "secondary".into(), cwd: "/repo".into(), app_allowed: false,
        });
        let windows = ["main", "secondary"];
        let input = json!({"sessionId": " s1 "});
        assert_eq!(executor(&host, &input, &windows).unwrap(), "secondary");
        assert!(executor(&host, &input, &["main"]).is_err());
        assert_eq!(executor(&host, &json!({}), &windows).unwrap(), "main");
        let mut reply = json!({"result": {"sessions": [
            {"id": "s1", "busy": false}, {"id": "s2", "busy": false}
        ]}});
        mark_active(&host, &mut reply);
        assert_eq!(reply["result"]["sessions"][0]["busy"], true);
        assert_eq!(reply["result"]["sessions"][1]["busy"], false);
    }
}
