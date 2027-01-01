# Changelog

All notable changes to **PadOSK** are documented in this file.

## v3 (2026-12-31)

Major tablet-ergonomics release bringing PadOSK on GNOME Shell 50 (Ubuntu 26.04 LTS Wayland) to full iPadOS-grade daily usability.

### Added
- **QuickType Predictive Text & Smart Auto-Correct** (`lib/predictiveText.js`, `data/words.txt`):
  - Offline 18,000-word frequency-ranked dictionary for 3-slot live completions, next-word predictions, and high-confidence contraction/typo autocorrection.
  - 1-tap Backspace undo for auto-corrections and double-space periods; smart punctuation spacing after picked suggestions.
  - Automatically disabled in terminals, URLs, emails, passwords, and PIN inputs.
- **QuickPath Slide-to-Type** (`lib/quickPath.js`):
  - Glide across keys with a smooth glowing tapered Cairo trail, frequency-ranked path matching, alternate word candidates in the QuickType bar, and 1-tap Backspace whole-word undo.
  - Clean gesture disambiguation against swipe-down flick keys and multi-finger trackpad/pinch gestures.
- **Top Bar Keyboard Indicator** (`lib/panelIndicator.js`):
  - Single tap toggles GNOME's OSK without stealing text focus; right-click or touch long-press opens a quick mode, Number Row, and Preferences menu.
- **Interactive Pinch-to-Float / Split & Long-Press Dismiss Menu** (`lib/modeGestures.js`):
  - Live 1:1 two-finger pinch/spread transitions between Docked, Floating (with live `440–740` px width resizing), and Landscape Split modes.
  - Long-press the Dismiss key for an iPadOS-style quick layout & settings popover.
- **Keycap Pop-Up Previews** (`lib/keyPopup.js`):
  - Floating enlarged preview bubble above pressed keys that dynamically morphs to show the secondary flick character during downward swipes.
- **Subtle Key Click Sounds** (`lib/keySound.js`, `sounds/*.wav`):
  - Low-latency acoustic tap, modifier, and delete feedback via GNOME's native `Meta.SoundPlayer`.
- **Press-Hold-Slide Subkeys Overhaul** (`lib/subkeysFix.js`):
  - True press-hold → slide-to-select → lift-to-commit touch UX with Apple HIG `44×44` pt hit targets.
  - Curated `.` subkeys for prose vs. URL/email contexts, plus iPadOS extended keys (`– — •`, `€ £ ¥ ¢`, `¿`, `¡`, curly quotes, etc.).
- **Two-Thumb Shift / `?123` Hold & Enhanced Backspace**:
  - Hold `Shift` or `?123` with one thumb while typing with the other; auto-return to `ABC` on Space/Return after symbols.
  - Swipe left from Backspace to delete whole words, or hold Backspace for accelerated word-by-word deletion.
- **Terminal Sticky `Ctrl` / `Alt` Pills**:
  - Automatically surfaces sticky `Ctrl` / `Alt` pills and uses `Ctrl+Shift+C` / `Ctrl+Shift+V` in terminal emulators.

### Fixed
- Fixed GNOME Shell extended subkeys crash (`targetActor === null` in `_onCapturedEvent`) and Clutter `EVENT_STOP` warnings on `TOUCH_CANCEL` / `LEAVE`.
- Improved emoji panel layout density in Floating (`6x4`) vs. Docked/Split (`10x4`) modes and refined cross-app emoji insertion + Recent tab + hold-to-repeat Backspace.
- Hardened Wayland window lifting and gesture arbitration across Docked, Split, and Floating modes.

---

## v1 (2026-12-30)

Initial GNOME Shell 50 prototype and foundation:
- Docked, Landscape Split, and Floating layout modes with automatic Light/Dark styling.
- Shortcut bar (Undo, Redo, Cut, Copy, Paste, Select All, Esc, Tab, arrows, optional `1–0` number row).
- Swipe-down flick keys, spacebar/two-finger cursor trackpad, basic smart typing, emoji commit fix, and Clutter `translation_y` Wayland window lifting.
