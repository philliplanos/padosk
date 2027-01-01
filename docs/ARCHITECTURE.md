# PadOSK Architecture & Technical Reference

This document explains how **PadOSK** (`padosk@philliplanos.github.io`, v3.5.0) extends GNOME Shell 50's native Wayland on-screen keyboard, how every module in `lib/` works, how signals and lifecycle cleanup operate across session modes, how the Waydroid bridge communicates with PadOSK, and every GSettings key exposed.

---

## 1. Design Philosophy

1. **In-place enhancement, not replacement**: GNOME Shell's built-in `Keyboard` (`ui/keyboard.js`) already integrates with Mutter, Wayland `text-input-v3`, IBus, multi-language XKB layouts, and Accessibility settings. PadOSK attaches a `KeyboardEnhancer` controller to each `Keyboard` instance via GNOME Shell's `InjectionManager` and cleanly reverses all overrides and actor changes in `disable()`.
2. **Touch-first & zero-focus-stealing**: Controls such as the top-bar indicator, shortcut bar, clipboard/type popovers, and dismiss menu set `can_focus = false`, so tapping them never steals focus or tears down an app's `text-input-v3` session.
3. **100% offline & self-contained extension**: Pure GJS + St + Clutter + Cairo + `Meta.SoundPlayer` + bundled `data/words.txt` and `sounds/*.wav`. The extension itself spawns zero subprocesses and makes zero network calls. *(Android/Waydroid support is decoupled via a single GSettings string key written by an optional user systemd service.)*
4. **Session-mode & sensitive-field safety**: Supports `user`, `unlock-dialog`, and `gdm` session modes. Automatically strips user-only chrome (panel indicator, prefs action, clipboard controls, Android bridge) and clears in-memory clipboard history on lock/greeter transitions, and suppresses predictions/autocorrect/clipboard capture in `PASSWORD` / `SENSITIVE_DATA` / `HIDDEN_TEXT` fields.

---

## 2. Repository & Module Map (All 21 `lib/` Modules)

```text
padosk/
├── extension.js                  # PadOskExtension entry point, InjectionManager hooks, session-mode lifecycle
├── prefs.js                      # GTK4 / Libadwaita preferences UI
├── stylesheet.css                # Adaptive Light & Dark iPadOS-inspired styling + popovers
├── metadata.json                 # UUID, GNOME Shell 50, session-modes ["user","unlock-dialog","gdm"], version
├── LICENSE                       # GPL-2.0-or-later
├── schemas/
│   └── org.gnome.shell.extensions.padosk.gschema.xml
├── data/
│   └── words.txt                 # 18,000-word offline frequency-ranked English dictionary (SCOWL-derived)
├── sounds/
│   ├── key-tap.wav               # Standard letter/character tap
│   ├── key-mod.wav               # Modifier / Enter / Space thock
│   └── key-del.wav               # Backspace / delete tick
├── tools/
│   └── touch-accuracy-test.py    # Repeatable event6 + pangram accuracy benchmark (excluded from E.G.O. zip)
└── lib/
    ├── androidBridge.js          # Watches `android-text-focus` GSetting to show/hide OSK for Waydroid windows
    ├── autoPopup.js              # iPad-style touch auto-popup across text-input-v3, IBus, and Clutter.Text
    ├── clipboardManager.js       # In-memory 10-item clipboard history + "Type clipboard" confirmation popover
    ├── constants.js              # Thresholds, flick maps, extended subkeys, terminal & password detection, safe GSettings read
    ├── emojiFix.js               # Cross-app emoji commit fix, persistent Recent tab, hold-to-repeat Backspace
    ├── flickKey.js               # Dual-label keycaps & capture-phase downward flick recognizer
    ├── keyPopup.js               # Floating enlarged keycap preview bubble
    ├── keySound.js               # Low-latency Meta.SoundPlayer acoustic feedback with debounce
    ├── keySynth.js               # Clutter virtual keyboard synthesizer, context shortcuts, chunked typeText()
    ├── keyboardEnhancer.js       # Per-Keyboard orchestrator: layout modes, split/float geometry, sub-controllers
    ├── modeGestures.js           # 1:1 interactive pinch-to-float/split/resize + long-press Dismiss menu
    ├── panelIndicator.js         # Non-focus-stealing top-bar OSK toggle & quick menu (user mode only)
    ├── predictiveText.js         # Prefix completions, next-word predictions, typo autocorrect, char likelihood
    ├── quickPath.js              # Slide-to-Type path matcher & glowing tapered Cairo ribbon trail
    ├── shortcutBar.js            # Undo/Redo/Cut/Copy/Paste/Type/History/Select All, QuickType, Ctrl/Alt, arrows
    ├── smartTyping.js            # Auto-cap, double-space period, double-tap Shift Caps Lock, smart punctuation, undo
    ├── subkeysFix.js             # Press-hold-slide-lift subkeys UX + GNOME Shell null-target crash fix
    ├── touchAccuracy.js          # Full-cell hit routing, period-steal guard, predictive borders, rollover flush, slot-0 guard
    ├── touchModel.js             # Per-key adaptive touch-offset model persisted to ~/.local/share/padosk/touch-model.json
    ├── trackpad.js               # Spacebar long-press & two-finger parallel drag cursor/selection trackpad
    └── windowLift.js             # Wayland Clutter translation_y window lifter (supports maximized windows)
```

