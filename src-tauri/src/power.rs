use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager, State};

const EVENT: &str = "power://low-power-mode";

struct PowerValues {
    system: bool,
    smoke_override: Option<bool>,
}

impl PowerValues {
    fn new(system: bool) -> Self {
        Self {
            system,
            smoke_override: None,
        }
    }

    fn current(&self) -> bool {
        self.smoke_override.unwrap_or(self.system)
    }

    #[cfg(any(target_os = "macos", test))]
    fn set_system(&mut self, on: bool) -> bool {
        let previous = self.current();
        self.system = on;
        self.smoke_override = None;
        previous != on
    }

    fn set_smoke(&mut self, on: bool) -> bool {
        let previous = self.current();
        self.smoke_override = Some(on);
        previous != on
    }
}

pub struct PowerState(Mutex<PowerValues>);

impl PowerState {
    fn lock(&self) -> MutexGuard<'_, PowerValues> {
        match self.0.lock() {
            Ok(values) => values,
            Err(error) => {
                eprintln!("[power] recovering poisoned state lock: {error}");
                error.into_inner()
            }
        }
    }
}

#[tauri::command]
pub fn power_low_power_mode(state: State<'_, PowerState>) -> bool {
    state.lock().current()
}

fn emit_change(app: &AppHandle, on: bool, reason: &str) -> Result<(), String> {
    app.emit(EVENT, on).map_err(|error| {
        let message = format!("[power] failed to emit low power mode {on} ({reason}): {error}");
        eprintln!("{message}");
        message
    })?;
    eprintln!("[power] low power mode {on} ({reason})");
    Ok(())
}

#[tauri::command]
pub fn smoke_set_low_power_mode(
    app: AppHandle,
    _smoke_state: State<'_, crate::smoke::SmokeState>,
    power_state: State<'_, PowerState>,
    on: bool,
) -> Result<(), String> {
    if !crate::smoke::is_enabled(&app) {
        return Err("smoke commands need a debug smoke build".into());
    }
    // Keep the lock through emission so concurrent system and smoke changes
    // reach windows in the same order as updates to the command's value.
    let mut values = power_state.lock();
    if values.set_smoke(on) {
        emit_change(&app, on, "smoke")?;
    }
    Ok(())
}

pub fn install(app: &AppHandle) {
    if !app.manage(PowerState(Mutex::new(PowerValues::new(system_value())))) {
        eprintln!("[power] observer already installed");
        return;
    }
    #[cfg(target_os = "macos")]
    install_observer(app);
}

#[cfg(target_os = "macos")]
fn system_value() -> bool {
    objc2::available!(macos = 12.0)
        && objc2_foundation::NSProcessInfo::processInfo().isLowPowerModeEnabled()
}

#[cfg(not(target_os = "macos"))]
fn system_value() -> bool {
    false
}

#[cfg(target_os = "macos")]
fn system_changed(app: &AppHandle) {
    let state = app.state::<PowerState>();
    let mut values = state.lock();
    let on = system_value();
    if values.set_system(on) {
        // emit_change logs the failure; a notification has no caller to return it to.
        if let Err(error) = emit_change(app, on, "system") {
            crate::error_log::report_rust("power", &error);
        }
    }
}

#[cfg(target_os = "macos")]
fn install_observer(app: &AppHandle) {
    use block2::RcBlock;
    use objc2_foundation::{ns_string, NSNotification, NSNotificationCenter};
    use std::ptr::NonNull;

    if !objc2::available!(macos = 12.0) {
        return;
    }
    let handle = app.clone();
    let callback = RcBlock::new(move |_: NonNull<NSNotification>| system_changed(&handle));
    // Use the notification's verified raw name to avoid linking its macOS 12+
    // global symbol, which would prevent launch on older supported macOS versions.
    let name = ns_string!("NSProcessInfoPowerStateDidChangeNotification");
    // SAFETY: No object filter or operation queue imposes additional requirements.
    // The callback captures only a Send + Sync AppHandle and serializes state access.
    let observer = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(name),
            None,
            None,
            &callback,
        )
    };
    // The default center retains the callback; deliberately retain its token for
    // the entire app lifetime so the observer never stops receiving notifications.
    std::mem::forget(observer);
    // Cover a system change between the initial read and observer registration.
    system_changed(app);
}

#[cfg(test)]
mod tests {
    use super::PowerValues;

    #[test]
    fn unchanged_system_value_does_not_emit() {
        let mut values = PowerValues::new(false);
        assert!(!values.set_system(false));
        assert!(values.set_system(true));
        assert!(!values.set_system(true));
        assert!(values.set_system(false));
    }

    #[test]
    fn smoke_override_takes_precedence_in_both_directions() {
        for system in [false, true] {
            let mut values = PowerValues::new(system);
            assert_eq!(values.current(), system);
            assert!(values.set_smoke(!system));
            assert_eq!(values.current(), !system);
            assert_eq!(values.system, system);
            assert!(values.set_smoke(system));
            assert_eq!(values.current(), system);
        }
    }

    #[test]
    fn repeated_smoke_value_does_not_emit() {
        let mut values = PowerValues::new(false);
        assert!(!values.set_smoke(false));
        assert!(values.set_smoke(true));
        assert!(!values.set_smoke(true));
    }

    #[test]
    fn system_notification_restores_real_value_and_clears_override() {
        let mut values = PowerValues::new(false);
        assert!(values.set_smoke(true));
        assert!(values.set_system(false));
        assert!(!values.current());
        assert_eq!(values.smoke_override, None);
        assert!(!values.set_system(false));
    }

    #[test]
    fn system_change_matching_override_clears_it_without_duplicate_event() {
        let mut values = PowerValues::new(false);
        assert!(values.set_smoke(true));
        assert!(!values.set_system(true));
        assert!(values.system);
        assert_eq!(values.smoke_override, None);
        assert!(values.set_system(false));
        assert!(!values.current());
    }
}
