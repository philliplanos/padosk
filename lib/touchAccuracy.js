import Clutter from 'gi://Clutter';
import St from 'gi://St';

// Maximum normalized distance (in multiples of average key width) from the
// nearest key edge to still route a dead-gap / border touch to that key.
// Prevents taps inside the transparent Split-mode center gap from misrouting.
const MAX_GAP_DISTANCE_FACTOR = 0.72;

// When a border/gap touch is within this relative distance margin between two
// adjacent letter keys, consult the predictive-text model (iOS-style dynamic
// hit targets) to favor the letter that continues a real word.
const AMBIGUOUS_BORDER_MARGIN = 0.24;

/**
 * Eliminates dead-gap missed taps and protects fast two-thumb rollover typing
 * on PadOSK:
 *
 *   1. Full-cell hit routing: GNOME's `.key-container` CSS padding creates
 *      ~11-12 px dead gutters between every adjacent pair of `keyButton`s.
 *      Any `TOUCH_BEGIN` that lands in a gap/border inside the active key page
 *      is routed to the nearest key cell (with iOS-style predictive tie-breaking
 *      on ambiguous borders between two letter keys) and tracked through
 *      `TOUCH_END` / `TOUCH_CANCEL`, keeping `:active` feedback and the keycap
 *      pop-up preview bubble in sync.
 *   2. GNOME Shell `slot === 0` rollover guard: GNOME's stock `Key._makeKey`
 *      checks `if (!this._touchPressSlot)` where slot `0` is falsy in JS,
 *      which can drop or double-reset rapid overlapping taps on the same key.
 *      We cleanly commit the prior press if a second finger lands on the same
 *      key while slot 0 is still down, and track all overlapping slots
 *      independently across different keys.
 */
export class TouchAccuracyController {
    /**
     * @param {object} keyboard GNOME Shell Keyboard actor
     * @param {import('./predictiveText.js').PredictiveTextEngine} predictor
     * @param {import('gi://Gio').default.Settings} settings
     * @param {object} callbacks
     * @param {() => string} callbacks.getCurrentWord
     * @param {() => boolean} callbacks.isSmartTypingAllowed
     * @param {() => boolean} callbacks.isGestureActive
     * @param {(btn: St.Button, text: string, isFlick: boolean) => void} [callbacks.onPopupShow]
     * @param {(btn: St.Button, immediate?: boolean) => void} [callbacks.onPopupHide]
     * @param {(kind?: string) => void} [callbacks.onPlaySound]
     */
    constructor(keyboard, predictor, settings, callbacks) {
        this._keyboard = keyboard;
        this._predictor = predictor;
        this._settings = settings;
        this._cb = callbacks;

        // slot -> {key, btn, commitString, startX, startY, isLetter}
        this._routedTouches = new Map();
        // slot -> {key, btn} for direct keyButton hits (rollover guard)
        this._directTouches = new Map();

        this._kbCaptureId = this._keyboard.connect(
            'captured-event', (_actor, event) => this._onKeyboardCaptured(event));
    }

    destroy() {
        this.cancelAll();
        if (this._kbCaptureId) {
            try {
                this._keyboard.disconnect(this._kbCaptureId);
            } catch {
                // Ignore if keyboard already destroyed
            }
            this._kbCaptureId = 0;
        }
        this._routedTouches.clear();
        this._directTouches.clear();
    }

    /**
     * Cancel all gap-routed touches without committing (called when QuickPath,
     * Trackpad, or Pinch gesture takes ownership).
     */
    cancelAll() {
        for (const entry of this._routedTouches.values()) {
            try {
                entry.key._pressed = false;
                entry.key.cancel();
                entry.btn.remove_style_pseudo_class('active');
                this._cb.onPopupHide?.(entry.btn, true);
            } catch {
                // Ignore if actor destroyed
            }
        }
        this._routedTouches.clear();
        this._directTouches.clear();
    }