---

## 3. GNOME Shell Integration (`InjectionManager` Hooks)

`PadOskExtension._patchPrototypes()` uses `InjectionManager.overrideMethod` on 12 methods across `InputMethod`, `KeyboardManager`, and `Keyboard` (all reverted automatically via `this._injectionManager.clear()` in `disable()`):

| Target Prototype | Method | Purpose |
| :--- | :--- | :--- |
| `InputMethod.prototype` | `update` | Calls `AutoPopupController.notifyInputMethodUpdate()` so Wayland `text-input-v3` focus-in triggers immediate evaluation even when `content-purpose` is unchanged. |
| `KeyboardManager.prototype` | `_syncEnabled` | Detects newly created `Keyboard` actors and attaches a `KeyboardEnhancer`. |
| `Keyboard.prototype` | `_addRowKeys` | Injects optional `1–0` number row, curates `.` and iPadOS extended subkeys, snapshots `strings`/`width` before GNOME mutates them, and wires flick, popup, trackpad, subkeysFix, and two-thumb hold handlers. |
| `Keyboard.prototype` | `_updateLayout` | Converts rows into left/right split cards when landscape Split mode is active. |
| `Keyboard.prototype` | `_setActiveLevel` | Re-syncs layout, Shift visual state, and responsive `EmojiSelection` grid ratio (`6x4` Floating vs `10x4` Docked/Split). |
| `Keyboard.prototype` | `_setLatched` | Syncs active-Shift vs. Caps-Lock styling. |
| `Keyboard.prototype` | `_relayout` | Computes geometry for Docked, Split, and draggable/resizable Floating modes. |
| `Keyboard.prototype` | `_animateShow` / `_animateShowComplete` / `_animateHide` | Coordinates Floating position, cancels active gestures/typing, and drives `WindowLiftController`. |
| `Keyboard.prototype` | `setCursorLocation` | Routes Wayland cursor rects to `WindowLiftController` (guarded via `getBoolSetting()`). |
| `Keyboard.prototype` | `_updateLevelFromHints` | Preserves manually selected numbers/symbols layers and prevents stock hint resets from clobbering `SmartTypingController` auto-cap. |
| `Keyboard.prototype` | `addSuggestion` / `resetSuggestions` | Collapses GNOME's stock empty suggestion strip dynamically. |

---

## 4. Signals, Lifecycle, and `enable()` / `disable()` Cleanup

### Ownership Graph
`PadOskExtension` (`extension.js`) owns:
- `this._settings` (`changed::show-panel-indicator` signal)
- `Main.sessionMode` (`updated` signal → `_syncSessionMode()`)
- `this._injectionManager` (cleared in `disable()`)
- `this._autoPopup` (`AutoPopupController`)
- `this._androidBridge` (`AndroidBridgeController`, active in `user` mode only)
- `this._panelIndicator` (`PadOskPanelIndicator`, active in `user` mode only)
- `this._activeEnhancer` (`KeyboardEnhancer`, attached to `Main.keyboard._keyboard`, tracked in a `WeakMap`)

