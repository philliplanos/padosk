import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {TWO_FINGER_DRAG_THRESHOLD_PX} from './constants.js';

/**
 * iPadOS-grade cursor trackpad for GNOME's built-in on-screen keyboard.
 *
 * Two activation triggers:
 *   1. Long-press on the spacebar -> drag to move the text cursor.
 *   2. Two-finger parallel drag anywhere on the keyboard -> moves the text cursor.
 *      (Opposing-direction pinch/spread gestures yield cleanly to PinchModeGesture.)
 *
 * Selection mode:
 *   - If Shift is active/latched when entering trackpad mode, dragging selects
 *     text (Shift+Arrow).
 *   - While dragging from the spacebar, touching a second finger anywhere on
 *     the keyboard toggles selection mode, just like iPadOS.
 *   - During two-finger drag, adding a third finger selects text.
 */
export class TrackpadController {
    /**
     * @param {object} keyboard GNOME Shell Keyboard actor
     * @param {import('./keySynth.js').KeySynth} keySynth
     * @param {import('gi://Gio').default.Settings} settings
     * @param {object} callbacks
     * @param {() => boolean} callbacks.isShiftActive
     * @param {() => boolean} [callbacks.isPinching]
     * @param {() => void} callbacks.cancelAllKeys
     * @param {(active: boolean, selecting: boolean) => void} callbacks.onStateChanged
     * @param {() => void} [callbacks.onCursorMoved]
     */
    constructor(keyboard, keySynth, settings, callbacks) {
        this._keyboard = keyboard;
        this._keySynth = keySynth;
        this._settings = settings;
        this._cb = callbacks;

        this._active = false;
        this._trigger = null; // 'space' | 'two-finger'
        this._selecting = false;
        this._selectByExtraFinger = false;

        this._primarySlot = null; // touch slot (or null for mouse)
        this._lastX = 0;
        this._lastY = 0;
        this._accumX = 0;
        this._accumY = 0;

        // Tracks simultaneous touch points on the keyboard for 2-finger drag
        // and spacebar start coordinates.
        this._touches = new Map(); // slot -> {x, y, startX, startY}
        this._twoFingerStartCentroid = null;
        this._twoFingerStartSpan = 0;
        this._lastSpaceCoord = {x: 0, y: 0, slot: null};

        this._stageCaptureId = 0;
        this._kbCaptureId = this._keyboard.connect(
            'captured-event', (_actor, event) => this._onKeyboardCaptured(event));
    }

    get active() {
        return this._active;
    }

    resetTouches() {
        if (!this._active) {
            this._touches.clear();
            this._twoFingerStartCentroid = null;
            this._twoFingerStartSpan = 0;
        }
    }

    destroy() {
        this._deactivate();
        if (this._kbCaptureId) {
            this._keyboard.disconnect(this._kbCaptureId);
            this._kbCaptureId = 0;
        }
        this._touches.clear();
    }

    /**
     * Attach start-coordinate recording and long-press activation to a
     * spacebar Key instance.
     *
     * @param {object} key GNOME Shell Key actor representing the spacebar
     */
    bindSpaceKey(key) {
        const btn = key.keyButton;
        if (!btn)
            return;

        btn.connect('captured-event', (_actor, event) => {
            const type = event.type();
            if (type === Clutter.EventType.TOUCH_BEGIN) {
                const [x, y] = event.get_coords();
                this._lastSpaceCoord = {
                    x, y,
                    slot: event.get_event_sequence().get_slot(),
                };
            } else if (type === Clutter.EventType.BUTTON_PRESS) {
                const [x, y] = event.get_coords();
                this._lastSpaceCoord = {x, y, slot: null};
            }
            return Clutter.EVENT_PROPAGATE;
        });

        key.connect('long-press', () => {
            if (!this._settings.get_boolean('enable-trackpad'))
                return;
            if (this._active)
                return;

            // Prevent the spacebar from committing ' ' on release.
            key._pressed = false;
            key._touchPressSlot = null;
            btn.remove_style_pseudo_class('active');
            btn.set_hover(false);
            btn.fake_release();

            this._activate('space',
                this._lastSpaceCoord.x,
                this._lastSpaceCoord.y,
                this._lastSpaceCoord.slot);
        });
    }

    _scaleFactor() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _stepPx() {
        const sens = this._settings.get_int('trackpad-sensitivity');
        return Math.max(8, sens) * this._scaleFactor();
    }

