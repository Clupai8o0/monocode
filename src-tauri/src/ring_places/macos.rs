use super::{state, Fix, Permission, Permission::*, State};
use objc2::rc::Retained;
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, ClassType};
use objc2_core_location::{
    kCLLocationAccuracyHundredMeters, CLAuthorizationStatus as Auth, CLLocation, CLLocationManager,
    CLLocationManagerDelegate,
};
use objc2_foundation::{NSArray, NSError};

fn permission(manager: &CLLocationManager) -> Permission {
    // All manager calls and delegate callbacks run on the main thread.
    unsafe {
        if !CLLocationManager::locationServicesEnabled_class() {
            return Off;
        }
        match manager.authorizationStatus() {
            Auth::AuthorizedAlways | Auth::AuthorizedWhenInUse => Granted,
            Auth::NotDetermined => Prompt,
            _ => Denied,
        }
    }
}

// The mode can change while the one-shot request is queued on the main thread.
fn wanted(s: &State<'_>) -> bool {
    s.dir.is_some()
        && (s.config.wants_location() || s.add_requested.is_some_and(|t| t.elapsed().as_secs() < 10))
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "MonoCodeNextRingPlacesDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}
    unsafe impl CLLocationManagerDelegate for Delegate {
        #[unsafe(method(locationManager:didUpdateLocations:))]
        fn update(&self, _: &CLLocationManager, locations: &NSArray<CLLocation>) {
            if let Some(loc) = locations.lastObject() {
                let point = unsafe { loc.coordinate() };
                let accuracy = unsafe { loc.horizontalAccuracy() };
                let at = unsafe { loc.timestamp() }.timeIntervalSince1970() as u64;
                let mut s = state();
                if s.permission == Granted && accuracy >= 0. {
                    let fix = Fix { lat: point.latitude, lon: point.longitude, accuracy, at };
                    s.record(Granted, Some(fix));
                }
            }
        }

        #[unsafe(method(locationManager:didFailWithError:))]
        fn fail(&self, _: &CLLocationManager, error: &NSError) {
            let mut s = state();
            if error.code() != 0 && s.dir.is_some() {
                s.error = Some(error.localizedDescription().to_string());
                s.changed();
            }
        }

        #[unsafe(method(locationManagerDidChangeAuthorization:))]
        fn authorized(&self, manager: &CLLocationManager) {
            let p = permission(manager);
            let mut s = state();
            let newly_granted = p == Granted && s.permission != p;
            s.record(p, None);
            if newly_granted && wanted(&s) {
                drop(s);
                unsafe { manager.requestLocation() };
            }
        }
    }
);

pub(super) fn request() {
    // Keep both alive: CLLocationManager holds only a weak delegate reference.
    thread_local! {
        static SOURCE: (Retained<CLLocationManager>, Retained<Delegate>) = unsafe {
            let manager = CLLocationManager::new();
            let delegate: Retained<Delegate> = msg_send![Delegate::class(), new];
            manager.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            manager.setDesiredAccuracy(kCLLocationAccuracyHundredMeters);
            (manager, delegate)
        };
    }
    if wanted(&state()) {
        SOURCE.with(|(manager, _)| {
            let p = permission(manager);
            state().record(p, None);
            match p {
                Prompt => unsafe { manager.requestWhenInUseAuthorization() },
                Granted => unsafe { manager.requestLocation() },
                _ => {}
            }
        });
    }
}