### Signals & Timers Cleaned Up on `disable()`
Every controller stores its GObject signal IDs and `GLib.timeout_add` / `GLib.idle_add` source IDs and tears them down symmetrically in `destroy()`:

| Controller | Connected Signals & Sources | Teardown Action |
| :--- | :--- | :--- |
| `PadOskExtension` | `Main.sessionMode::updated`, `settings::changed::show-panel-indicator` | Disconnects both, destroys bridge/autoPopup/indicator/enhancer, clears `InjectionManager`, restores stock `Keyboard` keys/layout/position. |
| `AutoPopupController` | `a11ySettings::changed`, `global.backend::last-device-changed`, `global.stage::captured-event`, `global.stage::notify::key-focus`, `Main.inputMethod` (`cursor-location-changed`, `surrounding-text-set`, `notify::content-purpose`, `notify::content-hints`, `input-panel-state`), `IBusManager` (`focus-in`, `focus-out`), `global.display::notify::focus-window`, `Main.keyboard::visibility-changed`, recheck/poll/lost-focus timers | Removes all timers, disconnects all signals (guarding disposed `Main.keyboard`), sets `_enabled = false`. |
| `AndroidBridgeController` | `settings::changed::android-text-focus`, `global.display::notify::focus-window`, `Main.keyboard::visibility-changed`, show/hide timers | Disconnects signals, clears timers, releases external hold, closes OSK if bridge-opened. |
| `KeyboardEnhancer` | `global.display::notify::focus-window`, `keyboard::destroy`, `interfaceSettings` (`color-scheme`, `gtk-theme`), `settings` (8 keys), hold-layer stage capture, backspace accel timer | Disconnects all signals, destroys all child controllers (`WindowLift`, `DismissMenu`, `ClipboardManager`, `TouchAccuracy`, `QuickPath`, `PinchModeGesture`, `Trackpad`, `ShortcutBar`, `SmartTyping`, `KeyPopup`, `KeySound`, `KeySynth`), restores `KeyboardController` patches, removes added actors & CSS classes. |
| `ClipboardManager` | `global.display.get_selection()::owner-changed`, temporary `global.stage::captured-event` while popover open | Closes popovers, clears in-memory history array, disconnects selection owner signal. |
| `TouchAccuracyController` | `keyboard::captured-event`, temporary `global.stage::captured-event` (while routed touches are active), owned `AdaptiveTouchModel` | Cancels routed touches, disconnects stage/keyboard capture signals, and destroys `AdaptiveTouchModel`. |
| `AdaptiveTouchModel` | `_confirmTimerId` (1.5 s auto-confirm), `_saveTimerId` (5 s debounced JSON write) | Confirms pending tap (in `user` mode), removes timers, and flushes dirty offsets to `~/.local/share/padosk/touch-model.json`. |
| `KeySynth` | `Clutter.VirtualInputDevice`, chunked `typeText` & clipboard-restore timers | Cancels active typing timer, removes pending timers, calls `_device.run_dispose()`. |

---

## 5. Session Modes (`user`, `unlock-dialog`, `gdm`)

`metadata.json` declares `"session-modes": ["user", "unlock-dialog", "gdm"]`.

Because GNOME Shell keeps an extension **enabled** across `user ↔ unlock-dialog` transitions (it emits `Main.sessionMode::updated` instead of calling `disable()`), `PadOskExtension._syncSessionMode()` reacts dynamically whenever `Main.sessionMode.isLocked || Main.sessionMode.isGreeter` changes:

