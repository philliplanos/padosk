# PadOSK — Tablet On-Screen Keyboard for GNOME Shell 50

**PadOSK** upgrades GNOME Shell's built-in Wayland on-screen keyboard into an iPadOS-grade tablet typing experience — without replacing GNOME's native input method stack, multi-language layouts, or accessibility framework.

Built and tested on **Ubuntu 26.04 LTS (Resolute Raccoon)** with **GNOME Shell 50** on Wayland for Linux tablets and 2-in-1s (touch-first, zero hardware keyboard required).

> **100% local & native GJS:** No background daemons, no external dependencies, no network calls, and no telemetry. Disabling PadOSK cleanly restores GNOME Shell's stock on-screen keyboard.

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

GNOME Shell's stock on-screen keyboard integrates deeply with Wayland `text-input`, IBus, and system layouts, but lacks modern tablet ergonomics like swipe typing, predictive text, cursor trackpad navigation, flick keys, split/floating modes, reliable maximized-window lifting, and terminal modifiers.

Rather than replacing GNOME's OSK with an external window that fights Wayland focus, **PadOSK enhances GNOME's native `Keyboard` actor in-place** via `InjectionManager`, preserving native layout switching and accessibility while adding full tablet-class typing ergonomics.

---

## Key Features

- **QuickType Predictive Text & Smart Auto-Correct**: Live 3-slot word completions, next-word predictions, and high-confidence typo/contraction auto-correction powered by an offline 18,000-word frequency-ranked dictionary (`data/words.txt`). Tap Backspace to instantly undo an auto-correction or double-space period, and type punctuation after a suggestion to auto-trim trailing spaces. Automatically disabled in terminals, URLs, emails, passwords, and PIN fields.
- **QuickPath Slide-to-Type**: Glide your finger smoothly across letter keys to type whole words with a glowing tapered Cairo trail, alternate word candidates in the QuickType bar for 1-tap swapping, and 1-tap Backspace whole-word undo. Cleanly disambiguates from single-key downward flicks and multi-finger gestures.
- **QuickType Shortcut Bar & Terminal Support**:
  - **Left**: Undo, Redo, Cut, Copy, Paste, Select All (automatically switches to `Ctrl+Shift+C` / `Ctrl+Shift+V` in terminal emulators).
  - **Center**: Live 3-slot QuickType suggestions (Docked & Floating modes; cleanly collapses in Split mode to keep the center gap open).
  - **Right**: Sticky `Ctrl` / `Alt` modifier pills in terminals, `Esc`, `Tab`, auto-repeating directional arrows (with `Shift+Arrow` selection), quick `123` Number Row toggle, layout mode cycler, and Dismiss. Swipe down on the docked bar to dismiss.
- **Top Bar Keyboard Toggle**: Adds a clean keyboard icon to GNOME's top bar. Tap/left-click to toggle the OSK open or closed without stealing focus from your text field; right-click or long-press for quick mode switching, Number Row toggle, and Preferences.
- **Spacebar & Two-Finger Cursor Trackpad**: Long-press the spacebar — or drag parallel with two fingers anywhere on the keyboard — to turn the keyboard into a precision text cursor trackpad. Combine with Shift, tap a second finger while spacebar-dragging, or add a third finger during two-finger drag to select text.
- **Interactive Pinch-to-Float / Split & Long-Press Dismiss Menu**:
  - Pinch inward on Docked to smoothly shrink into **Floating** mode (anchored at your pinch centroid); spread outward to dock back or **Split** in landscape.
  - Pinch/spread in Floating mode to resize width live (`440–740` logical px); pinch inward in Split mode to merge back into Docked.
  - Long-press the bottom-right Dismiss key for an iPadOS-style mode, toggle, and Preferences popover menu.
