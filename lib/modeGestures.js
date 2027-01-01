import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const PINCH_MIN_INITIAL_SPAN_LOGICAL = 48;
const PINCH_ENGAGE_DELTA_LOGICAL = 28;
const PINCH_ENGAGE_RATIO_DELTA = 0.16;
const PINCH_MIN_EACH_FINGER_MOVE_LOGICAL = 10;

const DOCKED_TO_FLOATING_RATIO = 0.78;
const DOCKED_TO_SPLIT_RATIO = 1.26;
const SPLIT_TO_DOCKED_RATIO = 0.78;
const FLOATING_TO_DOCKED_RATIO = 1.30;

const FLOATING_MIN_W = 440;
const FLOATING_MAX_W = 740;

const SNAP_ANIM_MS = 170;
const DISMISS_LONG_PRESS_MS = 300;

/**
 * Interactive iPadOS two-finger pinch-to-resize gesture on the keyboard:
 *
 *   - Docked + Pinch In:   Live 1:1 smooth shrink under your fingers; release
 *                          past threshold to morph into Floating mode anchored
 *                          at your pinch centroid.
 *   - Floating + Pinch Out: Live 1:1 smooth expand; small pinch in/out smoothly
 *                          resizes Floating keyboard width (320–620 px), while
 *                          spreading wide snaps seamlessly back to Full Docked.
 *   - Docked (Landscape) + Spread Out: Live feedback -> splits into Split mode.
 *   - Split + Pinch In:    Live slides both split cards together toward center
 *                          -> merges back into Full Docked mode.
 *
 * Uses stage-level event capture once engaged so fingers can spread cleanly
 * beyond the compact Floating keyboard bounds without losing tracking.
 */
export class PinchModeGesture {
    /**
     * @param {object} keyboard GNOME Shell Keyboard actor
     * @param {import('gi://Gio').default.Settings} settings
     * @param {object} callbacks
     * @param {() => boolean} callbacks.isTrackpadActive
     * @param {() => boolean} callbacks.isEffectiveSplit
     * @param {() => {left: St.Widget|null, right: St.Widget|null}} callbacks.getSplitCards
     * @param {() => void} callbacks.cancelAllKeys
     * @param {(mode: string) => void} callbacks.onSetMode
     * @param {(cx: number, cy: number) => void} callbacks.onPinchToFloatingAt
     * @param {(widthPx: number) => void} callbacks.onSetFloatingWidth
     */
    constructor(keyboard, settings, callbacks) {
        this._keyboard = keyboard;
        this._settings = settings;
        this._cb = callbacks;

        this._touches = new Map(); // slot -> {x, y, startX, startY}
        this._initialSpan = 0;
        this._initialCentroid = null;
        this._startMode = 'docked';
        this._startFloatingW = 420;

        this._pinching = false;
        this._committed = false;
        this._lastRatio = 1.0;
        this._lastCentroid = null;

        this._stageCaptureId = 0;
        this._kbCaptureId = this._keyboard.connect(
            'captured-event', (_actor, event) => this._onKeyboardCaptured(event));

        this._buildBadge();
    }

    get isPinching() {
        return this._pinching;
    }

    resetTouches() {
        if (!this._pinching) {
            this._touches.clear();
            this._initialSpan = 0;
            this._initialCentroid = null;
        }
    }

    destroy() {
        this.abort();
        if (this._kbCaptureId) {
            this._keyboard.disconnect(this._kbCaptureId);
            this._kbCaptureId = 0;
        }
        if (this._badge) {
            Main.layoutManager.removeChrome(this._badge);
            this._badge.destroy();
            this._badge = null;
        }
        this._badgeLabel = null;
        this._touches.clear();
    }

