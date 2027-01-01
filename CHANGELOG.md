# Changelog

All notable changes to **PadOSK** are documented in this file.

## v3.5.0 - 2027-01-01

- **Per-key adaptive touch model & period-steal protection** (`lib/touchModel.js`, `lib/touchAccuracy.js`, `lib/keyboardEnhancer.js`):
  - Added `AdaptiveTouchModel` (`~/.local/share/padosk/touch-model.json`), maintaining a per-key running average of where each key is actually tapped (per layout mode: `docked` / `split` / `floating`), confirmed only when the key is not backspaced, capped at `±40%` of key width (`±35%` height), and skipping password/sensitive fields and lock/greeter sessions.
  - Seeded the model with a mirrored horizontal outward correction (`±18%` at the outer edges, countering inward drift where left-side keys land slightly right and right-side keys land slightly left) plus a vertical parallax prior.
  - Added a distance penalty on `.` (`+26%` key width) and `,` (`+14%` key width) whenever competing with an adjacent letter key and enabled border re-evaluation on direct `.`/`,` hits so the period key stops stealing taps from `m`.

## v3.4.1 - 2027-01-01

- **Measured touch-accuracy calibration, dynamic border targets & rollover flush** (`lib/touchAccuracy.js`, `lib/predictiveText.js`, `lib/keyboardEnhancer.js`, `extension.js`, `stylesheet.css`):
  - Compensated the measured `+6.1 lpx` mean (`+6.8 lpx` median) vertical touch offset by shifting touch lookup `-4.5 lpx` upward (glass/finger-pad parallax compensation) and reducing `.padosk-main-label` `padding-top` from `5px` → `2px`.
  - Widened Floating-mode keycaps slightly by tightening `.key-container` padding (`4.5px 4px` → `3px 2px`), halving horizontal dead gutters.
  - Replaced `edgeDist`-skewed gap scoring with pure center-distance Voronoi cells and extended iOS-style predictive dynamic hit-target tie-breaking to ambiguous outer-border direct hits as well as gaps (fixing misses like `qui[c/v]kly` and `d[o/i]ne` in text fields while leaving center taps and terminals unaffected).
  - Added temporary stage-level release tracking for routed touches so `TOUCH_END` is never lost if a finger drifts off `#keyboard`, cleared stale touch slots on `?123`/layer changes, and added rollover flush (committing a held plain letter key when a second finger taps another letter after `45–240 ms`) so fast two-thumb `n+g` / `k+l` rollover never drops or reorders keys.

## v3.4.0 - 2027-01-01

- **Full-cell touch accuracy, dead-gap elimination, rollover & gesture disambiguation** (`lib/touchAccuracy.js`, `lib/predictiveText.js`, `lib/smartTyping.js`, `lib/constants.js`, `lib/flickKey.js`, `lib/trackpad.js`, `lib/modeGestures.js`, `lib/quickPath.js`, `lib/keyboardEnhancer.js`):
  - Added `TouchAccuracyController` to eliminate dead gaps between keys (`.key-container` padding gutters and outer keyboard apron): touches landing in any gap/border are routed cleanly to the nearest key cell with `:active` feedback and synchronized keycap pop-up previews, while keeping the transparent Split-mode gap untouched.
  - Added iOS-style predictive hit-area tie-breaking (`PredictiveTextEngine.getNextCharScore`) for ambiguous border/gap taps between two adjacent letter keys.
  - Fixed GNOME Shell's falsy `slot === 0` rollover bug when rapid overlapping taps hit the same key, and hardened multi-finger rollover across keys.
  - Prevented gesture recognizers from swallowing normal taps or fast two-thumb typing rollover:
    - `PinchModeGesture` and `TrackpadController` now require **both** fingers to move (`>= 10-12` logical px) and use higher engage thresholds (`28px` / `24px`), so one stationary thumb plus one lifting thumb never cancels both keys.
    - `QuickPathController` now requires substantial cross-key travel (`>= 24px` and `0.85–0.90x` key width) before engaging, leaving slightly rolling taps untouched.
    - `FlickKey` raised downward threshold from `18px` to `24px` and tightened vertical angle (`dy > |dx| * 1.15`).

## v3.3.0 - 2027-01-01

- **Fixed automatic touch pop-up across Firefox, PWAs, Electron (Grok Bot), GTK, and IBus apps** (`lib/autoPopup.js`, `extension.js`):
  - `_oskAllowed()` now respects `org.gnome.desktop.a11y.applications screen-keyboard-enabled` in addition to `seat.get_touch_mode()`, matching GNOME Shell's own `KeyboardManager._syncEnabled()` so auto-popup works on 2-in-1 devices (e.g. Surface Pro with Type Cover attached) whenever the screen keyboard is enabled.
  - Track touch input directly from stage `TOUCH_BEGIN` / `TOUCH_END` events (distinguishing real taps from scrolls) instead of relying solely on `last-device-changed`, which stayed `null` if the touchscreen was already active at login.
  - Removed the X11-only restriction on IBus `focus-in` so Wayland apps using IBus/portal also trigger auto-popup, hooked `InputMethod.prototype.update()` for immediate reaction to `text-input-v3` focus-in, and recognized `Clutter.Text` entries (including the lock screen password field).
  - Guarded all `Main.keyboard` visibility checks against disposed objects during Shell shutdown (fixing `lib/autoPopup.js:213`).
