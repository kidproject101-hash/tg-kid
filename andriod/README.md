# TG-KID Android Project (`andriod/`)

This folder contains the native Android (Capacitor + Gradle) project for **TG-KID** (`com.tgkid.app`), synced automatically whenever you run `npm run mobile:sync` or `npm run dist`.

## How `.apk` Is Built & Auto-Updated

1. **Cloud Build (No local JDK / Android SDK required)**:
   - Push to GitHub (or run **Actions > Build All Platforms** in [`.github/workflows/build-all.yml`](../.github/workflows/build-all.yml)).
   - GitHub Actions compiles the signed release APK into `andriod/TG-KID-<version>.apk` and attaches it to your GitHub Release.
2. **Automatic Live Updates From Desktop (Zero `.apk` Reinstall Needed)**:
   - Once `TG-KID-<version>.apk` is installed on your Android phone, **updating your Desktop TG-KID app automatically updates the Android app**:
     - **Via Desktop Sync**: Enable **Settings > App Updates > Enable Mobile Sync & Live OTA Server** on Desktop and pair your phone once. Every future Desktop update pushes its new UI & features live over `/mobile/ota-bundle.json`.
     - **Via Cloud OTA (even when PC is off)**: Configure your GitHub repo / release URL in **Settings > App Updates > Update URL**. Every `npm run dist` / GitHub Release publishes `ota-bundle.json`, which the installed Android app downloads and hot-applies automatically on launch.
