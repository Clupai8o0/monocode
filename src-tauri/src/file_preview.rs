use std::{
    collections::VecDeque,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::http::Response;
use tauri::{AppHandle, Manager, State};

const MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Default)]
pub struct FilePreviews(Mutex<VecDeque<Entry>>);

#[derive(Clone)]
struct Entry {
    id: String,
    source: Arc<str>,
    root: Option<PathBuf>,
    page_path: PathBuf,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreviewPage {
    pub id: String,
    pub url_path: String,
    pub local_assets: bool,
}

impl FilePreviews {
    pub fn open(&self, source: String, path: &str, cwd: &str) -> Result<FilePreviewPage, String> {
        if source.len() > MAX_BYTES {
            return Err("HTML preview source exceeds 16 MiB".into());
        }
        let path = Path::new(path);
        let local = (|| {
            if !path.is_absolute() || !Path::new(cwd).is_absolute() || !path.exists() {
                return None;
            }
            let root = std::fs::canonicalize(cwd).ok()?;
            if !root.is_dir() {
                return None;
            }
            let parent = std::fs::canonicalize(path.parent()?).ok()?;
            let relative = parent.strip_prefix(&root).ok()?.join(path.file_name()?);
            Some((root, relative))
        })();
        let (root, page_path) = match local {
            Some((root, relative)) => (Some(root), relative),
            None => (
                None,
                PathBuf::from(
                    path.file_name()
                        .unwrap_or_else(|| std::ffi::OsStr::new("index.html")),
                ),
            ),
        };
        let id = uuid::Uuid::new_v4().simple().to_string();
        let encoded = page_path
            .iter()
            .map(|part| encode_segment(&part.to_string_lossy()))
            .collect::<Vec<_>>()
            .join("/");
        let page = FilePreviewPage {
            url_path: format!("file-preview/{id}/{encoded}"),
            local_assets: root.is_some(),
            id: id.clone(),
        };
        let entry = Entry {
            id,
            source: source.into(),
            root,
            page_path,
        };
        let mut entries = self
            .0
            .lock()
            .map_err(|_| "File preview state unavailable")?;
        if entries.len() == 8 {
            entries.pop_front();
        }
        entries.push_back(entry);
        Ok(page)
    }

    pub fn close(&self, id: &str) {
        if let Ok(mut entries) = self.0.lock() {
            entries.retain(|entry| entry.id != id);
        }
    }

    pub fn respond(&self, method: &str, uri_path: &str) -> Response<Vec<u8>> {
        let location = uri_path
            .strip_prefix("/file-preview/")
            .and_then(|path| path.split_once('/'));
        // Clone only the shared source handle; do not hold the store lock during disk IO.
        let entry = location.and_then(|(id, _)| {
            self.0
                .lock()
                .ok()
                .and_then(|entries| entries.iter().find(|entry| entry.id == id).cloned())
        });
        if method != "GET" {
            let base = entry
                .as_ref()
                .filter(|entry| entry.root.is_some())
                .map(|entry| entry.id.as_str());
            return response(405, "text/plain", Vec::new(), base);
        }
        let Some((entry, (_, rest))) = entry.zip(location) else {
            return response(404, "text/plain", Vec::new(), None);
        };
        let reply = |status, mime, body| {
            response(
                status,
                mime,
                body,
                entry.root.as_ref().map(|_| entry.id.as_str()),
            )
        };
        let Some(relative) = decode_relative(rest) else {
            return reply(404, "text/plain", Vec::new());
        };
        if relative == entry.page_path {
            return reply(
                200,
                "text/html; charset=utf-8",
                entry.source.as_bytes().to_vec(),
            );
        }
        let Some((root, mime)) = entry.root.as_ref().zip(asset_mime(&relative)) else {
            return reply(404, "text/plain", Vec::new());
        };
        let path = root.join(relative);
        let Some(file) = open_asset(&path) else {
            return reply(404, "text/plain", Vec::new());
        };
        let metadata = match file.metadata() {
            Ok(metadata) if metadata.is_file() => metadata,
            _ => return reply(404, "text/plain", Vec::new()),
        };
        if metadata.len() > MAX_BYTES as u64 {
            return reply(413, "text/plain", Vec::new());
        }
        let mut body = Vec::new();
        let read = file.take(MAX_BYTES as u64 + 1).read_to_end(&mut body);
        if read.is_err() {
            return reply(404, "text/plain", Vec::new());
        }
        if body.len() > MAX_BYTES {
            return reply(413, "text/plain", Vec::new());
        }
        reply(200, mime, body)
    }
}

// Walk the canonical absolute path one component at a time, pinning each
// directory. A swapped parent or leaf cannot redirect the next open.
#[cfg(unix)]
fn open_asset(path: &Path) -> Option<std::fs::File> {
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Component;

    let mut parts = path.components().peekable();
    if parts.next()? != Component::RootDir {
        return None;
    }
    let mut file = std::fs::File::open("/").ok()?;
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return None;
        };
        let name = std::ffi::CString::new(name.as_bytes()).ok()?;
        let mut flags = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK;
        if parts.peek().is_some() {
            flags |= libc::O_DIRECTORY;
        }
        // SAFETY: file and name live through openat. A successful call
        // returns a new descriptor whose ownership passes to File once.
        let fd = unsafe { libc::openat(file.as_raw_fd(), name.as_ptr(), flags) };
        if fd < 0 {
            return None;
        }
        file = unsafe { std::fs::File::from_raw_fd(fd) };
    }
    Some(file)
}

