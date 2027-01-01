# PadOSK Architecture & Technical Reference

This document explains how **PadOSK** (`padosk@philliplanos.github.io`) extends GNOME Shell 50's native Wayland on-screen keyboard, how its modules interact, how gestures are arbitrated without conflicts, and every GSettings key it exposes.

---

## 1. Design Philosophy

1. **In-place enhancement, not replacement**: GNOME Shell's built-in `Keyboard` (`ui/keyboard.js`) already integrates with Mutter, Wayland `text-input-v3`, IBus, multi-language XKB layouts, and Accessibility settings. PadOSK attaches a `KeyboardEnhancer` controller to each `Keyboard` instance via GNOME Shell's standard `InjectionManager` and cleanly reverses all overrides and actor modifications in `disable()`.
2. **Touch-first & zero-focus-stealing**: Controls such as the top bar toggle, shortcut bar, and dismiss popover never steal keyboard focus (`can_focus = false`), preventing apps from closing their `text-input` session mid-edit.
3. **Zero external dependencies & 100% offline**: Pure GNOME Shell GJS + St + Clutter + Cairo + `Meta.SoundPlayer` + bundled `data/words.txt` and `sounds/*.wav`. No helper daemons, no `GLib.spawn*` subprocesses, and no network requests.
4. **Context-aware safety**: Predictive text, auto-correct, auto-capitalization, and smart punctuation automatically stand down in `PASSWORD`, `PIN`, `URL`, `EMAIL`, `NUMBER`, `DIGITS`, `PHONE`, and `TERMINAL` contexts (detected via both `Clutter.InputContentPurpose` and focused window `WM_CLASS` matching across 23+ Linux terminal emulators).

---

## 2. Repository & Module Map

```text
padosk/
├── extension.js                  # Entry point (PadOskExtension), InjectionManager hooks, KeyboardEnhancer
├── prefs.js                      # GTK4 / Libadwaita preferences window
├── stylesheet.css                # Adaptive Light & Dark iPadOS-inspired theme styles
├── metadata.json                 # Extension UUID, GNOME Shell 50 target, version, schema ID
├── LICENSE                       # GPL-2.0-or-later
├── schemas/
│   └── org.gnome.shell.extensions.padosk.gschema.xml
├── data/
│   └── words.txt                 # 18,000-word offline frequency-ranked English dictionary
├── sounds/
│   ├── key-tap.wav               # Standard letter/character click
│   ├── key-mod.wav               # Modifier / Enter / Space thock
│   └── key-del.wav               # Backspace / delete tick
├── screenshots/                  # Clean Ubuntu 26.04 / GNOME 50 reference screenshots
└── lib/
    ├── constants.js              # Thresholds, flick keymaps (numrow on/off), subkeys, terminal detection
    ├── emojiFix.js               # Cross-app emoji commit fix, persistent Recent tab, hold-to-repeat Backspace
    ├── flickKey.js               # Dual-label keycaps & capture-phase swipe-down flick recognizer
    ├── keyPopup.js               # Floating iPadOS enlarged keycap preview bubble
    ├── keySound.js               # Low-latency Meta.SoundPlayer acoustic feedback with debounce
    ├── keySynth.js               # Clutter virtual keyboard synthesizer & Unicode/clipboard commit helper
    ├── modeGestures.js           # 1:1 interactive pinch-to-float/split/resize + long-press Dismiss popover
    ├── panelIndicator.js         # Non-focus-stealing top bar OSK toggle & quick-menu button
    ├── predictiveText.js         # Prefix completions, bigram/next-word predictions, typo/contraction autocorrect
    ├── quickPath.js              # Slide-to-Type path matcher & glowing tapered Cairo ribbon trail
    ├── shortcutBar.js            # Undo/Redo/Clipboard, QuickType bar, terminal Ctrl/Alt, arrows, mode controls
    ├── smartTyping.js            # Auto-cap, double-space period, double-tap Shift Caps Lock, smart punctuation, undo
    ├── subkeysFix.js             # Press-hold-slide-lift subkeys UX + GNOME Shell crash/warning fixes
    ├── trackpad.js               # Spacebar long-press & two-finger parallel drag cursor/selection trackpad
    └── windowLift.js             # Wayland Clutter translation_y window lifter (works on maximized windows)
```

---

## 3. GNOME Shell Integration (`InjectionManager` Hooks)

`PadOskExtension._patchPrototypes()` uses `InjectionManager.overrideMethod` on 9 methods (all restored automatically via `this._injectionManager.clear()` in `disable()`):