    _buildBadge() {
        this._badgeLabel = new St.Label({
            style_class: 'padosk-pinch-badge-label',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._badge = new St.Bin({
            style_class: 'padosk-pinch-badge',
            child: this._badgeLabel,
            reactive: false,
            visible: false,
        });
        Main.layoutManager.addTopChrome(this._badge);
    }

    _showBadge(text, ready = false) {
        if (!this._badge || !this._badgeLabel)
            return;
        const isDark = this._keyboard.has_style_class_name('padosk-dark');
        if (isDark) {
            this._badge.add_style_class_name('padosk-badge-dark');
            this._badge.remove_style_class_name('padosk-badge-light');
        } else {
            this._badge.add_style_class_name('padosk-badge-light');
            this._badge.remove_style_class_name('padosk-badge-dark');
        }
        if (ready)
            this._badge.add_style_class_name('padosk-badge-ready');
        else
            this._badge.remove_style_class_name('padosk-badge-ready');

        this._badgeLabel.set_text(text);

        const [kx, ky] = this._keyboard.get_transformed_position();
        const [kw] = this._keyboard.get_transformed_size();
        const [, natW] = this._badge.get_preferred_width(-1);
        const [, natH] = this._badge.get_preferred_height(-1);
        const sf = this._scaleFactor();

        const monitor = Main.layoutManager.keyboardMonitor;
        let bx = Math.round(kx + (kw - natW) / 2);
        let by = Math.round(ky - natH - 12 * sf);
        if (monitor) {
            bx = Math.clamp(bx, monitor.x + Math.round(8 * sf),
                monitor.x + monitor.width - natW - Math.round(8 * sf));
            by = Math.max(monitor.y + Math.round(8 * sf), by);
        }
        this._badge.set_position(bx, by);
        this._badge.show();
    }

    _hideBadge() {
        this._badge?.hide();
    }

    _scaleFactor() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _currentSpan() {
        if (this._touches.size !== 2)
            return 0;
        const [a, b] = [...this._touches.values()];
        return Math.hypot(a.x - b.x, a.y - b.y);
    }

    _currentCentroid() {
        let sx = 0;
        let sy = 0;
        let n = 0;
        for (const t of this._touches.values()) {
            sx += t.x;
            sy += t.y;
            n++;
        }
        return n > 0 ? {x: sx / n, y: sy / n} : null;
    }

    _disconnectStage() {
        if (this._stageCaptureId) {
            global.stage.disconnect(this._stageCaptureId);
            this._stageCaptureId = 0;
        }
    }

    _resetVisuals(animate = false) {
        this._hideBadge();
        this._keyboard.remove_transition('scale-x');
        this._keyboard.remove_transition('scale-y');

        const cards = this._cb.getSplitCards?.();
        if (cards?.left)
            cards.left.remove_transition('translation-x');
        if (cards?.right)
            cards.right.remove_transition('translation-x');

        if (animate) {
            this._keyboard.ease({
                scale_x: 1.0,
                scale_y: 1.0,
                duration: SNAP_ANIM_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            if (cards?.left) {
                cards.left.ease({
                    translation_x: 0,
                    duration: SNAP_ANIM_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
            if (cards?.right) {
                cards.right.ease({
                    translation_x: 0,
                    duration: SNAP_ANIM_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
        } else {
            this._keyboard.set_scale(1.0, 1.0);
            if (cards?.left)
                cards.left.translation_x = 0;
            if (cards?.right)
                cards.right.translation_x = 0;
        }
    }

    abort() {
        this._disconnectStage();
        if (this._pinching)
            this._resetVisuals(false);
        this._pinching = false;
        this._committed = false;
        this._initialSpan = 0;
        this._initialCentroid = null;
        this._lastRatio = 1.0;
        this._touches.clear();
    }

    _beginPinch() {
        this._pinching = true;
        this._committed = false;
        this._startMode = this._settings.get_string('layout-mode');
        this._startFloatingW = this._settings.get_int('floating-width');
        this._lastRatio = 1.0;
        this._lastCentroid = this._currentCentroid();

        this._cb.cancelAllKeys?.();

        // Anchor scale cleanly: bottom-center for Docked, center for Floating
        if (this._startMode === 'floating')
            this._keyboard.set_pivot_point(0.5, 0.5);
        else
            this._keyboard.set_pivot_point(0.5, 1.0);

        if (!this._stageCaptureId) {
            this._stageCaptureId = global.stage.connect(
                'captured-event', (_stage, event) => this._onStageCaptured(event));
        }
    }

    _applyLiveFeedback(ratio) {
        this._lastRatio = ratio;
        this._lastCentroid = this._currentCentroid() ?? this._lastCentroid;

        const monitor = Main.layoutManager.keyboardMonitor;
        const isLandscape = monitor && monitor.width > monitor.height;

        if (this._startMode === 'docked') {
            if (ratio < 1.0) {
                // Live 1:1 shrink toward Floating mode (like iPadOS)
                const visScale = Math.clamp(ratio, 0.44, 1.0);
                this._keyboard.set_scale(visScale, visScale);
                const ready = ratio <= DOCKED_TO_FLOATING_RATIO;
                this._showBadge(
                    ready ? 'Release for Floating Keyboard' : 'Pinch in to Shrink',
                    ready);
            } else if (isLandscape) {
                // Spread outward in landscape -> Split preview
                const stretchX = Math.clamp(1.0 + (ratio - 1.0) * 0.14, 1.0, 1.07);
                this._keyboard.set_scale(stretchX, 1.0);
                const ready = ratio >= DOCKED_TO_SPLIT_RATIO;
                this._showBadge(
                    ready ? 'Release for Split Keyboard' : 'Spread to Split',
                    ready);
            }
        } else if (this._startMode === 'floating') {
            const visScale = Math.clamp(ratio, 0.68, 1.55);
            this._keyboard.set_scale(visScale, visScale);
            if (ratio >= FLOATING_TO_DOCKED_RATIO) {
                this._showBadge('Release for Full-Size Keyboard', true);
            } else {
                const targetW = Math.clamp(
                    Math.round(this._startFloatingW * ratio),
                    FLOATING_MIN_W, FLOATING_MAX_W);
                this._showBadge(`Floating Size: ${targetW} px`, false);
            }
        } else if (this._startMode === 'split' && this._cb.isEffectiveSplit?.()) {
            const cards = this._cb.getSplitCards?.();
            if (ratio < 1.0 && cards?.left && cards?.right) {
                const pullFrac = Math.clamp((1.0 - ratio) / (1.0 - SPLIT_TO_DOCKED_RATIO), 0, 1.15);
                const maxPull = monitor ? Math.round(monitor.width * 0.11) : 120;
                const px = Math.round(pullFrac * maxPull);
                cards.left.translation_x = px;
                cards.right.translation_x = -px;
                const ready = ratio <= SPLIT_TO_DOCKED_RATIO;
                this._showBadge(
                    ready ? 'Release to Merge Full Size' : 'Pinch together to Merge',
                    ready);
            } else {
                if (cards?.left)
                    cards.left.translation_x = 0;
                if (cards?.right)
                    cards.right.translation_x = 0;
                this._hideBadge();
            }
        }
    }

    _commitPinch() {
        if (this._committed)
            return;
        this._committed = true;

        const ratio = this._lastRatio;
        const mode = this._startMode;
        const monitor = Main.layoutManager.keyboardMonitor;
        const isLandscape = monitor && monitor.width > monitor.height;

        if (mode === 'docked') {
            if (ratio <= DOCKED_TO_FLOATING_RATIO) {
                this._resetVisuals(false);
                if (this._lastCentroid && this._cb.onPinchToFloatingAt)
                    this._cb.onPinchToFloatingAt(this._lastCentroid.x, this._lastCentroid.y);
                else
                    this._cb.onSetMode('floating');
                this._animatePopIn();
                return;
            }
            if (isLandscape && ratio >= DOCKED_TO_SPLIT_RATIO) {
                this._resetVisuals(false);
                this._cb.onSetMode('split');
                this._animatePopIn();
                return;
            }
            this._resetVisuals(true);
            return;
        }

        if (mode === 'floating') {
            if (ratio >= FLOATING_TO_DOCKED_RATIO) {
                this._resetVisuals(false);
                this._cb.onSetMode('docked');
                this._animatePopIn();
                return;
            }
            if (Math.abs(ratio - 1.0) >= 0.06) {
                const targetW = Math.clamp(
                    Math.round(this._startFloatingW * ratio),
                    FLOATING_MIN_W, FLOATING_MAX_W);
                this._resetVisuals(false);
                if (targetW !== this._startFloatingW)
                    this._cb.onSetFloatingWidth?.(targetW);
                return;
            }
            this._resetVisuals(true);
            return;
        }

        if (mode === 'split') {
            if (ratio <= SPLIT_TO_DOCKED_RATIO) {
                this._resetVisuals(false);
                this._cb.onSetMode('docked');
                this._animatePopIn();
                return;
            }
            this._resetVisuals(true);
            return;
        }

        this._resetVisuals(true);
    }

    _animatePopIn() {
        this._keyboard.set_pivot_point(0.5, 0.5);
        this._keyboard.set_scale(0.94, 0.94);
        this._keyboard.ease({
            scale_x: 1.0,
            scale_y: 1.0,
            duration: SNAP_ANIM_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _onKeyboardCaptured(event) {
        if (this._pinching)
            return Clutter.EVENT_PROPAGATE;

        const type = event.type();
        if (type !== Clutter.EventType.TOUCH_BEGIN &&
            type !== Clutter.EventType.TOUCH_UPDATE &&
            type !== Clutter.EventType.TOUCH_END &&
            type !== Clutter.EventType.TOUCH_CANCEL)
            return Clutter.EVENT_PROPAGATE;

        const slot = event.get_event_sequence().get_slot();
        const [x, y] = event.get_coords();

        if (type === Clutter.EventType.TOUCH_BEGIN) {
            this._touches.set(slot, {x, y, startX: x, startY: y});
            if (this._touches.size === 2) {
                this._initialSpan = this._currentSpan();
                this._initialCentroid = this._currentCentroid();
            } else {
                this._initialSpan = 0;
                this._initialCentroid = null;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.TOUCH_END ||
            type === Clutter.EventType.TOUCH_CANCEL) {
            this._touches.delete(slot);
            if (this._touches.size < 2) {
                this._initialSpan = 0;
                this._initialCentroid = null;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.TOUCH_UPDATE) {
            const entry = this._touches.get(slot);
            if (entry) {
                entry.x = x;
                entry.y = y;
            }

            if (this._touches.size !== 2 ||
                this._cb.isTrackpadActive() ||
                !this._settings.get_boolean('enable-pinch-gestures'))
                return Clutter.EVENT_PROPAGATE;

            const sf = this._scaleFactor();
            if (this._initialSpan < PINCH_MIN_INITIAL_SPAN_LOGICAL * sf)
                return Clutter.EVENT_PROPAGATE;

            const [a, b] = [...this._touches.values()];
            const dAx = a.x - a.startX;
            const dAy = a.y - a.startY;
            const dBx = b.x - b.startX;
            const dBy = b.y - b.startY;

            // Require BOTH fingers to move so two-thumb typing rollover (where
            // one thumb is still while the other rolls slightly on lift) never
            // falsely triggers pinch and cancels both keys.
            const minMove = PINCH_MIN_EACH_FINGER_MOVE_LOGICAL * sf;
            if (Math.hypot(dAx, dAy) < minMove || Math.hypot(dBx, dBy) < minMove)
                return Clutter.EVENT_PROPAGATE;

            const span = this._currentSpan();
            const spanDelta = Math.abs(span - this._initialSpan);
            const ratio = span / this._initialSpan;
            const ratioDelta = Math.abs(ratio - 1.0);

            // Opposing finger movement OR clear span change dominating centroid drift
            const dot = dAx * dBx + dAy * dBy;
            const c = this._currentCentroid();
            const centroidMove = (c && this._initialCentroid)
                ? Math.hypot(c.x - this._initialCentroid.x, c.y - this._initialCentroid.y)
                : 0;

            const isPinchMotion = (dot < 0 || spanDelta >= centroidMove * 0.85) &&
                spanDelta >= PINCH_ENGAGE_DELTA_LOGICAL * sf &&
                ratioDelta >= PINCH_ENGAGE_RATIO_DELTA;

            if (isPinchMotion) {
                this._beginPinch();
                this._applyLiveFeedback(ratio);
                return Clutter.EVENT_STOP;
            }
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _onStageCaptured(event) {
        if (!this._pinching)
            return Clutter.EVENT_PROPAGATE;

        const type = event.type();
        if (type !== Clutter.EventType.TOUCH_BEGIN &&
            type !== Clutter.EventType.TOUCH_UPDATE &&
            type !== Clutter.EventType.TOUCH_END &&
            type !== Clutter.EventType.TOUCH_CANCEL)
            return Clutter.EVENT_PROPAGATE;

        const slot = event.get_event_sequence().get_slot();
        const [x, y] = event.get_coords();

        if (type === Clutter.EventType.TOUCH_UPDATE) {
            const entry = this._touches.get(slot);
            if (entry) {
                entry.x = x;
                entry.y = y;
            }
            if (!this._committed && this._touches.size === 2 && this._initialSpan > 0) {
                const ratio = this._currentSpan() / this._initialSpan;
                this._applyLiveFeedback(ratio);
            }
            return Clutter.EVENT_STOP;
        }

        if (type === Clutter.EventType.TOUCH_END ||
            type === Clutter.EventType.TOUCH_CANCEL) {
            this._touches.delete(slot);

            if (!this._committed) {
                if (type === Clutter.EventType.TOUCH_CANCEL) {
                    this._committed = true;
                    this._resetVisuals(true);
                } else {
                    // Commit as soon as the first finger lifts for snappy iPadOS feel
                    this._commitPinch();
                }
            }

            if (this._touches.size === 0) {
                this._pinching = false;
                this._committed = false;
                this._initialSpan = 0;
                this._initialCentroid = null;
                this._disconnectStage();
            }
            return type === Clutter.EventType.TOUCH_CANCEL
                ? Clutter.EVENT_PROPAGATE
                : Clutter.EVENT_STOP;
        }

        if (type === Clutter.EventType.TOUCH_BEGIN) {
            this._touches.set(slot, {x, y, startX: x, startY: y});
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }
}

/**
 * iPadOS long-press popover menu on the bottom-right Dismiss keyboard key:
 * quick-switch Docked / Split / Floating, toggle Number Row, Key Clicks,
 * QuickPath, or open PadOSK Preferences.
 */
export class DismissMenuController {
    /**
     * @param {import('gi://Gio').default.Settings} settings
     * @param {object} callbacks
     * @param {() => void} callbacks.onDismiss
     * @param {() => void} callbacks.onOpenPrefs
     */
    constructor(settings, callbacks) {
        this._settings = settings;
        this._cb = callbacks;
        this._menu = null;
        this._stageCaptureId = 0;
    }

    destroy() {
        this.close();
    }

    close() {
        if (this._stageCaptureId) {
            global.stage.disconnect(this._stageCaptureId);
            this._stageCaptureId = 0;
        }
        if (this._menu) {
            try {
                this._menu.close(false);
                this._menu.destroy();
            } catch {
                // Ignore
            }
            this._menu = null;
        }
    }

    /**
     * Attach long-press popover menu behavior to a Dismiss key actor.
     *
     * @param {object} keyActor GNOME Shell Key actor (action === 'hide')
     */
    bindDismissKey(keyActor) {
        const btn = keyActor?.keyButton;
        if (!btn)
            return;

        let holdTimerId = 0;
        let menuOpened = false;
        let activeSlot = null;

        const clearTimer = () => {
            if (holdTimerId) {
                GLib.source_remove(holdTimerId);
                holdTimerId = 0;
            }
        };

        const armTimer = () => {
            clearTimer();
            menuOpened = false;
            holdTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DISMISS_LONG_PRESS_MS, () => {
                holdTimerId = 0;
                menuOpened = true;
                keyActor._pressed = false;
                keyActor.cancel();
                btn.remove_style_pseudo_class('active');
                this.open(btn);
                return GLib.SOURCE_REMOVE;
            });
        };

        btn.connect('captured-event', (_actor, event) => {
            const type = event.type();
            if (type === Clutter.EventType.TOUCH_BEGIN) {
                activeSlot = event.get_event_sequence().get_slot();
                armTimer();
                return Clutter.EVENT_PROPAGATE;
            }
            if (type === Clutter.EventType.TOUCH_END ||
                type === Clutter.EventType.TOUCH_CANCEL) {
                const slot = event.get_event_sequence().get_slot();
                if (activeSlot !== null && slot !== activeSlot)
                    return Clutter.EVENT_PROPAGATE;
                activeSlot = null;
                clearTimer();
                if (menuOpened) {
                    menuOpened = false;
                    return type === Clutter.EventType.TOUCH_CANCEL
                        ? Clutter.EVENT_PROPAGATE
                        : Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }
            if (type === Clutter.EventType.BUTTON_PRESS &&
                event.get_button() === Clutter.BUTTON_PRIMARY) {
                armTimer();
                return Clutter.EVENT_PROPAGATE;
            }
            if (type === Clutter.EventType.BUTTON_RELEASE) {
                clearTimer();
                if (menuOpened) {
                    menuOpened = false;
                    return type === Clutter.EventType.TOUCH_CANCEL
                        ? Clutter.EVENT_PROPAGATE
                        : Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        btn.connect('destroy', () => clearTimer());
    }

    open(sourceActor) {
        this.close();

        const menu = new PopupMenu.PopupMenu(sourceActor, 0.5, St.Side.BOTTOM);
        menu.actor.add_style_class_name('padosk-dismiss-menu');
        Main.layoutManager.addTopChrome(menu.actor);

        const curMode = this._settings.get_string('layout-mode');
        const modes = [
            ['docked', 'Dock (Full Width)'],
            ['split', 'Split (Landscape)'],
            ['floating', 'Floating (One-Hand)'],
        ];
        for (const [key, label] of modes) {
            const item = menu.addAction(label, () => {
                this._settings.set_string('layout-mode', key);
                this.close();
            });
            item.can_focus = false;
            item.setOrnament(curMode === key
                ? PopupMenu.Ornament.DOT
                : PopupMenu.Ornament.NO_DOT);
        }

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const addToggle = (label, settingKey) => {
            const sw = new PopupMenu.PopupSwitchMenuItem(
                label, this._settings.get_boolean(settingKey));
            sw.can_focus = false;
            sw.connect('toggled', (_item, state) => {
                this._settings.set_boolean(settingKey, state);
            });
            menu.addMenuItem(sw);
        };

        addToggle('Number Row', 'show-number-row');
        addToggle('Predictive Text', 'enable-predictive-text');
        addToggle('Slide to Type', 'enable-quickpath');
        addToggle('Key Click Sounds', 'enable-key-clicks');

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        if (!Main.sessionMode.isLocked && !Main.sessionMode.isGreeter) {
            const prefsItem = menu.addAction('Keyboard Settings…', () => {
                this.close();
                this._cb.onOpenPrefs?.();
            });
            prefsItem.can_focus = false;
        }

        const hideItem = menu.addAction('Dismiss Keyboard', () => {
            this.close();
            this._cb.onDismiss?.();
        });
        hideItem.can_focus = false;

        this._menu = menu;
        menu.open(true);

        this._stageCaptureId = global.stage.connect('captured-event', (_stage, event) => {
            if (!this._menu)
                return Clutter.EVENT_PROPAGATE;
            const type = event.type();
            if (type !== Clutter.EventType.BUTTON_PRESS &&
                type !== Clutter.EventType.BUTTON_RELEASE &&
                type !== Clutter.EventType.TOUCH_BEGIN &&
                type !== Clutter.EventType.TOUCH_END)
                return Clutter.EVENT_PROPAGATE;
            const target = global.stage.get_event_actor(event);
            if (target && (target === this._menu.actor || this._menu.actor.contains(target)))
                return Clutter.EVENT_PROPAGATE;
            if (type === Clutter.EventType.BUTTON_RELEASE ||
                type === Clutter.EventType.TOUCH_END) {
                this.close();
            }
            return Clutter.EVENT_STOP;
        });
    }
}
