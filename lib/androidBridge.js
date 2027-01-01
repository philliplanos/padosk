import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SHOW_DELAY_MS = 120;

/**
 * Shows PadOSK while an Android text field is focused inside a Waydroid
 * window, and hides it when that field loses focus.
 *
 * Waydroid windows do not use Wayland text-input, so GNOME never learns that
 * an Android text field was tapped. The waydroid-padosk-bridge user service
 * watches Android's input-method events over adb and writes the
 * "android-text-focus" key: "1:<n>" while an editable field is focused and
 * "0:<n>" otherwise. This controller opens the keyboard only while a
 * Waydroid window has focus, and never fights the normal auto-popup logic.
 */
export class AndroidBridgeController {
    constructor(settings, autoPopup) {
        this._settings = settings;
        this._autoPopup = autoPopup;
        this._opened = false;
        this._dismissed = false;
        this._lastRawValue = '';
        this._lastShowUs = 0;
        this._showId = 0;
        this._hideId = 0;
        this._enabled = true;

        this._settingId = settings.connect('changed::android-text-focus',
            () => this._onSettingChanged());
        this._focusId = global.display.connect('notify::focus-window',
            () => this._sync());
        this._visId = Main.keyboard.connect('visibility-changed', () => {
            if (!this._enabled)
                return;
            if (this._isKeyboardVisible() || !this._opened)
                return;
            this._opened = false;
            // Hidden by the user (dismiss key or toggle) while the field is
            // still focused: stay hidden until the field changes or is re-tapped.
            if (this._androidFocused() && this._waydroidFocused() &&
                GLib.get_monotonic_time() - this._lastShowUs > 400 * 1000)
                this._dismissed = true;
        });
    }

    destroy() {
        this._enabled = false;
        if (this._settingId) {
            this._settings?.disconnect(this._settingId);
            this._settingId = 0;
        }
        if (this._focusId) {
            global.display.disconnect(this._focusId);
            this._focusId = 0;
        }
        if (this._visId) {
            try {
                Main.keyboard.disconnect(this._visId);
            } catch {
                // Ignore if Main.keyboard already disposed
            }
            this._visId = 0;
        }
        this._clearTimers();
        if (this._opened) {
            this._opened = false;
            this._autoPopup?.setExternalHold(false);
            try {
                const kb = Main.keyboard?._keyboard;
                if (kb?._keyboardVisible)
                    kb.close(false);
            } catch {
                // Ignore if disposed
            }
        }
        this._settings = null;
        this._autoPopup = null;
    }

    _isKeyboardVisible() {
        try {
            const kb = Main.keyboard?._keyboard;
            return !!kb && !!kb._keyboardVisible;
        } catch {
            return false;
        }
    }

    _clearTimers() {
        if (this._showId) {
            GLib.source_remove(this._showId);
            this._showId = 0;
        }
        if (this._hideId) {
            GLib.source_remove(this._hideId);
            this._hideId = 0;
        }
    }

    _rawValue() {
        try {
            if (!this._settings || !this._settings.settings_schema?.has_key('android-text-focus'))
                return '';
            return this._settings.get_string('android-text-focus') ?? '';
        } catch {
            return '';
        }
    }

    _androidFocused() {
        return this._rawValue().startsWith('1');
    }

    _waydroidFocused() {
        const win = global.display.focus_window;
        if (!win)
            return false;
        const ids = [win.get_wm_class(), win.get_wm_class_instance(),
            win.get_gtk_application_id?.()]
            .filter(Boolean)
            .map(s => s.toLowerCase());
        return ids.some(s => s === 'waydroid' || s.startsWith('waydroid.') ||
            s.startsWith('waydroid-'));
    }

    _onSettingChanged() {
        const raw = this._rawValue();
        // A new "1:<counter>" means a fresh focus or showSoftInput tap; allow reopen.
        if (raw.startsWith('1') && raw !== this._lastRawValue)
            this._dismissed = false;
        this._lastRawValue = raw;
        this._sync();
    }

    _sync() {
        if (!this._enabled)
            return;
        const want = this._androidFocused() && this._waydroidFocused() &&
            !Main.sessionMode.isLocked && !Main.sessionMode.isGreeter;

        if (!this._androidFocused())
            this._dismissed = false;

        if (want) {
            if (this._hideId) {
                GLib.source_remove(this._hideId);
                this._hideId = 0;
            }
            if (this._dismissed || this._showId)
                return;
            this._showId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SHOW_DELAY_MS, () => {
                this._showId = 0;
                this._show();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        if (this._showId) {
            GLib.source_remove(this._showId);
            this._showId = 0;
        }
        if (!this._opened || this._hideId)
            return;
        // Short grace period so moving between two Android fields doesn't flicker.
        this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._hideId = 0;
            const stillWanted = this._androidFocused() && this._waydroidFocused() &&
                !Main.sessionMode.isLocked && !Main.sessionMode.isGreeter;
            if (!stillWanted)
                this._hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    _show() {
        if (!this._enabled || this._dismissed || !this._androidFocused() || !this._waydroidFocused())
            return;
        if (Main.sessionMode.isLocked || Main.sessionMode.isGreeter)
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
        if (!kb)
            return;

        this._autoPopup?.setExternalHold(true);
        this._opened = true;
        this._lastShowUs = GLib.get_monotonic_time();
        if (!kb._keyboardVisible) {
            const monitorIdx = Main.layoutManager.focusIndex >= 0
                ? Main.layoutManager.focusIndex
                : Main.layoutManager.primaryIndex;
            Main.layoutManager.keyboardIndex = monitorIdx;
            kb.open(true);
        }
    }

    _hide() {
        if (!this._opened)
            return;
        this._opened = false;
        this._autoPopup?.setExternalHold(false);
        try {
            const kb = Main.keyboard?._keyboard;
            if (kb?._keyboardVisible)
                kb.close(true);
        } catch {
            // Ignore if disposed
        }
    }
}