    _activate(trigger, startX, startY, primarySlot) {
        this._active = true;
        this._trigger = trigger;
        this._primarySlot = primarySlot;
        this._lastX = startX;
        this._lastY = startY;
        this._accumX = 0;
        this._accumY = 0;
        this._selectByExtraFinger = false;
        this._selecting = this._cb.isShiftActive();

        this._cb.cancelAllKeys?.();
        this._keyboard.add_style_class_name('padosk-trackpad-active');
        this._cb.onStateChanged?.(true, this._selecting);

        if (!this._stageCaptureId) {
            this._stageCaptureId = global.stage.connect(
                'captured-event', (_stage, event) => this._onStageCaptured(event));
        }
    }

    _deactivate() {
        if (this._stageCaptureId) {
            global.stage.disconnect(this._stageCaptureId);
            this._stageCaptureId = 0;
        }
        if (!this._active)
            return;

        this._active = false;
        this._trigger = null;
        this._primarySlot = null;
        this._selecting = false;
        this._selectByExtraFinger = false;
        this._twoFingerStartCentroid = null;
        this._twoFingerStartSpan = 0;
        this._keyboard.remove_style_class_name('padosk-trackpad-active');
        this._cb.onStateChanged?.(false, false);
    }

    _setSelecting(selecting) {
        if (this._selecting === selecting)
            return;
        this._selecting = selecting;
        this._cb.onStateChanged?.(true, this._selecting);
    }

    _applyDelta(dx, dy) {
        this._accumX += dx;
        this._accumY += dy;

        const stepX = this._stepPx();
        const stepY = stepX * 1.45;

        const withShift = this._selecting || this._cb.isShiftActive();
        let moved = false;

        while (Math.abs(this._accumX) >= stepX) {
            if (this._accumX > 0) {
                this._keySynth.arrow('right', withShift);
                this._accumX -= stepX;
            } else {
                this._keySynth.arrow('left', withShift);
                this._accumX += stepX;
            }
            moved = true;
        }

        while (Math.abs(this._accumY) >= stepY) {
            if (this._accumY > 0) {
                this._keySynth.arrow('down', withShift);
                this._accumY -= stepY;
            } else {
                this._keySynth.arrow('up', withShift);
                this._accumY += stepY;
            }
            moved = true;
        }

        if (moved)
            this._cb.onCursorMoved?.();
    }

