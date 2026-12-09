use super::*;
use crate::mcp_access;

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
            // The main window when open, else any other workspace window.
            let windows = crate::window::workspace_windows(app);
            let window = windows
                .iter()
                .find(|window| window.label() == "main")
                .or_else(|| windows.first())
                .map(|window| window.label().to_string())
                .ok_or("MonoCode has no open window. Open MonoCode and retry.")?;
            let id = uuid::Uuid::new_v4().to_string();
            let (tx, rx) = mpsc::channel();
            {
                let mut host = inner.lock().map_err(|_| "Control service unavailable")?;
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
            }
            let event = Event {
                id: id.clone(),
                namespace: "mcp".into(),
                session_id: client.id.clone(),
                request_id: request.request_id.clone(),
                action: request.action.clone(),
                input: request.input.clone(),
                mcp_caller: Some(client.into()),
            };
            let result = if app
                .emit_to(window.as_str(), "monocode-control-request", event)
                .is_err()
            {
                Err("MonoCode executor is unavailable".into())
            } else {
                rx.recv_timeout(Duration::from_secs(35)).map_err(|_| {
                    "Control request timed out. Retry with the same request ID.".into()
                })
            };
            if let Ok(mut host) = inner.lock() {
                host.pending.remove(&id);
            }
            result
        },
    )
}
