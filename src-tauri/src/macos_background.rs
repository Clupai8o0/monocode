//! Suppress application activation: while constructing a hidden window, or for
//! a whole smoke run. Do not change Dock policy or reactivate another application.
use objc2::encode::Encode;
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{ffi, msg_send, sel, MainThreadMarker};
use objc2_app_kit::NSApplication;
use std::cell::{Cell, RefCell};
use std::ffi::CString;

thread_local! {
    static SUPPRESS: Cell<usize> = const { Cell::new(0) };
    static GUARDED: RefCell<Vec<&'static AnyClass>> = const { RefCell::new(Vec::new()) };
}

/// The class in this object's chain that carries the overrides below.
fn guarded_class(object: &AnyObject) -> Option<&'static AnyClass> {
    let mut class = Some(object.class());
    while let Some(current) = class {
        if GUARDED.with_borrow(|guarded| guarded.contains(&current)) {
            return Some(current);
        }
        class = current.superclass();
    }
    None
}

fn original_class(object: &AnyObject) -> &'static AnyClass {
    guarded_class(object)
        .and_then(AnyClass::superclass)
        .expect("original application class missing")
}

extern "C-unwind" fn activate(object: &AnyObject, _: Sel) {
    if SUPPRESS.with(Cell::get) == 0 {
        unsafe {
            let _: () = msg_send![super(object, original_class(object)), activate];
        }
    }
}
extern "C-unwind" fn activate_others(object: &AnyObject, _: Sel, flag: Bool) {
    if SUPPRESS.with(Cell::get) == 0 {
        unsafe {
            let _: () =
                msg_send![super(object, original_class(object)), activateIgnoringOtherApps: flag];
        }
    }
}

/// Adds the overrides to the application's own class. The object must keep that
/// class: Tao's `sendEvent:` calls the superclass of whatever class the object
/// has, so swapping in a subclass makes it call itself until the stack runs out.
fn install_guard(object: &AnyObject) -> Result<(), String> {
    if guarded_class(object).is_some() {
        return Ok(());
    }
    let class = object.class();
    let parent = class
        .superclass()
        .ok_or("Could not prepare background window activation guard.")?;
    let flag_types =
        CString::new(format!("v@:{}", Bool::ENCODING)).map_err(|error| error.to_string())?;
    // SAFETY: both functions have the signature their selector and types name.
    let methods: [(Sel, Imp, &std::ffi::CStr); 2] = unsafe {
        [
            (
                sel!(activate),
                std::mem::transmute::<extern "C-unwind" fn(&AnyObject, Sel), Imp>(activate),
                c"v@:",
            ),
            (
                sel!(activateIgnoringOtherApps:),
                std::mem::transmute::<extern "C-unwind" fn(&AnyObject, Sel, Bool), Imp>(
                    activate_others,
                ),
                &flag_types,
            ),
        ]
    };
    // Listed first: an override that is already in place must find its parent.
    GUARDED.with_borrow_mut(|guarded| guarded.push(class));
    for (selector, function, types) in methods {
        // macOS 13 has no plain `activate`.
        if parent.instance_method(selector).is_none() {
            continue;
        }
        // SAFETY: a registered class, on the main thread. This only adds an
        // override; it never replaces a method the class already has itself.
        let added = unsafe {
            ffi::class_addMethod(
                (class as *const AnyClass).cast_mut(),
                selector,
                function,
                types.as_ptr(),
            )
        };
        if !added.as_bool() {
            GUARDED.with_borrow_mut(|guarded| guarded.retain(|listed| *listed != class));
            return Err("The application class already overrides activation.".into());
        }
    }
    Ok(())
}

struct RestoreSuppression;
impl Drop for RestoreSuppression {
    fn drop(&mut self) {
        SUPPRESS.with(|depth| depth.set(depth.get() - 1));
    }
}

fn guarded<T>(object: &AnyObject, run: impl FnOnce() -> T) -> Result<T, String> {
    install_guard(object)?;
    SUPPRESS.with(|depth| depth.set(depth.get() + 1));
    let _restore = RestoreSuppression;
    Ok(run())
}

/// For smoke runs on a Mac someone is using: the app never comes to the front by
/// itself for the rest of the process. Tao and Wry both activate at launch, so
/// call this on the main thread after the app is built and before it runs.
///
/// AppKit activates at launch too, without the two public methods above, and
/// gets its way whenever nobody has just typed or clicked. Every activation the
/// app asks for ends in `_activateWithInfo:`. It is private, so this is for
/// debug builds only.
#[cfg(debug_assertions)]
pub fn never_activate() -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("The app must be set up on the main thread.")?;
    let app = NSApplication::sharedApplication(mtm);
    install_guard(app.as_ref())?;
    SUPPRESS.with(|depth| depth.set(depth.get() + 1));
    refuse_activation(app.as_ref())
}

#[cfg(debug_assertions)]
extern "C-unwind" fn stay_back(_: &AnyObject, _: Sel, _: *mut AnyObject) {}