    _collectVisibleKeys(page) {
        const keys = [];
        let sumW = 0;
        let letterCount = 0;

        const walk = actor => {
            if (!actor || !actor.visible)
                return;
            if (actor.keyButton && actor.keyButton.visible) {
                const btn = actor.keyButton;
                const [bx, by] = btn.get_transformed_position();
                const [bw, bh] = btn.get_transformed_size();
                if (bw > 4 && bh > 4) {
                    const ch = actor._padoskPrimaryLabel ?? null;
                    const isSingleLetter = typeof ch === 'string' &&
                        ch.length === 1 && ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z'));
                    keys.push({
                        key: actor,
                        btn,
                        x: bx,
                        y: by,
                        w: bw,
                        h: bh,
                        cx: bx + bw / 2,
                        cy: by + bh / 2,
                        commitString: ch,
                        isSingleLetter,
                    });
                    if (isSingleLetter) {
                        sumW += bw;
                        letterCount++;
                    }
                }
                return;
            }
            for (const child of actor.get_children())
                walk(child);
        };
        walk(page);

        const avgW = letterCount > 0 ? (sumW / letterCount) : 72;
        return {keys, avgW};
    }

    /**
     * Find the nearest key button to stage point (x, y) when the touch landed
     * in a dead gap or border padding. Uses edge distance (0 inside box, >0
     * outside) plus predictive-text tie-breaking when two letter keys are
     * nearly equidistant.
     */
    _findNearestKey(page, x, y) {
        const {keys, avgW} = this._collectVisibleKeys(page);
        if (keys.length === 0)
            return null;

        const maxEdgeDist = avgW * MAX_GAP_DISTANCE_FACTOR;
        const candidates = [];

        for (const k of keys) {
            const dxEdge = x < k.x ? (k.x - x) : (x > k.x + k.w ? (x - (k.x + k.w)) : 0);
            const dyEdge = y < k.y ? (k.y - y) : (y > k.y + k.h ? (y - (k.y + k.h)) : 0);
            const edgeDist = Math.hypot(dxEdge, dyEdge);
            if (edgeDist > maxEdgeDist)
                continue;

            // Normalize center distance by key dimensions so wide keys (Space,
            // Return, Shift) don't lose border touches to adjacent narrow keys.
            const nx = (x - k.cx) / Math.max(1, k.w * 0.5);
            const ny = (y - k.cy) / Math.max(1, k.h * 0.5);
            const normDist = Math.hypot(nx, ny);
            const scoreDist = edgeDist + normDist * 6;
            candidates.push({k, edgeDist, scoreDist});
        }

        if (candidates.length === 0)
            return null;

        candidates.sort((a, b) => a.scoreDist - b.scoreDist);
        const first = candidates[0];

        // iOS-style predictive hit-target tie-breaker on ambiguous letter borders
        if (candidates.length >= 2 &&
            first.k.isSingleLetter &&
            candidates[1].k.isSingleLetter &&
            this._settings.get_boolean('enable-predictive-text') &&
            this._cb.isSmartTypingAllowed?.()) {
            const second = candidates[1];
            const denom = Math.max(1, first.scoreDist);
            const relDiff = (second.scoreDist - first.scoreDist) / denom;

            if (relDiff <= AMBIGUOUS_BORDER_MARGIN) {
                const prefix = this._cb.getCurrentWord?.() ?? '';
                if (prefix.length >= 1) {
                    const p1 = this._predictor?.getNextCharScore(prefix, first.k.commitString) ?? 0;
                    const p2 = this._predictor?.getNextCharScore(prefix, second.k.commitString) ?? 0;
                    if (p2 > p1 + 0.18)
                        return second.k;
                }
            }
        }

        return first.k;
    }

    _findOwningKeyForActor(actor, page) {
        let cur = actor;
        while (cur && cur !== this._keyboard) {
            if (cur.keyButton && page.contains(cur))
                return cur;
            cur = cur.get_parent?.() ?? null;
        }
        return null;
    }

    _isInKeyGrid(x, y) {
        const container = this._keyboard._aspectContainer;
        const page = this._keyboard._currentPage;
        if (!container || !page || !page.visible || this._keyboard._emojiActive)
            return false;

        const [cx, cy] = container.get_transformed_position();
        const [cw, ch] = container.get_transformed_size();
        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // Include a modest outer touch apron around the key grid so edge keys
        // (Q, P, A, Backspace, Space bottom edge) never miss on edge taps.
        const pad = 16 * sf;
        return x >= cx - pad && x <= cx + cw + pad &&
            y >= cy - 6 * sf && y <= cy + ch + pad;
    }

