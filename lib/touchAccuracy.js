import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {isPasswordContext} from './constants.js';
import {AdaptiveTouchModel} from './touchModel.js';

// Maximum normalized distance (in multiples of average key width) from the
// nearest key edge to still route a dead-gap / border touch to that key.
// Prevents taps inside the transparent Split-mode center gap from misrouting.
const MAX_GAP_DISTANCE_FACTOR = 0.72;

// Border zone threshold (as fraction of center-to-center distance between the
// top-2 adjacent letter keys): predictive hit-target tie-breaking only runs
// when a touch lands in the ambiguous outer border / gap between two letters,
// never overriding a clear center tap.
const BORDER_DIFF_MAX_RATIO = 0.34;
const PREDICTIVE_MIN_SCORE = 0.28;
const PREDICTIVE_SCORE_MARGIN = 0.14;

// Make period ('.') and comma (',') less likely to steal taps from adjacent
// letters (especially 'm' on the bottom-right row).
const PERIOD_STEAL_PENALTY_FACTOR = 0.26;
const COMMA_STEAL_PENALTY_FACTOR = 0.14;

// Rollover flush window: if finger 1 has held a plain letter key for >= 45 ms
// (not a simultaneous 2-finger pinch/trackpad touch) and < 240 ms (not a
// long-press accent) when finger 2 taps another plain letter key, immediately
// commit finger 1 so fast n+g / k+l rollover never drops or reorders keys.
const ROLLOVER_FLUSH_MIN_US = 45 * 1000;
const ROLLOVER_FLUSH_MAX_US = 240 * 1000;

