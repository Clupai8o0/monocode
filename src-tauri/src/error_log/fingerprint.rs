pub(super) fn fingerprint(where_: &str, message: &str) -> String {
    let mut masked = message.to_owned();
    for (pattern, replacement) in [
        (
            r#"(?:\b[A-Za-z]:[\\/]|(?:file|https?)://|~?/|\.{1,2}/|\b[\w.-]+[\\/])[^\s"'<>()\[\]{},;]+"#,
            "<path>",
        ),
        (
            r"(?i)\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b",
            "<id>",
        ),
        (r"(?i)\b(?:0x[0-9a-f]+|[0-9a-f]{8,})\b", "<id>"),
        (r"\d+", "<n>"),
    ] {
        if let Ok(regex) = regex::Regex::new(pattern) {
            masked = regex.replace_all(&masked, replacement).into_owned();
        }
    }
    let source = format!("{where_}\n{masked}\n");
    let hash = source.bytes().fold(0x811c9dc5u32, |hash, byte| {
        (hash ^ u32::from(byte)).wrapping_mul(0x01000193)
    });
    format!("{hash:08x}")
}