    _onKeyboardCaptured(event) {
        const type = event.type();
        if (type !== Clutter.EventType.TOUCH_BEGIN &&
            type !== Clutter.EventType.TOUCH_UPDATE &&
            type !== Clutter.EventType.TOUCH_END &&
            type !== Clutter.EventType.TOUCH_CANCEL)
            return Clutter.EVENT_PROPAGATE;

        const slot = event.get_event_sequence()?.get_slot();
        if (slot === undefined || slot === null)
            return Clutter.EVENT_PROPAGATE;

        // If a gesture (QuickPath / Trackpad / Pinch) is already active,
        // cancel any routed touches and let the gesture own the stream.
        if (this._cb.isGestureActive?.()) {
            if (this._routedTouches.size > 0)
                this.cancelAll();
            return Clutter.EVENT_PROPAGATE;
        }

        // Handle ongoing gap-routed touch sequence for this slot.
        if (this._routedTouches.has(slot)) {
            const entry = this._routedTouches.get(slot);
            if (type === Clutter.EventType.TOUCH_UPDATE) {
                return Clutter.EVENT_PROPAGATE;
            }
            if (type === Clutter.EventType.TOUCH_END ||
                type === Clutter.EventType.TOUCH_CANCEL) {
                this._routedTouches.delete(slot);
                try {
                    entry.btn.remove_style_pseudo_class('active');
                    this._cb.onPopupHide?.(entry.btn, type === Clutter.EventType.TOUCH_CANCEL);
                    if (type === Clutter.EventType.TOUCH_END) {
                        if (entry.key._pressed)
                            entry.key._release(entry.btn, entry.commitString);
                    } else {
                        entry.key._pressed = false;
                        entry.key.cancel();
                    }
                } catch {
                    // Ignore if actor destroyed during layout switch
                }
                return type === Clutter.EventType.TOUCH_CANCEL
                    ? Clutter.EVENT_PROPAGATE
                    : Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        // Clean up direct-hit rollover tracking on release/cancel.
        if (type === Clutter.EventType.TOUCH_END ||
            type === Clutter.EventType.TOUCH_CANCEL) {
            this._directTouches.delete(slot);
            return Clutter.EVENT_PROPAGATE;
        }

        if (type !== Clutter.EventType.TOUCH_BEGIN)
            return Clutter.EVENT_PROPAGATE;

        const page = this._keyboard._currentPage;
        if (!page || !page.visible || this._keyboard._emojiActive)
            return Clutter.EVENT_PROPAGATE;

        const [x, y] = event.get_coords();
        const targetActor = global.stage.get_event_actor(event);

        // Never intercept touches on the top ShortcutBar / drag handle.
        if (targetActor) {
            const directKey = this._findOwningKeyForActor(targetActor, page);
            if (directKey) {
                // Guard against GNOME Shell's `if (!this._touchPressSlot)` falsy
                // slot-0 bug when a second finger hits the SAME key rapidly
                // while slot 0 is still down (e.g. fast double-letter typing).
                if (directKey._pressed &&
                    directKey._touchPressSlot === 0 &&
                    slot !== 0) {
                    const commitStr = directKey._padoskPrimaryLabel ?? null;
                    try {
                        directKey._release(directKey.keyButton, commitStr);
                        directKey._touchPressSlot = null;
                    } catch {
                        // Ignore
                    }
                }
                this._directTouches.set(slot, {key: directKey, btn: directKey.keyButton});
                return Clutter.EVENT_PROPAGATE;
            }
        }

        // Ignore touches outside the key grid (e.g. shortcut bar, outer chrome).
        if (!this._isInKeyGrid(x, y))
            return Clutter.EVENT_PROPAGATE;

        // Touch landed in a dead gutter or border padding -> route to nearest key!
        const nearest = this._findNearestKey(page, x, y);
        if (!nearest)
            return Clutter.EVENT_PROPAGATE;

        const {key, btn, commitString, isSingleLetter} = nearest;

        // If another finger already holds this same key (rollover double-tap),
        // release the earlier press cleanly first so both taps register.
        if (key._pressed) {
            try {
                key._release(btn, commitString);
                key._touchPressSlot = null;
            } catch {
                // Ignore
            }
        }

        this._routedTouches.set(slot, {
            key,
            btn,
            commitString,
            startX: x,
            startY: y,
            isLetter: isSingleLetter,
        });

        try {
            key._press(btn, commitString);
            btn.add_style_pseudo_class('active');
            if (commitString && commitString !== ' ' && !key._hasAction && !key._keyval)
                this._cb.onPopupShow?.(btn, commitString, false);
            else
                this._cb.onPlaySound?.(key._hasAction ? 'mod' : 'tap');
        } catch {
            this._routedTouches.delete(slot);
            return Clutter.EVENT_PROPAGATE;
        }

        return Clutter.EVENT_STOP;
    }
}
