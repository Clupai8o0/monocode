# Install on an iPhone

**With the paid developer program, one command builds and installs it** (run 15 Dec 2026 on an iPhone 16 Pro, Xcode
27.2; the app opened and stayed up). Its signature lasts a year.

```sh
cd mobile
TEAM=<your team id> NO_APP_GROUP=1 sh scripts/install-ios-device.sh
```

- The team id is the 10 characters in Xcode > Settings > Accounts, or in any of your provisioning profiles.
- **App group:** the Live Activity needs `group.com.clupai.monocode` on the team. `xcodebuild` can't register an app
  group, so the first build fails with "doesn't match the entitlements file's value for the
  com.apple.security.application-groups entitlement". Register it once: open `ios/MonoCode.xcworkspace` in Xcode, pick
  the MonoCode target, then Signing & Capabilities, and let it fix the App Groups capability (do the same for
  `ExpoWidgetsTarget`). Or add the group under Identifiers on developer.apple.com and tick it on both app ids. After
  that, drop `NO_APP_GROUP=1`.
- With `NO_APP_GROUP=1` everything works except the lock-screen Live Activity; its errors are caught.

Then do steps 6 to 8 below on the phone.

## Free Apple ID (no program)
You need the Mac with Xcode, Rust and the iPhone on a cable.

1. **Add your Apple ID:** Xcode > Settings > Accounts.
2. **Build the Rust link:**
   ```sh
   cd mobile
   npm ci
   node scripts/build-native-link.mjs ios --device-only
   ```
3. **Generate the iOS project:** `npx expo prebuild --platform ios`
4. **Choose your team:** open `ios/*.xcworkspace`, select the app target, then Signing & Capabilities, and pick your
   personal team. The bundle ID is `com.clupai.monocode`.
5. **Install it:** `npx expo run:ios --device --configuration Release`
6. **Trust it on the iPhone:**
   - Turn on Settings > Privacy & Security > Developer Mode, then restart.
   - Trust your Apple ID under Settings > General > VPN & Device Management.
7. **Set up the phone:**
   - Install Tailscale and sign in, so the phone can reach your machines.
   - Install ntfy for alerts while the app is closed, then follow Settings > Push notifications in the app.
8. **Pair it:** scan the code from the desktop's Settings > Connections.

**Every 7 days:** plug in and repeat step 5. Your pairing and settings should stay.

### Limits of a free Apple ID
- The signature lasts 7 days, and only 3 free apps can be installed at once.
- There is no Apple push. The app already asks for none, so signing works, and ntfy covers alerts.
- Live Activities can update only from the app itself, not from a push. The timer keeps counting; the step text can go
  stale once iOS suspends the app.
- **Unverified:** Live Activities add a widget extension and an app group. If Xcode refuses to sign them on a free Apple
  ID, remove `"expo-widgets"` from `app.json`'s plugins and rebuild. Keep the package, since the code imports it.

## TestFlight (after buying the program, $99 a year)
1. Create an Expo project and link it: `npx eas-cli@latest init`. This fills in the `owner` and `projectId` that were
   removed from `app.json`.
2. Set `updates.url` and `updates.enabled: true` in `app.json` if you want over-the-air updates.
3. Build and send it: `npm run build:ios`, then `npm run submit:ios`.

## Android
The package stays `com.hardbeat920.monocodemobile`, so the Nothing Phone's app updates in place.