- **Swipe-Down "Flick" Keys & Keycap Pop-Up Previews**: Every letter, number, and punctuation key displays its secondary character in the top corner. Swipe downward to commit the number or symbol without switching layers, with an elevated iPadOS keycap preview bubble above pressed keys.
- **Enhanced Press-and-Hold Subkeys Popover**: True press-hold → slide-to-select → lift-to-commit touch ergonomics with generous hit targets, curated `.` subkeys (`… , - ? ! '` in text; `.com .org .net .io ? !` in URL/email fields), and iPadOS extras (`– — •` on `-`, `€ £ ¥ ¢` on `$`, `¿` on `?`, `¡` on `!`, curly quotes on `'`/`"`). Also fixes GNOME Shell's `targetActor === null` crash and Clutter `EVENT_STOP` warnings on `TOUCH_CANCEL`/`LEAVE`.
- **Two-Thumb Ergonomics & Enhanced Backspace**: Hold `Shift` or `?123` with one thumb while tapping keys with the other — releasing snaps cleanly back to lowercase/`ABC`. Tapping Space or Return after typing a symbol auto-returns from `?123` to `ABC`. Swipe left from Backspace to delete whole words, or hold Backspace for accelerated word-by-word deletion.
- **Subtle Acoustic Key Clicks**: Low-latency iPadOS-inspired sounds (distinct letter tap, modifier thock, and backspace tick) via GNOME's native `Meta.SoundPlayer`, respecting system volume and mute.
- **Three Ergonomic Layout Modes & Optional Number Row**: Docked (Full Width), Split (Landscape dual cards with dual spacebars), and Floating (compact, freely draggable one-hand card), plus an optional dedicated `1–0` number row.
- **Smart Typing & Clear Shift Indicators**: Auto-capitalization with distinct Shift vs. Caps Lock visual styling, double-tap Space for `. `, double-tap Shift for Caps Lock, and smart punctuation (`--` → `—`).
- **Upgraded Emoji Panel**: Repairs emoji insertion across GNOME/GTK apps, Firefox, Chromium/Electron apps, and terminals; adds a persistent **Recently Used (`🕒`)** tab stored in GSettings; and adds a hold-to-repeat Backspace key inside the emoji bar.
- **Never Covers Your Text Field**: Smoothly lifts focused windows — including maximized windows — using Clutter `translation_y`, tracking both Wayland text-input cursor rectangles and touch-coordinate fallbacks for apps that don't report cursor geometry (e.g., Chromium/Electron, XWayland).
- **Automatic Light & Dark Styling**: Follows your system `color-scheme` automatically (or override to Light/Dark in Preferences), with translucent surfaces, rounded keycaps, and context-aware Return key accenting.

---

## Gesture & Shortcut Quick Reference

| Action | Gesture / Input |
| :--- | :--- |
| **Type secondary number/symbol** | Swipe **down** on any letter, number, or punctuation key |
| **Slide-to-Type (QuickPath)** | Glide finger across letter keys; tap alternate words in top bar or Backspace to undo whole word |
| **Accents & extended subkeys** | **Long-press** a key (e.g., `.`, `-`, `$`, vowels), slide to desired item, and lift |
| **Move text cursor (Trackpad)** | **Long-press Spacebar** and drag, OR **two-finger parallel drag** anywhere on keyboard |
| **Select text (Trackpad)** | Engage **Shift** first, tap a **2nd finger** while spacebar-dragging, or add a **3rd finger** during 2-finger drag |
| **Switch to Floating / Merge Split** | **Two-finger pinch inward** on the keyboard |
| **Expand Floating / Split Landscape** | **Two-finger spread outward** on the keyboard |
| **Move Floating keyboard** | Drag the top shortcut bar / grip handle |
| **Delete whole word** | **Swipe left** from Backspace, or **hold Backspace** for accelerated word deletion |
| **Two-thumb Shift or `?123`** | Hold `Shift` or `?123` with one thumb while tapping keys with the other |
| **Caps Lock** | **Double-tap Shift** |
| **Insert `. `** | **Double-tap Space** (tap Backspace to undo) |
| **Insert em-dash (`—`)** | Type `--` |
| **Quick Mode & Settings menu** | **Long-press Dismiss** key (bottom-right) OR **right-click / long-press** the top bar keyboard icon |
| **Dismiss keyboard** | Tap Dismiss key, swipe **down** on the docked shortcut bar, or tap the top bar keyboard icon |

---

## Requirements

- **GNOME Shell 50** on **Wayland** (e.g., **Ubuntu 26.04 LTS**)
- GNOME's built-in Screen Keyboard enabled (*Settings → Accessibility → Typing → Screen Keyboard*, or automatic tablet touch mode; can also be toggled via PadOSK's top bar icon)

---

## Installation

### Option 1: Install from Prebuilt Zip (GitHub Release)

Download `padosk@philliplanos.github.io.shell-extension.zip` from the latest release and run:

```bash
gnome-extensions install --force padosk@philliplanos.github.io.shell-extension.zip
```

### Option 2: Build & Install from Source

```bash
git clone https://github.com/philliplanos/padosk.git
cd padosk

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

On GNOME Wayland, **log out and log back in** after installing or updating an extension, then enable it:

```bash
gnome-extensions enable padosk@philliplanos.github.io
```

### Preferences

Open settings anytime via the **long-press Dismiss menu**, the **top bar keyboard icon** (right-click / long-press), the **GNOME Extensions** app, or:

```bash
gnome-extensions prefs padosk@philliplanos.github.io
```

### Uninstall

```bash
gnome-extensions disable padosk@philliplanos.github.io
gnome-extensions uninstall padosk@philliplanos.github.io
```

---

## Documentation

- [**Architecture & Technical Reference**](docs/ARCHITECTURE.md) — Module breakdown, GNOME Shell `InjectionManager` hooks, Wayland window-lifting design, gesture arbitration, security/privacy model, and full GSettings schema reference.
- [**Changelog**](CHANGELOG.md) — Version history and highlights.
- [**Publishing & Sharing Guide**](PUBLISHING.md) — Step-by-step instructions for publishing to GitHub, GNOME Extensions (`extensions.gnome.org`), and sharing with the Ubuntu community.

---

## License

Licensed under the **GNU General Public License v2.0 or later** (`GPL-2.0-or-later`). See [LICENSE](LICENSE) for the full text.
