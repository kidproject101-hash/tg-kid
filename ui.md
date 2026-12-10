# TG-KID UI Specification — "Soft Cloud & Velvet Dusk" Remake

This updated specification redesigns **TG-KID** across `renderer/index.html`, `renderer/style.css`, and `renderer/renderer.js` to look **more professional, cute, and modern** while preserving 100% of existing DOM IDs and workflows.

> **Active Preview Accent:** Matcha Mint (`#109e78` / `#34d399`)

---

## 1. Design Direction & Visual Upgrades

What changed from the previous Obsidian Mint / Warm Alabaster theme:
1. **Airy Porcelain & Velvet Dusk Surfaces**: Replaced harsh black/teal contrast with **Soft Cloud** (Light) and **Velvet Dusk** (Dark) layered neutrals, hairline `1px` borders, and whisper-soft Bento elevation.
2. **Gentle Pastel-Tinted Active States & Bubbles**: Selected chat rows and outgoing bubbles use soft accent-tinted surfaces with crisp high-contrast ink instead of heavy dark teal blocks—far easier on the eyes for all-day messaging.
3. **Cute + Modern Geometry**: Squircle avatars (`15px–18px` radius), softly sculpted asymmetric message bubbles (`20px` corners with a `6px` inner tail corner), and a detached **Floating Pill Composer**.
4. **Expressive Human Typography**: Upgraded from generic Segoe/Inter to **Outfit** (display/brand/headings) + **Plus Jakarta Sans** (body/messages) + **JetBrains Mono** (tabular timestamps & unread counters).
5. **Decluttered Navigation**: Added a sleek **36px Frameless Custom Titlebar**, merged the sidebar header into a single clean row, narrowed the sidebar to `332px` (`292px` in Compact mode), and upgraded Settings to a **Two-Column Sidebar Layout**.

---

## 2. Theme Tokens (`style.css`)

### Core Surfaces — Soft Cloud (`body.light`) & Velvet Dusk (`body.dark`)

| Token | Light (`body.light` — Soft Cloud) | Dark (`body.dark` — Velvet Dusk) | Role |
|---|---|---|---|
| `--bg` | `#eef2f8` | `#0f131d` | Outer Bento canvas + subtle pastel ambient glow |
| `--rail` | `#f7f9fd` | `#141926` | Slim multi-account rail card |
| `--side` | `#ffffff` | `#181e2d` | Sidebar & chat pane primary cards |
| `--elev` | `#f7f9fc` | `#1e2537` | Elevated headers, translate/search strips, cards |
| `--hover` | `#f0f4fa` | `#252d42` | Row & icon button hover background |
| `--input` | `#f2f5fb` | `#131824` | Search inputs & floating composer field |
| `--text` | `#182032` | `#f1f4fb` | Primary readable ink (WCAG AA/AAA) |
| `--muted` | `#697690` | `#8f9db8` | Secondary labels & tabular timestamps |
| `--in` | `#ffffff` | `#20283b` | Incoming message bubble |
| `--line` | `rgba(24, 32, 50, 0.08)` | `rgba(226, 232, 240, 0.08)` | Crisp hairline borders |
| `--del` / `--delline` | `#fff1f4` / `#e11d48` | `#2f1722` / `#fb7185` | Retained deleted-message Vault highlight |
| `--prem` | `135deg #6366f1 -> #a855f7 -> #ec4899` | Same | Telegram Premium gradient |
| `--story-ring` | `135deg #f472b6 -> #a78bfa -> #38bdf8` | Same | Unread story squircle gradient ring |

### Curated Pastel-Professional Accent Presets (`[data-accent="..."]`)

| Preset | Light `--accent` / `--out` | Dark `--accent` / `--out` | CTA `--btn` |
|---|---|---|---|
| **Sakura Blossom** (Default) | `#e0578a` / `#fcebf2` | `#f472b6` / `#342136` | `#df5487` |
| **Periwinkle Sky** | `#526ef5` / `#ebf0ff` | `#7c97ff` / `#222c4a` | `#526ef5` |
| **Matcha Mint** | `#109e78` / `#e6f7f1` | `#34d399` / `#173432` | `#109e78` |
| **Lavender Mist** | `#7c5ce6` / `#f1edff` | `#a78bfa` / `#2a2445` | `#7c5ce6` |

