# TG-KID iOS Project (`ios/`)

This folder contains the native iOS Xcode (Capacitor + WKWebView) project for **TG-KID** (`com.tgkid.app`), synced automatically whenever you run `npm run mobile:sync` or `npm run dist`.

## How `.ipa` Is Built & Auto-Updated

1. **macOS Cloud Build (`.ipa` cannot compile locally on Windows)**:
   - Push to GitHub (or run **Actions > Build All Platforms** in [`.github/workflows/build-all.yml`](../.github/workflows/build-all.yml)).
   - The `macos-latest` runner runs CocoaPods + `xcodebuild` and packages an unsigned sideload-ready `ios/TG-KID-<version>.ipa` (installable via AltStore, SideStore, Sideloadly, or TrollStore) and attaches it to your GitHub Release.
2. **Automatic Live Updates From Desktop (Zero `.ipa` Reinstall Needed)**:
   - Once `TG-KID-<version>.ipa` is installed on your iPhone/iPad, **updating your Desktop TG-KID app automatically updates the iOS app**:
     - **Via Desktop Sync**: Enable **Settings > App Updates > Enable Mobile Sync & Live OTA Server** on Desktop and pair your iPhone once. Every future Desktop update pushes its new UI & features live over `/mobile/ota-bundle.json`.
     - **Via Cloud OTA (even when PC is off)**: Configure your GitHub repo / release URL in **Settings > App Updates > Update URL**. Every `npm run dist` / GitHub Release publishes `ota-bundle.json`, which the installed iOS app downloads and hot-applies automatically on launch.
