import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {KEYBOARD_ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/keyboard.js';

import {getBoolSetting} from './constants.js';

/**
 * Reliable Wayland window lifter ensuring the on-screen keyboard never covers
 * the active text field — including in maximized windows (where Mutter rejects
 * move_frame above the work area) and in apps that do not report Wayland
 * text-input cursor locations (Chromium/Electron, XWayland, some terminals).
 *
 * Strategy:
 *   1. Prefer real cursor rects from GNOME's FocusTracker / InputMethod.
 *   2. Fall back to the last touch/click coordinate inside the focused window
 *      when the app does not emit cursor-location-changed.
 *   3. Lift using Clutter actor `translation_y` smoothly so maximized and tiled
 *      windows glide cleanly above the keyboard and return seamlessly on close.
 */
export class WindowLiftController {
    /**
     * @param {object} keyboard GNOME Shell Keyboard actor
     * @param {import('gi://Gio').default.Settings} settings
     * @param {() => {x: number, y: number, width: number, height: number, splitGap?: {x1: number, x2: number}}} getKeyboardRect
     */
    constructor(keyboard, settings, getKeyboardRect) {
        this._keyboard = keyboard;
        this._settings = settings;
        this._getKeyboardRect = getKeyboardRect;

        this._liftedWindow = null;
        this._liftedWindowActor = null;
        this._liftedUnmanagedId = 0;
        this._currentShift = 0;

        this._cursorRect = null; // {x, y, width, height, window, timeUs}
        this._lastTap = null; // {x, y, window, timeUs}
        this._reevalIdleId = 0;

        this._stageCaptureId = global.stage.connect(
            'captured-event', (_stage, event) => this._onStageCaptured(event));
        this._focusWinId = global.display.connect(
            'notify::focus-window', () => this._onFocusWindowChanged());
        this._grabOpId = global.display.connect(
            'grab-op-begin', (_d, win, op) => {
                if (win === this._liftedWindow &&
                    (op === Meta.GrabOp.MOVING || op === Meta.GrabOp.KEYBOARD_MOVING))
                    this.restore(false);
            });
    }

    destroy() {
        if (this._reevalIdleId) {
            GLib.source_remove(this._reevalIdleId);
            this._reevalIdleId = 0;
        }
        if (this._stageCaptureId) {
            global.stage.disconnect(this._stageCaptureId);
            this._stageCaptureId = 0;
        }
        if (this._focusWinId) {
            global.display.disconnect(this._focusWinId);
            this._focusWinId = 0;
        }
        if (this._grabOpId) {
            global.display.disconnect(this._grabOpId);
            this._grabOpId = 0;
        }
        this.restore(false);
    }

    _scaleFactor() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _onStageCaptured(event) {
        const type = event.type();
        if (type !== Clutter.EventType.TOUCH_BEGIN &&
            type !== Clutter.EventType.BUTTON_PRESS)
            return Clutter.EVENT_PROPAGATE;

        const target = global.stage.get_event_actor(event);
        if (target && (
            Main.layoutManager.keyboardBox.contains(target) ||
            Main.layoutManager.panelBox.contains(target)))
            return Clutter.EVENT_PROPAGATE;

        const [x, y] = event.get_coords();
        const win = global.display.focus_window;
        this._lastTap = {
            x,
            y,
            window: win,
            timeUs: GLib.get_monotonic_time(),
        };

        // If keyboard is already open and user tapped a different field, re-evaluate.
        if (this._keyboard._keyboardVisible)
            this.scheduleEvaluate();

        return Clutter.EVENT_PROPAGATE;
    }

    _onFocusWindowChanged() {
        const win = global.display.focus_window;
        if (this._liftedWindow && this._liftedWindow !== win)
            this.restore(true);

        // Associate very recent tap (< 600ms) with the newly focused window
        // since TOUCH_BEGIN often fires just before focus-window updates.
        if (win && this._lastTap &&
            (GLib.get_monotonic_time() - this._lastTap.timeUs) < 600_000)
            this._lastTap.window = win;

        if (this._keyboard._keyboardVisible)
            this.scheduleEvaluate();
    }

    /**
     * Called whenever GNOME's FocusTracker or InputMethod reports a cursor rect.
     *
     * @param {Meta.Window|null} window
     * @param {number} x
     * @param {number} y
     * @param {number} width
     * @param {number} height
     */
    onCursorLocation(window, x, y, width, height) {
        if (!window || !Number.isFinite(x) || !Number.isFinite(y)) {
            this._cursorRect = null;
            this.restore(true);
            return;
        }

        const safeW = Number.isFinite(width) ? Math.max(1, width) : 1;
        const safeH = Number.isFinite(height) ? Math.max(1, height) : 1;

        // Convert visual coordinates back to un-lifted screen coordinates if
        // this window is already lifted so we don't oscillate.
        const adjustedY = (window === this._liftedWindow)
            ? y + this._currentShift
            : y;

        this._cursorRect = {
            x,
            y: adjustedY,
            width: safeW,
            height: safeH,
            window,
            timeUs: GLib.get_monotonic_time(),
        };

        if (this._keyboard._keyboardVisible)
            this.evaluate();
    }

    scheduleEvaluate() {
        if (this._reevalIdleId)
            return;
        this._reevalIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._reevalIdleId = 0;
            this.evaluate();
            return GLib.SOURCE_REMOVE;
        });
    }

    evaluate() {
        if (!getBoolSetting(this._settings, 'smart-window-lift', true) ||
            !this._keyboard._keyboardVisible) {
            this.restore(true);
            return;
        }

        const win = global.display.focus_window;
        const monitor = Main.layoutManager.keyboardMonitor;
        if (!win || !monitor) {
            this.restore(true);
            return;
        }

        const kbRect = this._getKeyboardRect();
        if (!kbRect || kbRect.height <= 0)
            return;

        const target = this._resolveTargetRect(win);
        if (!target) {
            this.restore(true);
            return;
        }

        // Check horizontal overlap (respecting floating mode and split gap).
        const targetCenterX = target.x + target.width / 2;
        if (targetCenterX < kbRect.x || targetCenterX > kbRect.x + kbRect.width) {
            this.restore(true);
            return;
        }
        if (kbRect.splitGap &&
            targetCenterX > kbRect.splitGap.x1 &&
            targetCenterX < kbRect.splitGap.x2) {
            this.restore(true);
            return;
        }

        const sf = this._scaleFactor();
        const margin = Math.round(28 * sf);
        const targetBottom = target.y + target.height;

        if (targetBottom + margin <= kbRect.y) {
            this.restore(true);
            return;
        }

        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const topSafeY = (workArea ? workArea.y : monitor.y) + Math.round(16 * sf);
        const needed = (targetBottom + margin) - kbRect.y;
        const maxSafeShift = Math.max(0, target.y - topSafeY);
        const shift = Math.min(needed, kbRect.height + margin, maxSafeShift);

        if (!Number.isFinite(shift) || shift <= 2) {
            this.restore(true);
            return;
        }

        this._applyLift(win, shift);
    }

    _resolveTargetRect(win) {
        const nowUs = GLib.get_monotonic_time();

        // 1. Prefer real cursor rect from InputMethod/IBus for this window.
        if (this._cursorRect && this._cursorRect.window === win)
            return this._cursorRect;

        // 2. Fall back to recent tap/click coordinate inside this window
        //    (covers Electron/Chromium without text-input-v3 and XWayland).
        if (this._lastTap &&
            this._lastTap.window === win &&
            (nowUs - this._lastTap.timeUs) < 15_000_000) {
            const frame = win.get_frame_rect();
            // Adjust tap Y if window was already lifted when tapped.
            const tapY = (win === this._liftedWindow)
                ? this._lastTap.y + this._currentShift
                : this._lastTap.y;
            if (this._lastTap.x >= frame.x &&
                this._lastTap.x <= frame.x + frame.width &&
                tapY >= frame.y &&
                tapY <= frame.y + frame.height) {
                return {
                    x: this._lastTap.x,
                    y: tapY,
                    width: 1,
                    height: Math.round(32 * this._scaleFactor()),
                };
            }
        }

        return null;
    }

    _applyLift(win, shift) {
        if (this._liftedWindow && this._liftedWindow !== win)
            this.restore(true);

        const actor = win.get_compositor_private();
        if (!actor)
            return;

        if (this._liftedWindow === win && Math.abs(this._currentShift - shift) < 2)
            return;

        if (this._liftedWindow !== win) {
            this._liftedWindow = win;
            this._liftedWindowActor = actor;
            this._liftedUnmanagedId = win.connect('unmanaged', () => {
                this._liftedWindow = null;
                this._liftedWindowActor = null;
                this._liftedUnmanagedId = 0;
                this._currentShift = 0;
            });
        }

        this._currentShift = shift;
        actor.remove_transition('translation-y');
        actor.ease({
            translation_y: -shift,
            duration: KEYBOARD_ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    restore(animate = true) {
        if (!this._liftedWindow)
            return;

        const win = this._liftedWindow;
        const actor = this._liftedWindowActor;
        if (this._liftedUnmanagedId) {
            try {
                win.disconnect(this._liftedUnmanagedId);
            } catch {
                // Window already disposed.
            }
            this._liftedUnmanagedId = 0;
        }

        this._liftedWindow = null;
        this._liftedWindowActor = null;
        this._currentShift = 0;

        if (!actor)
            return;

        actor.remove_transition('translation-y');
        if (animate) {
            actor.ease({
                translation_y: 0,
                duration: KEYBOARD_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            actor.translation_y = 0;
        }
    }
}