#[cfg(windows)]
fn open_asset(path: &Path) -> Option<std::fs::File> {
    use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        GetFinalPathNameByHandleW, FILE_FLAG_OPEN_REPARSE_POINT,
    };

    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .ok()?;
    // Check the opened handle, including junctions in ancestor directories.
    let expected: Vec<_> = path.as_os_str().encode_wide().collect();
    let mut actual = vec![0; expected.len() + 1];
    // SAFETY: the handle stays open and the buffer has the supplied capacity.
    let len = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), actual.as_mut_ptr(), actual.len() as u32, 0)
    } as usize;
    (len == expected.len() && actual[..len] == expected).then_some(file)
}

#[tauri::command]
pub fn file_preview_open(
    previews: State<'_, FilePreviews>,
    source: String,
    path: String,
    cwd: String,
) -> Result<FilePreviewPage, String> {
    previews.open(source, &path, &cwd)
}

#[tauri::command]
pub fn file_preview_close(previews: State<'_, FilePreviews>, id: String) {
    previews.close(&id);
}

pub fn serve<R: tauri::Runtime>(
    app: &AppHandle<R>,
    request: &tauri::http::Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    match app.try_state::<FilePreviews>() {
        Some(previews) => previews.respond(request.method().as_str(), request.uri().path()),
        None => response(
            if request.method() == tauri::http::Method::GET {
                404
            } else {
                405
            },
            "text/plain",
            Vec::new(),
            None,
        ),
    }
}

fn encode_segment(segment: &str) -> String {
    use std::fmt::Write;
    let mut encoded = String::new();
    for byte in segment.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            encoded.push(byte as char);
        } else {
            write!(encoded, "%{byte:02X}").unwrap();
        }
    }
    encoded
}

fn decode_relative(rest: &str) -> Option<PathBuf> {
    let mut relative = PathBuf::new();
    let segments: Vec<&str> = rest.split('/').collect();
    for (index, segment) in segments.iter().enumerate() {
        let last = index + 1 == segments.len();
        let mut decoded = Vec::with_capacity(segment.len());
        let mut bytes = segment.bytes();
        while let Some(byte) = bytes.next() {
            decoded.push(if byte == b'%' {
                let high = (bytes.next()? as char).to_digit(16)?;
                let low = (bytes.next()? as char).to_digit(16)?;
                (high * 16 + low) as u8
            } else {
                byte
            });
        }
        let segment = std::str::from_utf8(&decoded).ok()?;
        let drive =
            segment.as_bytes().get(1) == Some(&b':') && segment.as_bytes()[0].is_ascii_alphabetic();
        if segment == ".." {
            if !relative.pop() {
                return None;
            }
        } else if segment.is_empty()
            || segment == "."
            // Dot-files (`.env`) never; dot-folders only for pages agents
            // keep there (`.claude/proof/x.html`), never git's own store.
            || (last && segment.starts_with('.'))
            || segment.eq_ignore_ascii_case(".git")
            || segment.contains(['/', '\\', '\0'])
            || drive
            || (cfg!(windows) && segment.contains(':'))
        {
            return None;
        } else {
            relative.push(segment);
        }
    }
    Some(relative)
}