| Target Prototype | Method | Purpose |
| :--- | :--- | :--- |
| `KeyboardManager.prototype` | `_syncEnabled` | Detects newly created `Keyboard` actors and attaches a `KeyboardEnhancer`. |
| `Keyboard.prototype` | `_addRowKeys` | Injects optional `1–0` number row, curates `.` and iPadOS long-press extended subkeys, snapshots `strings`/`width` before GNOME mutates them, and decorates keys with flick, popup, trackpad, subkeysFix, and two-thumb hold handlers. |
| `Keyboard.prototype` | `_updateLayout` | Transforms keyboard layers into left/right split cards when landscape Split mode is active. |
| `Keyboard.prototype` | `_setActiveLevel` | Re-syncs layout, Shift visual state, and responsive `EmojiSelection` grid ratio (`6x4` Floating vs `10x4` Docked/Split). |
| `Keyboard.prototype` | `_setLatched` | Syncs distinct active-Shift vs. Caps-Lock keycap styling. |
| `Keyboard.prototype` | `_relayout` | Computes geometry for Docked, Split, and draggable/resizable Floating modes. |
| `Keyboard.prototype` | `_animateShow` / `_animateShowComplete` / `_animateHide` | Coordinates Floating positioning and `WindowLiftController` without GNOME overwriting `translation_y`. |
| `Keyboard.prototype` | `setCursorLocation` | Routes Wayland cursor geometry to `WindowLiftController` when `smart-window-lift` is enabled. |
| `Keyboard.prototype` | `_updateLevelFromHints` | Prevents stock GNOME hint resets from clobbering `SmartTypingController` auto-capitalization after `. ` or Enter while still respecting explicit `LOWERCASE`/`UPPERCASE` hints and Caps Lock. |
| `Keyboard.prototype` | `addSuggestion` / `resetSuggestions` | Collapses GNOME's native empty suggestion strip dynamically to avoid redundant vertical chrome. |

---

## 4. Key Subsystem Details

### Gesture Arbitration (Flick vs. QuickPath vs. Trackpad vs. Pinch)
Multiple touch recognizers run on the keyboard simultaneously without fighting each other:
- **Multi-touch (`>= 2` fingers)** immediately yields single-finger Flick and QuickPath recognizers.
- **Two-finger motion** distinguishes between:
  - **Opposing radial spread/pinch** → `PinchModeGesture` (1:1 live morph between Docked, Floating, and Split, plus live Floating width resize between `440–740` logical px).
  - **Parallel translation** → `TrackpadController` (cursor movement; adding a 3rd finger toggles text selection).
- **Single-finger motion on a letter key**:
  - **Tap / hold still** → Native key press / `subkeysFix` extended popover (with press-hold → slide → lift selection).
  - **Short downward swipe on one key** (`>= 18` logical px) → `flickKey.js` commits the secondary character and updates `KeyPopupController`.
  - **Horizontal glide across `>= 2` distinct letter keys, or path across `>= 3` distinct keys** → `QuickPathController` engages, cancels native key press & flick highlights, draws a tapered Cairo ribbon trail, resamples the trajectory (`N = 20`), scores against the 18,000-word dictionary, commits the top candidate, and populates alternates in the QuickType bar.

### Wayland Window Lifting (`lib/windowLift.js`)
Mutter prevents `Meta.Window.move_frame()` from pushing maximized windows above the work area, and several apps (Chromium/Electron, XWayland, certain terminals) do not reliably emit `cursor-location-changed`.
`WindowLiftController` solves both:
1. Prefers live cursor coordinates from GNOME's `FocusTracker` / `InputMethod`.
2. Falls back to the last touch/pointer coordinate inside the focused window when cursor rects are absent.
3. Smoothly translates the focused window's Clutter actor via `translation_y` so maximized and tiled windows glide above the keyboard and return seamlessly on dismiss.

### Extended Subkeys Ergonomics & Crash Fixes (`lib/subkeysFix.js`)
Stock GNOME Shell's extended key popover requires lifting and tapping again, and can throw when `targetActor === null` in `_onCapturedEvent` or emit Clutter warnings when returning `EVENT_STOP` on `TOUCH_CANCEL`/`LEAVE`. `subkeysFix.js`:
- Enables true press-hold → slide-to-select → lift-to-commit on touch and pointer while preserving tap-to-select if the user lifts straight off the base key.
- Guards null targets and propagates cancel/leave events cleanly.
- Enforces Apple HIG `44×44` pt minimum touch targets and auto-sizing for multi-character subkeys (`.com`, `.org`, `.net`, `.io`).

### Cross-App Emoji Reliability (`lib/emojiFix.js`)
Patches `KeyboardController.commit()` and enhances `EmojiSelection` so multi-codepoint emojis insert cleanly across GTK/GNOME apps, Firefox, Chromium/Electron, and terminal emulators. Adds a persistent Recently Used (`🕒`) tab backed by the `recent-emojis` GSettings key (up to 30 entries, seeded with common defaults) and a hold-to-repeat Backspace key inside the emoji bar.

---

## 5. GSettings Schema Reference

Schema ID: `org.gnome.shell.extensions.padosk`  
Path: `/org/gnome/shell/extensions/padosk/`

| Key | Type | Default | Range / Enum | Description |
| :--- | :--- | :--- | :--- | :--- |
| `layout-mode` | enum | `'docked'` | `docked`, `split`, `floating` | Active keyboard layout mode |
| `theme-style` | enum | `'auto'` | `auto`, `light`, `dark` | Visual theme mode |
| `show-panel-indicator` | boolean | `true` | — | Show top bar keyboard toggle button |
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

---

## 6. Privacy & Security Model

- **Offline-only**: Zero network sockets, HTTP calls, or external APIs.
- **No subprocesses**: Does not shell out or spawn helper binaries.
- **Sensitive field protection**: Automatically suppresses predictive text, autocorrect, auto-capitalization, and smart punctuation in `PASSWORD`, `PIN`, `URL`, `EMAIL`, and `TERMINAL` fields.
- **Clean lifecycle**: All `InjectionManager` overrides, Clutter signals, timers, stage captures, actors, and panel indicators are torn down cleanly in `disable()`.