| Feature / Component | `user` mode | `unlock-dialog` (Lock Screen) | `gdm` (Login Screen) |
| :--- | :---: | :---: | :---: |
| Enhanced keyboard, flicks, subkeys, touch accuracy | Active | Active | Active |
| `AutoPopupController` | Active for Wayland/IBus/Clutter.Text | Active **only** when editable `Clutter.Text` (password entry) is focused | Active **only** when editable `Clutter.Text` is focused |
| Top-bar `PadOskPanelIndicator` | Shown (per setting) | **Destroyed / hidden** | **Destroyed / hidden** |
| Dismiss menu "Keyboard Settings…" | Shown | **Hidden** | **Hidden** |
| Shortcut bar Copy/Paste/Type/History | Shown | **Hidden** | **Hidden** |
| `ClipboardManager` in-memory history | Records (skips passwords) | **Cleared immediately**, paused | **Cleared / paused** |
| `AdaptiveTouchModel` (`touch-model.json`) | Active (skips passwords) | **Not loaded / not updated / not saved** | **Not loaded / not updated / not saved** |
| `AndroidBridgeController` | Active | **Destroyed / paused** | **Destroyed / paused** |
| QuickType predictions & autocorrect | Active (disabled in passwords/terminals) | Suppressed (`PASSWORD` purpose + restricted mode) | Suppressed (`PASSWORD` purpose + restricted mode) |

---

## 6. Waydroid / Android Bridge Data Flow

Waydroid Android windows do not use Wayland `text-input-v3`, so GNOME Shell never receives focus events from Android `EditText` widgets. PadOSK decouples Android detection into a lightweight user systemd service (`waydroid-padosk-bridge.service`, `MemoryMax=300M`) communicating through a single GSettings string key (`android-text-focus`):

```text
Waydroid Android container (192.168.240.112:5555)
   │  adb logcat (GoogleInputMethodService:I, InputMethodManager:D, InputMethodManagerService:I)
   ▼
~/.local/bin/waydroid-padosk-bridge  (user systemd unit: waydroid-padosk-bridge.service)
   │  • Discovers Waydroid IP (waydroid status → dnsmasq.waydroid0.leases → ip neigh → 192.168.240.112)
   │  • Keeps Android `show_ime_with_hard_keyboard=0` so Gboard stays hidden
   │  • Parses onStartInput(inputType != 0), showSoftInput(), hideSoftInput()
   │  • Writes GSettings `org.gnome.shell.extensions.padosk android-text-focus` = "1:<counter>" or "0:<counter>"
   ▼
lib/androidBridge.js (AndroidBridgeController, user mode only)
   │  • Watches `changed::android-text-focus` and `global.display::notify::focus-window`
   │  • Checks focused window WM_CLASS / app_id starts with `waydroid`
   │  • New "1:<counter>" clears `_dismissed` latch so re-tapping a field reopens OSK
   │  • Calls `autoPopup.setExternalHold(true)` so AutoPopupController does not close OSK for lack of text-input focus
   ▼
Main.keyboard._keyboard.open(true) / close(true)
```

---

## 7. Key Subsystem Details

### Touch Accuracy, Adaptive Touch Model & Gesture Arbitration (`touchAccuracy.js`, `touchModel.js`, `flickKey.js`, `quickPath.js`, `trackpad.js`, `modeGestures.js`)
- **Per-key adaptive touch model (`lib/touchModel.js`)**:
  - Persists per-key normalized offset averages (`{nx, ny, count}` in key-width / key-height units, keyed by `layout-mode`: `docked` / `split` / `floating`) to `~/.local/share/padosk/touch-model.json` (`0700` directory, debounced 5 s save and flushed on keyboard hide/destroy).
  - **Seed prior**: Starts with a mirrored horizontal outward correction (`SEED_HORIZ_EDGE = 0.18` scaled by normalized distance from keyboard center `relX ∈ [-1, +1]`, countering inward thumb drift where left-side taps land right and right-side taps land left) plus a vertical glass-parallax prior (`SEED_VERT_PARALLAX = 0.10`), smoothly blended into learned taps (`PRIOR_WEIGHT = 4`, steady-state EMA window `MAX_EMA_WINDOW = 24`).
  - **Confirmation & bounds**: Taps on `a–z`, `.`, and `,` outside password/sensitive contexts (`isPasswordContext`) and outside `unlock-dialog`/`gdm` modes are staged as pending and folded into the running average only once confirmed (next non-Backspace key, Space/Return/navigation via `onConfirmPending()`, hide via `onKeyboardHidden()`, or `AUTO_CONFIRM_MS = 1500 ms`). Backspace (`onBackspace()`) discards the pending sample immediately; taps beyond `OUTLIER_LIMIT = 0.65` are ignored; final offsets are hard-capped at `MAX_OFFSET_X = ±0.40` (40% key width) and `MAX_OFFSET_Y = ±0.35` (35% key height).
