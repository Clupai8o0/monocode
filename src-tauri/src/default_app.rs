/// Launch Services may need to consult the disk, so look up the handler off the UI thread.
#[tauri::command(async)]
pub fn default_app_name(path: String) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::NSWorkspace;
        use objc2_foundation::{NSString, NSURL};

        let path = crate::fs::expand_home(&path);
        if !path.is_absolute() {
            return Ok(None);
        }
        Ok(objc2::rc::autoreleasepool(|_| {
            let file = NSURL::fileURLWithPath(&NSString::from_str(path.to_str()?));
            let app = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&file)?;
            let component = app.lastPathComponent()?.to_string();
            Some(app_name(&component).to_owned())
        }))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Ok(None)
    }
}

#[cfg(any(target_os = "macos", test))]
fn app_name(component: &str) -> &str {
    component.strip_suffix(".app").unwrap_or(component)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_only_the_final_bundle_suffix() {
        assert_eq!(app_name("Microsoft Excel.app"), "Microsoft Excel");
        assert_eq!(app_name("Example.app Beta.app"), "Example.app Beta");
        assert_eq!(app_name("Numbers"), "Numbers");
    }

    #[test]
    fn ignores_remote_paths() {
        assert_eq!(default_app_name("remote://host/data.csv".into()), Ok(None));
    }
}