/**
 * Full-cell touch accuracy, per-key adaptive touch model, period-steal guard,
 * iOS-style predictive dynamic hit targets, and multi-finger rollover:
 *
 *   1. Adaptive per-key hit areas (`AdaptiveTouchModel`): seeded with a
 *      mirrored horizontal correction (compensating inward drift toward the
 *      keyboard center) + vertical parallax prior, then continuously refined
 *      from confirmed (non-backspaced) taps, capped at ±40% of key width and
 *      persisted to `~/.local/share/padosk/touch-model.json`.
 *   2. Dead-gap elimination & period-steal protection: routes touches in
 *      `.key-container` gutters, outer apron, or adjacent key borders to the
 *      adapted Voronoi nearest key, penalizing `.` (and `,`) when competing
 *      against an adjacent letter like `m`.
 *   3. Predictive dynamic hit targets: in standard text fields (non-terminal,
 *      non-password), resolves ambiguous outer-border / gap taps between two
 *      adjacent letter keys using `PredictiveTextEngine.getNextCharScore()`.
 *   4. Stage-tracked release for routed touches + rollover flush + GNOME
 *      `slot === 0` fix.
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
     * @param {() => number} [callbacks.getPurpose]
     * @param {() => number} [callbacks.getContentHints]
     * @param {(btn: St.Button, text: string, isFlick: boolean) => void} [callbacks.onPopupShow]
     * @param {(btn: St.Button, immediate?: boolean) => void} [callbacks.onPopupHide]
     * @param {(kind?: string) => void} [callbacks.onPlaySound]
     */
    constructor(keyboard, predictor, settings, callbacks) {
        this._keyboard = keyboard;
        this._predictor = predictor;
        this._settings = settings;
        this._cb = callbacks;
        this._model = new AdaptiveTouchModel();

        // slot -> {key, btn, commitString, startX, startY, startUs, isLetter, flushed, geom}
        this._routedTouches = new Map();
        // slot -> {key, btn, commitString, startX, startY, startUs, isLetter, flushed, geom}
        this._directTouches = new Map();

        this._stageCaptureId = 0;
        this._kbCaptureId = this._keyboard.connect(
            'captured-event', (_actor, event) => this._onKeyboardCaptured(event));
    }

    destroy() {
        this.cancelAll();
        this._disconnectStage();
        this._model?.destroy();
        this._model = null;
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

    /** Called when Backspace is pressed/swiped so the last tap is NOT learned. */
    onBackspace() {
        this._model?.discardPending();
    }

    /** Called on navigation/space/return to confirm any pending un-backspaced tap. */
    onConfirmPending() {
        this._model?.confirmPending();
    }

    /** Flush adaptive model to disk when keyboard hides. */
    onKeyboardHidden() {
        this._model?.confirmPending();
        this._model?.flushSave();
    }

    /** Called on active level / layout switches so no stale slots leak. */
    resetOnLayoutChange() {
        this._directTouches.clear();
        for (const entry of this._routedTouches.values()) {
            try {
                entry.btn.remove_style_pseudo_class('active');
                this._cb.onPopupHide?.(entry.btn, true);
            } catch {
                // Ignore
            }
        }
        this._routedTouches.clear();
        this._disconnectStage();
    }

    /**
     * Cancel all gap/border-routed touches without committing (called when
     * QuickPath, Trackpad, or Pinch gesture takes ownership).
     */
    cancelAll() {
        for (const entry of this._routedTouches.values()) {
            try {
                if (!entry.flushed) {
                    entry.key._pressed = false;
                    entry.key.cancel();
                }
                entry.btn.remove_style_pseudo_class('active');
                this._cb.onPopupHide?.(entry.btn, true);
            } catch {
                // Ignore if actor destroyed
            }
        }
        this._routedTouches.clear();
        this._directTouches.clear();
        this._disconnectStage();
    }

    _ensureStageCapture() {
        if (this._stageCaptureId)
            return;
        this._stageCaptureId = global.stage.connect(
            'captured-event', (_stage, event) => this._onStageCaptured(event));
    }

    _disconnectStage() {
        if (this._stageCaptureId) {
            try {
                global.stage.disconnect(this._stageCaptureId);
            } catch {
                // Ignore
            }
            this._stageCaptureId = 0;
        }
    }

    _onStageCaptured(event) {
        if (this._routedTouches.size === 0) {
            this._disconnectStage();
            return Clutter.EVENT_PROPAGATE;
        }

        const type = event.type();
        if (type !== Clutter.EventType.TOUCH_END &&
            type !== Clutter.EventType.TOUCH_CANCEL)
            return Clutter.EVENT_PROPAGATE;

        const slot = event.get_event_sequence()?.get_slot();
        if (slot === undefined || slot === null || !this._routedTouches.has(slot))
            return Clutter.EVENT_PROPAGATE;

        this._finishRoutedSlot(slot, type === Clutter.EventType.TOUCH_END);
        return type === Clutter.EventType.TOUCH_CANCEL
            ? Clutter.EVENT_PROPAGATE
            : Clutter.EVENT_STOP;
    }

    _recordSampleIfEligible(entry) {
        if (!this._model || !entry?.geom || !entry.commitString)
            return;
        const ch = entry.commitString;
        if (ch.length !== 1 || ch === ' ')
            return;
        const keyId = ch.toLowerCase();
        if (!((keyId >= 'a' && keyId <= 'z') || keyId === '.' || keyId === ','))
            return;
        const purpose = this._cb.getPurpose?.() ?? 0;
        const hints = this._cb.getContentHints?.() ?? 0;
        if (isPasswordContext(purpose, hints))
            return;

        const {cx, cy, w, h, relX} = entry.geom;
        if (w <= 4 || h <= 4)
            return;
        const rawNx = (entry.startX - cx) / w;
        const rawNy = (entry.startY - cy) / h;
        const mode = this._settings.get_string('layout-mode');
        this._model.recordPendingTap(mode, keyId, rawNx, rawNy, relX);
    }

    _finishRoutedSlot(slot, commit) {
        const entry = this._routedTouches.get(slot);
        if (!entry)
            return;
        this._routedTouches.delete(slot);
        if (this._routedTouches.size === 0)
            this._disconnectStage();

        try {
            entry.btn.remove_style_pseudo_class('active');
            this._cb.onPopupHide?.(entry.btn, !commit);
            if (commit && !entry.flushed) {
                if (entry.key._pressed) {
                    this._recordSampleIfEligible(entry);
                    entry.key._release(entry.btn, entry.commitString);
                }
            } else if (!entry.flushed) {
                entry.key._pressed = false;
                entry.key.cancel();
            }
        } catch {
            // Ignore if actor destroyed during layout switch
        }
    }

    _isPlainLetterKey(keyActor) {
        if (!keyActor || keyActor._hasAction || keyActor._keyval)
            return false;
        const ch = keyActor._padoskPrimaryLabel;
        return typeof ch === 'string' && ch.length === 1 &&
            ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z'));
    }

    _isAdaptableCharKey(keyActor) {
        if (this._isPlainLetterKey(keyActor))
            return true;
        if (!keyActor || keyActor._hasAction || keyActor._keyval)
            return false;
        const ch = keyActor._padoskPrimaryLabel;
        return ch === '.' || ch === ',';
    }

    /**
     * When a second finger taps a plain letter key while finger 1 has been
     * holding a different plain letter key for 45..240 ms, flush-commit finger 1
     * immediately so fast two-thumb rollover (e.g. n+g, k+l) never drops or
     * reorders the first letter.
     */
    _flushPriorRolloverLetters(newSlot, newKey) {
        if (!this._isPlainLetterKey(newKey))
            return;

        const nowUs = GLib.get_monotonic_time();

        for (const [slot, entry] of this._directTouches.entries()) {
            if (slot === newSlot || entry.flushed || !entry.isLetter || entry.key === newKey)
                continue;
            const heldUs = nowUs - entry.startUs;
            if (heldUs >= ROLLOVER_FLUSH_MIN_US && heldUs <= ROLLOVER_FLUSH_MAX_US &&
                entry.key._pressed) {
                entry.flushed = true;
                try {
                    this._recordSampleIfEligible(entry);
                    entry.key._release(entry.btn, entry.commitString);
                    entry.key._touchPressSlot = null;
                    entry.btn.remove_style_pseudo_class('active');
                    this._cb.onPopupHide?.(entry.btn, false);
                } catch {
                    // Ignore
                }
            }
        }

        for (const [slot, entry] of this._routedTouches.entries()) {
            if (slot === newSlot || entry.flushed || !entry.isLetter || entry.key === newKey)
                continue;
            const heldUs = nowUs - entry.startUs;
            if (heldUs >= ROLLOVER_FLUSH_MIN_US && heldUs <= ROLLOVER_FLUSH_MAX_US &&
                entry.key._pressed) {
                entry.flushed = true;
                try {
                    this._recordSampleIfEligible(entry);
                    entry.key._release(entry.btn, entry.commitString);
                    entry.btn.remove_style_pseudo_class('active');
                    this._cb.onPopupHide?.(entry.btn, false);
                } catch {
                    // Ignore
                }
            }
        }
    }

    _collectVisibleKeys(page) {
        const keys = [];
        let sumW = 0;
        let letterCount = 0;
        let minX = Infinity;
        let maxX = -Infinity;

        const walk = actor => {
            if (!actor || !actor.visible)
                return;
            if (actor.keyButton && actor.keyButton.visible) {
                const btn = actor.keyButton;
                const [bx, by] = btn.get_transformed_position();
                const [bw, bh] = btn.get_transformed_size();
                if (bw > 4 && bh > 4) {
                    const ch = actor._padoskPrimaryLabel ?? null;
                    const isSingleLetter = this._isPlainLetterKey(actor);
                    if (bx < minX)
                        minX = bx;
                    if (bx + bw > maxX)
                        maxX = bx + bw;
                    keys.push({
                        key: actor,
                        btn,
                        x: bx,
                        y: by,
                        w: bw,
                        h: bh,
                        cx: bx + bw / 2,
                        cy: by + bh / 2,
                        relX: 0,
                        commitString: ch,
                        isSingleLetter,
                        isPeriod: ch === '.',
                        isComma: ch === ',',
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

        const gridCenterX = (minX < maxX) ? (minX + maxX) / 2 : 0;
        const gridHalfW = Math.max(1, (maxX - minX) / 2);
        for (const k of keys)
            k.relX = Math.clamp((k.cx - gridCenterX) / gridHalfW, -1, 1);

        const avgW = letterCount > 0 ? (sumW / letterCount) : 48;
        return {keys, avgW};
    }

    /**
     * Resolve the intended key at stage point (x, y) using:
     *   1. Per-key adaptive hit-center offset (mirrored horizontal outward seed
     *      + vertical parallax prior + confirmed running average, capped ±40%).
     *   2. Period/comma steal penalty so '.' doesn't steal taps from 'm'.
     *   3. iOS-style predictive dynamic hit-target expansion on ambiguous borders
     *      between two adjacent letter keys in standard text fields.
     */
    _resolveKey(page, x, y, directKey = null) {
        const {keys, avgW} = this._collectVisibleKeys(page);
        if (keys.length === 0)
            return null;

        const mode = this._settings.get_string('layout-mode');
        const maxEdgeDist = avgW * MAX_GAP_DISTANCE_FACTOR;

        // First check whether any single-letter key is close to (x, y) so we
        // know whether '.' / ',' is competing with an adjacent letter like 'm'.
        let nearLetter = false;
        for (const k of keys) {
            if (!k.isSingleLetter)
                continue;
            if (Math.hypot(x - k.cx, y - k.cy) <= avgW * 1.45) {
                nearLetter = true;
                break;
            }
        }

        const candidates = [];
        for (const k of keys) {
            const keyId = (k.commitString && k.commitString.length === 1)
                ? k.commitString.toLowerCase()
                : null;

            let offNx = 0;
            let offNy = 0;
            if (this._model && keyId && (k.isSingleLetter || k.isPeriod || k.isComma)) {
                const off = this._model.getOffset(mode, keyId, k.relX);
                offNx = off.nx;
                offNy = off.ny;
            } else if (this._model) {
                // Non-letter keys (Space, Return, Backspace, etc.) still get
                // gentle vertical parallax alignment.
                offNy = 0.08;
            }

            // Adapted target center where taps for key `k` actually land.
            const targetCx = k.cx + offNx * k.w;
            const targetCy = k.cy + offNy * k.h;

            // Shifted bounding box for gap distance check.
            const adjX = x - offNx * k.w;
            const adjY = y - offNy * k.h;
            const dxEdge = adjX < k.x ? (k.x - adjX) : (adjX > k.x + k.w ? (adjX - (k.x + k.w)) : 0);
            const dyEdge = adjY < k.y ? (k.y - adjY) : (adjY > k.y + k.h ? (adjY - (k.y + k.h)) : 0);
            const edgeDist = Math.hypot(dxEdge, dyEdge);
            if (!directKey && edgeDist > maxEdgeDist)
                continue;

            // For wide keys (Space/Return/Shift), clamp target X to inner span.
            const halfCap = Math.min(k.w * 0.5, avgW * 0.65);
            const clampedTargetCx = k.w > avgW * 1.35
                ? Math.clamp(x, k.x + halfCap, k.x + k.w - halfCap)
                : targetCx;

            let centerDist = Math.hypot(x - clampedTargetCx, y - targetCy);

            // Make '.' (and ',') less likely to steal taps from adjacent letters
            // such as 'm' while still allowing deliberate taps near '.' center.
            if (nearLetter && k.isPeriod)
                centerDist += avgW * PERIOD_STEAL_PENALTY_FACTOR;
            else if (nearLetter && k.isComma)
                centerDist += avgW * COMMA_STEAL_PENALTY_FACTOR;

            candidates.push({k, edgeDist, centerDist});
        }

        if (candidates.length === 0)
            return null;

        candidates.sort((a, b) => a.centerDist - b.centerDist);
        const first = candidates[0];
        const second = candidates[1] ?? null;
        let chosen = first.k;

        // iOS-style predictive hit-target expansion on ambiguous letter borders.
        if (second &&
            first.k.isSingleLetter &&
            second.k.isSingleLetter &&
            this._settings.get_boolean('enable-predictive-text') &&
            this._cb.isSmartTypingAllowed?.()) {
            const keyPitch = Math.max(avgW, Math.hypot(
                first.k.cx - second.k.cx,
                first.k.cy - second.k.cy));
            const distDiff = second.centerDist - first.centerDist;

            if (distDiff <= keyPitch * BORDER_DIFF_MAX_RATIO) {
                const prefix = this._cb.getCurrentWord?.() ?? '';
                if (prefix.length >= 1) {
                    const p1 = this._predictor?.getNextCharScore(prefix, first.k.commitString) ?? 0;
                    const p2 = this._predictor?.getNextCharScore(prefix, second.k.commitString) ?? 0;
                    if (p2 >= PREDICTIVE_MIN_SCORE && p2 > p1 + PREDICTIVE_SCORE_MARGIN)
                        chosen = second.k;
                }
            }
        }

        return chosen;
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
        const pad = 16 * sf;
        return x >= cx - pad && x <= cx + cw + pad &&
            y >= cy - 6 * sf && y <= cy + ch + pad;
    }

    _startRoutedTouch(slot, target, x, y) {
        const {key, btn, commitString, isSingleLetter} = target;

        this._flushPriorRolloverLetters(slot, key);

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
            startUs: GLib.get_monotonic_time(),
            isLetter: isSingleLetter,
            flushed: false,
            geom: {
                cx: target.cx,
                cy: target.cy,
                w: target.w,
                h: target.h,
                relX: target.relX,
            },
        });
        this._ensureStageCapture();

        try {
            key._press(btn, commitString);
            btn.add_style_pseudo_class('active');
            if (commitString && commitString !== ' ' && !key._hasAction && !key._keyval)
                this._cb.onPopupShow?.(btn, commitString, false);
            else
                this._cb.onPlaySound?.(key._hasAction ? 'mod' : 'tap');
        } catch {
            this._routedTouches.delete(slot);
            if (this._routedTouches.size === 0)
                this._disconnectStage();
            return false;
        }
        return true;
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

        if (this._cb.isGestureActive?.()) {
            if (this._routedTouches.size > 0)
                this.cancelAll();
            return Clutter.EVENT_PROPAGATE;
        }

        // Handle ongoing gap/border-routed touch sequence for this slot.
        if (this._routedTouches.has(slot)) {
            if (type === Clutter.EventType.TOUCH_UPDATE)
                return Clutter.EVENT_PROPAGATE;
            if (type === Clutter.EventType.TOUCH_END ||
                type === Clutter.EventType.TOUCH_CANCEL) {
                this._finishRoutedSlot(slot, type === Clutter.EventType.TOUCH_END);
                return type === Clutter.EventType.TOUCH_CANCEL
                    ? Clutter.EVENT_PROPAGATE
                    : Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        // Clean up direct-hit rollover tracking on release/cancel.
        if (type === Clutter.EventType.TOUCH_END ||
            type === Clutter.EventType.TOUCH_CANCEL) {
            const entry = this._directTouches.get(slot);
            this._directTouches.delete(slot);
            if (entry?.flushed) {
                return type === Clutter.EventType.TOUCH_CANCEL
                    ? Clutter.EVENT_PROPAGATE
                    : Clutter.EVENT_STOP;
            }
            if (entry && type === Clutter.EventType.TOUCH_END && entry.key?._pressed)
                this._recordSampleIfEligible(entry);
            return Clutter.EVENT_PROPAGATE;
        }

        if (type !== Clutter.EventType.TOUCH_BEGIN)
            return Clutter.EVENT_PROPAGATE;

        const page = this._keyboard._currentPage;
        if (!page || !page.visible || this._keyboard._emojiActive)
            return Clutter.EVENT_PROPAGATE;

        const [x, y] = event.get_coords();
        const targetActor = global.stage.get_event_actor(event);

        if (targetActor) {
            const directKey = this._findOwningKeyForActor(targetActor, page);
            if (directKey) {
                let directGeom = null;

                // For letters, '.', and ',', evaluate adaptive per-key hit areas,
                // period-steal protection, and predictive border tie-breaking.
                if (this._isAdaptableCharKey(directKey)) {
                    const resolved = this._resolveKey(page, x, y, directKey);
                    if (resolved && resolved.key !== directKey &&
                        (resolved.isSingleLetter || resolved.isPeriod || resolved.isComma)) {
                        if (this._startRoutedTouch(slot, resolved, x, y))
                            return Clutter.EVENT_STOP;
                    }
                    if (resolved && resolved.key === directKey) {
                        directGeom = {
                            cx: resolved.cx,
                            cy: resolved.cy,
                            w: resolved.w,
                            h: resolved.h,
                            relX: resolved.relX,
                        };
                    }
                }

                this._flushPriorRolloverLetters(slot, directKey);

                // Guard against GNOME Shell's `if (!this._touchPressSlot)` falsy
                // slot-0 bug when a second finger hits the SAME key rapidly
                // while slot 0 is still down.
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

                this._directTouches.set(slot, {
                    key: directKey,
                    btn: directKey.keyButton,
                    commitString: directKey._padoskPrimaryLabel ?? null,
                    startX: x,
                    startY: y,
                    startUs: GLib.get_monotonic_time(),
                    isLetter: this._isPlainLetterKey(directKey),
                    flushed: false,
                    geom: directGeom,
                });
                return Clutter.EVENT_PROPAGATE;
            }
        }

        if (!this._isInKeyGrid(x, y))
            return Clutter.EVENT_PROPAGATE;

        const resolved = this._resolveKey(page, x, y, null);
        if (!resolved)
            return Clutter.EVENT_PROPAGATE;

        if (this._startRoutedTouch(slot, resolved, x, y))
            return Clutter.EVENT_STOP;

        return Clutter.EVENT_PROPAGATE;
    }
}
