# PadOSK — Tablet On-Screen Keyboard for GNOME Shell 50

**PadOSK** upgrades GNOME Shell's built-in Wayland on-screen keyboard into an iPadOS-grade tablet typing experience — without replacing GNOME's native input method stack, multi-language layouts, or accessibility framework.

Built and tested on **Ubuntu 26.04 LTS (Resolute Raccoon)** with **GNOME Shell 50.1** on Wayland for Linux tablets and 2-in-1s (touch-first, zero hardware keyboard required).

> **100% local & native GJS:** No external runtime dependencies, no network calls, and no telemetry. Disabling PadOSK cleanly restores GNOME Shell's stock on-screen keyboard. *(An optional local user service bridges Waydroid Android apps over loopback `adb`.)*

---

## Screenshots

| Docked (Dark) | Docked + Number Row (Light) |
| :---: | :---: |
| ![Docked Dark](screenshots/docked-dark.png) | ![Docked Light with Number Row](screenshots/docked-light-numrow.png) |

| Split Mode (Landscape) | Floating (One-Hand) |
| :---: | :---: |
| ![Split Dark](screenshots/split-dark.png) | ![Floating Dark](screenshots/floating-dark.png) |

| Upgraded Emoji Panel |
| :---: |
| ![Emoji Panel Dark](screenshots/emoji-dark.png) |

---

## Why PadOSK?

GNOME Shell's stock on-screen keyboard integrates deeply with Wayland `text-input-v3`, IBus, and system XKB layouts, but lacks modern tablet ergonomics: reliable auto-popup across browsers and Electron apps, full-cell touch hit targets and two-thumb rollover, swipe typing, predictive text, cursor trackpad navigation, flick keys, split/floating modes, maximized-window lifting, terminal copy/paste and TUI typing fallbacks, and lock/login screen polish.

Rather than replacing GNOME's OSK with an external window that fights Wayland focus, **PadOSK enhances GNOME's native `Keyboard` actor in-place** via `InjectionManager`, preserving native layout switching and accessibility while adding full tablet-class ergonomics.

---

## Key Features

- **Automatic Touch Pop-Up & Focus Tracking (`lib/autoPopup.js`)**: Automatically opens the OSK when you tap a text field in Firefox, PWAs, Electron apps (e.g. with `--ozone-platform=wayland --enable-wayland-ime --wayland-text-input-version=3`), GTK/Qt apps, terminals, IBus-portal apps, and GNOME Shell text entries — and closes it cleanly when input focus leaves. Works whenever either GNOME's **Screen Keyboard** setting (`screen-keyboard-enabled`) or tablet `touch-mode` is active, distinguishes real taps from scroll drags, suppresses auto-popup after mouse/hardware-keyboard use, and respects manual dismissal until your next tap.
- **Full-Cell Touch Accuracy, Per-Key Adaptive Touch Model & Two-Thumb Rollover (`lib/touchAccuracy.js`, `lib/touchModel.js`)**:
  - **Per-Key Adaptive Touch Model (`lib/touchModel.js`)**: Learns a per-key, per-layout-mode (`docked` / `split` / `floating`) running average of where you actually tap each key, shifting hit areas toward your real tap centers (capped at `±40%` of key width and `±35%` of key height) and saving to `~/.local/share/padosk/touch-model.json`. Seeded with a mirrored horizontal outward correction (`±18%` at outer edges to counter inward thumb drift) plus vertical glass-parallax compensation, updated only on confirmed (non-backspaced) taps, and paused in password/sensitive fields and on lock/login screens.
  - **Dead-Gap Elimination & Period-Steal Guard (`lib/touchAccuracy.js`)**: Routes dead-gutter (`.key-container` padding, tightened in Floating mode) and outer-apron touches to the adapted Voronoi nearest key cell with synchronized `:active` highlight, keycap preview bubbles, and stage-level release tracking so `TOUCH_END` is never lost if a finger drifts off `#keyboard` (leaving the transparent Split-mode center gap untouched). Penalizes `.` (`+26%` key width) and `,` (`+14%` key width) when competing with adjacent letters so `.` stops stealing taps from `m`.
  - **Predictive Dynamic Hit Borders**: Uses iOS-style predictive hit-area tie-breaking on ambiguous outer-border direct hits and gaps between adjacent letter keys in standard text fields (leaving center taps and terminals unaffected).
  - **Two-Thumb Rollover & Gesture Protection**: Flushes a held plain letter key when a second finger taps another letter within `45–240 ms` (so fast `n+g` / `k+l` rollover never drops or reorders keys), clears stale touch slots on layer switches, guards against GNOME Shell's falsy `slot === 0` rollover collision, and requires intentional two-finger movement before Pinch or Trackpad engages.