### Radii, Typography & Motion

- **Radii**: `--radius-sm: 10px`, `--radius-md: 15px`, `--radius-lg: 22px`, `--radius-bubble: 20px`, `--radius-tail: 6px`
- **Fonts**:
  - Display / Brand / Modal Titles: `"Outfit", system-ui, sans-serif`
  - Body / Chat Messages / Controls: `"Plus Jakarta Sans", system-ui, sans-serif` (`14px` base; zoom `85%–125%` via `uiScale`)
  - Timestamps / Unread Counts / Shortcuts: `"JetBrains Mono", monospace` with `font-variant-numeric: tabular-nums`
- **Motion**: `150ms–200ms cubic-bezier(0.16, 1, 0.3, 1)` on `transform` and `opacity` only; respects `prefers-reduced-motion`.
- **Scrollbars**: `5px` rounded translucent thumb auto-revealed on hover; hidden on compact horizontal strips (`#rail-list`, `#folder-tabs`, `#stories-strip`).

---

## 3. Redesigned Floating Bento Shell (`#titlebar` + `#main`)

Outer window adds a **36px frameless custom titlebar** above the Bento shell (`padding: 0 12px 12px; gap: 10px;`):

```text
+---------------------------------------------------------------------------------+
| #titlebar (36px)  [TG-KID Cute Mark]  [Theme] [4 Accents]  [ui.md]  [_] [□] [×] |
+--------+-----------------------------+------------------------------------------+
| #rail  | #sidebar (332px / 292px)    | #chat-pane (flex: 1)                     |
| 68px   |                             |                                          |
|        | - #side-top (Merged Bar)    | - #empty (Cute welcome card)             |
| Active |   (#menu-btn + #search +    | - #chat:                                 |
| Pill   |    Stealth quick toggle)    |   - #chat-header (Squircle Avatar,       |
| +      | - #folder-tabs              |     Name + Presence, Search, Translate,  |
| Squirc |   (Segmented folder pills   |     Download, Mark Read, Profile)        |
| Avatar |    with tabular unread cnt) |   - #translate-bar / #search-bar         |
| Switch | - #stories-strip            |   - #messages-wrap (Subtle dot/cloud     |
|        |   (Squircle pastel rings)   |     wallpaper + grouped soft-tail        |
| Vault  | - #archived-bar             |     bubbles + reactions + Vault cards)   |
| Shortc | - #chat-list                |   - #banner (Docked Reply / Edit bar)    |
| Theme  |   (64px airy rows, squircle |   - #composer (Detached Floating Pill    |
| + Add  |    avatars, right-click ctx)|     glass bar: Attach, Emoji/Stickers,   |
| Manage |                             |     Input, Silent Send, Accent Send CTA) |
+--------+-----------------------------+------------------------------------------+
```

---

## 4. Component-by-Component Upgrades (Preserving All IDs)

