import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {isTerminalContext} from './constants.js';

/**
 * Virtual keyboard event synthesizer and reliable Unicode/emoji committer.
 *
 * Uses a Clutter virtual keyboard device on the default seat (same mechanism
 * as GNOME Shell's KeyboardController) so synthesized shortcuts and arrow
 * navigation work uniformly across GTK, Qt, Firefox, Chromium/Electron, and
 * terminals on Wayland.
 */
export class KeySynth {
    constructor() {
        const seat = global.stage.context.get_backend().get_default_seat();
        this._device = seat.create_virtual_device(
            Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._pendingTimers = new Set();
    }

    destroy() {
        for (const id of this._pendingTimers)
            GLib.source_remove(id);
        this._pendingTimers.clear();

        if (this._device) {
            this._device.run_dispose();
            this._device = null;
        }
    }

    _schedule(delayMs, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._pendingTimers.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._pendingTimers.add(id);
        return id;
    }

    _timestampUs() {
        return Clutter.get_current_event_time() * 1000;
    }

    pressKeyval(keyval) {
        if (!this._device)
            return;
        this._device.notify_keyval(
            this._timestampUs(), keyval, Clutter.KeyState.PRESSED);
    }

    releaseKeyval(keyval) {
        if (!this._device)
            return;
        this._device.notify_keyval(
            this._timestampUs(), keyval, Clutter.KeyState.RELEASED);
    }

    tapKeyval(keyval) {
        this.pressKeyval(keyval);
        this.releaseKeyval(keyval);
    }

    tapChord(modifiers, keyval) {
        for (const mod of modifiers)
            this.pressKeyval(mod);
        this.pressKeyval(keyval);
        this.releaseKeyval(keyval);
        for (let i = modifiers.length - 1; i >= 0; i--)
            this.releaseKeyval(modifiers[i]);
    }

    _isTerminal(purpose) {
        return isTerminalContext(global.display.focus_window, purpose);
    }

    undo(purpose) {
        if (this._isTerminal(purpose))
            this.tapChord([Clutter.KEY_Control_L], Clutter.KEY_underscore);
        else
            this.tapChord([Clutter.KEY_Control_L], Clutter.KEY_z);
    }

    redo(purpose) {
        if (this._isTerminal(purpose))
            this.tapChord([Clutter.KEY_Alt_L], Clutter.KEY_r);
        else
            this.tapChord([Clutter.KEY_Control_L, Clutter.KEY_Shift_L], Clutter.KEY_z);
    }

    cut(purpose) {
        if (this._isTerminal(purpose))
            this.tapChord([Clutter.KEY_Control_L], Clutter.KEY_u);
        else
            this.tapChord([Clutter.KEY_Control_L], Clutter.KEY_x);
    }

    copy(purpose) {
        if (this._isTerminal(purpose))
            this.tapChord([Clutter.KEY_Control_L, Clutter.KEY_Shift_L], Clutter.KEY_c);
        else
            this.tapChord([Clutter.KEY_Control_L], Clutter.KEY_c);
    }

    paste(purpose) {
        if (this._isTerminal(purpose))
            this.tapChord([Clutter.KEY_Control_L, Clutter.KEY_Shift_L], Clutter.KEY_v);
        else
            this.tapChord([Clutter.KEY_Control_L], Clutter.KEY_v);
    }

    selectAll() {
        this.tapChord([Clutter.KEY_Control_L], Clutter.KEY_a);
    }

    escape() {
        this.tapKeyval(Clutter.KEY_Escape);
    }

    tab(shift = false) {
        if (shift)
            this.tapChord([Clutter.KEY_Shift_L], Clutter.KEY_ISO_Left_Tab);
        else
            this.tapKeyval(Clutter.KEY_Tab);
    }

    backspace() {
        this.tapKeyval(Clutter.KEY_BackSpace);
    }

    arrow(direction, withShift = false) {
        let keyval;
        switch (direction) {
        case 'left': keyval = Clutter.KEY_Left; break;
        case 'right': keyval = Clutter.KEY_Right; break;
        case 'up': keyval = Clutter.KEY_Up; break;
        case 'down': keyval = Clutter.KEY_Down; break;
        default: return;
        }
        if (withShift)
            this.tapChord([Clutter.KEY_Shift_L], keyval);
        else
            this.tapKeyval(keyval);
    }

    /**
     * Paste arbitrary text (such as emoji) via clipboard while preserving
     * any prior plain-text clipboard contents.
     *
     * @param {string} text
     * @param {number} [purpose]
     */
    pasteTextPreservingClipboard(text, purpose) {
        const clipboard = St.Clipboard.get_default();
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, previousText) => {
            clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
            this._schedule(30, () => {
                this.paste(purpose);
                if (previousText !== null && previousText !== undefined) {
                    this._schedule(260, () => {
                        clipboard.set_text(St.ClipboardType.CLIPBOARD, previousText);
                    });
                }
            });
        });
    }
}
