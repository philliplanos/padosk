import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const LONG_PRESS_MENU_MS = 380;

/**
 * Top bar ("menu bar") indicator for PadOSK:
 *   - Tap / Left-click: Instantly toggles GNOME's on-screen keyboard open/closed
 *     without stealing text-input focus from the active application.
 *   - Right-click / Touch long-press: Opens a quick menu for layout mode
 *     (Docked / Split / Floating), Number Row toggle, and Keyboard Settings.
 */
export const PadOskPanelIndicator = GObject.registerClass(
class PadOskPanelIndicator extends PanelMenu.Button {
    _init(settings, openPrefsCallback) {
        // Pass dontCreateMenu = true so PanelMenu.Button never auto-opens a
        // dropdown menu on primary tap/click.
        super._init(0.5, 'PadOSK', true);

        this._settings = settings;
        this._openPrefs = openPrefsCallback;
        this._a11ySettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.a11y.applications',
        });

        // Never steal keyboard focus from the user's text field when tapped.
        this.can_focus = false;
        this.add_style_class_name('padosk-panel-indicator');

        this._icon = new St.Icon({
            icon_name: 'input-keyboard-symbolic',
            style_class: 'system-status-icon padosk-panel-icon',
        });
        this.add_child(this._icon);

        this._popupMenu = null;
        this._stageCaptureId = 0;
        this._holdTimerId = 0;
        this._activeTouchSlot = null;
        this._longPressOpened = false;

        this._kbVisId = Main.keyboard.connect('visibility-changed', () => {
            this._syncActiveVisual();
        });
        this._syncActiveVisual();

        this.connect('destroy', () => this._cleanup());
    }

    _cleanup() {
        this._clearHoldTimer();
        this._closePopupMenu();
        if (this._kbVisId) {
            try {
                Main.keyboard.disconnect(this._kbVisId);
            } catch {
                // Ignore if Main.keyboard already disposed
            }
            this._kbVisId = 0;
        }
    }

    _syncActiveVisual() {
        if (Main.keyboard?.visible)
            this.add_style_class_name('padosk-panel-active');
        else
            this.remove_style_class_name('padosk-panel-active');
    }

    _clearHoldTimer() {
        if (this._holdTimerId) {
            GLib.source_remove(this._holdTimerId);
            this._holdTimerId = 0;
        }
    }

    _toggleKeyboard() {
        this._closePopupMenu();

        if (Main.keyboard.visible) {
            if (Main.keyboard._keyboard)
                Main.keyboard._keyboard.close(true);
            else
                Main.keyboard.close();
            return;
        }

        // Ensure GNOME's native Screen Keyboard actor exists.
        if (!Main.keyboard._keyboard) {
            if (!this._a11ySettings.get_boolean('screen-keyboard-enabled'))
                this._a11ySettings.set_boolean('screen-keyboard-enabled', true);
        }

        const monitorIdx = Main.layoutManager.focusIndex >= 0
            ? Main.layoutManager.focusIndex
            : Main.layoutManager.primaryIndex;
        Main.layoutManager.keyboardIndex = monitorIdx;

        if (Main.keyboard._keyboard) {
            // Open immediately on tap (skip GNOME's 500ms rest delay).
            Main.keyboard._keyboard.open(true);
        } else {
            Main.keyboard.open(monitorIdx);
        }
    }

    vfunc_event(event) {
        const type = event.type();

        // Touch interaction: short tap toggles keyboard, hold opens quick menu.
        if (type === Clutter.EventType.TOUCH_BEGIN) {
            if (this._activeTouchSlot === null) {
                this._activeTouchSlot = event.get_event_sequence().get_slot();
                this._longPressOpened = false;
                this._clearHoldTimer();
                this._holdTimerId = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT, LONG_PRESS_MENU_MS, () => {
                        this._holdTimerId = 0;
                        this._longPressOpened = true;
                        this._openPopupMenu();
                        return GLib.SOURCE_REMOVE;
                    });
            }
            return Clutter.EVENT_STOP;
        }

        if (type === Clutter.EventType.TOUCH_END) {
            const slot = event.get_event_sequence().get_slot();
            if (this._activeTouchSlot === slot) {
                this._activeTouchSlot = null;
                this._clearHoldTimer();
                if (!this._longPressOpened)
                    this._toggleKeyboard();
                this._longPressOpened = false;
            }
            return Clutter.EVENT_STOP;
        }

        if (type === Clutter.EventType.TOUCH_CANCEL) {
            const slot = event.get_event_sequence().get_slot();
            if (this._activeTouchSlot === slot) {
                this._activeTouchSlot = null;
                this._longPressOpened = false;
                this._clearHoldTimer();
            }
            return Clutter.EVENT_PROPAGATE;
        }

        // Mouse / stylus interaction: primary click toggles, secondary opens menu.
        if (type === Clutter.EventType.BUTTON_PRESS) {
            const btn = event.get_button();
            if (btn === Clutter.BUTTON_SECONDARY) {
                if (this._popupMenu)
                    this._closePopupMenu();
                else
                    this._openPopupMenu();
                return Clutter.EVENT_STOP;
            }
            if (btn === Clutter.BUTTON_PRIMARY) {
                this._toggleKeyboard();
                return Clutter.EVENT_STOP;
            }
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _closePopupMenu() {
        if (this._stageCaptureId) {
            global.stage.disconnect(this._stageCaptureId);
            this._stageCaptureId = 0;
        }
        if (this._popupMenu) {
            try {
                this._popupMenu.close(false);
                this._popupMenu.destroy();
            } catch {
                // Ignore
            }
            this._popupMenu = null;
        }
    }

    _openPopupMenu() {
        this._closePopupMenu();

        const menu = new PopupMenu.PopupMenu(this, 0.5, St.Side.TOP);
        menu.actor.add_style_class_name('padosk-panel-menu');
        Main.layoutManager.addTopChrome(menu.actor);

        const toggleLabel = Main.keyboard.visible ? 'Hide Keyboard' : 'Show Keyboard';
        const toggleItem = menu.addAction(toggleLabel, () => {
            this._closePopupMenu();
            this._toggleKeyboard();
        });
        toggleItem.can_focus = false;

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const curMode = this._settings.get_string('layout-mode');
        const modes = [
            ['docked', 'Docked (Full Width)'],
            ['split', 'Split (Landscape)'],
            ['floating', 'Floating (Mini)'],
        ];
        for (const [key, label] of modes) {
            const item = menu.addAction(label, () => {
                this._settings.set_string('layout-mode', key);
                this._closePopupMenu();
            });
            item.can_focus = false;
            item.setOrnament(curMode === key
                ? PopupMenu.Ornament.DOT
                : PopupMenu.Ornament.NO_DOT);
        }

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const numSwitch = new PopupMenu.PopupSwitchMenuItem(
            'Number Row', this._settings.get_boolean('show-number-row'));
        numSwitch.can_focus = false;
        numSwitch.connect('toggled', (_item, state) => {
            this._settings.set_boolean('show-number-row', state);
        });
        menu.addMenuItem(numSwitch);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const prefsItem = menu.addAction('Keyboard Settings…', () => {
            this._closePopupMenu();
            this._openPrefs?.();
        });
        prefsItem.can_focus = false;

        this._popupMenu = menu;
        menu.open(true);

        this._stageCaptureId = global.stage.connect('captured-event', (_stage, event) => {
            if (!this._popupMenu)
                return Clutter.EVENT_PROPAGATE;

            const type = event.type();
            if (type !== Clutter.EventType.BUTTON_PRESS &&
                type !== Clutter.EventType.BUTTON_RELEASE &&
                type !== Clutter.EventType.TOUCH_BEGIN &&
                type !== Clutter.EventType.TOUCH_END)
                return Clutter.EVENT_PROPAGATE;

            const target = global.stage.get_event_actor(event);
            if (target && (
                target === this._popupMenu.actor ||
                this._popupMenu.actor.contains(target) ||
                target === this ||
                this.contains(target)))
                return Clutter.EVENT_PROPAGATE;

            if (type === Clutter.EventType.BUTTON_PRESS ||
                type === Clutter.EventType.TOUCH_BEGIN)
                this._closePopupMenu();

            return Clutter.EVENT_PROPAGATE;
        });
    }
});
