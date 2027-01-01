import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getIBusManager} from 'resource:///org/gnome/shell/misc/ibusManager.js';

const TOUCH_WINDOW_US = 2500 * 1000;
const RECHECK_DELAYS_MS = [50, 140, 300, 550, 950, 1400];
const FOCUS_POLL_MS = 300;
const LOST_FOCUS_GRACE_MS = 450;
const TAP_SLOP_LOGICAL_PX = 24;

/**
 * iPad-style automatic keyboard: show the OSK when a text field gains input
 * focus right after a touch tap, and hide it when that focus goes away.
 *
 * GNOME Shell only opens the OSK when the client explicitly requests the
 * input panel. Terminals (VTE) do; Firefox, PWAs, Electron apps, and several
 * Wayland/IBus toolkits enable text-input-v3 or IBus focus without ever
 * requesting the panel, so the keyboard never appears there. This controller
 * watches for input-method focus (Wayland text-input, IBus, or Shell
 * Clutter.Text entries) after touch input and opens the keyboard itself.
 */
export class AutoPopupController {
    constructor(settings) {
        this._settings = settings;
        this._seat = global.stage.context.get_backend().get_default_seat();
        this._a11ySettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.a11y.applications',
        });
        this._a11yEnabled = this._a11ySettings.get_boolean('screen-keyboard-enabled');
        this._a11yId = this._a11ySettings.connect('changed::screen-keyboard-enabled', () => {
            this._a11yEnabled = this._a11ySettings.get_boolean('screen-keyboard-enabled');
        });

        this._lastPointerWasTouch = false;
        this._lastTouchUs = 0;
        this._touchSeq = 0;
        this._handledSeq = -1;
        this._activeTouchSlot = null;
        this._touchStartX = 0;
        this._touchStartY = 0;
        this._touchMoved = false;

        this._timeouts = new Set();
        this._lostFocusId = 0;
        this._pollId = 0;
        this._autoOpened = false;
        this._suppressed = false;
        this._closingSelf = false;
        this._ibusFocused = false;
        this._enabled = true;
        this._externalHold = false;

        this._deviceId = global.backend.connect('last-device-changed', (_backend, device) => {
            if (!device)
                return;
            const devType = device.get_device_type?.() ?? device.device_type;
            if (devType === Clutter.InputDeviceType.TOUCHSCREEN_DEVICE) {
                this._lastPointerWasTouch = true;
            } else if (devType === Clutter.InputDeviceType.POINTER_DEVICE ||
                       devType === Clutter.InputDeviceType.TOUCHPAD_DEVICE) {
                this._lastPointerWasTouch = false;
                this._lastTouchUs = 0;
            }
        });

        this._stageId = global.stage.connect('captured-event', (_stage, event) => {
            this._onStageEvent(event);
            return Clutter.EVENT_PROPAGATE;
        });

        this._keyFocusId = global.stage.connect('notify::key-focus', () => {
            if (this._hasClutterTextFocus())
                this._maybeShow();
            else
                this._scheduleFocusLostCheck();
        });

        this._imIds = [
            Main.inputMethod.connect('cursor-location-changed', () => this._maybeShow()),
            Main.inputMethod.connect('surrounding-text-set', () => this._maybeShow()),
            Main.inputMethod.connect('notify::content-purpose', () => this._maybeShow()),
            Main.inputMethod.connect('notify::content-hints', () => this._maybeShow()),
            Main.inputMethod.connect('input-panel-state', (_im, state) => {
                if (state === Clutter.InputPanelState.OFF && !this._hasInputFocus())
                    this._scheduleFocusLostCheck();
            }),
        ];

        const ibus = getIBusManager();
        this._ibus = ibus;
        this._ibusIds = [
            ibus.connect('focus-in', () => {
                this._ibusFocused = true;
                this._maybeShow();
            }),
            ibus.connect('focus-out', () => {
                this._ibusFocused = false;
                this._scheduleFocusLostCheck();
            }),
        ];

        this._focusWinId = global.display.connect('notify::focus-window', () => {
            this._scheduleFocusLostCheck();
        });

        this._visId = Main.keyboard.connect('visibility-changed', () => {
            if (!this._enabled)
                return;
            if (this._isKeyboardVisible()) {
                this._startPoll();
            } else {
                this._stopPoll();
                if (this._autoOpened && !this._closingSelf && this._hasInputFocus())
                    this._suppressed = true;
                this._autoOpened = false;
            }
        });
    }

    /** Called when Main.inputMethod.update() runs (e.g. on text-input focus-in). */
    notifyInputMethodUpdate() {
        if (!this._enabled)
            return;
        this._maybeShow();
    }

    /** Called by the Android bridge while it owns the keyboard. */
    setExternalHold(hold) {
        this._externalHold = !!hold;
        if (hold)
            this._clearLostFocusTimer();
    }

    destroy() {
        this._enabled = false;
        for (const id of this._timeouts)
            GLib.source_remove(id);
        this._timeouts.clear();
        this._clearLostFocusTimer();
        this._stopPoll();

        if (this._a11yId) {
            this._a11ySettings?.disconnect(this._a11yId);
            this._a11yId = 0;
        }
        this._a11ySettings = null;

        if (this._stageId) {
            global.stage.disconnect(this._stageId);
            this._stageId = 0;
        }
        if (this._keyFocusId) {
            global.stage.disconnect(this._keyFocusId);
            this._keyFocusId = 0;
        }
        if (this._deviceId) {
            global.backend.disconnect(this._deviceId);
            this._deviceId = 0;
        }
        for (const id of this._imIds)
            Main.inputMethod.disconnect(id);
        this._imIds = [];
        for (const id of this._ibusIds)
            this._ibus.disconnect(id);
        this._ibusIds = [];
        if (this._focusWinId) {
            global.display.disconnect(this._focusWinId);
            this._focusWinId = 0;
        }
        if (this._visId) {
            try {
                Main.keyboard.disconnect(this._visId);
            } catch {
                // Ignore if Main.keyboard already disposed
            }
            this._visId = 0;
        }
    }

    _onStageEvent(event) {
        const type = event.type();

        if (type === Clutter.EventType.TOUCH_BEGIN) {
            if (this._eventOnKeyboard(event))
                return;
            this._lastPointerWasTouch = true;
            this._lastTouchUs = GLib.get_monotonic_time();
            const slot = event.get_event_sequence()?.get_slot() ?? 0;
            if (this._activeTouchSlot === null) {
                this._activeTouchSlot = slot;
                [this._touchStartX, this._touchStartY] = event.get_coords();
                this._touchMoved = false;
            }
            if (!this._suppressed)
                this._scheduleChecks();
            return;
        }

        if (type === Clutter.EventType.TOUCH_UPDATE) {
            if (this._activeTouchSlot === null)
                return;
            const slot = event.get_event_sequence()?.get_slot() ?? 0;
            if (slot === this._activeTouchSlot && !this._touchMoved) {
                const [x, y] = event.get_coords();
                const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const slop = TAP_SLOP_LOGICAL_PX * sf;
                if (Math.hypot(x - this._touchStartX, y - this._touchStartY) > slop)
                    this._touchMoved = true;
            }
            return;
        }

        if (type === Clutter.EventType.TOUCH_END ||
            type === Clutter.EventType.TOUCH_CANCEL) {
            const slot = event.get_event_sequence()?.get_slot() ?? 0;
            const wasPrimary = this._activeTouchSlot === slot;
            const wasTap = wasPrimary && !this._touchMoved &&
                type === Clutter.EventType.TOUCH_END;
            if (wasPrimary) {
                this._activeTouchSlot = null;
                this._touchMoved = false;
            }
            if (wasTap && !this._eventOnKeyboard(event)) {
                this._lastPointerWasTouch = true;
                this._lastTouchUs = GLib.get_monotonic_time();
                this._touchSeq++;
                this._suppressed = false;
                this._maybeShow();
                this._scheduleChecks();
            }
            return;
        }

        if (type === Clutter.EventType.BUTTON_PRESS) {
            const flags = event.get_flags?.() ?? 0;
            if ((flags & Clutter.EventFlags.FLAG_POINTER_EMULATED) !== 0)
                return;
            const dev = event.get_source_device?.();
            const devType = dev?.get_device_type?.() ?? dev?.device_type;
            if (devType !== Clutter.InputDeviceType.TOUCHSCREEN_DEVICE) {
                this._lastPointerWasTouch = false;
                this._lastTouchUs = 0;
            }
            return;
        }

        if (type === Clutter.EventType.KEY_PRESS) {
            if (!this._isKeyboardVisible())
                this._lastTouchUs = 0;
        }
    }

    _isKeyboardVisible() {
        if (!this._enabled)
            return false;
        try {
            const kb = Main.keyboard?._keyboard;
            return !!kb && !!kb._keyboardVisible;
        } catch {
            return false;
        }
    }

    _eventOnKeyboard(event) {
        const actor = global.stage.get_event_actor(event);
        const box = Main.layoutManager.keyboardBox;
        if (!actor)
            return false;
        if (box && (actor === box || box.contains(actor)))
            return true;
        return !!actor._extendedKeys || !!actor.extendedKey;
    }

    _touchRecent() {
        return this._lastTouchUs > 0 &&
            (GLib.get_monotonic_time() - this._lastTouchUs) <= TOUCH_WINDOW_US;
    }

    _hasClutterTextFocus() {
        const focus = global.stage.key_focus;
        return focus instanceof Clutter.Text && focus.editable;
    }

    _hasInputFocus() {
        if (Main.inputMethod.currentFocus)
            return true;
        if (this._hasClutterTextFocus())
            return true;
        // X11/XWayland clients and IBus-portal Wayland apps (e.g. Snap/Qt)
        // report focus through the IBus panel service (which already filters
        // out the dummy /InputContext_1).
        if (this._ibusFocused && global.display.focus_window)
            return true;
        return false;
    }

    _oskAllowed() {
        // On the lock screen / GDM greeter, only auto-popup when a Clutter.Text
        // password/username entry is actually focused (never on the blank shield).
        if (Main.sessionMode.isLocked || Main.sessionMode.isGreeter)
            return this._hasClutterTextFocus() &&
                (this._a11yEnabled || this._seat.get_touch_mode()) &&
                this._lastPointerWasTouch;

        return (this._a11yEnabled || this._seat.get_touch_mode()) &&
            this._lastPointerWasTouch;
    }

    _later(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts.delete(id);
            if (this._enabled)
                fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
    }

    _scheduleChecks() {
        for (const ms of RECHECK_DELAYS_MS)
            this._later(ms, () => this._maybeShow());
    }

    _maybeShow() {
        if (!this._enabled || this._suppressed)
            return;
        if (!this._touchRecent() || !this._oskAllowed())
            return;
        if (!this._hasInputFocus())
            return;

        let kb = Main.keyboard?._keyboard ?? null;
        if (!kb) {
            try {
                Main.keyboard?._syncEnabled?.();
                kb = Main.keyboard?._keyboard ?? null;
            } catch {
                return;
            }
        }
        if (!kb || kb._keyboardVisible)
            return;

        const monitorIdx = Main.layoutManager.focusIndex >= 0
            ? Main.layoutManager.focusIndex
            : Main.layoutManager.primaryIndex;
        Main.layoutManager.keyboardIndex = monitorIdx;
        kb.open(true);
        this._autoOpened = true;
        this._handledSeq = this._touchSeq;
    }

    _startPoll() {
        if (this._pollId)
            return;
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FOCUS_POLL_MS, () => {
            if (!this._enabled || !this._isKeyboardVisible()) {
                this._pollId = 0;
                return GLib.SOURCE_REMOVE;
            }
            if (!this._hasInputFocus())
                this._scheduleFocusLostCheck();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopPoll() {
        if (this._pollId) {
            GLib.source_remove(this._pollId);
            this._pollId = 0;
        }
    }

    _clearLostFocusTimer() {
        if (this._lostFocusId) {
            GLib.source_remove(this._lostFocusId);
            this._lostFocusId = 0;
        }
    }

    _scheduleFocusLostCheck() {
        if (this._externalHold)
            return;
        if (!this._autoOpened || !this._isKeyboardVisible())
            return;
        this._clearLostFocusTimer();
        this._lostFocusId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LOST_FOCUS_GRACE_MS, () => {
            this._lostFocusId = 0;
            if (!this._enabled || !this._autoOpened)
                return GLib.SOURCE_REMOVE;
            try {
                const kb = Main.keyboard?._keyboard;
                if (kb && kb._keyboardVisible && !this._hasInputFocus()) {
                    this._closingSelf = true;
                    kb.close(false);
                    this._closingSelf = false;
                    this._autoOpened = false;
                }
            } catch {
                this._closingSelf = false;
                this._autoOpened = false;
            }
            return GLib.SOURCE_REMOVE;
        });
    }
}
