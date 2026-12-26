use block2::RcBlock;
use objc2::runtime::NSObjectProtocol;
use objc2::{msg_send, sel, AnyThread, MainThreadMarker};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_foundation::{NSDictionary, NSError};
use objc2_web_kit::WKWebView;
use std::cell::RefCell;
use std::time::Duration;
use tokio::sync::oneshot;

fn png(image: *mut NSImage, error: *mut NSError) -> Result<Vec<u8>, String> {
    let _main_thread = MainThreadMarker::new()
        .ok_or_else(|| "smoke snapshot completion must run on the main thread".to_string())?;
    // SAFETY: WebKit supplies nullable objects valid for the completion's lifetime.
    if let Some(error) = unsafe { error.as_ref() } {
        return Err(format!(
            "smoke snapshot failed: {}",
            error.localizedDescription()
        ));
    }
    // SAFETY: same callback lifetime guarantee as the NSError above.
    let image =
        unsafe { image.as_ref() }.ok_or_else(|| "smoke snapshot returned no image".to_string())?;
    let tiff = image
        .TIFFRepresentation()
        .ok_or_else(|| "smoke snapshot TIFF conversion failed".to_string())?;
    let bitmap = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff)
        .ok_or_else(|| "smoke snapshot bitmap conversion failed".to_string())?;
    // SAFETY: an empty properties dictionary has no incorrectly typed values.
    let data = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }
    .ok_or_else(|| "smoke snapshot PNG conversion failed".to_string())?;
    Ok(data.to_vec())
}

/// Debug builds only: this WebKit switch is private.
pub(super) fn ignore_occlusion(platform_webview: &tauri::webview::PlatformWebview) {
    // SAFETY: with_webview provides a live WKWebView on its main thread, and the
    // setter is only sent when this WebKit has it.
    unsafe {
        let webview = &*platform_webview.inner().cast::<WKWebView>();
        if webview.respondsToSelector(sel!(_setWindowOcclusionDetectionEnabled:)) {
            let _: () = msg_send![webview, _setWindowOcclusionDetectionEnabled: false];
            // WebKit may have called the page hidden already, and only looks again
            // when the view changes. Hiding and showing it makes it look.
            let _: () = msg_send![webview, setHidden: true];
            let _: () = msg_send![webview, setHidden: false];
        } else {
            eprintln!("[monocode] this WebKit stops drawing covered smoke windows");
        }
    }
}

pub(super) async fn capture(window: &tauri::WebviewWindow) -> Result<Vec<u8>, String> {
    let (sender, receiver) = oneshot::channel();
    // Tauri dispatches with_webview to the UI thread. Capture this window's
    // WKWebView rather than looking up a window label or taking a desktop image.
    window
        .with_webview(move |platform_webview| {
            let sender = RefCell::new(Some(sender));
            let completion = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                if let Some(sender) = sender.borrow_mut().take() {
                    if sender.send(png(image, error)).is_err() {
                        eprintln!("[monocode] smoke snapshot receiver closed");
                    }
                }
            });
            // SAFETY: with_webview provides the calling window's live WKWebView
            // on its main thread. WebKit copies the completion block until called.
            unsafe {
                let webview = &*platform_webview.inner().cast::<WKWebView>();
                webview.takeSnapshotWithConfiguration_completionHandler(None, &completion);
            }
        })
        .map_err(|error| format!("schedule smoke snapshot: {error}"))?;
    tokio::time::timeout(Duration::from_secs(10), receiver)
        .await
        .map_err(|_| "smoke snapshot timed out after 10 s".to_string())?
        .map_err(|error| format!("smoke snapshot completion dropped: {error}"))?
}
