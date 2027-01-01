import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const RESAMPLE_N = 20;
const TRAIL_MAX_POINTS = 34;

/**
 * iPadOS QuickPath (Slide-to-Type) recognizer & Cairo glowing ribbon trail.
 *
 * Works seamlessly alongside Swipe-Down Flick Keys and Two-Finger Trackpad:
 *   - Multi-touch immediately yields to Trackpad / Pinch gestures.
 *   - A short single-key downward swipe stays a Flick Key.
 *   - Sliding horizontally across >=2 distinct letter keys OR across >=3
 *     distinct letter keys engages QuickPath, cancels native key press &
 *     flick highlights, draws a smooth tapered ribbon trail, and matches
 *     the traced path against the frequency-ranked dictionary on lift.
 */
export class QuickPathController {
    /**
     * @param {object} keyboard GNOME Shell Keyboard actor
     * @param {import('./predictiveText.js').PredictiveTextEngine} predictor
     * @param {import('gi://Gio').default.Settings} settings
     * @param {object} callbacks
     * @param {() => boolean} callbacks.isEnabled
     * @param {() => boolean} callbacks.isBlocked
     * @param {() => void} callbacks.cancelAllKeys
     * @param {(words: string[]) => void} callbacks.onWordSwiped
     */
    constructor(keyboard, predictor, settings, callbacks) {
        this._keyboard = keyboard;
        this._predictor = predictor;
        this._settings = settings;
        this._cb = callbacks;

        this._tracking = false;
        this._active = false;
        this._slot = null;
        this._touchCount = 0;

        this._points = []; // [{x, y}] in stage coords
        this._visitedKeys = []; // sequence of lowercase chars crossed
        this._keyCenters = null; // Map<char, {x, y, w, h}>
        this._avgKeyW = 50;
        this._startX = 0;
        this._startY = 0;
        this._overlayOrigin = {x: 0, y: 0};

        this._fadeTimerId = 0;
        this._fadeAlpha = 0;

        this._overlay = new St.DrawingArea({
            reactive: false,
            visible: false,
        });
        this._overlay.connect('repaint', area => this._onRepaint(area));
        Main.layoutManager.addTopChrome(this._overlay);

        this._kbCaptureId = this._keyboard.connect(
            'captured-event', (_actor, event) => this._onKeyboardCaptured(event));
        this._stageCaptureId = 0;
    }

    get active() {
        return this._active;
    }

    resetTouches() {
        this._touchCount = 0;
        if (!this._active)
            this._abort();
    }

    destroy() {
        this._stopFade();
        this._disconnectStage();
        if (this._kbCaptureId) {
            this._keyboard.disconnect(this._kbCaptureId);
            this._kbCaptureId = 0;
        }
        if (this._overlay) {
            Main.layoutManager.removeChrome(this._overlay);
            this._overlay.destroy();
            this._overlay = null;
        }
    }

    _disconnectStage() {
        if (this._stageCaptureId) {
            global.stage.disconnect(this._stageCaptureId);
            this._stageCaptureId = 0;
        }
    }

    _stopFade() {
        if (this._fadeTimerId) {
            GLib.source_remove(this._fadeTimerId);
            this._fadeTimerId = 0;
        }
    }

    _abort() {
        this._tracking = false;
        this._active = false;
        this._slot = null;
        this._points = [];
        this._visitedKeys = [];
        this._keyCenters = null;
        this._disconnectStage();
        this._stopFade();
        if (this._overlay)
            this._overlay.hide();
    }

    _snapshotKeyCenters() {
        const page = this._keyboard._currentPage;
        if (!page || !page.visible || this._keyboard._emojiActive)
            return null;

        // Only run QuickPath on letter layers (default or shift)
        if (page.mode !== 'default' && page.mode !== 'latched')
            return null;

        const centers = new Map();
        let sumW = 0;
        let count = 0;

        const walk = actor => {
            if (actor._padoskPrimaryLabel) {
                const ch = actor._padoskPrimaryLabel.toLowerCase();
                if (ch.length === 1 && ch >= 'a' && ch <= 'z') {
                    const btn = actor.keyButton ?? actor;
                    const [bx, by] = btn.get_transformed_position();
                    const [bw, bh] = btn.get_transformed_size();
                    if (bw > 4 && bh > 4) {
                        centers.set(ch, {
                            x: bx + bw / 2,
                            y: by + bh / 2,
                            w: bw,
                            h: bh,
                        });
                        sumW += bw;
                        count++;
                    }
                }
            }
            for (const child of actor.get_children())
                walk(child);
        };
        walk(page);

        if (count < 20)
            return null;

        this._avgKeyW = sumW / count;
        return centers;
    }

