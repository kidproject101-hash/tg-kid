# TG-KID

Telegram desktop client built with Electron + GramJS featuring **QR Code login**, **Stealth Read**, **Deleted/Edited Message Archive**, and **Telegram Premium** features.

## Features
- **Unlimited Multi-Account Support:** Add as many Telegram accounts as you want via the left vertical **Account Rail** or the searchable **Accounts Manager** (`Name / @username / +phone`). Up to 10 accounts stay connected simultaneously in the background to catch live & deleted messages into isolated per-account encrypted archives, while unlimited additional accounts connect on demand in one click.
- **Instant QR Code Login:** Scan with Telegram on your phone (`Settings > Devices > Link Desktop Device`) — uses built-in app credentials automatically without typing API ID, API Hash, or phone number (phone login & custom API keys remain available as optional fallbacks).
- **Stealth Read:** Read chats without sending read receipts (`Send read receipts` is off by default; manual `✓✓` button available per chat).
- **Local Encrypted Archive:** Retains deleted and edited messages locally (encrypted via Electron `safeStorage`), highlights deleted messages in red inside chats, and includes a searchable **Archive** viewer with `.txt` / `.json` export.
- **Telegram Premium Support:**
  - `★` Automatic Premium account & contact badge detection
  - `→A` **Voice-to-Text** inline speech transcription for voice & video messages
  - `🌐` **Real-Time Chat Auto-Translate** bar + single-message translation (including deleted archived messages)
  - `★` **Multi-Reactions** (up to 3 reactions per message) & Premium reactions
  - `📎` **4 GB** file upload limit (with faster parallel upload workers & 4,096-character captions)
  - `📌` Pin/unpin up to **10** chats in All

## Run & Build `.exe`
Run the automated install & build script in PowerShell:
```powershell
powershell -ExecutionPolicy Bypass -File .\setup-and-build.ps1
```
Or run manually after dependencies are installed:
```powershell
npm install
npm start        # test in dev mode
npm run dist     # build installer & portable .exe into dist/
```
