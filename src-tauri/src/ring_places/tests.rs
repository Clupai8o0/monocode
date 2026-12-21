use super::*;

const FIX: Fix = Fix { lat: 0., lon: 0., accuracy: 30., at: 100 };

fn test_state(dir: &Path) -> State<'_> {
    State { dir: Some(dir), ..State::default() }
}

#[test]
fn decision_table() {
    let mut c = Config::default();
    let check = |c: &Config, fix, p, at, reason, ring| {
        let d = decide(c, fix, p, at);
        assert_eq!((d.reason, d.ring), (reason, ring));
    };
    check(&c, None, Denied, 0, "noPlaces", true);
    c.mode = Mode::Never;
    check(&c, None, Off, 0, "never", false);
    c.mode = Mode::Always;
    check(&c, None, Denied, 0, "always", true);
    c.mode = Mode::Places;
    c.add("Home".into(), None, FIX).unwrap();
    for p in [Denied, Off] {
        check(&c, Some(FIX), p, 100, "denied", true);
    }
    check(&c, None, Prompt, 100, "noFix", true);
    check(&c, Some(FIX), Granted, 1000, "atPlace", true);
    check(&c, Some(FIX), Granted, 1001, "noFix", true);
    c.places[0].lon = None;
    check(&c, Some(FIX), Granted, 100, "noPlaces", true);
}

#[test]
fn nearest_with_capped_slack() {
    let mut c = Config::default();
    c.add("A".into(), None, FIX).unwrap();
    for (metres, accuracy, expected) in [(175., 30., true), (181., 30., false), (251., 500., false)] {
        let f = Fix { lat: (metres / 6_371_000_f64).to_degrees(), accuracy, ..FIX };
        let d = decide(&c, Some(f), Granted, 100);
        assert_eq!(d.ring, expected);
        assert_eq!(d.reason, if expected { "atPlace" } else { "away" });
    }
    c.places[0].lat = Some(0.001);
    c.add("B".into(), None, FIX).unwrap();
    assert_eq!(decide(&c, Some(FIX), Granted, 100).place.as_deref(), Some("B"));
}

#[test]
fn config_round_trip() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    assert!(Config::load(dir).mode == Mode::Places);
    let config =
        json!({"places":[{"name":"A","address":"a","radius":1},{"name":"B","radius":2222},{"name":"C"}]});
    write(dir, "places.json", config).unwrap();
    let status = test_state(dir).change(|_| Ok(())).unwrap();
    assert!(!serde_json::to_string(&status).unwrap().contains("address"));
    let p = Config::load(dir).places;
    assert_eq!(p[0].address.as_deref(), Some("a"));
    assert_eq!([p[0].radius, p[1].radius, p[2].radius], [50., 2000., 150.]);
}

#[test]
fn broken_file_is_untouched() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("places.json");
    fs::write(&file, "{").unwrap();
    let mut s = test_state(tmp.path());
    assert_eq!(s.change(|_| Ok(())).err().unwrap(), BROKEN);
    assert!(s.config.broken);
    assert_eq!(fs::read_to_string(&file).unwrap(), "{");
    fs::write(&file, "{}").unwrap();
    assert!(s.change(|_| Ok(())).is_ok());
}

#[test]
fn shared_file_shape() {
    let tmp = tempfile::tempdir().unwrap();
    let d = decide(&Config::default(), None, Unknown, 42);
    publish(tmp.path(), &d, 42).unwrap();
    let text = fs::read_to_string(tmp.path().join("location.json")).unwrap();
    assert_eq!(text, r#"{"at":42,"place":null,"reason":"noPlaces","ring":true}"#);
}

#[test]
fn fake_requests() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("fix");
    assert_eq!(fake(&file), (Granted, None));
    fs::write(&file, r#"{"lat":1,"lon":2,"accuracy":3}"#).unwrap();
    let (permission, fix) = fake(&file);
    assert_eq!((permission, fix.unwrap().lon), (Granted, 2.));
    for permission in [Denied, Off, Prompt] {
        write(tmp.path(), "fix", json!({"permission":permission})).unwrap();
        assert_eq!(fake(&file), (permission, None));
    }
}

#[test]
fn add_replace_and_limit() {
    let mut c = Config::default();
    assert_eq!(clean_name(" ").unwrap_err(), "Give the place a name");
    assert_eq!(clean_name(&"é".repeat(41)).unwrap().chars().count(), 40);
    c.add(clean_name(" Home ").unwrap(), None, FIX).unwrap();
    for n in 1..20 {
        c.add(n.to_string(), None, FIX).unwrap();
    }
    c.add("home".into(), Some(5.), FIX).unwrap();
    assert_eq!((c.places.len(), c.places[0].radius), (20, 50.));
    assert_eq!(c.add("X".into(), None, FIX).unwrap_err(), "At most 20 places");
}

#[test]
fn polling_intervals() {
    let mut s = State::default();
    assert_eq!(s.next_poll(), Duration::MAX);
    s.config.add("A".into(), None, FIX).unwrap();
    assert!(s.next_poll().is_zero());
    s.last_poll = Some(Instant::now());
    assert!(!s.next_poll().is_zero());
    s.config.mode = Mode::Never;
    assert_eq!(s.next_poll(), Duration::MAX);
    assert_eq!(s.poll().as_secs(), 180);
    s.saving = true;
    assert_eq!(s.poll().as_secs(), 720);
    s.poll_ms = Some(300);
    assert_eq!(s.poll().as_millis(), 300);
    s.poll_ms = Some(5);
    assert_eq!(s.poll().as_millis(), 100);
}

#[test]
fn inert_status() {
    let s = serde_json::to_value(State::default().status()).unwrap();
    assert_eq!(s["mode"], "places");
    assert_eq!(s["reason"], "always");
    assert_eq!(s["ring"], true);
    assert_eq!(s["error"], "off in smoke runs");
}