    _keyAtPoint(x, y) {
        if (!this._keyCenters)
            return null;
        let best = null;
        let bestD2 = Infinity;
        for (const [ch, k] of this._keyCenters.entries()) {
            if (Math.abs(x - k.x) <= k.w * 0.56 && Math.abs(y - k.y) <= k.h * 0.56) {
                const d2 = (x - k.x) ** 2 + (y - k.y) ** 2;
                if (d2 < bestD2) {
                    bestD2 = d2;
                    best = ch;
                }
            }
        }
        return best;
    }

    _positionOverlay() {
        const [kx, ky] = this._keyboard.get_transformed_position();
        const [kw, kh] = this._keyboard.get_transformed_size();
        this._overlayOrigin = {x: kx, y: ky};
        this._overlay.set_position(Math.floor(kx), Math.floor(ky));
        this._overlay.set_size(Math.ceil(kw), Math.ceil(kh));
        this._overlay.show();
    }

    _onKeyboardCaptured(event) {
        const type = event.type();
        if (type !== Clutter.EventType.TOUCH_BEGIN &&
            type !== Clutter.EventType.TOUCH_UPDATE &&
            type !== Clutter.EventType.TOUCH_END &&
            type !== Clutter.EventType.TOUCH_CANCEL)
            return Clutter.EVENT_PROPAGATE;

        if (type === Clutter.EventType.TOUCH_BEGIN) {
            this._touchCount++;
            // Multi-touch belongs to Trackpad / Pinch-to-Float -> abort immediately.
            if (this._touchCount > 1) {
                if (this._tracking || this._active)
                    this._abort();
                return Clutter.EVENT_PROPAGATE;
            }

            if (!this._cb.isEnabled() || this._cb.isBlocked())
                return Clutter.EVENT_PROPAGATE;

            const centers = this._snapshotKeyCenters();
            if (!centers)
                return Clutter.EVENT_PROPAGATE;

            const [x, y] = event.get_coords();
            this._keyCenters = centers;
            const startKey = this._keyAtPoint(x, y);
            if (!startKey) {
                this._keyCenters = null;
                return Clutter.EVENT_PROPAGATE;
            }

            this._tracking = true;
            this._active = false;
            this._slot = event.get_event_sequence().get_slot();
            this._startX = x;
            this._startY = y;
            this._points = [{x, y}];
            this._visitedKeys = [startKey];
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.TOUCH_END ||
            type === Clutter.EventType.TOUCH_CANCEL) {
            this._touchCount = Math.max(0, this._touchCount - 1);
            const slot = event.get_event_sequence().get_slot();
            if (this._tracking && !this._active && slot === this._slot) {
                this._tracking = false;
                this._slot = null;
                this._points = [];
                this._visitedKeys = [];
                this._keyCenters = null;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.TOUCH_UPDATE && this._tracking && !this._active) {
            const slot = event.get_event_sequence().get_slot();
            if (slot !== this._slot)
                return Clutter.EVENT_PROPAGATE;

            if (this._cb.isBlocked()) {
                this._abort();
                return Clutter.EVENT_PROPAGATE;
            }

            const [x, y] = event.get_coords();
            this._pushPoint(x, y);
            const k = this._keyAtPoint(x, y);
            if (k && this._visitedKeys[this._visitedKeys.length - 1] !== k)
                this._visitedKeys.push(k);

            const dx = Math.abs(x - this._startX);
            const dy = y - this._startY;
            const distFromStart = Math.hypot(dx, dy);
            const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const minTravel = Math.max(24 * sf, this._avgKeyW * 0.85);
            const distinctCount = new Set(this._visitedKeys).size;

            // Generous tap movement tolerance: never engage QuickPath on a
            // normal tap whose fingertip rolled slightly (~12-18 px).
            // Require substantial travel plus either >=3 keys or a deliberate
            // cross-key horizontal/upward glide.
            const isHorizontalSwipe = distinctCount >= 2 && dx >= this._avgKeyW * 0.90;
            const isMultiKeySwipe = distinctCount >= 3 && distFromStart >= minTravel;
            const isUpwardSwipe = distinctCount >= 2 && dy <= -this._avgKeyW * 0.85;

            if (distFromStart >= minTravel &&
                (isHorizontalSwipe || isMultiKeySwipe || isUpwardSwipe)) {
                this._activateQuickPath();
                return Clutter.EVENT_STOP;
            }
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _activateQuickPath() {
        this._active = true;
        this._stopFade();
        this._fadeAlpha = 1.0;
        this._cb.cancelAllKeys?.();
        this._positionOverlay();
        this._overlay.queue_repaint();

        if (!this._stageCaptureId) {
            this._stageCaptureId = global.stage.connect(
                'captured-event', (_stage, event) => this._onStageCaptured(event));
        }
    }

    _onStageCaptured(event) {
        if (!this._active)
            return Clutter.EVENT_PROPAGATE;

        const type = event.type();
        if (type === Clutter.EventType.TOUCH_BEGIN) {
            // Second finger joined -> abort QuickPath so trackpad/pinch can work
            this._touchCount++;
            this._abort();
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.TOUCH_UPDATE) {
            const slot = event.get_event_sequence().get_slot();
            if (slot !== this._slot)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            this._pushPoint(x, y);
            const k = this._keyAtPoint(x, y);
            if (k && this._visitedKeys[this._visitedKeys.length - 1] !== k)
                this._visitedKeys.push(k);
            this._overlay.queue_repaint();
            return Clutter.EVENT_STOP;
        }

        if (type === Clutter.EventType.TOUCH_END ||
            type === Clutter.EventType.TOUCH_CANCEL) {
            const slot = event.get_event_sequence().get_slot();
            this._touchCount = Math.max(0, this._touchCount - 1);
            if (slot === this._slot) {
                const cancelled = type === Clutter.EventType.TOUCH_CANCEL;
                const pts = this._points.slice();
                const centers = this._keyCenters;

                this._tracking = false;
                this._active = false;
                this._slot = null;
                this._disconnectStage();

                if (!cancelled && pts.length >= 3 && centers) {
                    const matches = this._matchWord(pts, centers);
                    if (matches.length > 0)
                        this._cb.onWordSwiped?.(matches);
                }

                this._startTrailFade();
                return cancelled
                    ? Clutter.EVENT_PROPAGATE
                    : Clutter.EVENT_STOP;
            }
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _pushPoint(x, y) {
        const prev = this._points[this._points.length - 1];
        if (!prev || Math.hypot(x - prev.x, y - prev.y) >= 4)
            this._points.push({x, y});
    }

    _startTrailFade() {
        this._stopFade();
        this._fadeAlpha = 0.85;
        this._fadeTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            this._fadeAlpha -= 0.14;
            if (this._fadeAlpha <= 0.02) {
                this._fadeTimerId = 0;
                this._points = [];
                this._overlay?.hide();
                return GLib.SOURCE_REMOVE;
            }
            this._overlay?.queue_repaint();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const pts = this._points;
        if (!pts || pts.length < 2) {
            cr.$dispose();
            return;
        }

        const startIdx = Math.max(0, pts.length - TRAIL_MAX_POINTS);
        const visiblePts = pts.slice(startIdx);
        const n = visiblePts.length;
        const ox = this._overlayOrigin.x;
        const oy = this._overlayOrigin.y;
        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const isDark = this._keyboard.has_style_class_name('padosk-dark');

        cr.setLineCap(1); // CAIRO_LINE_CAP_ROUND
        cr.setLineJoin(1); // CAIRO_LINE_JOIN_ROUND

        for (let i = 1; i < n; i++) {
            const frac = i / (n - 1);
            const alpha = frac * frac * 0.72 * this._fadeAlpha;
            const width = (2.0 + frac * 6.5) * sf;

            if (isDark)
                cr.setSourceRGBA(0.35, 0.72, 1.0, alpha);
            else
                cr.setSourceRGBA(0.0, 0.48, 1.0, alpha);

            cr.setLineWidth(width);
            cr.moveTo(visiblePts[i - 1].x - ox, visiblePts[i - 1].y - oy);
            cr.lineTo(visiblePts[i].x - ox, visiblePts[i].y - oy);
            cr.stroke();
        }

        cr.$dispose();
    }

    _resample(points, n) {
        if (points.length === 0)
            return [];
        if (points.length === 1)
            return Array.from({length: n}, () => ({x: points[0].x, y: points[0].y}));

        const cumLen = [0];
        for (let i = 1; i < points.length; i++) {
            cumLen.push(cumLen[i - 1] +
                Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
        }
        const total = cumLen[cumLen.length - 1];
        if (total < 1e-3)
            return Array.from({length: n}, () => ({x: points[0].x, y: points[0].y}));

        const out = [];
        let seg = 0;
        for (let i = 0; i < n; i++) {
            const target = (i / (n - 1)) * total;
            while (seg < cumLen.length - 2 && cumLen[seg + 1] < target)
                seg++;
            const segLen = cumLen[seg + 1] - cumLen[seg];
            const t = segLen > 1e-6 ? (target - cumLen[seg]) / segLen : 0;
            out.push({
                x: points[seg].x + (points[seg + 1].x - points[seg].x) * t,
                y: points[seg].y + (points[seg + 1].y - points[seg].y) * t,
            });
        }
        return out;
    }

    /**
     * Match a traced stage-coordinate path against the top 8,000 dictionary words.
     *
     * @param {Array<{x: number, y: number}>} rawPoints
     * @param {Map<string, {x: number, y: number, w: number, h: number}>} centers
     * @returns {string[]} Up to 3 ranked matching words
     */
    _matchWord(rawPoints, centers) {
        const startPt = rawPoints[0];
        const endPt = rawPoints[rawPoints.length - 1];
        const keyW = Math.max(20, this._avgKeyW);
        const endpointRadius = keyW * 1.25;

        // Precompute valid start & end letters near the finger down/up points.
        const nearStart = new Set();
        const nearEnd = new Set();
        for (const [ch, k] of centers.entries()) {
            if (Math.hypot(startPt.x - k.x, startPt.y - k.y) <= endpointRadius)
                nearStart.add(ch);
            if (Math.hypot(endPt.x - k.x, endPt.y - k.y) <= endpointRadius)
                nearEnd.add(ch);
        }

        if (nearStart.size === 0 || nearEnd.size === 0)
            return [];

        const userSample = this._resample(rawPoints, RESAMPLE_N);
        const words = this._predictor.getWords();
        const maxScan = Math.min(words.length, 8500);
        const best = []; // [{word, score}]

        for (let idx = 0; idx < maxScan; idx++) {
            const word = words[idx];
            const clean = word.toLowerCase().replace(/'/g, '');
            if (clean.length < 2)
                continue;

            const first = clean[0];
            const last = clean[clean.length - 1];
            if (!nearStart.has(first) || !nearEnd.has(last))
                continue;

            // Build ideal polyline from deduplicated consecutive letters
            const idealPts = [];
            let prevCh = '';
            let valid = true;
            for (let j = 0; j < clean.length; j++) {
                const c = clean[j];
                if (c === prevCh)
                    continue;
                prevCh = c;
                const k = centers.get(c);
                if (!k) {
                    valid = false;
                    break;
                }
                idealPts.push(k);
            }
            if (!valid || idealPts.length < 2)
                continue;

            const idealSample = this._resample(idealPts, RESAMPLE_N);

            // Normalized Euclidean path distance
            let distSum = 0;
            for (let i = 0; i < RESAMPLE_N; i++) {
                distSum += Math.hypot(
                    userSample[i].x - idealSample[i].x,
                    userSample[i].y - idealSample[i].y);
            }
            const avgDist = (distSum / RESAMPLE_N) / keyW;
            if (avgDist > 1.35)
                continue;

            // Endpoint accuracy bonus/penalty
            const startK = centers.get(first);
            const endK = centers.get(last);
            const endPenalty = (
                Math.hypot(startPt.x - startK.x, startPt.y - startK.y) +
                Math.hypot(endPt.x - endK.x, endPt.y - endK.y)
            ) / (2 * keyW);

            // Frequency preference (common words win ties naturally)
            const freqPenalty = Math.log10(idx + 10) * 0.14;
            const score = avgDist + endPenalty * 0.45 + freqPenalty;

            if (best.length < 3 || score < best[best.length - 1].score) {
                best.push({word, score});
                best.sort((a, b) => a.score - b.score);
                if (best.length > 3)
                    best.pop();
            }
        }

        return best.map(b => b.word);
    }
}