- **Full-cell hit routing, period-steal guard & dynamic predictive borders (`lib/touchAccuracy.js`, `stylesheet.css`)**:
  - Routes `TOUCH_BEGIN` events in `.key-container` dead gutters (tightened in Floating mode to `3px 2px`, with `.padosk-main-label` `padding-top: 2px`), outer apron, or adaptable direct-hit keys (`a–z`, `.`, `,`) to the adapted Voronoi nearest key cell, syncing `:active` and `KeyPopupController` and attaching a temporary stage-level `captured-event` listener so `TOUCH_END` is never lost if a finger drifts off `#keyboard`.
  - Applies a distance penalty to `.` (`+26%` key width) and `,` (`+14%` key width) whenever a single-letter key is within `1.45 * avgW` so `.` stops stealing taps from `m` while deliberate center taps on `.` still commit.
  - Runs iOS-style predictive hit-target tie-breaking (`PredictiveTextEngine.getNextCharScore()`, `BORDER_DIFF_MAX_RATIO = 0.34`, `PREDICTIVE_MIN_SCORE = 0.28`, `PREDICTIVE_SCORE_MARGIN = 0.14`) on both gap touches and ambiguous outer-border direct hits between two adjacent letter keys in standard text fields.
- **Rollover flush & slot hygiene**:
  - When a second finger taps a plain letter key while finger 1 has held another plain letter key for `45–240 ms` (`ROLLOVER_FLUSH_MIN_US`..`ROLLOVER_FLUSH_MAX_US`), finger 1 is flush-committed immediately so fast two-thumb rollover (e.g. `n+g`, `k+l`) never drops or reorders keys.
  - Guards GNOME Shell's falsy `slot === 0` rollover collision and resets tracked touch slots on layout/layer switches (`resetOnLayoutChange()`).
- **Two-finger rollover protection**:
  - `PinchModeGesture` requires **both** fingers to move `>= 10` logical px plus `>= 28` logical px span delta and `>= 16%` span ratio change.
  - `TrackpadController` requires **both** fingers to move `>= 12` logical px in the same direction (`dot > 0`) plus `>= 24` logical px centroid drag.
  - `QuickPathController` requires `>= max(24px, 0.85 * avgKeyW)` total travel plus crossing `>= 3` distinct keys or `>= 0.85–0.90 * avgKeyW` cross-key glide.
  - `FlickKey` requires `>= 24` logical px downward drag with `dy > |dx| * 1.15`.

### Context-Aware Copy/Paste, Type Clipboard & Clipboard History (`constants.js`, `keySynth.js`, `clipboardManager.js`)
- `isTerminalContext(window, purpose)` checks `purpose === Clutter.InputContentPurpose.TERMINAL` (`12` in Mutter 18) plus `wm_class`, `wm_class_instance`, and `gtk_application_id` against 28 terminal patterns (including `ptyxis`, `gnome-terminal`, `kgx`, `kitty`, `alacritty`, `antigravity`).
- `KeySynth.typeText()` sends text via `Clutter.VirtualInputDevice` in 16-character chunks every 12 ms (falling back to `Main.inputMethod.commit()` for unmapped Unicode symbols), aborting immediately if focus window changes or the keyboard closes.
- `ClipboardManager` strips trailing newlines so Enter is never auto-pressed, prompts for confirmation above 2,000 characters or on multi-line text (offering verbatim or single-line typing), and tracks up to 10 RAM-only items via `Meta.Selection::owner-changed`, skipping `isPasswordContext()` fields and clearing on lock.

### Wayland Window Lifting (`lib/windowLift.js`)
Uses Clutter `translation_y` on the focused window actor (working even on maximized/tiled windows where Mutter rejects `move_frame()`), preferring `FocusTracker`/`InputMethod` cursor rectangles and falling back to touch coordinates when apps omit cursor geometry.

---

## 8. GSettings Schema Reference