- **Touch Copy/Paste, Terminal Detection, "Type Clipboard", and In-Memory Clipboard History (`lib/clipboardManager.js`, `lib/shortcutBar.js`, `lib/keySynth.js`)**:
  - **Context-Aware Editing Keys**: Undo, Redo, Cut, Copy, Paste, and Select All in the shortcut bar. Automatically detects terminals via `Clutter.InputContentPurpose.TERMINAL` (Mutter 18 value `12`) and window `WM_CLASS`/`gtk_application_id` (`ptyxis`, `gnome-terminal`, `kgx`, `kitty`, `alacritty`, `antigravity`, and 20+ others), sending `Ctrl+Shift+C` / `Ctrl+Shift+V` in terminals and `Ctrl+C` / `Ctrl+V` everywhere else. Copy, Paste, and **Type** stay reachable in Docked, Split, **and** Floating modes.
  - **"Type Clipboard" Fallback**: 1-tap **Type** button reads `St.Clipboard` (`CLIPBOARD`) text and types it as chunked virtual keyboard events — working even in TUIs with no paste binding. Strips trailing newlines so Enter is **never** auto-pressed, and displays a confirmation popover (with an optional single-line mode) before typing >2,000 characters or multi-line text.
  - **In-Memory Clipboard History**: Keeps the last 10 unique text items in RAM only (never persisted to disk or GSettings), skips password/sensitive fields, clears immediately on screen lock, and opens from the history icon or by long-pressing **Paste** / **Type**.
