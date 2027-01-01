import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {
    ARROW_REPEAT_DELAY_MS,
    ARROW_REPEAT_INTERVAL_MS,
} from './constants.js';

const SWIPE_DISMISS_LOGICAL_PX = 46;
const LONG_PRESS_CLIPBOARD_MS = 360;

/**
 * iPadOS-inspired QuickType shortcut & predictive text bar mounted above the
 * keyboard grid.
 *
 * Left:   Undo, Redo, Cut, Copy, Paste (hold for clipboard history), Type
 *         (types clipboard as key events; hold for history), Clip (history),
 *         Select All.
 * Center: Live 3-slot QuickType predictive text & autocorrect bar (Docked &
 *         Floating modes; cleanly collapsed in Split mode to preserve gap).
 * Right:  Optional Terminal sticky Ctrl/Alt, Esc, Tab, auto-repeating arrows
 *         (with Shift selection), 123 Number Row toggle, layout mode cycler,
 *         and Dismiss key.
 */
export class ShortcutBar {
    /**
     * @param {object} callbacks
     * @param {() => number} callbacks.getPurpose
     * @param {() => boolean} callbacks.isShiftActive
     * @param {() => void} callbacks.onDismiss
     * @param {() => void} callbacks.onCycleMode
     * @param {() => void} callbacks.onToggleNumberRow
     * @param {(suggestion: object) => void} callbacks.onSuggestionPicked
     * @param {(keyval: number) => void} callbacks.onToggleStickyModifier
     * @param {(anchor: St.Widget) => void} [callbacks.onTypeClipboard]
     * @param {(anchor: St.Widget) => void} [callbacks.onOpenClipboardHistory]
     * @param {() => void} [callbacks.onNavigationAction]
     * @param {(kind?: string) => void} [callbacks.onPlaySound]
     * @param {(dx: number, dy: number) => void} callbacks.onDragDelta
     * @param {() => void} callbacks.onDragEnd
     * @param {import('./keySynth.js').KeySynth} keySynth
     * @param {import('gi://Gio').default.Settings} settings
     */
    constructor(callbacks, keySynth, settings) {
        this._cb = callbacks;
        this._keySynth = keySynth;
        this._settings = settings;
        this._mode = 'docked';
        this._isEffectiveSplit = false;
        this._restrictedMode = false;
        this._repeatDelayId = 0;
        this._repeatIntervalId = 0;
        this._longPressTimers = new Set();
        this._dragActive = false;
        this._dragSlot = null;
        this._dragLastX = 0;
        this._dragLastY = 0;
        this._stageDragId = 0;

        this._swipeDismissSlot = null;
        this._swipeDismissStartY = 0;
        this._swipeDismissStartX = 0;

        this._suggestions = [];

        this.actor = new St.BoxLayout({
            style_class: 'padosk-top-chrome',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            reactive: false,
        });

        this._buildDragHandle();
        this._buildMainBar();
        this._buildFloatingSuggestionRow();
        this._buildTrackpadBanner();

        this.setMode(this._settings.get_string('layout-mode'));
        this.setNumberRowActive(this._settings.get_boolean('show-number-row'));
    }

    destroy() {
        this._stopRepeat();
        for (const id of this._longPressTimers)
            GLib.source_remove(id);
        this._longPressTimers.clear();
        this._endDrag();
        if (this.actor) {
            this.actor.destroy();
            this.actor = null;
        }
    }