Schema ID: `org.gnome.shell.extensions.padosk`  
Path: `/org/gnome/shell/extensions/padosk/`

| Key | Type | Default | Range / Enum | Description |
| :--- | :--- | :--- | :--- | :--- |
| `layout-mode` | enum | `'docked'` | `docked`, `split`, `floating` | Active keyboard layout mode |
| `theme-style` | enum | `'auto'` | `auto`, `light`, `dark` | Visual theme mode |
| `show-panel-indicator` | boolean | `true` | — | Show top-bar keyboard toggle button |
| `show-shortcut-bar` | boolean | `true` | — | Show shortcut & QuickType bar above keyboard |
| `show-number-row` | boolean | `false` | — | Show dedicated `1–0` number row above QWERTY |
| `enable-predictive-text` | boolean | `true` | — | Show QuickType word completions & next-word predictions |
| `enable-autocorrect` | boolean | `true` | — | Auto-correct common typos/contractions (undoable via Backspace) |
| `enable-quickpath` | boolean | `true` | — | Enable Slide-to-Type (QuickPath) |
| `enable-flick-keys` | boolean | `true` | — | Enable swipe-down flick secondary characters |
| `enable-key-popups` | boolean | `true` | — | Show enlarged keycap preview bubble on press |
| `enable-key-clicks` | boolean | `true` | — | Play subtle acoustic key click sounds |
| `enable-pinch-gestures` | boolean | `true` | — | Enable two-finger pinch to float/split/resize |
| `enable-trackpad` | boolean | `true` | — | Enable spacebar & two-finger cursor trackpad |
| `trackpad-sensitivity` | integer | `16` | `8`–`36` | Logical px per cursor step (lower = faster) |
| `auto-capitalize` | boolean | `true` | — | Auto-capitalize sentences in standard text fields |
| `double-space-period` | boolean | `true` | — | Double-tap Space to insert `. ` |
| `double-tap-shift-caps` | boolean | `true` | — | Double-tap Shift to toggle Caps Lock |
| `enable-smart-punctuation` | boolean | `true` | — | Convert `--` to `—` and tighten spacing before punctuation |
| `smart-window-lift` | boolean | `true` | — | Automatically lift focused windows above the keyboard |
| `floating-x` | double | `0.68` | `0.0`–`1.0` | Normalized horizontal anchor in Floating mode |
| `floating-y` | double | `0.92` | `0.0`–`1.0` | Normalized vertical anchor in Floating mode |
| `floating-width` | integer | `580` | `440`–`740` | Floating keyboard width in logical pixels |
| `recent-emojis` | `as` | `[]` | — | Persisted list of recently used emojis |
| `android-text-focus` | string | `""` | `"1:<n>"` / `"0:<n>"` | Android `EditText` focus state written by optional `waydroid-padosk-bridge` |

---

## 9. Privacy & Security Model

- **Offline-only extension**: Zero network sockets, HTTP calls, or external APIs inside GNOME Shell.
- **No subprocesses in extension**: All keyboard features run in-process in GJS.
- **RAM-only clipboard history**: Never written to disk or GSettings; skips `PASSWORD`, `SENSITIVE_DATA`, and `HIDDEN_TEXT` fields; cleared immediately on screen lock or disable.
- **Aggregate-only adaptive touch model**: `~/.local/share/padosk/touch-model.json` (in a `0700` directory) stores only per-key normalized `{nx, ny, count}` averages per layout mode — never typed text or keystroke sequences — and skips `PASSWORD` / `SENSITIVE_DATA` / `HIDDEN_TEXT` fields as well as `unlock-dialog` and `gdm` session modes.
- **Crash-safe schema reads**: `getBoolSetting()` checks `settings_schema.has_key()` before reading keys to prevent GLib `SIGABRT` on schema mismatches.

## 10. Reference Touch Data

[`docs/data/touch-model-surface-pro-6-sample.json`](data/touch-model-surface-pro-6-sample.json) is a real learned model from one Surface Pro 6 user after the benchmark. It is included as reference data for tuning the default seed and is not loaded automatically. See [Contributing Touch Data](TOUCH-DATA.md).