fn asset_mime(path: &Path) -> Option<&'static str> {
    Some(
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "css" => "text/css",
            "js" | "mjs" => "text/javascript",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "avif" => "image/avif",
            "svg" => "image/svg+xml",
            "ico" => "image/x-icon",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            "ttf" => "font/ttf",
            "otf" => "font/otf",
            "mp4" | "m4v" => "video/mp4",
            "webm" => "video/webm",
            "mov" => "video/quicktime",
            "mp3" => "audio/mpeg",
            "m4a" => "audio/mp4",
            "ogg" => "audio/ogg",
            "wav" => "audio/wav",
            _ => return None,
        },
    )
}

fn response(status: u16, mime: &str, body: Vec<u8>, id: Option<&str>) -> Response<Vec<u8>> {
    let base = id.map(|id| format!("monoartifact://localhost/file-preview/{id}/ http://monoartifact.localhost/file-preview/{id}/")).unwrap_or_default();
    let csp = format!("sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' {base}; style-src 'unsafe-inline' {base}; img-src data: blob: {base}; font-src data: {base}; media-src data: blob: {base}; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'");
    Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("Content-Security-Policy", csp)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        // The frame has an opaque origin, so module scripts and web fonts are
        // cross-origin loads; the id in the URL is what guards the files.
        .header("Access-Control-Allow-Origin", "*")
        .body(body)
        .expect("valid file preview response headers")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("monocode-preview-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(root.join("pages/img")).unwrap();
            fs::write(root.join("pages/index.html"), "disk source").unwrap();
            Self(fs::canonicalize(root).unwrap())
        }

        fn open(&self, previews: &FilePreviews) -> FilePreviewPage {
            previews
                .open(
                    "draft source".into(),
                    self.0.join("pages/index.html").to_str().unwrap(),
                    self.0.to_str().unwrap(),
                )
                .unwrap()
        }

        fn write(&self, relative: &str, bytes: &[u8]) {
            let path = self.0.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn page_url(page: &FilePreviewPage) -> String {
        format!("/{}", page.url_path)
    }

    fn asset_url(page: &FilePreviewPage, relative: &str) -> String {
        format!("/file-preview/{}/{relative}", page.id)
    }

    fn assert_headers(response: &Response<Vec<u8>>) -> &str {
        assert_eq!(response.headers()["Cache-Control"], "no-store");
        assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
        assert_eq!(response.headers()["Referrer-Policy"], "no-referrer");
        assert_eq!(response.headers()["Access-Control-Allow-Origin"], "*");
        let csp = response.headers()["Content-Security-Policy"]
            .to_str()
            .unwrap();
        assert!(csp.starts_with("sandbox allow-scripts;"));
        assert!(csp.contains("connect-src 'none'"));
        assert!(!csp.contains("allow-same-origin"));
        assert!(!csp.contains("https:"));
        csp
    }

    #[test]
    fn pages_in_dot_folders_serve_with_their_assets_but_not_git_or_dot_files() {
        let fixture = Fixture::new();
        fixture.write(".claude/proof/report.html", b"disk");
        fixture.write(".claude/proof/shot.png", b"png");
        fixture.write(".claude/proof/.secret.js", b"secret");
        fixture.write(".git/hooks/x.js", b"secret");
        let previews = FilePreviews::default();
        let page = previews
            .open(
                "draft".into(),
                fixture
                    .0
                    .join(".claude/proof/report.html")
                    .to_str()
                    .unwrap(),
                fixture.0.to_str().unwrap(),
            )
            .unwrap();
        assert_eq!(previews.respond("GET", &page_url(&page)).status(), 200);
        let asset = |rel: &str| previews.respond("GET", &asset_url(&page, rel)).status();
        assert_eq!(asset(".claude/proof/shot.png"), 200);
        assert_eq!(asset(".claude/proof/.secret.js"), 404);
        assert_eq!(asset(".git/hooks/x.js"), 404);
        assert_eq!(asset(".GIT/hooks/x.js"), 404);
        assert_eq!(asset(".claude/./proof/shot.png"), 404);
    }

    #[test]
    fn serves_draft_with_id_scoped_csp() {
        let fixture = Fixture::new();
        let previews = FilePreviews::default();
        let page = fixture.open(&previews);
        assert!(page.local_assets);
        assert_eq!(page.id.len(), 32);
        assert!(page.id.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(
            page.url_path,
            format!("file-preview/{}/pages/index.html", page.id)
        );
        let response = previews.respond("GET", &page_url(&page));
        assert_eq!(response.status(), 200);
        assert_eq!(response.body(), b"draft source");
        assert_eq!(
            response.headers()["Content-Type"],
            "text/html; charset=utf-8"
        );
        let csp = assert_headers(&response);
        assert!(csp.contains(&format!(
            "monoartifact://localhost/file-preview/{}/",
            page.id
        )));
        assert!(csp.contains(&format!(
            "http://monoartifact.localhost/file-preview/{}/",
            page.id
        )));
        let json = serde_json::to_value(&page).unwrap();
        assert_eq!(json["urlPath"], page.url_path);
        assert_eq!(json["localAssets"], true);
    }

    #[test]
    fn serves_relative_assets_and_normalizes_parent_segments() {
        let fixture = Fixture::new();
        fixture.write("pages/img/a.png", b"image");
        fixture.write("shared/s.css", b"body{}");
        let previews = FilePreviews::default();
        let page = fixture.open(&previews);
        for (relative, mime, body) in [
            ("pages/img/a.png", "image/png", b"image".as_slice()),
            ("pages/../shared/s.css", "text/css", b"body{}".as_slice()),
            (
                "pages/%2e%2e/shared/s.css",
                "text/css",
                b"body{}".as_slice(),
            ),
        ] {
            let response = previews.respond("GET", &asset_url(&page, relative));
            assert_eq!(response.status(), 200, "{relative}");
            assert_eq!(response.headers()["Content-Type"], mime);
            assert_eq!(response.body(), body);
            assert_headers(&response);
        }
        let response = previews.respond("GET", &asset_url(&page, "pages/img/../index.html"));
        assert_eq!(response.body(), b"draft source");
    }

    #[test]
    fn rejects_secrets_malformed_paths_and_root_escape() {
        let fixture = Fixture::new();
        let outside = Fixture::new();
        fixture.write(".env", b"secret");
        fixture.write(".git/config", b"secret");
        fixture.write("a.json", b"secret");
        fixture.write("a/b.css", b"body{}");
        outside.write("outside.png", b"outside");
        let previews = FilePreviews::default();
        let page = fixture.open(&previews);
        let absolute = outside
            .0
            .join("outside.png")
            .to_str()
            .unwrap()
            .replace('/', "%2F");
        for relative in [
            ".env",
            ".git/config",
            "%2eenv",
            "a.json",
            "a//b.css",
            "a%5Cb.css",
            "a\\b.css",
            "a%00.css",
            "%2e%2e/x.css",
            "pages/../../outside.png",
            "../../outside.png",
            "/outside.png",
            "C:/outside.png",
            "C%3A/outside.png",
            "a/%2fb.css",
            "a/./b.css",
            "a/%FF.css",
            "a/%GG.css",
            "a/%.css",
            "",
            &absolute,
        ] {
            let response = previews.respond("GET", &asset_url(&page, relative));
            assert_eq!(response.status(), 404, "{relative}");
            assert_headers(&response);
        }
    }

    #[cfg(unix)]
    #[test]
    fn opened_asset_cannot_be_redirected_by_swapping_a_parent_or_leaf() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let outside = Fixture::new();
        fixture.write("pages/style.css", b"inside");
        outside.write("style.css", b"outside");
        let path = fixture.0.join("pages/style.css");
        let mut opened = open_asset(&path).unwrap();
        fs::remove_file(&path).unwrap();
        symlink(outside.0.join("style.css"), &path).unwrap();
        assert!(open_asset(&path).is_none());
        fs::rename(fixture.0.join("pages"), fixture.0.join("old")).unwrap();
        symlink(&outside.0, fixture.0.join("pages")).unwrap();
        assert!(open_asset(&path).is_none());
        let mut body = Vec::new();
        opened.read_to_end(&mut body).unwrap();
        assert_eq!(body, b"inside");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_files_and_folders() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let outside = Fixture::new();
        outside.write("secret.css", b"secret");
        fixture.write("inside.css", b"inside");
        symlink(outside.0.join("secret.css"), fixture.0.join("leak.css")).unwrap();
        symlink(&outside.0, fixture.0.join("leak")).unwrap();
        symlink(fixture.0.join("inside.css"), fixture.0.join("alias.css")).unwrap();
        let previews = FilePreviews::default();
        let page = fixture.open(&previews);
        for relative in ["leak.css", "leak/secret.css", "alias.css"] {
            let response = previews.respond("GET", &asset_url(&page, relative));
            assert_eq!(response.status(), 404, "{relative}");
            assert_headers(&response);
        }
    }

    #[test]
    fn outside_remote_missing_and_relative_pages_have_no_assets() {
        let fixture = Fixture::new();
        let outside = Fixture::new();
        outside.write("a.css", b"outside");
        let previews = FilePreviews::default();
        let outside_page = outside.0.join("pages/index.html");
        let local_page = fixture.0.join("pages/index.html");
        let missing_page = fixture.0.join("missing.html");
        let missing_root = fixture.0.join("missing");
        for (path, cwd) in [
            (outside_page.to_str().unwrap(), fixture.0.to_str().unwrap()),
            ("ssh://host/project/index.html", "ssh://host/project"),
            ("pages/index.html", fixture.0.to_str().unwrap()),
            (local_page.to_str().unwrap(), "relative/root"),
            (missing_page.to_str().unwrap(), fixture.0.to_str().unwrap()),
            (local_page.to_str().unwrap(), missing_root.to_str().unwrap()),
        ] {
            let page = previews.open("draft".into(), path, cwd).unwrap();
            assert!(!page.local_assets, "{path}, {cwd}");
            let response = previews.respond("GET", &page_url(&page));
            assert_eq!(response.status(), 200);
            assert_eq!(response.body(), b"draft");
            let csp = assert_headers(&response);
            assert!(!csp.contains("monoartifact"));
            let asset = previews.respond("GET", &asset_url(&page, "a.css"));
            assert_eq!(asset.status(), 404);
            assert!(!assert_headers(&asset).contains("monoartifact"));
        }
    }

    #[test]
    fn evicts_oldest_and_close_is_idempotent() {
        let fixture = Fixture::new();
        let previews = FilePreviews::default();
        let pages: Vec<_> = (0..9).map(|_| fixture.open(&previews)).collect();
        assert_ne!(pages[0].id, pages[1].id);
        assert_eq!(previews.respond("GET", &page_url(&pages[0])).status(), 404);
        for page in &pages[1..] {
            assert_eq!(previews.respond("GET", &page_url(page)).status(), 200);
        }
        previews.close(&pages[1].id);
        previews.close(&pages[1].id);
        previews.close("unknown");
        let response = previews.respond("GET", &page_url(&pages[1]));
        assert_eq!(response.status(), 404);
        assert_headers(&response);
    }

    #[test]
    fn rejects_unknown_ids_and_non_get_methods_with_headers() {
        let fixture = Fixture::new();
        let previews = FilePreviews::default();
        let page = fixture.open(&previews);
        for (method, path, status) in [
            ("GET", "/file-preview/unknown/index.html", 404),
            ("GET", "/file-preview/", 404),
            ("GET", "/other", 404),
            ("POST", page_url(&page).as_str(), 405),
            ("HEAD", page_url(&page).as_str(), 405),
            ("POST", "/file-preview/unknown/index.html", 405),
        ] {
            let response = previews.respond(method, path);
            assert_eq!(response.status(), status);
            assert_headers(&response);
        }
    }

    #[test]
    fn enforces_source_and_asset_size_limits() {
        let fixture = Fixture::new();
        let previews = FilePreviews::default();
        assert!(previews.open("x".repeat(MAX_BYTES + 1), "", "").is_err());
        let page = fixture.open(&previews);
        let file = fs::File::create(fixture.0.join("large.png")).unwrap();
        file.set_len(MAX_BYTES as u64 + 1).unwrap();
        let response = previews.respond("GET", &asset_url(&page, "large.png"));
        assert_eq!(response.status(), 413);
        assert_headers(&response);
        let boundary = previews.open("x".repeat(MAX_BYTES), "", "").unwrap();
        let response = previews.respond("GET", &page_url(&boundary));
        assert_eq!(response.status(), 200);
        assert_eq!(response.body().len(), MAX_BYTES);
        fs::create_dir(fixture.0.join("folder.css")).unwrap();
        assert_eq!(
            previews
                .respond("GET", &asset_url(&page, "folder.css"))
                .status(),
            404
        );
    }

    #[test]
    fn rooted_errors_keep_the_id_scoped_csp() {
        let fixture = Fixture::new();
        let previews = FilePreviews::default();
        let page = fixture.open(&previews);
        for (method, relative, status) in [
            ("POST", "pages/index.html", 405),
            ("HEAD", "pages/index.html", 405),
            ("GET", "missing.css", 404),
            ("GET", "../outside.css", 404),
        ] {
            let response = previews.respond(method, &asset_url(&page, relative));
            assert_eq!(response.status(), status);
            let csp = assert_headers(&response);
            assert!(
                csp.contains(&format!(
                    "monoartifact://localhost/file-preview/{}/",
                    page.id
                )),
                "{method} {relative}"
            );
            assert!(csp.contains(&format!(
                "http://monoartifact.localhost/file-preview/{}/",
                page.id
            )));
        }
    }

    #[cfg(unix)]
    #[test]
    fn unix_colons_round_trip_without_accepting_drive_paths() {
        let fixture = Fixture::new();
        fixture.write("report:final.html", b"disk");
        fixture.write("image:final.png", b"image");
        let previews = FilePreviews::default();
        let page = previews
            .open(
                "colon draft".into(),
                fixture.0.join("report:final.html").to_str().unwrap(),
                fixture.0.to_str().unwrap(),
            )
            .unwrap();
        let response = previews.respond("GET", &page_url(&page));
        assert_eq!(response.status(), 200);
        assert_eq!(response.body(), b"colon draft");
        let response = previews.respond("GET", &asset_url(&page, "image%3Afinal.png"));
        assert_eq!(response.status(), 200);
        assert_eq!(response.body(), b"image");
        for relative in ["C%3Aoutside.png", "pages/C%3Aoutside.png", "c:/outside.png"] {
            assert_eq!(
                previews
                    .respond("GET", &asset_url(&page, relative))
                    .status(),
                404
            );
        }
    }

    #[test]
    fn unicode_spaces_and_delimiters_round_trip() {
        let fixture = Fixture::new();
        fixture.write("my designs/日本語 #1%.html", b"disk");
        fixture.write("my designs/图 像.png", b"image");
        let previews = FilePreviews::default();
        let page = previews
            .open(
                "unicode draft".into(),
                fixture
                    .0
                    .join("my designs/日本語 #1%.html")
                    .to_str()
                    .unwrap(),
                fixture.0.to_str().unwrap(),
            )
            .unwrap();
        assert!(page
            .url_path
            .ends_with("my%20designs/%E6%97%A5%E6%9C%AC%E8%AA%9E%20%231%25.html"));
        let response = previews.respond("GET", &page_url(&page));
        assert_eq!(response.status(), 200);
        assert_eq!(response.body(), b"unicode draft");
        let response = previews.respond(
            "GET",
            &asset_url(&page, "my%20designs/%E5%9B%BE%20%E5%83%8F.png"),
        );
        assert_eq!(response.status(), 200);
        assert_eq!(response.body(), b"image");
        assert_eq!(response.headers()["Content-Type"], "image/png");
        let remote = previews
            .open("remote draft".into(), "ssh://host/my file é.html", "")
            .unwrap();
        assert!(remote.url_path.ends_with("my%20file%20%C3%A9.html"));
        assert_eq!(previews.respond("GET", &page_url(&remote)).status(), 200);
    }

    #[test]
    fn serves_only_allowlisted_extensions_with_correct_mimes() {
        let fixture = Fixture::new();
        let previews = FilePreviews::default();
        let page = fixture.open(&previews);
        for (extension, mime) in [
            ("css", "text/css"),
            ("js", "text/javascript"),
            ("mjs", "text/javascript"),
            ("png", "image/png"),
            ("jpg", "image/jpeg"),
            ("jpeg", "image/jpeg"),
            ("gif", "image/gif"),
            ("webp", "image/webp"),
            ("avif", "image/avif"),
            ("svg", "image/svg+xml"),
            ("ico", "image/x-icon"),
            ("woff", "font/woff"),
            ("woff2", "font/woff2"),
            ("ttf", "font/ttf"),
            ("otf", "font/otf"),
            ("mp4", "video/mp4"),
            ("m4v", "video/mp4"),
            ("webm", "video/webm"),
            ("mov", "video/quicktime"),
            ("mp3", "audio/mpeg"),
            ("m4a", "audio/mp4"),
            ("ogg", "audio/ogg"),
            ("wav", "audio/wav"),
        ] {
            let relative = format!("asset.{}", extension.to_ascii_uppercase());
            fixture.write(&relative, b"asset");
            let response = previews.respond("GET", &asset_url(&page, &relative));
            assert_eq!(response.status(), 200, "{extension}");
            assert_eq!(response.headers()["Content-Type"], mime, "{extension}");
        }
    }
}