    _buildDragHandle() {
        this._dragBar = new St.BoxLayout({
            style_class: 'padosk-drag-bar',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            reactive: true,
            visible: false,
        });

        const pill = new St.Widget({
            style_class: 'padosk-drag-pill',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
        });
        this._dragBar.add_child(pill);

        this._dragBar.connect('touch-event', (_actor, event) => {
            const type = event.type();
            if (type === Clutter.EventType.TOUCH_BEGIN && !this._dragActive) {
                const [x, y] = event.get_coords();
                const slot = event.get_event_sequence().get_slot();
                this._beginDrag(x, y, slot);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._dragBar.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            this._beginDrag(x, y, null);
            return Clutter.EVENT_STOP;
        });

        this.actor.add_child(this._dragBar);
    }

    _beginDrag(x, y, slot) {
        this._dragActive = true;
        this._dragSlot = slot;
        this._dragLastX = x;
        this._dragLastY = y;
        this._dragBar.add_style_pseudo_class('active');

        if (!this._stageDragId) {
            this._stageDragId = global.stage.connect(
                'captured-event', (_stage, event) => this._onDragCaptured(event));
        }
    }

    _onDragCaptured(event) {
        if (!this._dragActive)
            return Clutter.EVENT_PROPAGATE;

        const type = event.type();
        if (this._dragSlot !== null) {
            if (type === Clutter.EventType.TOUCH_UPDATE) {
                if (event.get_event_sequence().get_slot() !== this._dragSlot)
                    return Clutter.EVENT_PROPAGATE;
                const [x, y] = event.get_coords();
                const dx = x - this._dragLastX;
                const dy = y - this._dragLastY;
                this._dragLastX = x;
                this._dragLastY = y;
                this._cb.onDragDelta?.(dx, dy);
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.TOUCH_END ||
                type === Clutter.EventType.TOUCH_CANCEL) {
                if (event.get_event_sequence().get_slot() === this._dragSlot) {
                    this._endDrag();
                    this._cb.onDragEnd?.();
                    return type === Clutter.EventType.TOUCH_CANCEL
                        ? Clutter.EVENT_PROPAGATE
                        : Clutter.EVENT_STOP;
                }
            }
        } else {
            if (type === Clutter.EventType.MOTION) {
                const [x, y] = event.get_coords();
                const dx = x - this._dragLastX;
                const dy = y - this._dragLastY;
                this._dragLastX = x;
                this._dragLastY = y;
                this._cb.onDragDelta?.(dx, dy);
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.BUTTON_RELEASE) {
                this._endDrag();
                this._cb.onDragEnd?.();
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _endDrag() {
        if (this._stageDragId) {
            global.stage.disconnect(this._stageDragId);
            this._stageDragId = 0;
        }
        this._dragActive = false;
        this._dragSlot = null;
        this._dragBar?.remove_style_pseudo_class('active');
    }

    _buildMainBar() {
        this._barRow = new St.BoxLayout({
            style_class: 'padosk-shortcut-bar',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
        });

        // Quick downward swipe on Docked top bar dismisses keyboard (like iPadOS)
        this._barRow.connect('captured-event', (_actor, event) => {
            if (this._mode === 'floating')
                return Clutter.EVENT_PROPAGATE;
            const type = event.type();
            if (type === Clutter.EventType.TOUCH_BEGIN && this._swipeDismissSlot === null) {
                this._swipeDismissSlot = event.get_event_sequence().get_slot();
                [this._swipeDismissStartX, this._swipeDismissStartY] = event.get_coords();
            } else if (type === Clutter.EventType.TOUCH_UPDATE &&
                this._swipeDismissSlot !== null &&
                event.get_event_sequence().get_slot() === this._swipeDismissSlot) {
                const [x, y] = event.get_coords();
                const dy = y - this._swipeDismissStartY;
                const dx = Math.abs(x - this._swipeDismissStartX);
                const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                if (dy >= SWIPE_DISMISS_LOGICAL_PX * sf && dy > dx * 1.4) {
                    this._swipeDismissSlot = null;
                    this._cb.onDismiss?.();
                    return Clutter.EVENT_STOP;
                }
            } else if ((type === Clutter.EventType.TOUCH_END ||
                        type === Clutter.EventType.TOUCH_CANCEL) &&
                       event.get_event_sequence().get_slot() === this._swipeDismissSlot) {
                this._swipeDismissSlot = null;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._leftGroup = new St.BoxLayout({
            style_class: 'padosk-shortcut-group padosk-shortcut-left',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
        });

        this._centerContainer = new St.BoxLayout({
            style_class: 'padosk-shortcut-center',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
        });

        // QuickType 3-slot predictive text pill strip (center of docked bar)
        this._dockedQuickType = new St.BoxLayout({
            style_class: 'padosk-quicktype-strip',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            visible: false,
        });
        this._centerContainer.add_child(this._dockedQuickType);

        this._rightGroup = new St.BoxLayout({
            style_class: 'padosk-shortcut-group padosk-shortcut-right',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
        });

        this._clipboardControls = [];
        this._dockedOnlyLeft = [];

        // Editing shortcuts (Left group)
        const undoBtn = this._makeActionBtn({
            iconName: 'edit-undo-symbolic',
            accessibleName: 'Undo',
            onTap: () => {
                this._cb.onNavigationAction?.();
                this._keySynth.undo(this._cb.getPurpose());
            },
        });
        this._leftGroup.add_child(undoBtn);

        const redoBtn = this._makeActionBtn({
            iconName: 'edit-redo-symbolic',
            accessibleName: 'Redo',
            onTap: () => {
                this._cb.onNavigationAction?.();
                this._keySynth.redo(this._cb.getPurpose());
            },
        });
        this._dockedOnlyLeft.push(redoBtn);
        this._leftGroup.add_child(redoBtn);

        const sepEdit = this._makeSeparator();
        this._dockedOnlyLeft.push(sepEdit);
        this._clipboardControls.push(sepEdit);
        this._leftGroup.add_child(sepEdit);

        const cutBtn = this._makeActionBtn({
            iconName: 'edit-cut-symbolic',
            accessibleName: 'Cut',
            onTap: () => {
                this._cb.onNavigationAction?.();
                this._keySynth.cut(this._cb.getPurpose());
            },
        });
        this._dockedOnlyLeft.push(cutBtn);
        this._clipboardControls.push(cutBtn);
        this._leftGroup.add_child(cutBtn);

        // Keep Copy, Paste, and Type visible even in Floating mode for effortless
        // touch copy/paste across apps and terminals.
        const copyBtn = this._makeActionBtn({
            iconName: 'edit-copy-symbolic',
            accessibleName: 'Copy',
            onTap: () => {
                this._keySynth.copy(this._cb.getPurpose());
            },
        });
        this._clipboardControls.push(copyBtn);
        this._leftGroup.add_child(copyBtn);

        const pasteBtn = this._makeActionBtn({
            iconName: 'edit-paste-symbolic',
            accessibleName: 'Paste (hold for clipboard history)',
            onTap: () => {
                this._cb.onNavigationAction?.();
                this._keySynth.paste(this._cb.getPurpose());
            },
            onLongPress: btn => {
                this._cb.onOpenClipboardHistory?.(btn);
            },
        });
        this._clipboardControls.push(pasteBtn);
        this._leftGroup.add_child(pasteBtn);

        // "Type clipboard" fallback for TUIs/terminals without a paste binding;
        // long-press opens Clipboard History.
        const typeClipBtn = this._makeActionBtn({
            label: 'Type',
            accessibleName: 'Type Clipboard (hold for history)',
            extraClass: 'padosk-btn-text padosk-btn-type-clip',
            onTap: btn => {
                this._cb.onTypeClipboard?.(btn);
            },
            onLongPress: btn => {
                this._cb.onOpenClipboardHistory?.(btn);
            },
        });
        this._clipboardControls.push(typeClipBtn);
        this._leftGroup.add_child(typeClipBtn);

        const clipHistBtn = this._makeActionBtn({
            iconName: 'view-list-symbolic',
            accessibleName: 'Clipboard History',
            onTap: btn => {
                this._cb.onOpenClipboardHistory?.(btn);
            },
        });
        this._dockedOnlyLeft.push(clipHistBtn);
        this._clipboardControls.push(clipHistBtn);
        this._leftGroup.add_child(clipHistBtn);

        const selAllBtn = this._makeActionBtn({
            iconName: 'edit-select-all-symbolic',
            accessibleName: 'Select All',
            onTap: () => {
                this._cb.onNavigationAction?.();
                this._keySynth.selectAll();
            },
        });
        this._dockedOnlyLeft.push(selAllBtn);
        this._leftGroup.add_child(selAllBtn);

        // Context-aware sticky Ctrl / Alt pills (shown automatically in terminals)
        this._ctrlBtn = this._makeActionBtn({
            label: 'Ctrl',
            accessibleName: 'Control Modifier',
            extraClass: 'padosk-btn-text padosk-btn-mod',
            onTap: () => this._cb.onToggleStickyModifier?.(Clutter.KEY_Control_L),
        });
        this._ctrlBtn.visible = false;
        this._rightGroup.add_child(this._ctrlBtn);

        this._altBtn = this._makeActionBtn({
            label: 'Alt',
            accessibleName: 'Alt Modifier',
            extraClass: 'padosk-btn-text padosk-btn-mod',
            onTap: () => this._cb.onToggleStickyModifier?.(Clutter.KEY_Alt_L),
        });
        this._altBtn.visible = false;
        this._rightGroup.add_child(this._altBtn);

        this._termSep = this._makeSeparator();
        this._termSep.visible = false;
        this._rightGroup.add_child(this._termSep);

        // Utility + Arrow keys + Mode + Dismiss (Right group)
        this._dockedOnlyRight = [];
        const escBtn = this._makeActionBtn({
            label: 'Esc',
            accessibleName: 'Escape',
            extraClass: 'padosk-btn-text',
            onTap: () => {
                this._cb.onNavigationAction?.();
                this._keySynth.escape();
            },
        });
        this._dockedOnlyRight.push(escBtn);
        this._rightGroup.add_child(escBtn);

        const tabBtn = this._makeActionBtn({
            label: 'Tab',
            accessibleName: 'Tab',
            extraClass: 'padosk-btn-text',
            onTap: () => {
                this._cb.onNavigationAction?.();
                this._keySynth.tab(this._cb.isShiftActive());
            },
        });
        this._dockedOnlyRight.push(tabBtn);
        this._rightGroup.add_child(tabBtn);

        const sepUtil = this._makeSeparator();
        this._dockedOnlyRight.push(sepUtil);
        this._rightGroup.add_child(sepUtil);

        // Arrow keys with hold-to-repeat (keep Left/Right in floating, all 4 in docked/split)
        this._rightGroup.add_child(this._makeRepeatBtn('go-previous-symbolic', 'Left Arrow', 'left'));
        const upBtn = this._makeRepeatBtn('go-up-symbolic', 'Up Arrow', 'up');
        const downBtn = this._makeRepeatBtn('go-down-symbolic', 'Down Arrow', 'down');
        this._dockedOnlyRight.push(upBtn, downBtn);
        this._rightGroup.add_child(upBtn);
        this._rightGroup.add_child(downBtn);
        this._rightGroup.add_child(this._makeRepeatBtn('go-next-symbolic', 'Right Arrow', 'right'));
        this._rightGroup.add_child(this._makeSeparator());

        // Number row quick toggle
        this._numRowBtn = this._makeActionBtn({
            label: '123',
            accessibleName: 'Toggle Number Row',
            extraClass: 'padosk-btn-text padosk-btn-toggle',
            onTap: () => this._cb.onToggleNumberRow?.(),
        });
        this._rightGroup.add_child(this._numRowBtn);

        // Layout mode cycler (Docked -> Split -> Floating)
        this._modeBtn = this._makeActionBtn({
            label: 'Full',
            accessibleName: 'Switch Keyboard Layout Mode',
            extraClass: 'padosk-btn-text padosk-btn-mode',
            onTap: () => this._cb.onCycleMode?.(),
        });
        this._rightGroup.add_child(this._modeBtn);

        // Clean Dismiss button
        this._rightGroup.add_child(this._makeActionBtn({
            iconName: 'osk-hide-symbolic',
            accessibleName: 'Dismiss Keyboard',
            extraClass: 'padosk-btn-dismiss',
            onTap: () => this._cb.onDismiss?.(),
        }));

        this._barRow.add_child(this._leftGroup);
        this._barRow.add_child(this._centerContainer);
        this._barRow.add_child(this._rightGroup);

        this.actor.add_child(this._barRow);
    }

    _buildFloatingSuggestionRow() {
        this._floatingQuickType = new St.BoxLayout({
            style_class: 'padosk-quicktype-strip padosk-quicktype-floating',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            visible: false,
        });
        this.actor.add_child(this._floatingQuickType);
    }

    _buildTrackpadBanner() {
        this._trackpadBanner = new St.BoxLayout({
            style_class: 'padosk-trackpad-banner',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            reactive: false,
        });

        const icon = new St.Icon({
            icon_name: 'input-touchpad-symbolic',
            style_class: 'padosk-trackpad-banner-icon',
        });
        this._trackpadLabel = new St.Label({
            text: 'Trackpad — Drag to move cursor',
            style_class: 'padosk-trackpad-banner-label',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._trackpadBanner.add_child(icon);
        this._trackpadBanner.add_child(this._trackpadLabel);
        this.actor.add_child(this._trackpadBanner);
    }

    _makeSeparator() {
        return new St.Widget({
            style_class: 'padosk-shortcut-sep',
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
        });
    }

    _isPointInsideActor(actor, stageX, stageY) {
        const [ax, ay] = actor.get_transformed_position();
        const [aw, ah] = actor.get_transformed_size();
        const pad = 10;
        return stageX >= ax - pad && stageX <= ax + aw + pad &&
            stageY >= ay - pad && stageY <= ay + ah + pad;
    }

    _makeActionBtn({iconName, label, accessibleName, extraClass = '', onTap, onLongPress = null}) {
        const btn = new St.Button({
            style_class: `padosk-shortcut-btn ${extraClass}`.trim(),
            can_focus: false,
            reactive: true,
            accessible_name: accessibleName ?? label ?? '',
        });

        if (iconName) {
            btn.set_child(new St.Icon({
                icon_name: iconName,
                style_class: 'padosk-shortcut-icon',
            }));
        } else if (label) {
            btn.set_label(label);
        }

        let activeSlot = null;
        let pressed = false;
        let longPressed = false;
        let holdTimerId = 0;

        const clearHold = () => {
            if (holdTimerId) {
                GLib.source_remove(holdTimerId);
                this._longPressTimers.delete(holdTimerId);
                holdTimerId = 0;
            }
        };

        const startHold = () => {
            clearHold();
            longPressed = false;
            if (!onLongPress)
                return;
            holdTimerId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, LONG_PRESS_CLIPBOARD_MS, () => {
                    this._longPressTimers.delete(holdTimerId);
                    holdTimerId = 0;
                    if (!pressed)
                        return GLib.SOURCE_REMOVE;
                    longPressed = true;
                    pressed = false;
                    btn.remove_style_pseudo_class('active');
                    this._cb.onPlaySound?.('mod');
                    onLongPress(btn);
                    return GLib.SOURCE_REMOVE;
                });
            this._longPressTimers.add(holdTimerId);
        };

        btn.connect('button-press-event', () => {
            pressed = true;
            btn.add_style_pseudo_class('active');
            startHold();
            return Clutter.EVENT_STOP;
        });
        btn.connect('button-release-event', (_a, event) => {
            clearHold();
            btn.remove_style_pseudo_class('active');
            if (pressed && !longPressed) {
                pressed = false;
                const [x, y] = event.get_coords();
                if (this._isPointInsideActor(btn, x, y)) {
                    this._cb.onPlaySound?.('mod');
                    onTap(btn);
                }
            }
            longPressed = false;
            return Clutter.EVENT_STOP;
        });
        btn.connect('leave-event', () => {
            clearHold();
            pressed = false;
            longPressed = false;
            btn.remove_style_pseudo_class('active');
            return Clutter.EVENT_PROPAGATE;
        });

        btn.connect('touch-event', (_actor, event) => {
            const type = event.type();
            const slot = event.get_event_sequence().get_slot();

            if (type === Clutter.EventType.TOUCH_BEGIN && activeSlot === null) {
                activeSlot = slot;
                pressed = true;
                btn.add_style_pseudo_class('active');
                startHold();
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.TOUCH_END && activeSlot === slot) {
                clearHold();
                activeSlot = null;
                btn.remove_style_pseudo_class('active');
                if (pressed && !longPressed) {
                    pressed = false;
                    const [x, y] = event.get_coords();
                    if (this._isPointInsideActor(btn, x, y)) {
                        this._cb.onPlaySound?.('mod');
                        onTap(btn);
                    }
                }
                longPressed = false;
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.TOUCH_CANCEL && activeSlot === slot) {
                clearHold();
                activeSlot = null;
                pressed = false;
                longPressed = false;
                btn.remove_style_pseudo_class('active');
                return Clutter.EVENT_PROPAGATE;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        btn.connect('destroy', () => clearHold());

        return btn;
    }

    _makeRepeatBtn(iconName, accessibleName, direction) {
        const btn = new St.Button({
            style_class: 'padosk-shortcut-btn padosk-btn-arrow',
            can_focus: false,
            reactive: true,
            accessible_name: accessibleName,
        });
        btn.set_child(new St.Icon({
            icon_name: iconName,
            style_class: 'padosk-shortcut-icon',
        }));

        const fireArrow = () => {
            this._cb.onNavigationAction?.();
            this._keySynth.arrow(direction, this._cb.isShiftActive());
        };

        const startPress = () => {
            this._stopRepeat();
            btn.add_style_pseudo_class('active');
            this._cb.onPlaySound?.('mod');
            fireArrow();
            this._repeatDelayId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, ARROW_REPEAT_DELAY_MS, () => {
                    this._repeatDelayId = 0;
                    this._repeatIntervalId = GLib.timeout_add(
                        GLib.PRIORITY_DEFAULT, ARROW_REPEAT_INTERVAL_MS, () => {
                            fireArrow();
                            return GLib.SOURCE_CONTINUE;
                        });
                    return GLib.SOURCE_REMOVE;
                });
        };

        const endPress = () => {
            btn.remove_style_pseudo_class('active');
            this._stopRepeat();
        };

        let activeSlot = null;

        btn.connect('button-press-event', () => {
            startPress();
            return Clutter.EVENT_STOP;
        });
        btn.connect('button-release-event', () => {
            endPress();
            return Clutter.EVENT_STOP;
        });
        btn.connect('leave-event', () => {
            endPress();
            return Clutter.EVENT_PROPAGATE;
        });

        btn.connect('touch-event', (_actor, event) => {
            const type = event.type();
            const slot = event.get_event_sequence().get_slot();

            if (type === Clutter.EventType.TOUCH_BEGIN && activeSlot === null) {
                activeSlot = slot;
                startPress();
                return Clutter.EVENT_STOP;
            }
            if ((type === Clutter.EventType.TOUCH_END ||
                 type === Clutter.EventType.TOUCH_CANCEL) &&
                activeSlot === slot) {
                activeSlot = null;
                endPress();
                return type === Clutter.EventType.TOUCH_CANCEL
                    ? Clutter.EVENT_PROPAGATE
                    : Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        return btn;
    }

    _stopRepeat() {
        if (this._repeatDelayId) {
            GLib.source_remove(this._repeatDelayId);
            this._repeatDelayId = 0;
        }
        if (this._repeatIntervalId) {
            GLib.source_remove(this._repeatIntervalId);
            this._repeatIntervalId = 0;
        }
    }

    /**
     * Render up to 3 QuickType prediction chips into the active suggestion strip.
     *
     * @param {Array<{text: string, display: string, isAutocorrect?: boolean, isLiteral?: boolean}>} suggestions
     */
    setSuggestions(suggestions) {
        this._suggestions = Array.isArray(suggestions) ? suggestions.slice(0, 3) : [];
        this._rebuildSuggestionStrips();
    }

    _rebuildSuggestionStrips() {
        const enabled = !this._restrictedMode &&
            this._settings.get_boolean('enable-predictive-text');
        const trackpadOn = this._trackpadBanner?.visible ?? false;
        const hasItems = enabled && !trackpadOn && this._suggestions.length > 0;

        this._dockedQuickType?.remove_all_children();
        this._floatingQuickType?.remove_all_children();

        const targetStrip = (this._mode === 'floating')
            ? this._floatingQuickType
            : (!this._isEffectiveSplit ? this._dockedQuickType : null);

        if (this._dockedQuickType)
            this._dockedQuickType.visible = hasItems && targetStrip === this._dockedQuickType;
        if (this._floatingQuickType)
            this._floatingQuickType.visible = hasItems && targetStrip === this._floatingQuickType;

        if (!hasItems || !targetStrip)
            return;

        this._suggestions.forEach((item, idx) => {
            if (idx > 0) {
                targetStrip.add_child(new St.Widget({
                    style_class: 'padosk-quicktype-sep',
                    y_align: Clutter.ActorAlign.CENTER,
                    reactive: false,
                }));
            }

            const classes = ['padosk-quicktype-chip'];
            if (item.isAutocorrect)
                classes.push('padosk-quicktype-autocorrect');
            if (item.isLiteral)
                classes.push('padosk-quicktype-literal');

            const btn = this._makeActionBtn({
                label: item.display ?? item.text,
                accessibleName: `Suggestion ${item.text}`,
                extraClass: classes.join(' '),
                onTap: () => this._cb.onSuggestionPicked?.(item),
            });
            btn.x_expand = true;
            targetStrip.add_child(btn);
        });
    }

    setRestrictedMode(restricted) {
        this._restrictedMode = Boolean(restricted);
        this._syncControlVisibility();
        this._rebuildSuggestionStrips();
    }

    _syncControlVisibility() {
        const isFloating = this._mode === 'floating';
        for (const item of this._dockedOnlyLeft ?? [])
            item.visible = !isFloating;
        for (const item of this._dockedOnlyRight ?? [])
            item.visible = !isFloating;
        if (this._restrictedMode) {
            for (const item of this._clipboardControls ?? [])
                item.visible = false;
        } else {
            for (const item of this._clipboardControls ?? []) {
                const dockedOnly = this._dockedOnlyLeft?.includes(item);
                item.visible = !dockedOnly || !isFloating;
            }
        }
    }

    setTerminalContext(isTerminal) {
        const show = Boolean(isTerminal) && this._mode !== 'floating' && !this._restrictedMode;
        if (this._ctrlBtn)
            this._ctrlBtn.visible = show;
        if (this._altBtn)
            this._altBtn.visible = show;
        if (this._termSep)
            this._termSep.visible = show;
    }

    setStickyModifiers(ctrlActive, altActive) {
        if (this._ctrlBtn) {
            if (ctrlActive)
                this._ctrlBtn.add_style_pseudo_class('checked');
            else
                this._ctrlBtn.remove_style_pseudo_class('checked');
        }
        if (this._altBtn) {
            if (altActive)
                this._altBtn.add_style_pseudo_class('checked');
            else
                this._altBtn.remove_style_pseudo_class('checked');
        }
    }

    setMode(mode, isEffectiveSplit = false) {
        this._mode = mode;
        this._isEffectiveSplit = isEffectiveSplit;
        const labels = {
            docked: 'Full',
            split: 'Split',
            floating: 'Float',
        };
        if (this._modeBtn)
            this._modeBtn.set_label(labels[mode] ?? 'Full');

        if (this._dragBar)
            this._dragBar.visible = mode === 'floating';

        const isFloating = mode === 'floating';
        this._syncControlVisibility();

        if (this._barRow) {
            // Keep a single clean horizontal bar in Floating mode (Apple HIG:
            // spacious touch buttons instead of two cramped stacked rows).
            this._barRow.orientation = Clutter.Orientation.HORIZONTAL;
            if (isFloating) {
                this._centerContainer.visible = true;
                this._leftGroup.x_align = Clutter.ActorAlign.START;
                this._rightGroup.x_align = Clutter.ActorAlign.END;
                this._barRow.add_style_class_name('padosk-shortcut-bar-floating');
            } else {
                this._centerContainer.visible = true;
                this._leftGroup.x_align = Clutter.ActorAlign.START;
                this._rightGroup.x_align = Clutter.ActorAlign.END;
                this._barRow.remove_style_class_name('padosk-shortcut-bar-floating');
            }

            if (isEffectiveSplit)
                this._barRow.add_style_class_name('padosk-shortcut-bar-split');
            else
                this._barRow.remove_style_class_name('padosk-shortcut-bar-split');
        }

        this._rebuildSuggestionStrips();
    }

    setNumberRowActive(active) {
        if (!this._numRowBtn)
            return;
        if (active)
            this._numRowBtn.add_style_pseudo_class('checked');
        else
            this._numRowBtn.remove_style_pseudo_class('checked');
    }

    setVisible(visible) {
        if (this._barRow)
            this._barRow.visible = visible && !this._trackpadBanner.visible;
        this._rebuildSuggestionStrips();
    }

    setTrackpadState(active, selecting = false) {
        if (!this._trackpadBanner || !this._barRow)
            return;

        this._trackpadBanner.visible = active;
        this._barRow.visible = !active && this._settings.get_boolean('show-shortcut-bar');
        this._rebuildSuggestionStrips();

        if (active) {
            this._trackpadLabel.set_text(selecting
                ? 'Trackpad — Selecting Text'
                : 'Trackpad — Drag to move cursor (tap 2nd finger to select)');
        }
    }
}