| Component | ID | Key Redesign Upgrade |
|---|---|---|
| Custom Window Frame | `#titlebar` | Frameless 36px desktop bar with TG-KID cute SVG emblem, instant Light/Dark switch, 4 accent swatches, and native-style `Min / Max / Close` controls |
| Account Rail | `#rail` | 68px vertical card with `18px` squircle account buttons, animated left accent indicator bar, unread counter badge, Stealth & Vault quick actions |
| Merged Sidebar Header | `#side-top` | Single-row bar combining `#menu-btn`, soft pill `#search` input (`⌘K`), and compact Stealth toggle—eliminates double-header clutter |
| Stories Strip | `#stories-strip` | Rounded-squircle story tiles with gradient pastel rings; seen stories gracefully fade to subtle hairline rings |
| Chat List Rows | `#chat-list` | Spacious `64px` rows, soft accent-tinted active surface (`--active`), clean pinned indicator, online dot strictly for online contacts, and right-click `#chat-ctx` menu |
| Message Bubbles | `#messages` | Grouped consecutive bubbles with asymmetric soft tails (`20px` / `6px`, or `Clean Card` toggle), hover quick-action pill (Reply, React, Edit, Delete-to-Vault), and crisp `--del` retention cards |
| Floating Pill Composer | `#composer` | Detached frosted pill (`22px` radius) with docked `#banner` preview, custom SVG cute sticker & emoji popover (`#emoji-panel`), silent-send toggle, and circular accent send button |
| Two-Column Settings | `#settings-modal` | Left navigation sidebar (8 categories) + searchable right pane with live Appearance controls (Accent, Bubble Shape, Density, Wallpaper, UI Zoom `85%–125%`, Stealth, Updates) |
| Story Viewer & Viewers | `#story-viewer`, `#sv-viewers-panel` | Rounded theater frame, segmented progress bar, Stealth `Mark seen` toggle, quick reactions, and slide-out **Who Viewed** drawer with All / Contacts / Reactions / Forwards filters |
| Deleted & Edited Vault | `#archive` | Side-by-side original vs. edited diff cards, chat filter tabs, and one-click JSON export |
| Profile & QR Share | `#profile-modal`, `#profile-subview` | Clean hero card, interactive QR code subview toggle, tabular shared-media grid, and common groups list |
| Multi-Account & Login | `#accounts-modal`, `#login` | Searchable account switcher with Background Live switches + QR-first Login modal with collapsible `#api-panel` |
| Batch Downloader & Lightbox | `#download-modal`, `#lightbox` | Category checkboxes with live progress bar + fullscreen rounded lightbox with Save button |

---

## 5. Applied Blueprint Checklist

### A. Layout & Navigation Style
- [x] **Compact Sidebar** (`332px` default, `292px` Compact toggle in Settings)
- [x] **Floating Pill Composer** (detached rounded glass input bar at bottom of chat)
- [x] **Merged Header** (single-row cleaner sidebar header without icon clutter)
- [x] **Custom Chat Wallpaper / Background Patterns** (`Soft Dots`, `Pastel Clouds`, `Minimal`)

### B. Message Bubbles & Typography
- [x] **Bubble Shape**: Toggleable `Soft Tail` (rounded asymmetric) vs. `Clean Card`
- [x] **Bubble Colors**: Replaced harsh teal with curated **Sakura Blossom**, **Periwinkle Sky**, **Matcha Mint**, and **Lavender Mist** accents
- [x] **Cozy vs. Compact Density**: Live toggle + cute `136px` custom vector stickers

### C. Specific Components Redesigned
- [x] **Chat List Rows** (squircle avatars, soft active tint, tabular unread counters, pinned/muted icons)
- [x] **Stories Strip** (squircle gradient rings + full Viewer & Who Viewed drawer)
- [x] **Settings Modal** (two-column sidebar navigation with instant live preview)
- [x] **Custom Window Frame** (frameless 36px desktop titlebar with custom controls)

---

## 6. Drop-In CSS Variables Snippet (`renderer/style.css`)

```css
:root {
  --font-display: "Outfit", system-ui, sans-serif;
  --font-body: "Plus Jakarta Sans", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;
  --radius-sm: 10px;
  --radius-md: 15px;
  --radius-lg: 22px;
  --radius-bubble: 20px;
  --radius-tail: 6px;
}

body.light {
  --bg: #eef2f8;
  --rail: #f7f9fd;
  --side: #ffffff;
  --elev: #f7f9fc;
  --hover: #f0f4fa;
  --active: #fcebf2;
  --text: #182032;
  --muted: #697690;
  --in: #ffffff;
  --out: #fcebf2;
  --input: #f2f5fb;
  --line: rgba(24, 32, 50, 0.08);
  --accent: #e0578a;
  --btn: #df5487;
  --del: #fff1f4;
  --delline: #e11d48;
}

body.dark {
  --bg: #0f131d;
  --rail: #141926;
  --side: #181e2d;
  --elev: #1e2537;
  --hover: #252d42;
  --active: rgba(244, 114, 182, 0.16);
  --text: #f1f4fb;
  --muted: #8f9db8;
  --in: #20283b;
  --out: #342136;
  --input: #131824;
  --line: rgba(226, 232, 240, 0.08);
  --accent: #f472b6;
  --btn: #e0578a;
  --del: #2f1722;
  --delline: #fb7185;
}
```
