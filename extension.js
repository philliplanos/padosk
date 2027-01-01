import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {
    Keyboard,
    KeyboardManager,
    KEYBOARD_ANIMATION_TIME,
} from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    BACKSPACE_SWIPE_LEFT_LOGICAL_PX,
    FLICK_MAP_NO_NUMROW,
    FLICK_MAP_WITH_NUMROW,
    FLOATING_MAX_HEIGHT_PX,
    FLOATING_MIN_HEIGHT_PX,
    IPADOS_EXTENDED_KEYS,
    NUMBER_ROW_KEYS,
    PERIOD_SUBKEYS_TEXT,
    PERIOD_SUBKEYS_URL,
    isTerminalContext,
} from './lib/constants.js';
import {
    enhanceEmojiSelection,
    patchControllerCommitForEmoji,
} from './lib/emojiFix.js';
import {attachFlickToKey} from './lib/flickKey.js';
import {KeyPopupController} from './lib/keyPopup.js';
import {KeySoundPlayer} from './lib/keySound.js';
import {KeySynth} from './lib/keySynth.js';
import {DismissMenuController, PinchModeGesture} from './lib/modeGestures.js';
import {PadOskPanelIndicator} from './lib/panelIndicator.js';
import {PredictiveTextEngine} from './lib/predictiveText.js';
import {QuickPathController} from './lib/quickPath.js';
import {ShortcutBar} from './lib/shortcutBar.js';
import {SmartTypingController} from './lib/smartTyping.js';
import {enhanceSubkeysForKey} from './lib/subkeysFix.js';
import {TrackpadController} from './lib/trackpad.js';
import {WindowLiftController} from './lib/windowLift.js';

const KEY_SIZE = 2;

const SPLIT_SKIP_PURPOSES = new Set([
    Clutter.InputContentPurpose.DIGITS,
    Clutter.InputContentPurpose.NUMBER,
    Clutter.InputContentPurpose.PHONE,
]);

const NUMROW_SKIP_PURPOSES = new Set([
    Clutter.InputContentPurpose.DIGITS,
    Clutter.InputContentPurpose.NUMBER,
    Clutter.InputContentPurpose.PHONE,
    Clutter.InputContentPurpose.TERMINAL,
]);

const ACCENT_RETURN_PURPOSES = new Set([
    Clutter.InputContentPurpose.URL,
    Clutter.InputContentPurpose.EMAIL,
]);

/**
 * Per-Keyboard instance enhancer attached whenever GNOME Shell's built-in
 * Keyboard actor exists.
 */
