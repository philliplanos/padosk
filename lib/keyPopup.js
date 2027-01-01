import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * iPadOS-style floating keycap preview bubble that pops up above a pressed key
 * so your finger never obscures the character (and morphs to show the secondary
 * glyph during a downward flick).
 */
export class KeyPopupController {
    /**
     * @param {object} keyboard GNOME Shell Keyboard actor
     * @param {import('gi://Gio').default.Settings} settings
     */
    constructor(keyboard, settings) {
        this._keyboard = keyboard;
        this._settings = settings;
        this._activeButton = null;
        this._hideTimerId = 0;

        this._label = new St.Label({
            style_class: 'padosk-key-popup-label',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._popup = new St.Bin({
            style_class: 'padosk-key-popup',
            child: this._label,
            reactive: false,
            visible: false,
        });

        Main.layoutManager.addTopChrome(this._popup);
    }

    destroy() {
        this._clearHideTimer();
        if (this._popup) {
            Main.layoutManager.removeChrome(this._popup);
            this._popup.destroy();
            this._popup = null;
        }
        this._label = null;
        this._activeButton = null;
    }

    _clearHideTimer() {
        if (this._hideTimerId) {
            GLib.source_remove(this._hideTimerId);
            this._hideTimerId = 0;
        }
    }

    _syncTheme() {
        if (!this._popup)
            return;
        const isDark = this._keyboard.has_style_class_name('padosk-dark');
        if (isDark) {
            this._popup.add_style_class_name('padosk-popup-dark');
            this._popup.remove_style_class_name('padosk-popup-light');
        } else {
            this._popup.add_style_class_name('padosk-popup-light');
            this._popup.remove_style_class_name('padosk-popup-dark');
        }
    }

    /**
     * Show or update the keycap preview bubble above `button`.
     *
     * @param {St.Button} button Pressed key button actor
     * @param {string} text Character to preview
     * @param {boolean} [isFlick] Whether showing the accented flick secondary glyph
     */
    showForButton(button, text, isFlick = false) {
        if (!this._popup || !button || !text)
            return;
        if (!this._settings.get_boolean('enable-key-popups'))
            return;

        this._clearHideTimer();
        this._syncTheme();
        this._activeButton = button;

        this._label.set_text(text);
        if (isFlick)
            this._popup.add_style_class_name('padosk-key-popup-flick');
        else
            this._popup.remove_style_class_name('padosk-key-popup-flick');

        const [bx, by] = button.get_transformed_position();
        const [bw, bh] = button.get_transformed_size();
        if (bw <= 2 || bh <= 2)
            return;

        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const popW = Math.round(Math.max(bw * 1.18, 44 * sf));
        const popH = Math.round(Math.max(bh * 1.15, 50 * sf));
        const gap = Math.round(8 * sf);

        const monitor = Main.layoutManager.keyboardMonitor;
        let px = Math.round(bx + (bw - popW) / 2);
        let py = Math.round(by - popH - gap);

        if (monitor) {
            px = Math.clamp(px, monitor.x + Math.round(4 * sf),
                monitor.x + monitor.width - popW - Math.round(4 * sf));
            py = Math.max(monitor.y + Math.round(4 * sf), py);
        }

        this._popup.set_size(popW, popH);
        this._popup.set_position(px, py);
        this._popup.show();
    }

    /**
     * Hide the popup (optionally only if currently showing for `button`).
     *
     * @param {St.Button} [button]
     * @param {boolean} [immediate]
     */
    hide(button = null, immediate = false) {
        if (!this._popup)
            return;
        if (button && this._activeButton && this._activeButton !== button)
            return;

        this._clearHideTimer();
        if (immediate) {
            this._activeButton = null;
            this._popup.hide();
            return;
        }

        // Brief 45ms linger so fast taps still feel responsive and crisp
        this._hideTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 45, () => {
            this._hideTimerId = 0;
            this._activeButton = null;
            this._popup?.hide();
            return GLib.SOURCE_REMOVE;
        });
    }
}