#[cfg(debug_assertions)]
fn refuse_activation(app: &AnyObject) -> Result<(), String> {
    let class = app.class();
    let selector = sel!(_activateWithInfo:);
    let types = c"v@:@";
    let known = class.instance_method(selector).is_some_and(|method| {
        // SAFETY: a live method; the runtime owns the returned string. Digits
        // are stack offsets, which differ between processors.
        let encoding = unsafe { std::ffi::CStr::from_ptr(ffi::method_getTypeEncoding(method)) };
        let mut shape = encoding.to_bytes().to_vec();
        shape.retain(|byte| !byte.is_ascii_digit());
        shape == types.to_bytes()
    });
    if !known {
        return Err("This macOS brings new apps forward in a way this build does not know.".into());
    }
    // SAFETY: a registered class, on the main thread, and the function has the
    // signature just checked.
    let added = unsafe {
        ffi::class_addMethod(
            (class as *const AnyClass).cast_mut(),
            selector,
            std::mem::transmute::<extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject), Imp>(
                stay_back,
            ),
            types.as_ptr(),
        )
    };
    if added.as_bool() {
        Ok(())
    } else {
        Err("The application class already overrides activation.".into())
    }
}

/// Call only on the main thread and keep the closure synchronous. The original
/// activation behavior is restored before any later user interaction or reveal.
pub fn without_activation<T>(run: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let mtm =
        MainThreadMarker::new().ok_or("Background windows must be created on the main thread.")?;
    let app = NSApplication::sharedApplication(mtm);
    guarded(app.as_ref(), run)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::runtime::ClassBuilder;
    use objc2::{msg_send, ClassType};
    use objc2_foundation::NSObject;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static ACTIVATIONS: AtomicUsize = AtomicUsize::new(0);
    extern "C" fn activated(_: &AnyObject, _: Sel) {
        ACTIVATIONS.fetch_add(1, Ordering::SeqCst);
    }
    extern "C" fn activated_others(_: &AnyObject, _: Sel, _: Bool) {
        ACTIVATIONS.fetch_add(1, Ordering::SeqCst);
    }
    // Same shape as Tao's application: a subclass that sends events to the
    // superclass of whatever class the object has.
    extern "C" fn send_event(object: &AnyObject, _: Sel) {
        unsafe {
            let parent: &AnyClass = msg_send![object, superclass];
            let _: () = msg_send![super(object, parent), testSendEvent];
        }
    }
    static EVENTS: AtomicUsize = AtomicUsize::new(0);
    extern "C" fn sent_event(_: &AnyObject, _: Sel) {
        EVENTS.fetch_add(1, Ordering::SeqCst);
    }

    #[test]
    fn suppresses_both_activation_paths_and_restores_after_error_and_panic() {
        // Test against a private Objective-C object, never the user's app or clipboard.
        let mut base =
            ClassBuilder::new(c"MonoCodeActivationGuardTestBase", NSObject::class()).unwrap();
        unsafe {
            base.add_method(sel!(activate), activated as extern "C" fn(_, _));
            base.add_method(
                sel!(activateIgnoringOtherApps:),
                activated_others as extern "C" fn(_, _, _),
            );
            base.add_method(sel!(testSendEvent), sent_event as extern "C" fn(_, _));
        }
        let base = base.register();
        let mut builder = ClassBuilder::new(c"MonoCodeActivationGuardTest", base).unwrap();
        unsafe {
            builder.add_method(sel!(testSendEvent), send_event as extern "C" fn(_, _));
        }
        let app_class = builder.register();
        let object: objc2::rc::Retained<AnyObject> = unsafe { msg_send![app_class, new] };
        let activate_both = || unsafe {
            let _: () = msg_send![&*object, activate];
            let _: () = msg_send![&*object, activateIgnoringOtherApps: Bool::YES];
        };

        let failure: Result<(), &str> = guarded(&object, || {
            activate_both();
            Err("build failed")
        })
        .unwrap();
        assert!(failure.is_err());
        assert_eq!(ACTIVATIONS.load(Ordering::SeqCst), 0);

        // The object keeps its class, so an event still reaches the parent once.
        assert_eq!(object.class(), app_class);
        unsafe {
            let _: () = msg_send![&*object, testSendEvent];
        }
        assert_eq!(EVENTS.load(Ordering::SeqCst), 1);

        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = guarded(&object, || panic!("builder panic"));
        }));
        activate_both();
        assert_eq!(ACTIVATIONS.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn refuses_a_class_that_has_its_own_activation() {
        let mut builder =
            ClassBuilder::new(c"MonoCodeActivationOwnTest", activation_parent()).unwrap();
        unsafe {
            builder.add_method(sel!(activate), activated as extern "C" fn(_, _));
        }
        let class = builder.register();
        let object: objc2::rc::Retained<AnyObject> = unsafe { msg_send![class, new] };
        assert!(install_guard(&object).is_err());
    }

    fn activation_parent() -> &'static AnyClass {
        let mut parent =
            ClassBuilder::new(c"MonoCodeActivationOwnTestBase", NSObject::class()).unwrap();
        unsafe {
            parent.add_method(sel!(activate), activated as extern "C" fn(_, _));
        }
        parent.register()
    }
}