class KeyboardEnhancer {
    constructor(keyboard, settings, extensionPath, openPrefsCallback) {
        this._kb = keyboard;
        this._settings = settings;
        this._extensionPath = extensionPath;
        this._openPrefs = openPrefsCallback;
        this._destroyed = false;

        this._keySynth = new KeySynth();
        this._keySound = new KeySoundPlayer(extensionPath, settings);
        this._keyPopup = new KeyPopupController(keyboard, settings);
        this._predictor = new PredictiveTextEngine(extensionPath);

        this._stickyModifiers = new Set(); // Clutter.KEY_Control_L, Clutter.KEY_Alt_L
        this._holdLayerState = null; // {slot, prevLevel, usedKey, startUs, isShift}
        this._holdLayerStageId = 0;
        this._bkspAccelTimerId = 0;

        this._floatX = null;
        this._floatY = null;
        this._splitGap = null;

        // Interface settings for automatic Light / Dark theme matching
        this._interfaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });

        this._shortcutBar = new ShortcutBar({
            getPurpose: () => this._kb._keyboardController?.purpose ?? 0,
            isShiftActive: () => this.isShiftActive(),
            onDismiss: () => this._kb.close(true),
            onCycleMode: () => this._cycleLayoutMode(),
            onToggleNumberRow: () => {
                const cur = this._settings.get_boolean('show-number-row');
                this._settings.set_boolean('show-number-row', !cur);
            },
            onSuggestionPicked: item => this._smartTyping.applySuggestion(item),
            onToggleStickyModifier: keyval => this._toggleStickyModifier(keyval),
            onNavigationAction: () => this._smartTyping.onNavigationAction(),
            onPlaySound: kind => this._keySound.play(kind),
            onDragDelta: (dx, dy) => this._onFloatingDragDelta(dx, dy),
            onDragEnd: () => this._onFloatingDragEnd(),
        }, this._keySynth, settings);

        this._smartTyping = new SmartTypingController(
            keyboard,
            this._keySynth,
            settings,
            this._predictor,
            suggestions => this._shortcutBar?.setSuggestions(suggestions));

        this._pinchGesture = new PinchModeGesture(keyboard, settings, {
            isTrackpadActive: () => this._trackpad?.active ?? false,
            isEffectiveSplit: () => this.isEffectiveSplit(),
            getSplitCards: () => this._getActiveSplitCards(),
            cancelAllKeys: () => this._cancelAllActiveKeys(),
            onSetMode: mode => this._settings.set_string('layout-mode', mode),
            onPinchToFloatingAt: (cx, cy) => this._pinchToFloatingAt(cx, cy),
            onSetFloatingWidth: w => this._settings.set_int('floating-width', w),
        });

        this._trackpad = new TrackpadController(
            keyboard, this._keySynth, settings, {
                isShiftActive: () => this.isShiftActive(),
                isPinching: () => this._pinchGesture?.isPinching ?? false,
                cancelAllKeys: () => this._cancelAllActiveKeys(),
                onStateChanged: (active, selecting) => {
                    if (active)
                        this._keyPopup.hide(null, true);
                    this._shortcutBar.setTrackpadState(active, selecting);
                },
                onCursorMoved: () => this._smartTyping.onNavigationAction(),
            });

        this._quickPath = new QuickPathController(
            keyboard, this._predictor, settings, {
                isEnabled: () => this._settings.get_boolean('enable-quickpath') &&
                    this._smartTyping.isSmartTypingAllowed(),
                isBlocked: () => (this._trackpad?.active ?? false) ||
                    (this._pinchGesture?.isPinching ?? false),
                cancelAllKeys: () => this._cancelAllActiveKeys(),
                onWordSwiped: words => {
                    this._keySound.play('tap');
                    this._smartTyping.commitSwipedWords(words);
                },
            });

        this._dismissMenu = new DismissMenuController(settings, {
            onDismiss: () => this._kb.close(true),
            onOpenPrefs: () => this._openPrefs?.(),
        });

        this._windowLift = new WindowLiftController(
            keyboard, settings, () => this.getKeyboardScreenRect());

        // Mount shortcut bar above GNOME's AspectContainer
        if (this._kb._aspectContainer)
            this._kb.insert_child_below(this._shortcutBar.actor, this._kb._aspectContainer);
        else
            this._kb.add_child(this._shortcutBar.actor);

        // Keep GNOME's empty suggestions bar collapsed when unused
        if (this._kb._suggestions)
            this._syncSuggestionsVisibility();

        // Patch KeyboardController for emoji + smart typing + sticky modifiers hooks
        this._restoreController = this._patchController(this._kb._keyboardController);

        // Upgrade built-in EmojiSelection (Recent tab + hold-to-repeat Backspace)
        this._cleanupEmoji = enhanceEmojiSelection(
            this._kb._emojiSelection,
            this._keySynth,
            this._settings,
            () => this._keySound.play('del'));

        // Track focus window changes to toggle Terminal Ctrl/Alt pills automatically
        this._focusWinId = global.display.connect('notify::focus-window', () => {
            this._syncTerminalContext();
        });
        this._syncTerminalContext();

        // Style classes & theme listener
        this._kb.add_style_class_name('padosk-root');
        this._applyThemeClass();

        this._interfaceSignalIds = [
            this._interfaceSettings.connect('changed::color-scheme', () => this._applyThemeClass()),
            this._interfaceSettings.connect('changed::gtk-theme', () => this._applyThemeClass()),
        ];

        this._settingsSignalIds = [
            this._settings.connect('changed::layout-mode', () => this._onLayoutSettingChanged()),
            this._settings.connect('changed::show-number-row', () => {
                this._shortcutBar.setNumberRowActive(
                    this._settings.get_boolean('show-number-row'));
                this._onLayoutSettingChanged();
            }),
            this._settings.connect('changed::enable-flick-keys', () => this._onLayoutSettingChanged()),
            this._settings.connect('changed::show-shortcut-bar', () => {
                this._shortcutBar.setVisible(this._settings.get_boolean('show-shortcut-bar'));
                this._kb._relayout();
            }),
            this._settings.connect('changed::enable-predictive-text', () => {
                this._smartTyping.onNavigationAction();
                this._kb._relayout();
            }),
            this._settings.connect('changed::theme-style', () => this._applyThemeClass()),
            this._settings.connect('changed::floating-width', () => {
                if (this.getMode() === 'floating') {
                    this._kb._relayout();
                    if (this._kb._keyboardVisible) {
                        this._applyImmediatePosition();
                        this._windowLift.scheduleEvaluate();
                    }
                }
            }),
            this._settings.connect('changed::smart-window-lift', () => {
                if (!this._settings.get_boolean('smart-window-lift'))
                    this._windowLift.restore(true);
                else
                    this._windowLift.evaluate();
            }),
        ];

        this._shortcutBar.setVisible(this._settings.get_boolean('show-shortcut-bar'));

        // Clean up if GNOME destroys this Keyboard instance
        this._kbDestroyId = this._kb.connect('destroy', () => {
            this.destroy(true);
        });
    }

    destroy(keyboardBeingDestroyed = false) {
        if (this._destroyed)
            return;
        this._destroyed = true;

        this._clearHoldLayerState();
        if (this._bkspAccelTimerId) {
            GLib.source_remove(this._bkspAccelTimerId);
            this._bkspAccelTimerId = 0;
        }

        if (this._focusWinId) {
            global.display.disconnect(this._focusWinId);
            this._focusWinId = 0;
        }

        if (this._kbDestroyId && !keyboardBeingDestroyed) {
            try {
                this._kb.disconnect(this._kbDestroyId);
            } catch {
                // Ignore
            }
            this._kbDestroyId = 0;
        }

        for (const id of this._interfaceSignalIds)
            this._interfaceSettings.disconnect(id);
        this._interfaceSignalIds = [];

        for (const id of this._settingsSignalIds)
            this._settings.disconnect(id);
        this._settingsSignalIds = [];

        this._windowLift?.destroy();
        this._windowLift = null;

        this._dismissMenu?.destroy();
        this._dismissMenu = null;

        this._quickPath?.destroy();
        this._quickPath = null;

        this._pinchGesture?.destroy();
        this._pinchGesture = null;

        this._trackpad?.destroy();
        this._trackpad = null;

        this._cleanupEmoji?.();
        this._cleanupEmoji = null;

        this._restoreController?.();
        this._restoreController = null;

        this._shortcutBar?.destroy();
        this._shortcutBar = null;

        this._smartTyping?.destroy();
        this._smartTyping = null;

        this._keyPopup?.destroy();
        this._keyPopup = null;

        this._keySound?.destroy();
        this._keySound = null;

        this._keySynth?.destroy();
        this._keySynth = null;

        this._predictor = null;

        if (!keyboardBeingDestroyed && this._kb) {
            this._kb.remove_style_class_name('padosk-root');
            this._kb.remove_style_class_name('padosk-dark');
            this._kb.remove_style_class_name('padosk-light');
            this._kb.remove_style_class_name('padosk-docked');
            this._kb.remove_style_class_name('padosk-split');
            this._kb.remove_style_class_name('padosk-floating');
            this._kb.remove_style_class_name('padosk-trackpad-active');
            this._kb.translation_x = 0;
            this._kb.x_expand = true;
            const monitor = Main.layoutManager.keyboardMonitor;
            if (monitor)
                Main.layoutManager.keyboardBox?.set_size(monitor.width, -1);
            if (this._kb._suggestions)
                this._kb._suggestions.show();
        }
    }

    _syncTerminalContext() {
        const purpose = this._kb._keyboardController?.purpose ?? 0;
        const isTerm = isTerminalContext(global.display.focus_window, purpose);
        this._shortcutBar?.setTerminalContext(isTerm);
        if (!isTerm && this._stickyModifiers.size > 0) {
            this._stickyModifiers.clear();
            this._shortcutBar?.setStickyModifiers(false, false);
        }
    }

    _toggleStickyModifier(keyval) {
        if (this._stickyModifiers.has(keyval))
            this._stickyModifiers.delete(keyval);
        else
            this._stickyModifiers.add(keyval);

        this._shortcutBar?.setStickyModifiers(
            this._stickyModifiers.has(Clutter.KEY_Control_L),
            this._stickyModifiers.has(Clutter.KEY_Alt_L));
    }

    _consumeStickyModifiers() {
        if (this._stickyModifiers.size === 0)
            return null;
        const mods = [...this._stickyModifiers];
        this._stickyModifiers.clear();
        this._shortcutBar?.setStickyModifiers(false, false);
        return mods;
    }

    _clearHoldLayerState() {
        if (this._holdLayerStageId) {
            global.stage.disconnect(this._holdLayerStageId);
            this._holdLayerStageId = 0;
        }
        this._holdLayerState = null;
    }

    _patchController(controller) {
        if (!controller)
            return () => {};

        const restoreEmoji = patchControllerCommitForEmoji(controller, this._keySynth);
        const emojiWrappedCommit = controller.commit.bind(controller);
        const origKeyvalPress = controller.keyvalPress.bind(controller);

        const enhancer = this;

        controller.commit = async function (str, modifiers) {
            if (enhancer._holdLayerState)
                enhancer._holdLayerState.usedKey = true;

            // Forward sticky Ctrl/Alt (terminal mode) cleanly via KeySynth chord
            const stickyMods = enhancer._consumeStickyModifiers();
            if (stickyMods && str && str.length === 1) {
                const keyval = Clutter.unicode_to_keysym(str.codePointAt(0));
                if (keyval) {
                    enhancer._keySound.play('tap');
                    enhancer._keySynth.tapChord(stickyMods, keyval);
                    enhancer._smartTyping.onNavigationAction();
                    return;
                }
            }

            const hasModifiers = modifiers && modifiers.size > 0;
            if (!hasModifiers && str === ' ') {
                enhancer._keySound.play('mod');
                if (enhancer._smartTyping.handleSpaceCommit())
                    return;
                await emojiWrappedCommit(str, modifiers);
                return;
            }

            if (!hasModifiers && str) {
                enhancer._keySound.play('tap');
                if (enhancer._smartTyping.handlePreCharacterCommit(str))
                    return;
            }

            await emojiWrappedCommit(str, modifiers);

            if (!hasModifiers && str)
                enhancer._smartTyping.onCharacterCommitted(str);
        };

        controller.keyvalPress = function (keyval) {
            if (enhancer._holdLayerState)
                enhancer._holdLayerState.usedKey = true;

            const stickyMods = enhancer._consumeStickyModifiers();
            if (stickyMods) {
                enhancer._keySound.play('mod');
                enhancer._keySynth.tapChord(stickyMods, keyval);
                enhancer._smartTyping.onNavigationAction();
                return;
            }

            if (keyval === Clutter.KEY_BackSpace)
                enhancer._keySound.play('del');
            else
                enhancer._keySound.play('mod');

            origKeyvalPress(keyval);
            enhancer._smartTyping.onKeyvalSent(keyval);
        };

        return () => {
            controller.keyvalPress = origKeyvalPress;
            restoreEmoji();
        };
    }

    _scaleFactor() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    getMode() {
        return this._settings.get_string('layout-mode');
    }

    isEffectiveSplit() {
        if (this.getMode() !== 'split')
            return false;
        const monitor = Main.layoutManager.keyboardMonitor;
        if (!monitor || monitor.width <= monitor.height)
            return false;
        const purpose = this._kb._keyboardController?.purpose;
        return !SPLIT_SKIP_PURPOSES.has(purpose);
    }

    isShiftActive() {
        if (this._kb._latched)
            return true;
        if (this._kb._currentPage &&
            this._kb._currentPage === this._kb._layers?.['shift'])
            return true;
        if (this._kb._modifiers?.has?.(Clutter.KEY_Shift_L) ||
            this._kb._modifiers?.has?.(Clutter.KEY_Shift_R))
            return true;
        return false;
    }

    /**
     * Highlight Shift keys clearly whenever the `shift` layer is active
     * (fixes GNOME's default where one-shot/auto-cap Shift looks identical to off).
     */
    syncShiftVisualState() {
        const layers = this._kb._layers;
        if (!layers)
            return;

        const isShiftPage = this._kb._currentPage === layers['shift'];
        const isLatched = this._kb._latched;

        for (const [levelName, layer] of Object.entries(layers)) {
            const shiftKeys = layer?.shiftKeys ?? [];
            for (const key of shiftKeys) {
                const btn = key?.keyButton;
                if (!btn)
                    continue;
                if (levelName === 'shift' && isShiftPage && !isLatched)
                    btn.add_style_class_name('padosk-shift-active');
                else
                    btn.remove_style_class_name('padosk-shift-active');
            }
        }
    }

    _applyThemeClass() {
        const pref = this._settings.get_string('theme-style');
        let isDark;
        if (pref === 'dark') {
            isDark = true;
        } else if (pref === 'light') {
            isDark = false;
        } else {
            const scheme = this._interfaceSettings.get_string('color-scheme');
            const gtkTheme = (this._interfaceSettings.get_string('gtk-theme') ?? '').toLowerCase();
            isDark = scheme === 'prefer-dark' ||
                (scheme !== 'prefer-light' && gtkTheme.includes('dark'));
        }

        if (isDark) {
            this._kb.add_style_class_name('padosk-dark');
            this._kb.remove_style_class_name('padosk-light');
        } else {
            this._kb.add_style_class_name('padosk-light');
            this._kb.remove_style_class_name('padosk-dark');
        }
    }

    _cycleLayoutMode() {
        const order = ['docked', 'split', 'floating'];
        const cur = this.getMode();
        const next = order[(order.indexOf(cur) + 1) % order.length];
        this._settings.set_string('layout-mode', next);
    }

    _getActiveSplitCards() {
        const page = this._kb._currentPage;
        if (!page)
            return {left: null, right: null};
        return {
            left: page._padoskLeftCard ?? null,
            right: page._padoskRightCard ?? null,
        };
    }

    _pinchToFloatingAt(stageCx, stageCy) {
        const monitor = Main.layoutManager.keyboardMonitor;
        if (monitor) {
            const sf = this._scaleFactor();
            const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
            const pad = Math.round(12 * sf);
            const targetW = Math.min(
                monitor.width - pad * 2,
                Math.round(this._settings.get_int('floating-width') * sf));
            const targetH = Math.round(FLOATING_MIN_HEIGHT_PX * sf);

            const minX = pad;
            const maxX = Math.max(minX + 1, monitor.width - targetW - pad);
            const minY = (workArea ? (workArea.y - monitor.y) : 0) + pad;
            const maxY = Math.max(minY + 1, monitor.height - targetH - pad);

            const localX = (stageCx - monitor.x) - targetW / 2;
            const localY = (stageCy - monitor.y) - targetH / 2;
            const normX = Math.clamp((localX - minX) / (maxX - minX), 0.0, 1.0);
            const normY = Math.clamp((localY - minY) / (maxY - minY), 0.0, 1.0);

            this._settings.set_double('floating-x', normX);
            this._settings.set_double('floating-y', normY);
        }
        this._settings.set_string('layout-mode', 'floating');
    }

    _onLayoutSettingChanged() {
        if (this._destroyed)
            return;
        this._kb._updateKeys();
        this._kb._relayout();
        if (this._kb._keyboardVisible) {
            this._applyImmediatePosition();
            this._windowLift.scheduleEvaluate();
        }
    }

    _syncSuggestionsVisibility() {
        const sug = this._kb._suggestions;
        if (!sug)
            return;
        sug.visible = sug.get_n_children() > 0;
    }

    _cancelAllActiveKeys() {
        this._keyPopup?.hide(null, true);
        if (!this._pinchGesture?.isPinching)
            this._pinchGesture?.resetTouches();
        if (!this._trackpad?.active)
            this._trackpad?.resetTouches();
        if (!this._quickPath?.active)
            this._quickPath?.resetTouches();

        const page = this._kb._currentPage;
        if (!page)
            return;

        const walk = actor => {
            if (typeof actor._padoskResetFlick === 'function')
                actor._padoskResetFlick();
            if (typeof actor.cancel === 'function') {
                actor._pressed = false;
                actor.cancel();
                actor.keyButton?.remove_style_pseudo_class('active');
            }
            for (const child of actor.get_children())
                walk(child);
        };
        walk(page);
    }

    /**
     * Enhance every key added in a row: flick-down hints, keycap popups,
     * spacebar trackpad, double-tap & hold-Shift, hold-?123, swipe-left
     * Backspace word-delete, long-press Dismiss menu, and Split metadata.
     */
    onRowKeysAdded(origKeySpecs, layout, keysBefore) {
        const allChildren = layout.get_children();
        const addedKeys = allChildren.slice(keysBefore);
        const flickEnabled = this._settings.get_boolean('enable-flick-keys');
        const showNumRow = this._settings.get_boolean('show-number-row');
        const flickMap = showNumRow ? FLICK_MAP_WITH_NUMROW : FLICK_MAP_NO_NUMROW;
        const purpose = this._kb._keyboardController?.purpose ?? 0;

        if (!layout._padoskRows)
            layout._padoskRows = [];

        const rowEntries = [];
        let keyIdx = 0;

        for (let i = 0; i < origKeySpecs.length; i++) {
            const spec = origKeySpecs[i];
            const keyActor = addedKeys[keyIdx];
            if (!keyActor)
                continue;

            // Skip hidden emoji key when emojiVisible is false
            if (spec.action === 'emoji' &&
                keyActor.keyButton?.get_child()?.icon_name !== 'osk-emoji-picker-symbolic') {
                continue;
            }
            keyIdx++;

            const primaryChar = spec._padoskCommitString ?? null;
            const isSpace = primaryChar === ' ';
            const isShift = spec.action === 'levelSwitch' &&
                spec.iconName === 'osk-shift-symbolic';
            const isSymbolsSwitch = spec.action === 'levelSwitch' && !isShift;
            const isDelete = spec.action === 'delete';
            const isReturn = spec.keyval === '0xff0d' || spec.keyval === 0xff0d;

            // Tag key actor with primary label so QuickPath can locate key centers
            if (primaryChar)
                keyActor._padoskPrimaryLabel = primaryChar;

            rowEntries.push({
                actor: keyActor,
                spec,
                width: spec._padoskEffectiveWidth ?? spec.width ?? 1,
                height: spec.height ?? 1,
                leftOffset: spec.leftOffset ?? 0,
                isSpace,
                isShift,
            });

            // Clean dismiss key styling + iPadOS long-press popover menu
            if (spec.action === 'hide') {
                keyActor.keyButton?.add_style_class_name('padosk-dismiss-key');
                this._dismissMenu.bindDismissKey(keyActor);
            }

            // Context-aware Return key accent (URL / Email)
            if (isReturn && keyActor.keyButton) {
                keyActor.keyButton.add_style_class_name('padosk-return-key');
                if (ACCENT_RETURN_PURPOSES.has(purpose))
                    keyActor.keyButton.add_style_class_name('padosk-return-accent');
            }

            // Spacebar trackpad hook
            if (isSpace) {
                keyActor.keyButton?.add_style_class_name('padosk-space-key');
                this._trackpad.bindSpaceKey(keyActor);
            }

            // Enhanced Backspace: 1-tap undo auto-correct/swipe, swipe-left
            // delete-word, faster hold word-delete, and sound feedback
            if (isDelete && keyActor.keyButton)
                this._bindEnhancedBackspace(keyActor);

            // Double-tap Shift for Caps Lock + Two-Thumb Hold-Shift
            if (isShift && keyActor.keyButton)
                this._bindEnhancedShift(keyActor, spec);

            // Two-Thumb Hold-?123 -> auto-return to ABC on release + mod sound
            if (isSymbolsSwitch && keyActor.keyButton)
                this._bindEnhancedLayerSwitch(keyActor, spec);

            // Audio click for emoji / language switch action keys
            if ((spec.action === 'emoji' || spec.action === 'languageMenu') && keyActor.keyButton) {
                keyActor.keyButton.connect('captured-event', (_a, ev) => {
                    const t = ev.type();
                    if (t === Clutter.EventType.TOUCH_BEGIN || t === Clutter.EventType.BUTTON_PRESS)
                        this._keySound.play('mod');
                    return Clutter.EVENT_PROPAGATE;
                });
            }

            // Upgrade extended press-and-hold subkeys (true iPadOS slide-to-select + tap)
            if (Array.isArray(keyActor._extendedKeys) && keyActor._extendedKeys.length > 0) {
                enhanceSubkeysForKey(keyActor, this._kb, {
                    onPlaySound: kind => this._keySound.play(kind),
                });
            }

            // Flick-down secondary character + Keycap preview popup
            if (primaryChar && !isSpace && !spec.action && !spec.keyval) {
                const flickChar = (flickEnabled &&
                    (layout.mode === 'default' || layout.mode === 'latched'))
                    ? flickMap[primaryChar]
                    : null;

                if (flickChar) {
                    attachFlickToKey(keyActor, primaryChar, flickChar, {
                        isFlickEnabled: () => this._settings.get_boolean('enable-flick-keys'),
                        isGestureBlocked: () => (this._trackpad?.active ?? false) ||
                            (this._quickPath?.active ?? false) ||
                            (this._pinchGesture?.isPinching ?? false),
                        onFlickCommit: char => {
                            this._kb._keyboardController
                                .commit(char, this._kb._modifiers)
                                .then(() => {
                                    this._kb._disableAllModifiers();
                                })
                                .catch(console.error);
                        },
                        onPopupShow: (btn, txt, isFlick) =>
                            this._keyPopup.showForButton(btn, txt, isFlick),
                        onPopupHide: (btn, immediate) =>
                            this._keyPopup.hide(btn, immediate),
                    });
                } else if (keyActor.keyButton) {
                    // Keys without flick (e.g. symbols layer) still get crisp keycap preview popups
                    this._bindSimplePopup(keyActor, primaryChar);
                }
            }
        }

        layout._padoskRows.push(rowEntries);
    }

    _bindSimplePopup(keyActor, primaryChar) {
        const btn = keyActor.keyButton;
        let slot = null;
        keyActor.connect('long-press', () => this._keyPopup.hide(btn, true));
        btn.connect('captured-event', (_a, event) => {
            if ((this._trackpad?.active ?? false) || (this._quickPath?.active ?? false))
                return Clutter.EVENT_PROPAGATE;
            const type = event.type();
            if (type === Clutter.EventType.TOUCH_BEGIN && slot === null) {
                slot = event.get_event_sequence().get_slot();
                this._keyPopup.showForButton(btn, primaryChar, false);
            } else if ((type === Clutter.EventType.TOUCH_END ||
                        type === Clutter.EventType.TOUCH_CANCEL) &&
                       event.get_event_sequence().get_slot() === slot) {
                slot = null;
                this._keyPopup.hide(btn, type === Clutter.EventType.TOUCH_CANCEL);
            } else if (type === Clutter.EventType.BUTTON_PRESS &&
                       event.get_button() === Clutter.BUTTON_PRIMARY) {
                this._keyPopup.showForButton(btn, primaryChar, false);
            } else if (type === Clutter.EventType.BUTTON_RELEASE) {
                this._keyPopup.hide(btn, false);
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _bindEnhancedBackspace(deleteKey) {
        const btn = deleteKey.keyButton;
        let activeSlot = null;
        let startX = 0;
        let startY = 0;
        let swipedWord = false;
        let longPressed = false;
        let lastSwipeStepX = 0;

        const clearAccel = () => {
            if (this._bkspAccelTimerId) {
                GLib.source_remove(this._bkspAccelTimerId);
                this._bkspAccelTimerId = 0;
            }
        };

        deleteKey.connect('long-press', () => {
            if (swipedWord)
                return;
            longPressed = true;
            // Accelerate GNOME's native word-delete transition from 50 chars (~2.5s) to ~0.55s
            clearAccel();
            this._bkspAccelTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 520, () => {
                this._bkspAccelTimerId = 0;
                const ctrl = this._kb._keyboardController;
                if (ctrl && ctrl._deleteEnabled && ctrl._timesDeleted < 50)
                    ctrl._timesDeleted = 50;
                return GLib.SOURCE_REMOVE;
            });
        });

        btn.connect('destroy', () => clearAccel());

        btn.connect('captured-event', (_actor, event) => {
            if (this._trackpad?.active)
                return Clutter.EVENT_PROPAGATE;

            const type = event.type();

            if (type === Clutter.EventType.TOUCH_BEGIN && activeSlot === null) {
                activeSlot = event.get_event_sequence().get_slot();
                [startX, startY] = event.get_coords();
                lastSwipeStepX = startX;
                swipedWord = false;
                longPressed = false;
                this._keySound.play('del');
                return Clutter.EVENT_PROPAGATE;
            }

            if (type === Clutter.EventType.TOUCH_UPDATE &&
                activeSlot !== null &&
                event.get_event_sequence().get_slot() === activeSlot) {
                const [x, y] = event.get_coords();
                const sf = this._scaleFactor();
                const stepPx = BACKSPACE_SWIPE_LEFT_LOGICAL_PX * sf;
                const dxFromLast = lastSwipeStepX - x;
                const dyTotal = Math.abs(y - startY);

                if (dxFromLast >= stepPx && (swipedWord || dyTotal < stepPx * 1.1)) {
                    if (!swipedWord) {
                        swipedWord = true;
                        clearAccel();
                        deleteKey._pressed = false;
                        deleteKey.cancel();
                        btn.remove_style_pseudo_class('active');
                    }
                    lastSwipeStepX = x;
                    this._keySound.play('del');
                    this._smartTyping.deletePreviousWord();
                    return Clutter.EVENT_STOP;
                }
                return swipedWord ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
            }

            if (type === Clutter.EventType.TOUCH_END &&
                activeSlot !== null &&
                event.get_event_sequence().get_slot() === activeSlot) {
                activeSlot = null;
                clearAccel();
                if (swipedWord) {
                    swipedWord = false;
                    return Clutter.EVENT_STOP;
                }
                if (!longPressed && this._smartTyping.handleSmartBackspace()) {
                    deleteKey._pressed = false;
                    deleteKey.cancel();
                    btn.remove_style_pseudo_class('active');
                    return Clutter.EVENT_STOP;
                }
                // Sync word buffer / QuickType suggestions right after native delete
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (!this._destroyed)
                        this._smartTyping.onKeyvalSent(Clutter.KEY_BackSpace);
                    return GLib.SOURCE_REMOVE;
                });
                return Clutter.EVENT_PROPAGATE;
            }

            if (type === Clutter.EventType.TOUCH_CANCEL &&
                activeSlot !== null &&
                event.get_event_sequence().get_slot() === activeSlot) {
                activeSlot = null;
                swipedWord = false;
                clearAccel();
                return Clutter.EVENT_PROPAGATE;
            }

            // Mouse/pointer path
            if (type === Clutter.EventType.BUTTON_PRESS &&
                event.get_button() === Clutter.BUTTON_PRIMARY) {
                longPressed = false;
                this._keySound.play('del');
                return Clutter.EVENT_PROPAGATE;
            }

            if (type === Clutter.EventType.BUTTON_RELEASE) {
                clearAccel();
                if (!longPressed && this._smartTyping.handleSmartBackspace()) {
                    deleteKey._pressed = false;
                    deleteKey.cancel();
                    btn.remove_style_pseudo_class('active');
                    return Clutter.EVENT_STOP;
                }
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (!this._destroyed)
                        this._smartTyping.onKeyvalSent(Clutter.KEY_BackSpace);
                    return GLib.SOURCE_REMOVE;
                });
                return Clutter.EVENT_PROPAGATE;
            }

            return Clutter.EVENT_PROPAGATE;
        });
    }

    /**
     * Begin stage-tracked two-thumb hold for Shift or `?123`: switches layer
     * immediately on TOUCH_BEGIN, and if the user types any key while holding
     * it down, automatically returns to `prevLevel` on TOUCH_END!
     */
    _beginTwoThumbLayerHold(slot, targetLevel, prevLevel, isShift) {
        this._clearHoldLayerState();
        this._holdLayerState = {
            slot,
            prevLevel,
            targetLevel,
            usedKey: false,
            startUs: GLib.get_monotonic_time(),
            isShift,
        };

        this._kb._setActiveLevel(targetLevel);

        this._holdLayerStageId = global.stage.connect('captured-event', (_stage, event) => {
            if (!this._holdLayerState)
                return Clutter.EVENT_PROPAGATE;

            const type = event.type();
            if (type === Clutter.EventType.TOUCH_END ||
                type === Clutter.EventType.TOUCH_CANCEL) {
                const evSlot = event.get_event_sequence().get_slot();
                if (evSlot !== this._holdLayerState.slot)
                    return Clutter.EVENT_PROPAGATE;

                const st = this._holdLayerState;
                this._clearHoldLayerState();

                const isCancel = type === Clutter.EventType.TOUCH_CANCEL;

                if (st.usedKey) {
                    // User held Shift or ?123 and tapped keys -> snap back to prevLevel!
                    if (this._kb._layers?.[st.prevLevel]) {
                        this._kb._setLatched(false);
                        this._kb._setActiveLevel(st.prevLevel);
                    }
                    return isCancel ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP;
                }

                // If held long on Shift without typing another key -> Caps Lock!
                if (st.isShift &&
                    !isCancel &&
                    (GLib.get_monotonic_time() - st.startUs) >= 280_000) {
                    this._kb._setActiveLevel('shift');
                    this._kb._setLatched(true);
                    return Clutter.EVENT_STOP;
                }

                return isCancel ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _bindEnhancedShift(shiftKey, spec) {
        const btn = shiftKey.keyButton;
        let pressedSlot = null;

        btn.connect('captured-event', (_actor, event) => {
            if (this._trackpad?.active)
                return Clutter.EVENT_PROPAGATE;

            const type = event.type();

            if (type === Clutter.EventType.TOUCH_BEGIN) {
                this._keySound.play('mod');
                const slot = event.get_event_sequence().get_slot();

                // Two-thumb Hold-Shift when currently on default layer:
                // switch immediately on press!
                if (spec.level === 'shift' &&
                    this._kb._currentPage === this._kb._layers?.['default'] &&
                    !this._kb._latched) {
                    this._smartTyping.handleShiftTap(spec); // record tap timestamp for double-tap
                    shiftKey._pressed = false;
                    shiftKey.cancel();
                    btn.remove_style_pseudo_class('active');
                    this._beginTwoThumbLayerHold(slot, 'shift', 'default', true);
                    return Clutter.EVENT_STOP;
                }

                pressedSlot = slot;
                return Clutter.EVENT_PROPAGATE;
            }

            if (type === Clutter.EventType.TOUCH_END) {
                const slot = event.get_event_sequence().get_slot();
                if (pressedSlot !== null && slot !== pressedSlot)
                    return Clutter.EVENT_PROPAGATE;
                pressedSlot = null;
                if (!this._kb._longPressed && this._smartTyping.handleShiftTap(spec)) {
                    shiftKey._pressed = false;
                    shiftKey.cancel();
                    btn.remove_style_pseudo_class('active');
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }

            if (type === Clutter.EventType.BUTTON_PRESS) {
                this._keySound.play('mod');
                return Clutter.EVENT_PROPAGATE;
            }

            if (type === Clutter.EventType.BUTTON_RELEASE) {
                if (!this._kb._longPressed && this._smartTyping.handleShiftTap(spec)) {
                    shiftKey._pressed = false;
                    shiftKey.cancel();
                    btn.remove_style_pseudo_class('active');
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _bindEnhancedLayerSwitch(switchKey, spec) {
        const btn = switchKey.keyButton;
        btn.connect('captured-event', (_actor, event) => {
            if (this._trackpad?.active)
                return Clutter.EVENT_PROPAGATE;

            const type = event.type();
            if (type === Clutter.EventType.TOUCH_BEGIN) {
                this._keySound.play('mod');
                // Two-thumb Hold-?123 from default/shift layer: switch immediately
                // so holding ?123 + tapping a symbol snaps back to ABC on release!
                const onLetters = this._kb._currentPage === this._kb._layers?.['default'] ||
                    this._kb._currentPage === this._kb._layers?.['shift'];
                if (onLetters && spec.level && spec.level !== 'default' && spec.level !== 'shift' &&
                    this._kb._layers?.[spec.level]) {
                    const slot = event.get_event_sequence().get_slot();
                    switchKey._pressed = false;
                    switchKey.cancel();
                    btn.remove_style_pseudo_class('active');
                    this._beginTwoThumbLayerHold(slot, spec.level, 'default', false);
                    return Clutter.EVENT_STOP;
                }
            } else if (type === Clutter.EventType.BUTTON_PRESS) {
                this._keySound.play('mod');
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    /**
     * Transform built KeyContainer layers into iPadOS landscape Split cards
     * when Split Mode is active.
     */
    maybeApplySplitLayout() {
        this._splitGap = null;
        if (!this.isEffectiveSplit())
            return;

        const layers = this._kb._layers;
        const currentLayout = this._kb._currentLayout;
        if (!layers || !currentLayout)
            return;

        for (const [levelName, oldLayer] of Object.entries(layers)) {
            const rows = oldLayer._padoskRows;
            if (!rows || rows.length === 0)
                continue;

            const splitContainer = new St.BoxLayout({
                style_class: 'padosk-split-container',
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                y_expand: true,
                visible: false,
            });

            const leftGridLayout = new Clutter.GridLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                column_homogeneous: true,
                row_homogeneous: true,
            });
            const leftGrid = new St.Widget({
                layout_manager: leftGridLayout,
                style_class: 'padosk-split-card padosk-split-left',
                x_expand: true,
                y_expand: true,
                reactive: true,
            });

            const centerGap = new St.Widget({
                style_class: 'padosk-split-gap',
                x_expand: false,
                y_expand: true,
                reactive: false,
            });

            const rightGridLayout = new Clutter.GridLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                column_homogeneous: true,
                row_homogeneous: true,
            });
            const rightGrid = new St.Widget({
                layout_manager: rightGridLayout,
                style_class: 'padosk-split-card padosk-split-right',
                x_expand: true,
                y_expand: true,
                reactive: true,
            });

            splitContainer.add_child(leftGrid);
            splitContainer.add_child(centerGap);
            splitContainer.add_child(rightGrid);
            splitContainer._padoskCenterGap = centerGap;
            splitContainer._padoskLeftCard = leftGrid;
            splitContainer._padoskRightCard = rightGrid;

            const SPLIT_GRID_COLS = 60;

            const attachProportionalRow = (gridLayout, items, rowIdx) => {
                const totalW = items.reduce((acc, it) => acc + it.width, 0) || 1;
                let col = 0;
                for (let idx = 0; idx < items.length; idx++) {
                    const item = items[idx];
                    const parent = item.actor.get_parent();
                    if (parent)
                        parent.remove_child(item.actor);
                    const remaining = SPLIT_GRID_COLS - col;
                    const w = (idx === items.length - 1)
                        ? Math.max(1, remaining)
                        : Math.max(1, Math.round((item.width / totalW) * SPLIT_GRID_COLS));
                    const h = Math.max(1, Math.round(item.height * KEY_SIZE));
                    gridLayout.attach(item.actor, col, rowIdx * KEY_SIZE, w, h);
                    col += w;
                }
            };

            rows.forEach((rowEntries, rowIdx) => {
                // Ergonomic split point: bias slightly toward left 5 keys
                // (q-t | y-p, a-g | h-l, shift+z-v | b-shift, 1-5 | 6-0).
                const totalW = rowEntries.reduce((acc, e) => acc + e.width + e.leftOffset, 0);
                const splitBoundary = totalW * 0.455;

                const leftItems = [];
                const rightItems = [];
                let runningW = 0;

                for (const entry of rowEntries) {
                    const center = runningW + entry.leftOffset + entry.width / 2;
                    runningW += entry.leftOffset + entry.width;

                    if (entry.isSpace) {
                        leftItems.push({...entry, width: Math.max(2, Math.round(entry.width / 2))});
                        const rightSpace = this._createClonedSpaceKey();
                        rightItems.push({
                            actor: rightSpace,
                            width: Math.max(2, Math.round(entry.width / 2)),
                            height: entry.height,
                            leftOffset: 0,
                            isSpace: true,
                        });
                    } else if (center < splitBoundary) {
                        leftItems.push(entry);
                    } else {
                        rightItems.push(entry);
                    }
                }

                attachProportionalRow(leftGridLayout, leftItems, rowIdx);
                attachProportionalRow(rightGridLayout, rightItems, rowIdx);
            });

            splitContainer.shiftKeys = oldLayer.shiftKeys ?? [];
            splitContainer.mode = oldLayer.mode;
            splitContainer.getRatio = () => {
                const monitor = Main.layoutManager.keyboardMonitor;
                if (monitor && this._kb.height > 0)
                    return [monitor.width, this._kb.height];
                return [15, rows.length];
            };

            currentLayout.add_child(splitContainer);
            oldLayer.destroy();
            layers[levelName] = splitContainer;
        }
    }

    _createClonedSpaceKey() {
        const btn = new St.Button({
            style_class: 'keyboard-key padosk-space-key',
            x_expand: true,
            can_focus: false,
            reactive: true,
            label: ' ',
        });

        const wrapper = new St.BoxLayout({style_class: 'key-container'});
        wrapper.keyButton = btn;
        wrapper.add_child(btn);

        let pressTimeoutId = 0;
        let pressed = false;
        let touchSlot = null;

        const cancelPress = () => {
            if (pressTimeoutId) {
                GLib.source_remove(pressTimeoutId);
                pressTimeoutId = 0;
            }
            pressed = false;
            touchSlot = null;
            btn.remove_style_pseudo_class('active');
            btn.set_hover(false);
            btn.fake_release();
        };
        wrapper.cancel = cancelPress;

        const startPress = (x, y, slot) => {
            pressed = true;
            btn.add_style_pseudo_class('active');
            this._trackpad._lastSpaceCoord = {x, y, slot};
            if (pressTimeoutId)
                GLib.source_remove(pressTimeoutId);
            pressTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                pressTimeoutId = 0;
                if (!pressed)
                    return GLib.SOURCE_REMOVE;
                if (this._settings.get_boolean('enable-trackpad') && !this._trackpad.active) {
                    cancelPress();
                    this._trackpad._activate('space', x, y, slot);
                }
                return GLib.SOURCE_REMOVE;
            });
        };

        const endPress = () => {
            if (pressTimeoutId) {
                GLib.source_remove(pressTimeoutId);
                pressTimeoutId = 0;
            }
            btn.remove_style_pseudo_class('active');
            if (pressed) {
                pressed = false;
                this._kb._keyboardController
                    .commit(' ', this._kb._modifiers)
                    .then(() => this._kb._disableAllModifiers())
                    .catch(console.error);
            }
        };

        btn.connect('button-press-event', (_a, event) => {
            const [x, y] = event.get_coords();
            startPress(x, y, null);
            return Clutter.EVENT_STOP;
        });
        btn.connect('button-release-event', () => {
            endPress();
            return Clutter.EVENT_STOP;
        });
        btn.connect('touch-event', (_a, event) => {
            const type = event.type();
            const slot = event.get_event_sequence().get_slot();
            if (type === Clutter.EventType.TOUCH_BEGIN && touchSlot === null) {
                touchSlot = slot;
                const [x, y] = event.get_coords();
                startPress(x, y, slot);
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.TOUCH_END && touchSlot === slot) {
                touchSlot = null;
                endPress();
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.TOUCH_CANCEL && touchSlot === slot) {
                cancelPress();
                return Clutter.EVENT_PROPAGATE;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        wrapper.connect('destroy', () => {
            if (pressTimeoutId) {
                GLib.source_remove(pressTimeoutId);
                pressTimeoutId = 0;
            }
        });

        return wrapper;
    }

    /**
     * Compute and apply keyboard size & CSS mode classes for Docked, Split,
     * and Floating modes.
     */
    relayout() {
        const monitor = Main.layoutManager.keyboardMonitor;
        if (!monitor)
            return;

        const sf = this._scaleFactor();
        const mode = this.getMode();
        const split = this.isEffectiveSplit();
        const showNumRow = this._settings.get_boolean('show-number-row');
        const showBar = this._settings.get_boolean('show-shortcut-bar');
        const showPred = this._settings.get_boolean('enable-predictive-text');

        this._kb.remove_style_class_name('padosk-docked');
        this._kb.remove_style_class_name('padosk-split');
        this._kb.remove_style_class_name('padosk-floating');

        this._shortcutBar.setMode(mode, split);
        this._syncTerminalContext();

        if (mode === 'floating') {
            this._kb.add_style_class_name('padosk-floating');

            const margin = Math.round(16 * sf);
            const targetW = Math.round(this._settings.get_int('floating-width') * sf);
            const width = Math.min(monitor.width - margin * 2, targetW);
            // Apple HIG floating keyboard proportions: generous ~48-55 px rows
            // with a single spacious top shortcut row instead of two cramped rows.
            const keyRowsH = Math.round((showNumRow ? 268 : 220) * sf);
            const chromeH = Math.round(
                (22 + (showBar ? 42 : 0) + (showPred ? 34 : 0) + 16) * sf);
            const height = Math.clamp(
                keyRowsH + chromeH,
                Math.round(FLOATING_MIN_HEIGHT_PX * sf),
                Math.round(Math.min(480 * sf, monitor.height * 0.56)));

            this._kb.x_expand = false;
            this._kb.x_align = Clutter.ActorAlign.START;
            Main.layoutManager.keyboardBox?.set_size(width, -1);
            this._kb.width = width;
            this._kb.height = height;

            // Fill the floating card cleanly with well-spaced Apple HIG keys
            this._kb._aspectContainer?.setRatio(
                Math.max(120, width - Math.round(20 * sf)),
                Math.max(140, height - chromeH));

            this._computeFloatingCoords(monitor, width, height);
            this._splitGap = null;
        } else if (split) {
            this._kb.add_style_class_name('padosk-split');
            this._kb.x_expand = true;
            this._kb.x_align = Clutter.ActorAlign.FILL;
            Main.layoutManager.keyboardBox?.set_size(monitor.width, -1);
            this._kb.translation_x = 0;
            this._kb.width = monitor.width;

            const extraRow = showNumRow ? 0.05 : 0;
            const extraBar = showBar ? 0.035 : 0;
            const height = Math.clamp(
                Math.round(monitor.height * (0.34 + extraRow + extraBar)),
                Math.round(280 * sf),
                Math.round(monitor.height * 0.48));
            this._kb.height = height;

            // Size transparent center gap (~24% of monitor width)
            const gapW = Math.round(monitor.width * 0.24);
            if (this._kb._layers) {
                for (const layer of Object.values(this._kb._layers)) {
                    if (layer._padoskCenterGap)
                        layer._padoskCenterGap.width = gapW;
                }
            }
            this._splitGap = {
                x1: monitor.x + Math.round((monitor.width - gapW) / 2),
                x2: monitor.x + Math.round((monitor.width + gapW) / 2),
            };
            this._kb._aspectContainer?.setRatio(monitor.width, height);
        } else {
            this._kb.add_style_class_name('padosk-docked');
            this._kb.x_expand = true;
            this._kb.x_align = Clutter.ActorAlign.FILL;
            Main.layoutManager.keyboardBox?.set_size(monitor.width, -1);
            this._kb.translation_x = 0;
            this._kb.width = monitor.width;

            const isLandscape = monitor.width > monitor.height;
            const baseFrac = isLandscape ? 0.34 : 0.28;
            const extraRow = showNumRow ? 0.055 : 0;
            const extraBar = showBar ? 0.035 : 0;
            const [minHeight] = this._kb.get_preferred_height(-1);
            this._kb.height = Math.clamp(
                Math.round(monitor.height * (baseFrac + extraRow + extraBar)),
                minHeight,
                Math.round(monitor.height * 0.5));

            // Use a comfortable iPadOS wide aspect ratio so docked keys fill
            // the 3:2/16:10 tablet width without huge empty side margins.
            const chromeH = Math.round((showBar ? 44 : 8) * sf);
            const gridH = Math.max(140, this._kb.height - chromeH);
            const targetRatio = Math.min(monitor.width / gridH, isLandscape ? 4.4 : 2.8);
            this._kb._aspectContainer?.setRatio(targetRatio, 1);
            this._splitGap = null;
        }
    }

    _computeFloatingCoords(monitor, width, height) {
        const sf = this._scaleFactor();
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const pad = Math.round(12 * sf);
        const minX = pad;
        const maxX = Math.max(minX, monitor.width - width - pad);
        const minY = (workArea ? (workArea.y - monitor.y) : 0) + pad;
        const maxY = Math.max(minY, monitor.height - height - pad);

        const fx = this._settings.get_double('floating-x');
        const fy = this._settings.get_double('floating-y');

        this._floatX = Math.round(minX + fx * (maxX - minX));
        this._floatY = Math.round(minY + fy * (maxY - minY));
    }

    _onFloatingDragDelta(dx, dy) {
        if (this.getMode() !== 'floating')
            return;
        const monitor = Main.layoutManager.keyboardMonitor;
        if (!monitor)
            return;

        const sf = this._scaleFactor();
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const pad = Math.round(12 * sf);
        const minX = pad;
        const maxX = Math.max(minX, monitor.width - this._kb.width - pad);
        const minY = (workArea ? (workArea.y - monitor.y) : 0) + pad;
        const maxY = Math.max(minY, monitor.height - this._kb.height - pad);

        this._floatX = Math.clamp((this._floatX ?? minX) + dx, minX, maxX);
        this._floatY = Math.clamp((this._floatY ?? maxY) + dy, minY, maxY);

        this._kb.translation_x = this._floatX;
        this._kb.translation_y = this._floatY - monitor.height;
    }

    _onFloatingDragEnd() {
        if (this.getMode() !== 'floating')
            return;
        const monitor = Main.layoutManager.keyboardMonitor;
        if (!monitor)
            return;

        const sf = this._scaleFactor();
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const pad = Math.round(12 * sf);
        const minX = pad;
        const maxX = Math.max(minX + 1, monitor.width - this._kb.width - pad);
        const minY = (workArea ? (workArea.y - monitor.y) : 0) + pad;
        const maxY = Math.max(minY + 1, monitor.height - this._kb.height - pad);

        const normX = Math.clamp((this._floatX - minX) / (maxX - minX), 0.0, 1.0);
        const normY = Math.clamp((this._floatY - minY) / (maxY - minY), 0.0, 1.0);

        this._settings.set_double('floating-x', normX);
        this._settings.set_double('floating-y', normY);

        Main.layoutManager._queueUpdateRegions();
        this._windowLift.scheduleEvaluate();
    }

    getTargetTranslation() {
        const monitor = Main.layoutManager.keyboardMonitor;
        if (this.getMode() === 'floating' && monitor) {
            if (this._floatX === null || this._floatY === null)
                this._computeFloatingCoords(monitor, this._kb.width, this._kb.height);
            return {
                x: this._floatX,
                y: this._floatY - monitor.height,
            };
        }
        return {
            x: 0,
            y: -this._kb.height,
        };
    }

    _applyImmediatePosition() {
        const pos = this.getTargetTranslation();
        this._kb.translation_x = pos.x;
        this._kb.translation_y = pos.y;
        Main.layoutManager._queueUpdateRegions();
    }

    getKeyboardScreenRect() {
        const monitor = Main.layoutManager.keyboardMonitor;
        if (!monitor)
            return null;

        const kbBoxOffsetY = Main.layoutManager.keyboardBox?.translation_y ?? 0;

        if (this.getMode() === 'floating') {
            if (this._floatX === null || this._floatY === null)
                this._computeFloatingCoords(monitor, this._kb.width, this._kb.height);
            return {
                x: monitor.x + this._floatX,
                y: monitor.y + this._floatY + kbBoxOffsetY,
                width: this._kb.width,
                height: this._kb.height,
            };
        }

        return {
            x: monitor.x,
            y: monitor.y + monitor.height - this._kb.height + kbBoxOffsetY,
            width: monitor.width,
            height: this._kb.height,
            splitGap: this._splitGap,
        };
    }

    animateShow() {
        global.compositor.disable_unredirect();
        Main.layoutManager.keyboardBox.show();

        const target = this.getTargetTranslation();
        const isFloating = this.getMode() === 'floating';
        const sf = this._scaleFactor();

        this._kb.translation_x = target.x;
        if (isFloating) {
            this._kb.translation_y = target.y + Math.round(24 * sf);
            this._kb.opacity = 0;
        }

        this._kb.ease({
            translation_y: target.y,
            opacity: 255,
            duration: KEYBOARD_ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._kb._animateShowComplete();
                Main.layoutManager._queueUpdateRegions();
            },
        });

        this._kb._keyboardVisible = true;
        this._kb.emit('visibility-changed');

        this._syncTerminalContext();
        this._smartTyping.onKeyboardOpened();
        this.syncShiftVisualState();
        this._windowLift.scheduleEvaluate();
    }

    animateShowComplete() {
        const keyboardBox = Main.layoutManager.keyboardBox;
        if (this._kb._keyboardHeightNotifyId) {
            keyboardBox.disconnect(this._kb._keyboardHeightNotifyId);
            this._kb._keyboardHeightNotifyId = 0;
        }
        this._kb._keyboardHeightNotifyId = keyboardBox.connect('notify::height', () => {
            const target = this.getTargetTranslation();
            this._kb.translation_x = target.x;
            this._kb.translation_y = target.y;
        });
    }

    animateHide() {
        this._trackpad._deactivate();
        this._trackpad.resetTouches();
        this._pinchGesture?.abort();
        this._quickPath?.resetTouches();
        this._keyPopup.hide(null, true);
        this._dismissMenu.close();
        this._clearHoldLayerState();
        this._windowLift.restore(true);

        if (this._kb._keyboardHeightNotifyId) {
            Main.layoutManager.keyboardBox.disconnect(this._kb._keyboardHeightNotifyId);
            this._kb._keyboardHeightNotifyId = 0;
        }

        const isFloating = this.getMode() === 'floating';
        const sf = this._scaleFactor();
        const target = this.getTargetTranslation();
        const endY = isFloating ? target.y + Math.round(24 * sf) : 0;

        this._kb.ease({
            translation_y: endY,
            opacity: 0,
            duration: KEYBOARD_ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                this._kb._animateHideComplete();
            },
        });

        this._kb._keyboardVisible = false;
        this._kb.emit('visibility-changed');
    }

    onCursorLocation(window, x, y, w, h) {
        this._windowLift.onCursorLocation(window, x, y, w, h);
    }

    onSuggestionsChanged() {
        this._syncSuggestionsVisibility();
    }
}

export default class PadOskExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._injectionManager = new InjectionManager();
        this._enhancers = new WeakMap();
        this._activeEnhancer = null;
        this._panelIndicator = null;

        this._panelSettingId = this._settings.connect(
            'changed::show-panel-indicator', () => this._syncPanelIndicator());
        this._syncPanelIndicator();

        this._patchPrototypes();

        // Attach immediately if GNOME Shell's Keyboard actor already exists.
        if (Main.keyboard?._keyboard) {
            this._attachToKeyboard(Main.keyboard._keyboard);
            Main.keyboard._keyboard._updateKeys();
            Main.keyboard._keyboard._relayout();
            if (Main.keyboard._keyboard._keyboardVisible)
                this._activeEnhancer?._applyImmediatePosition();
        }
    }

    disable() {
        if (this._panelSettingId) {
            this._settings?.disconnect(this._panelSettingId);
            this._panelSettingId = 0;
        }
        this._destroyPanelIndicator();

        // Restore prototypes first so rebuilds use stock GNOME Shell logic.
        this._injectionManager.clear();
        this._injectionManager = null;

        const existingKb = Main.keyboard?._keyboard ?? null;
        if (this._activeEnhancer) {
            this._activeEnhancer.destroy(false);
            this._activeEnhancer = null;
        }
        this._enhancers = null;

        if (existingKb) {
            try {
                existingKb._updateKeys();
                existingKb._relayout();
                if (existingKb._keyboardVisible) {
                    existingKb.translation_x = 0;
                    existingKb.translation_y = -existingKb.height;
                }
            } catch (e) {
                console.error('PadOSK: Error restoring stock keyboard:', e);
            }
        }

        this._settings = null;
    }

    _syncPanelIndicator() {
        const show = this._settings?.get_boolean('show-panel-indicator') ?? true;
        if (show && !this._panelIndicator) {
            this._panelIndicator = new PadOskPanelIndicator(
                this._settings, () => this.openPreferences());
            Main.panel.addToStatusArea('padosk-indicator', this._panelIndicator, 0, 'right');
        } else if (!show && this._panelIndicator) {
            this._destroyPanelIndicator();
        }
    }

    _destroyPanelIndicator() {
        if (this._panelIndicator) {
            this._panelIndicator.destroy();
            this._panelIndicator = null;
        }
    }

    _attachToKeyboard(kb) {
        if (!kb || this._enhancers.has(kb))
            return this._enhancers?.get(kb) ?? null;

        if (this._activeEnhancer)
            this._activeEnhancer.destroy(true);

        const enhancer = new KeyboardEnhancer(
            kb, this._settings, this.path, () => this.openPreferences());
        this._enhancers.set(kb, enhancer);
        this._activeEnhancer = enhancer;
        return enhancer;
    }

    _getEnhancer(kb) {
        if (!kb || !this._enhancers)
            return null;
        return this._enhancers.get(kb) ?? this._attachToKeyboard(kb);
    }

    _patchPrototypes() {
        const ext = this;

        // 1. Hook KeyboardManager._syncEnabled so newly created Keyboard
        //    instances are automatically enhanced.
        this._injectionManager.overrideMethod(
            KeyboardManager.prototype,
            '_syncEnabled',
            origMethod => {
                return function (...args) {
                    const prevKb = this._keyboard;
                    const ret = origMethod.apply(this, args);
                    if (this._keyboard && this._keyboard !== prevKb) {
                        ext._attachToKeyboard(this._keyboard);
                        this._keyboard._updateKeys();
                        this._keyboard._relayout();
                    }
                    return ret;
                };
            });

        // 2. Hook Keyboard._addRowKeys to inject optional Number Row,
        //    iPadOS long-press extended keys (.com, —, €, ¿, ¡, etc.), and
        //    decorate every key with flick gestures, key popups, trackpad,
        //    enhanced Shift/Backspace/?123, and Dismiss popover menu.
        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_addRowKeys',
            origMethod => {
                return function (keys, layout, emojiVisible) {
                    const enhancer = ext._getEnhancer(this);
                    if (!enhancer)
                        return origMethod.call(this, keys, layout, emojiVisible);

                    const purpose = this._keyboardController?.purpose;
                    const wantNumRow = ext._settings.get_boolean('show-number-row') &&
                        !NUMROW_SKIP_PURPOSES.has(purpose) &&
                        (layout.mode === 'default' || layout.mode === 'latched');

                    // Prepend dedicated 1-0 number row before row 1
                    if (wantNumRow && !layout._padoskNumRowInserted) {
                        layout._padoskNumRowInserted = true;
                        const numSpecs = NUMBER_ROW_KEYS.map(k => {
                            const extras = IPADOS_EXTENDED_KEYS[k.strings[0]] ?? [];
                            return {
                                ...k,
                                strings: [...k.strings, ...extras],
                                _padoskCommitString: k.strings[0],
                                _padoskEffectiveWidth: k.width ?? 1,
                            };
                        });
                        const beforeNum = layout.get_n_children();
                        origMethod.call(this, numSpecs, layout, emojiVisible);
                        enhancer.onRowKeysAdded(numSpecs, layout, beforeNum);
                        layout.appendRow();
                    }

                    // Curate '.' extended subkeys cleanly (putting '?' front-and-center
                    // instead of an overflowing 14-item strip) and merge other iPadOS extras.
                    const isUrlOrEmail = ACCENT_RETURN_PURPOSES.has(purpose);
                    for (let i = 0; i < keys.length; i++) {
                        const s = keys[i].strings;
                        if (Array.isArray(s) && s.length > 0) {
                            if (s[0] === '.') {
                                const curated = isUrlOrEmail
                                    ? PERIOD_SUBKEYS_URL
                                    : PERIOD_SUBKEYS_TEXT;
                                keys[i].strings = ['.', ...curated];
                                continue;
                            }
                            const extras = IPADOS_EXTENDED_KEYS[s[0]];
                            if (extras) {
                                for (const ex of extras) {
                                    if (!s.includes(ex))
                                        s.push(ex);
                                }
                            }
                        }
                    }

                    // Snapshot commitStrings & widths BEFORE GNOME's shift() mutates them
                    const snapshot = keys.map(k => ({
                        ...k,
                        _padoskCommitString: k.strings?.[0] ?? null,
                        _padoskEffectiveWidth: k.width ?? 1,
                    }));

                    const beforeCount = layout.get_n_children();
                    const ret = origMethod.call(this, keys, layout, emojiVisible);

                    // Copy any accumulated width GNOME assigned back into snapshot
                    for (let i = 0; i < keys.length; i++)
                        snapshot[i]._padoskEffectiveWidth = keys[i].width ?? 1;

                    enhancer.onRowKeysAdded(snapshot, layout, beforeCount);
                    return ret;
                };
            });

        // 3. Hook Keyboard._updateLayout to transform layers for Split Mode.
        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_updateLayout',
            origMethod => {
                return function (groupName, purpose) {
                    const ret = origMethod.call(this, groupName, purpose);
                    const enhancer = ext._getEnhancer(this);
                    enhancer?.maybeApplySplitLayout();
                    return ret;
                };
            });

        // 4. Hook Keyboard._setActiveLevel & _setLatched for Shift visual state,
        //    EmojiSelection density, and responsive AspectContainer ratios.
        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_setActiveLevel',
            origMethod => {
                return function (activeLevel) {
                    const ret = origMethod.call(this, activeLevel);
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer) {
                        enhancer.relayout();
                        enhancer.syncShiftVisualState();
                        if (enhancer.getMode() === 'floating')
                            this._emojiSelection?.setRatio(6, 4);
                        else
                            this._emojiSelection?.setRatio(10, 4);
                    }
                    return ret;
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_setLatched',
            origMethod => {
                return function (latched) {
                    const ret = origMethod.call(this, latched);
                    ext._getEnhancer(this)?.syncShiftVisualState();
                    return ret;
                };
            });

        // 5. Hook Keyboard._relayout for Docked, Split, and Floating geometry.
        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_relayout',
            origMethod => {
                return function () {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer)
                        enhancer.relayout();
                    else
                        origMethod.call(this);
                };
            });

        // 6. Hook show/hide animations so Floating positioning and smart window
        //    lifting work smoothly without GNOME fighting translation_y.
        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_animateShow',
            origMethod => {
                return function () {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer)
                        enhancer.animateShow();
                    else
                        origMethod.call(this);
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_animateShowComplete',
            origMethod => {
                return function () {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer)
                        enhancer.animateShowComplete();
                    else
                        origMethod.call(this);
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_animateHide',
            origMethod => {
                return function () {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer)
                        enhancer.animateHide();
                    else
                        origMethod.call(this);
                };
            });

        // 7. Hook setCursorLocation -> route to our smart Wayland WindowLift.
        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            'setCursorLocation',
            origMethod => {
                return function (window, x, y, w, h) {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer && ext._settings.get_boolean('smart-window-lift'))
                        enhancer.onCursorLocation(window, x, y, w, h);
                    else
                        origMethod.call(this, window, x, y, w, h);
                };
            });

        // 8. Hook _updateLevelFromHints so stock GNOME doesn't clobber our
        //    SmartTyping auto-capitalization immediately after ". " or Enter.
        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_updateLevelFromHints',
            origMethod => {
                return function (userInputHappened) {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer && ext._settings.get_boolean('auto-capitalize')) {
                        if (this._latched)
                            return;
                        if ((this._contentHint & Clutter.InputContentHintFlags.LOWERCASE) !== 0) {
                            this._setActiveLevel('default');
                            return;
                        }
                        if ((this._contentHint & Clutter.InputContentHintFlags.UPPERCASE) !== 0 &&
                            this._layers?.['shift']) {
                            this._setActiveLevel('shift');
                            return;
                        }
                        return;
                    }
                    return origMethod.call(this, userInputHappened);
                };
            });

        // 9. Collapse empty suggestions bar dynamically.
        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            'addSuggestion',
            origMethod => {
                return function (text, callback) {
                    const ret = origMethod.call(this, text, callback);
                    ext._getEnhancer(this)?.onSuggestionsChanged();
                    return ret;
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            'resetSuggestions',
            origMethod => {
                return function () {
                    const ret = origMethod.call(this);
                    ext._getEnhancer(this)?.onSuggestionsChanged();
                    return ret;
                };
            });
    }
}