    _computeCentroid() {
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

    _computeSpan() {
        if (this._touches.size !== 2)
            return 0;
        const [a, b] = [...this._touches.values()];
        return Math.hypot(a.x - b.x, a.y - b.y);
    }

    _isParallelDrag(centroidDist) {
        if (this._touches.size !== 2)
            return false;
        const [a, b] = [...this._touches.values()];
        const dAx = a.x - a.startX;
        const dAy = a.y - a.startY;
        const dBx = b.x - b.startX;
        const dBy = b.y - b.startY;
        const minEachMove = 12 * this._scaleFactor();
        // Both fingers must actively move in roughly the same direction so
        // fast two-thumb typing rollover (one thumb still, one lifting) never
        // falsely activates trackpad mode and cancels keys.
        if (Math.hypot(dAx, dAy) < minEachMove || Math.hypot(dBx, dBy) < minEachMove)
            return false;
        // Fingers moving in opposing directions => pinch/spread, NOT trackpad
        const dot = dAx * dBx + dAy * dBy;
        if (dot <= 0)
            return false;
        if (this._twoFingerStartSpan > 20) {
            const span = this._computeSpan();
            const ratio = span / this._twoFingerStartSpan;
            if (ratio < 0.88 || ratio > 1.12)
                return false;
            const spanDelta = Math.abs(span - this._twoFingerStartSpan);
            if (spanDelta > centroidDist * 0.65)
                return false;
        }
        return true;
    }

    _onKeyboardCaptured(event) {
        if (!this._settings.get_boolean('enable-trackpad'))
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
            if (this._touches.size === 2 && !this._active) {
                this._twoFingerStartCentroid = this._computeCentroid();
                this._twoFingerStartSpan = this._computeSpan();
            }
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.TOUCH_UPDATE) {
            const entry = this._touches.get(slot);
            if (entry) {
                entry.x = x;
                entry.y = y;
            }

            if (!this._active &&
                this._touches.size === 2 &&
                this._twoFingerStartCentroid &&
                !this._cb.isPinching?.()) {
                const c = this._computeCentroid();
                const dist = Math.hypot(
                    c.x - this._twoFingerStartCentroid.x,
                    c.y - this._twoFingerStartCentroid.y);
                if (dist >= TWO_FINGER_DRAG_THRESHOLD_PX * this._scaleFactor() &&
                    this._isParallelDrag(dist)) {
                    this._activate('two-finger', c.x, c.y, null);
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.TOUCH_END ||
            type === Clutter.EventType.TOUCH_CANCEL) {
            this._touches.delete(slot);
            if (this._touches.size < 2) {
                this._twoFingerStartCentroid = null;
                this._twoFingerStartSpan = 0;
            }
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _onStageCaptured(event) {
        if (!this._active)
            return Clutter.EVENT_PROPAGATE;

        const type = event.type();

        // Spacebar long-press trackpad (touch or mouse)
        if (this._trigger === 'space') {
            if (this._primarySlot !== null) {
                // Touch-driven spacebar trackpad
                if (type === Clutter.EventType.TOUCH_BEGIN) {
                    const slot = event.get_event_sequence().get_slot();
                    if (slot !== this._primarySlot) {
                        // Second finger touched -> toggle/enable Shift selection!
                        this._selectByExtraFinger = !this._selectByExtraFinger;
                        this._setSelecting(this._selectByExtraFinger || this._cb.isShiftActive());
                        return Clutter.EVENT_STOP;
                    }
                }
                if (type === Clutter.EventType.TOUCH_UPDATE) {
                    const slot = event.get_event_sequence().get_slot();
                    if (slot === this._primarySlot) {
                        const [x, y] = event.get_coords();
                        this._applyDelta(x - this._lastX, y - this._lastY);
                        this._lastX = x;
                        this._lastY = y;
                    }
                    return Clutter.EVENT_STOP;
                }
                if (type === Clutter.EventType.TOUCH_END ||
                    type === Clutter.EventType.TOUCH_CANCEL) {
                    const slot = event.get_event_sequence().get_slot();
                    this._touches.delete(slot);
                    if (slot === this._primarySlot)
                        this._deactivate();
                    return type === Clutter.EventType.TOUCH_CANCEL
                        ? Clutter.EVENT_PROPAGATE
                        : Clutter.EVENT_STOP;
                }
            } else {
                // Mouse/pointer-driven spacebar trackpad
                if (type === Clutter.EventType.MOTION) {
                    const [x, y] = event.get_coords();
                    const state = event.get_state();
                    if ((state & Clutter.ModifierType.SHIFT_MASK) !== 0)
                        this._setSelecting(true);
                    this._applyDelta(x - this._lastX, y - this._lastY);
                    this._lastX = x;
                    this._lastY = y;
                    return Clutter.EVENT_STOP;
                }
                if (type === Clutter.EventType.BUTTON_RELEASE) {
                    this._deactivate();
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        }

        // Two-finger drag trackpad
        if (this._trigger === 'two-finger') {
            if (type === Clutter.EventType.TOUCH_BEGIN) {
                const slot = event.get_event_sequence().get_slot();
                const [x, y] = event.get_coords();
                this._touches.set(slot, {x, y, startX: x, startY: y});
                if (this._touches.size >= 3) {
                    this._selectByExtraFinger = true;
                    this._setSelecting(true);
                }
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.TOUCH_UPDATE) {
                const slot = event.get_event_sequence().get_slot();
                const [x, y] = event.get_coords();
                const entry = this._touches.get(slot);
                if (entry) {
                    entry.x = x;
                    entry.y = y;
                }
                const c = this._computeCentroid();
                if (c) {
                    this._applyDelta(c.x - this._lastX, c.y - this._lastY);
                    this._lastX = c.x;
                    this._lastY = c.y;
                }
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.TOUCH_END ||
                type === Clutter.EventType.TOUCH_CANCEL) {
                const slot = event.get_event_sequence().get_slot();
                this._touches.delete(slot);
                if (this._touches.size === 0) {
                    this._deactivate();
                } else {
                    const c = this._computeCentroid();
                    if (c) {
                        this._lastX = c.x;
                        this._lastY = c.y;
                    }
                    if (this._touches.size < 3 && this._selectByExtraFinger) {
                        this._selectByExtraFinger = false;
                        this._setSelecting(this._cb.isShiftActive());
                    }
                }
                return type === Clutter.EventType.TOUCH_CANCEL
                    ? Clutter.EVENT_PROPAGATE
                    : Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        return Clutter.EVENT_PROPAGATE;
    }
}