- **Lock Screen (`unlock-dialog`) & Login Screen (`gdm`) Support**: Declares `"session-modes": ["user", "unlock-dialog", "gdm"]`. On the lock screen and GDM greeter, PadOSK automatically opens when tapping the password entry, removes the top-bar indicator, disables the preferences menu item, pauses the Android bridge and adaptive touch model writes, hides clipboard controls, and clears in-memory clipboard history. *(Using PadOSK on the GDM login screen requires installing it system-wide under `/usr/share/gnome-shell/extensions/` and enabling it in GDM's dconf database.)*
- **Optional Waydroid / Android App Bridge (`lib/androidBridge.js`)**: Opens PadOSK while an Android `EditText` has focus inside a Waydroid window and closes it when focus leaves, driven by an optional user service (`waydroid-padosk-bridge`) writing the `android-text-focus` GSettings key.
- **QuickType Predictive Text & Smart Auto-Correct**: Live 3-slot word completions, next-word predictions, and high-confidence typo/contraction auto-correction powered by an offline 18,000-word frequency-ranked dictionary (`data/words.txt`). Tap Backspace to undo an auto-correction or double-space period. Automatically disabled in terminals, URLs, emails, and passwords.
- **QuickPath Slide-to-Type**: Glide your finger across letter keys to type whole words with a glowing tapered Cairo trail, alternate word candidates in the QuickType bar, and 1-tap Backspace whole-word undo.
- **Top Bar Keyboard Toggle**: Non-focus-stealing keyboard icon in GNOME's top bar. Tap/left-click toggles the OSK; right-click or long-press opens layout mode, Number Row, and Preferences.
- **Spacebar & Two-Finger Cursor Trackpad**: Long-press Spacebar or drag parallel with two fingers anywhere on the keyboard to move the text cursor; combine with Shift, a 2nd finger during spacebar-drag, or a 3rd finger during two-finger drag to select text.
- **Interactive Pinch-to-Float / Split & Long-Press Dismiss Menu**: Pinch inward to morph into draggable/resizable Floating mode (`440–740` logical px); spread outward in landscape to Split; long-press Dismiss for quick toggles.
- **Swipe-Down Flick Keys & Keycap Pop-Up Previews**: Swipe down (`>= 24` logical px) on any letter/number/punctuation key to type its secondary symbol with an elevated preview bubble.
- **Enhanced Press-and-Hold Subkeys Popover**: True press-hold → slide-to-select → lift-to-commit ergonomics with curated `.` subkeys (prose vs. URL/email) and iPadOS extras (`– — •`, `€ £ ¥ ¢`, `¿`, `¡`, curly quotes), plus fixes for GNOME's `targetActor === null` subkeys crash.
- **Two-Thumb Ergonomics & Enhanced Backspace**: Hold `Shift` or `?123` with one thumb while typing with the other; `?123` always latches on tap and only auto-returns on hold `>300 ms` with another key pressed. Swipe left from Backspace to delete whole words or hold for accelerated deletion.
- **Subtle Acoustic Key Clicks**: Low-latency sounds via `Meta.SoundPlayer`, respecting system volume and mute.
- **Upgraded Emoji Panel**: Cross-app emoji insertion fix, persistent Recently Used (`🕒`) tab, and hold-to-repeat Backspace.
- **Smart Wayland Window Lifting**: Smoothly lifts focused windows — including maximized windows — via Clutter `translation_y` using cursor rects or touch-coordinate fallbacks.
- **Automatic Light & Dark Styling**: Follows `color-scheme` automatically (or force Light/Dark in Preferences).

---

## Gesture & Shortcut Quick Reference

| Action | Gesture / Input |
| :--- | :--- |
| **Context-aware Copy / Paste** | Tap **Copy** / **Paste** on the shortcut bar (`Ctrl+Shift+C/V` in terminals, `Ctrl+C/V` elsewhere) |
| **Type clipboard (TUI fallback)** | Tap **Type** on the shortcut bar (confirms >2,000 chars or multi-line; never auto-presses Enter) |
| **Clipboard History (in-memory)** | Tap the **list** icon or **long-press Paste / Type** |
| **Type secondary number/symbol** | Swipe **down** on any letter, number, or punctuation key |
| **Slide-to-Type (QuickPath)** | Glide finger across letter keys; tap alternates in top bar or Backspace to undo whole word |
| **Accents & extended subkeys** | **Long-press** a key (`.`, `-`, `$`, vowels), slide to desired item, and lift |
| **Move text cursor (Trackpad)** | **Long-press Spacebar** and drag, OR **two-finger parallel drag** anywhere on keyboard |
| **Select text (Trackpad)** | Engage **Shift** first, tap a **2nd finger** while spacebar-dragging, or add a **3rd finger** during 2-finger drag |
| **Switch to Floating / Merge Split** | **Two-finger pinch inward** on the keyboard |
| **Expand Floating / Split Landscape** | **Two-finger spread outward** on the keyboard |
| **Move Floating keyboard** | Drag the top grip pill handle |
| **Delete whole word** | **Swipe left** from Backspace, or **hold Backspace** for accelerated word deletion |
| **Two-thumb Shift or `?123`** | Hold `Shift` or `?123` with one thumb while tapping keys with the other |
| **Caps Lock / `. ` / `—`** | Double-tap **Shift** / double-tap **Space** / type `--` |
| **Quick Mode & Settings menu** | **Long-press Dismiss** key OR **right-click / long-press** the top bar keyboard icon |
| **Dismiss keyboard** | Tap Dismiss key, swipe **down** on the docked shortcut bar, or tap the top bar keyboard icon |

---

## Requirements

- **GNOME Shell 50** on **Wayland** (tested on **Ubuntu 26.04.1 LTS**, GNOME Shell 50.1)
- GNOME's Screen Keyboard enabled (*Settings → Accessibility → Typing → Screen Keyboard*) **or** automatic tablet touch mode

---

## Installation

### Option 1: Install from Prebuilt Zip

```bash
gnome-extensions install --force padosk@philliplanos.github.io.shell-extension.zip
```

### Option 2: Build & Install from Source

```bash
git clone https://github.com/philliplanos/padosk.git
cd padosk

glib-compile-schemas schemas
gnome-extensions pack . \
  --schema=schemas/org.gnome.shell.extensions.padosk.gschema.xml \
  --extra-source=lib \
  --extra-source=data \
  --extra-source=sounds \
  --extra-source=LICENSE \
  --force \
  --out-dir=dist

gnome-extensions install --force dist/padosk@philliplanos.github.io.shell-extension.zip
```

### Activate

On GNOME Wayland, **log out and log back in** after installing or updating (never hot-swap files and use the keyboard in a running session if a schema changed), then enable:

```bash
gnome-extensions enable padosk@philliplanos.github.io
```

### Optional: System-Wide Install for GDM Login Screen (Ubuntu 26.04 / GNOME 50)

GDM runs as the `gdm` user and only loads extensions from `/usr/share/gnome-shell/extensions/`. To enable PadOSK on the login screen:

1. Extract the packed zip to `/usr/share/gnome-shell/extensions/padosk@philliplanos.github.io` and run `sudo glib-compile-schemas /usr/share/gnome-shell/extensions/padosk@philliplanos.github.io/schemas`.
2. Add `[org/gnome/desktop/a11y/applications] screen-keyboard-enabled=true` and `[org/gnome/shell] disable-user-extensions=false` + `enabled-extensions=['padosk@philliplanos.github.io']` to `/etc/gdm3/greeter.dconf-defaults`.
3. Recompile GDM's dconf database with `sudo /usr/share/gdm/generate-config`.

### Preferences & Uninstall

```bash
gnome-extensions prefs padosk@philliplanos.github.io
# Uninstall:
gnome-extensions disable padosk@philliplanos.github.io
gnome-extensions uninstall padosk@philliplanos.github.io
```

---

## Settings Summary

All settings live under `org.gnome.shell.extensions.padosk` (configurable via **Preferences** or `gsettings`):
- **Layout & Appearance**: `layout-mode` (`docked` / `split` / `floating`), `theme-style` (`auto` / `light` / `dark`), `show-panel-indicator`, `show-shortcut-bar`, `show-number-row`, `floating-x`, `floating-y`, `floating-width`.
- **Typing & Predictions**: `enable-predictive-text`, `enable-autocorrect`, `enable-quickpath`, `auto-capitalize`, `double-space-period`, `double-tap-shift-caps`, `enable-smart-punctuation`.
- **Touch & Feedback**: `enable-flick-keys`, `enable-key-popups`, `enable-key-clicks`, `enable-pinch-gestures`, `enable-trackpad`, `trackpad-sensitivity`, `smart-window-lift`.
- **Internal State**: `recent-emojis`, `android-text-focus` (written by the optional Waydroid bridge).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the complete schema table.

---

## Known Limits

- **Electron / Chromium apps** need native Wayland IME flags (`--ozone-platform=wayland --enable-wayland-ime --wayland-text-input-version=3`) for Wayland `text-input-v3` focus reporting; without them, tap the top-bar keyboard icon or use `Type` clipboard.
- **Waydroid (Android) apps** do not speak Wayland `text-input-v3`; automatic show/hide requires the optional `waydroid-padosk-bridge` user service (`adb` over `192.168.240.112:5555`).
- **Clipboard history** is intentionally RAM-only (max 10 text items, cleared on lock) and does not store images or passwords.
- **Type Clipboard** sends virtual key events in chunks; very large multi-kilobyte pastes are slower than native `Ctrl+Shift+V` and prompt for confirmation above 2,000 characters or multiple lines.
- **GDM login screen** requires system-wide installation under `/usr/share/gnome-shell/extensions/` and recompiling GDM's dconf database; user-only installs work in `user` and `unlock-dialog` modes.
- **Adaptive touch model** (`~/.local/share/padosk/touch-model.json`) stores only per-key normalized offset averages (`nx`, `ny`, `count`) per layout mode — never typed text, keystroke history, or password taps. Delete that file and log out/in to reset calibration to the default mirrored seed.
- **Hot-swapping files** in a running Wayland session is unsupported; always log out and back in after upgrading PadOSK.

---

## Documentation

- [**Architecture & Technical Reference**](docs/ARCHITECTURE.md) — Every module in `lib/`, `InjectionManager` hooks, signal & cleanup lifecycle, Waydroid bridge data flow, session modes, and GSettings schema.
- [**Changelog**](CHANGELOG.md) — Full version history from `v3.0.0` to `v3.5.0`.
- [**Contributing Touch Data**](docs/TOUCH-DATA.md) — What the adaptive touch model stores and how to share yours.
- [**Publishing & Sharing Guide**](PUBLISHING.md) — Packaging and publishing checklist for GitHub and `extensions.gnome.org`.

---

## Bundled Data & Asset Licensing

- **`data/words.txt`** (18,000-word frequency-ranked English dictionary): generated for PadOSK by a script. It begins with a hand-written list of common English words and contractions, then is filled up to 18,000 entries with words from `/usr/share/dict/american-english`, which is the Debian/Ubuntu `wamerican` package of **SCOWL** (Spell Checker Oriented Word Lists) by Kevin Atkinson. SCOWL is distributed under a permissive license that requires its copyright and permission notice to be reproduced in supporting documentation:
  > Copyright 2000-2011 by Kevin Atkinson. Permission to use, copy, modify, distribute and sell these word lists, the associated scripts, the output created from the scripts, and its documentation for any purpose is hereby granted without fee, provided that the above copyright notice appears in all copies and that both that copyright notice and this permission notice appear in supporting documentation. Kevin Atkinson makes no representations about the suitability of this array for any purpose. It is provided "as is" without express or implied warranty.

  SCOWL also incorporates material from the Moby lexicon project and Brian Kelk's UK English Wordlist, both placed in the public domain.

- **`sounds/key-tap.wav`, `sounds/key-mod.wav`, `sounds/key-del.wav`**: generated procedurally for PadOSK (decaying sine partials plus a short pseudo-noise transient, written with Python's `wave` module). They are not copied or sampled from any third-party audio, and are licensed with PadOSK under GPL-2.0-or-later.

---

## License

Licensed under the **GNU General Public License v2.0 or later** (`GPL-2.0-or-later`). See [LICENSE](LICENSE) for the full text.