- **Improved Waydroid Android bridge** (`lib/androidBridge.js`, `~/.local/bin/waydroid-padosk-bridge`):
  - Added IP discovery fallbacks (`dnsmasq.waydroid0.leases`, `ip neigh`, `192.168.240.112`) when `waydroid status` reports `IP address: UNKNOWN`.
  - Bumping `android-text-focus` on repeated `showSoftInput` taps now clears the dismissed latch so tapping the same Android field reopens PadOSK.
- **Lock screen (`unlock-dialog`) & GDM greeter session-mode support** (`metadata.json`, `extension.js`, `lib/keyboardEnhancer.js`, `lib/modeGestures.js`):
  - Declared `"session-modes": ["user", "unlock-dialog", "gdm"]` and added a `Main.sessionMode` `'updated'` handler that safely removes the panel indicator, pauses the Android bridge, hides settings/clipboard actions, and clears in-memory clipboard history when locked or on the greeter.
- **Touch Copy/Paste, Terminal Detection, "Type Clipboard", and In-Memory Clipboard History** (`lib/constants.js`, `lib/keySynth.js`, `lib/clipboardManager.js`, `lib/shortcutBar.js`):
  - Fixed `Clutter.InputContentPurpose.TERMINAL` detection (Mutter 18 enum value `12`, not hardcoded `10`) and added `gtk_application_id` plus `antigravity` and additional terminal emulators so Copy/Paste reliably send `Ctrl+Shift+C` / `Ctrl+Shift+V` in terminals and `Ctrl+C` / `Ctrl+V` elsewhere.
  - Kept Copy, Paste, and a new 1-tap **Type** (Type Clipboard) button visible across Docked, Split, and Floating modes.
  - **Type Clipboard** types `St.Clipboard` text as chunked virtual key events for TUIs with no paste binding, strips trailing newlines so Enter is never auto-pressed, and shows a confirmation popover (with an optional single-line mode) before typing >2,000 characters or multi-line text.
  - Added an in-memory **Clipboard History** popover (last 10 text items, accessible via the history button or long-pressing Paste/Type, never persisted to disk, skipping password/sensitive fields, cleared immediately on lock).

## v3.2.1 - 2026-12-31

- **Fixed PadOSK 3.2.0 failing to load**: extension.js used NUMBER_ROW_KEYS, IPADOS_EXTENDED_KEYS, PERIOD_SUBKEYS_TEXT and PERIOD_SUBKEYS_URL without importing them, so the extension stayed in the ERROR state and every keyboard layout update threw a ReferenceError. They are now imported from lib/constants.js. A static check (ESLint no-undef plus an import/export cross-check) over extension.js, prefs.js and lib/*.js finds no other undefined or missing imports.
- **GNOME Shell crash protection**: reading the smart-window-lift setting now checks that the key exists in the loaded schema first (lib/constants.js getBoolSetting). At 21:43 PT on 2026-12-31 GNOME Shell aborted (SIGABRT) when PadOSK read that key and the schema loaded by the running Shell did not contain it. A missing key now falls back to the default (on) instead of taking down the session.

## v3.2.0 - 2026-12-31

- **Fixed PadOSK failing to load in 3.1.x**: extension.js used ACCENT_RETURN_PURPOSES and NUMROW_SKIP_PURPOSES without importing them, so the extension ended in the ERROR state and its keyboard layout step threw. Both are now exported from lib/keyboardEnhancer.js and imported.
- **Waydroid / Android apps** (lib/androidBridge.js): PadOSK can now open when an editable text field is focused inside a Waydroid Android window and close when that field loses focus. Waydroid does not use Wayland text-input, so the optional waydroid-padosk-bridge user service watches Android input-method events over adb and writes the new android-text-focus setting. The keyboard only opens while a Waydroid window has focus, stays closed after you dismiss it until the field changes, and the normal auto-popup no longer closes it for lack of text-input focus.

## v3.1.1 - 2026-12-31

- Fixed the **?123** key sometimes switching straight back to letters unless Caps Lock was on. Automatic capitalization and content-hint updates, which also run when the text cursor moves, no longer change a selected numbers/symbols layer.
- Releasing **?123** now returns to letters only after holding it for more than 300 ms and pressing another key during that hold. A normal tap always keeps the numbers layer.

## v3.1.0 - 2026-12-31

- **Automatic pop-up on touch focus** (`lib/autoPopup.js`): the keyboard now opens by itself when a text field gains input focus right after a touch, and closes when that focus goes away, like iPadOS. GNOME Shell only opens its keyboard when an app explicitly requests the input panel; terminals do, but Firefox and Electron apps (including Grok Bot) often focus a text field without requesting it. PadOSK now detects input-method focus after touch input (Wayland text-input focus, plus IBus focus for X11/XWayland clients) and opens the keyboard itself. It only acts when the last input device was the touchscreen and the session is in touch mode, never opens on the lock screen, and does not reopen after you dismiss the keyboard until you touch again.
- **Code cleanup for extensions.gnome.org review**: moved the per-keyboard `KeyboardEnhancer` and its layout constants out of `extension.js` into `lib/keyboardEnhancer.js`, removed leftover comments, and made `disable()` tear down the new auto-popup controller (signals and timers) along with everything else.
- **Documented data sources and licenses** for `data/words.txt` (SCOWL / `wamerican`) and `sounds/*.wav` (procedurally generated) in the README.

## v3.0.0 - 2026-12-31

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
