import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Hard cap on per-key hit-center shift (fraction of key width / height).
const MAX_OFFSET_X = 0.40;
const MAX_OFFSET_Y = 0.35;

// Ignore wild outlier taps (> 65% of a key away from geometric center) when
// updating the running average so accidental mis-taps can't drag a key away.
const OUTLIER_LIMIT = 0.65;

// Mirrored horizontal seed: taps on tablet keyboards systematically drift
// inward toward the keyboard center (left-side keys land to the right,
// right-side keys land to the left). Shifting each key's expected tap center
// inward (equivalently shifting hit boundaries outward away from center)
// gives an immediate head start before per-key learning converges.
const SEED_HORIZ_EDGE = 0.18;
const SEED_VERT_PARALLAX = 0.10;

// Pseudo-count weight of the initial seed prior, and steady-state EMA window.
const PRIOR_WEIGHT = 4;
const MAX_EMA_WINDOW = 24;

// Pending tap auto-confirms if the user doesn't backspace it within 1.5 s.
const AUTO_CONFIRM_MS = 1500;
const SAVE_DEBOUNCE_MS = 5000;

/**
 * Per-key adaptive touch model persisted to ~/.local/share/padosk/touch-model.json.
 *
 * Keeps a running average of where each key is actually tapped relative to its
 * geometric center (in normalized key-width / key-height units, keyed by layout
 * mode: docked / split / floating). A sample is ONLY incorporated once
 * confirmed (another non-Backspace key is typed or the confirm timer elapses
 * without Backspace). Backspacing discards the pending sample immediately.
 */
export class AdaptiveTouchModel {
    constructor() {
        this._data = {
            version: 1,
            modes: {}, // mode -> { [keyId]: { nx, ny, count } }
        };
        this._pending = null; // { mode, keyId, nx, ny, seedNx, seedNy }
        this._confirmTimerId = 0;
        this._saveTimerId = 0;
        this._dirty = false;
        this._destroyed = false;

        this._filePath = GLib.build_filenamev([
            GLib.get_user_data_dir(), 'padosk', 'touch-model.json',
        ]);

        if (!this._isRestricted())
            this._load();
    }

    destroy() {
        this._destroyed = true;
        this.confirmPending();
        this._clearConfirmTimer();
        this.flushSave();
    }

    _isRestricted() {
        return Main.sessionMode.isLocked || Main.sessionMode.isGreeter;
    }

    _clearConfirmTimer() {
        if (this._confirmTimerId) {
            GLib.source_remove(this._confirmTimerId);
            this._confirmTimerId = 0;
        }
    }

    _clearSaveTimer() {
        if (this._saveTimerId) {
            GLib.source_remove(this._saveTimerId);
            this._saveTimerId = 0;
        }
    }

    _load() {
        try {
            const file = Gio.File.new_for_path(this._filePath);
            if (!file.query_exists(null))
                return;
            const [ok, bytes] = file.load_contents(null);
            if (!ok)
                return;
            const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
            if (parsed && typeof parsed === 'object' && parsed.modes &&
                typeof parsed.modes === 'object') {
                const sanitized = {};
                for (const [mode, map] of Object.entries(parsed.modes)) {
                    if (!map || typeof map !== 'object')
                        continue;
                    sanitized[mode] = {};
                    for (const [keyId, entry] of Object.entries(map)) {
                        if (!entry || typeof entry !== 'object')
                            continue;
                        const nx = Number(entry.nx);
                        const ny = Number(entry.ny);
                        const count = Number(entry.count);
                        if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(count))
                            continue;
                        sanitized[mode][keyId] = {
                            nx: Math.clamp(nx, -MAX_OFFSET_X, MAX_OFFSET_X),
                            ny: Math.clamp(ny, -MAX_OFFSET_Y, MAX_OFFSET_Y),
                            count: Math.max(0, Math.floor(count)),
                        };
                    }
                }
                this._data = {version: 1, modes: sanitized};
            }
        } catch (e) {
            console.error('PadOSK: Failed to load touch-model.json:', e);
        }
    }

    _scheduleSave() {
        if (this._destroyed || this._isRestricted() || this._saveTimerId)
            return;
        this._saveTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DEBOUNCE_MS, () => {
            this._saveTimerId = 0;
            this.flushSave();
            return GLib.SOURCE_REMOVE;
        });
    }

    flushSave() {
        this._clearSaveTimer();
        if (!this._dirty || this._isRestricted())
            return;
        this._dirty = false;
        try {
            const dirPath = GLib.path_get_dirname(this._filePath);
            GLib.mkdir_with_parents(dirPath, 0o700);
            const file = Gio.File.new_for_path(this._filePath);
            const json = JSON.stringify(this._data, null, 2);
            const bytes = new TextEncoder().encode(json);
            file.replace_contents(
                bytes, null, false,
                Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch (e) {
            console.error('PadOSK: Failed to save touch-model.json:', e);
        }
    }

    /**
     * Compute the mirrored horizontal + vertical parallax seed for a key
     * based on its normalized horizontal position relX in [-1, +1] relative to
     * the keyboard's horizontal center.
     *
     * Left keys (relX < 0) have positive seedNx (taps drift right toward center).
     * Right keys (relX > 0) have negative seedNx (taps drift left toward center).
     */
    computeSeed(relX) {
        const clampedRelX = Math.clamp(relX, -1, 1);
        const seedNx = Math.clamp(-clampedRelX * SEED_HORIZ_EDGE, -MAX_OFFSET_X, MAX_OFFSET_X);
        const seedNy = SEED_VERT_PARALLAX;
        return {seedNx, seedNy};
    }

    /**
     * Get the current effective normalized hit-center offset (nx, ny) for a key
     * in the given layout mode, blending the mirrored seed with confirmed taps
     * and capping at ±40% of key width (±35% of key height).
     */
    getOffset(mode, keyId, relX) {
        const {seedNx, seedNy} = this.computeSeed(relX);
        const modeMap = this._data.modes[mode];
        const entry = modeMap?.[keyId];
        if (!entry || entry.count <= 0)
            return {nx: seedNx, ny: seedNy};

        // Smooth blend from seed prior into learned running average.
        const total = PRIOR_WEIGHT + entry.count;
        const nx = (seedNx * PRIOR_WEIGHT + entry.nx * entry.count) / total;
        const ny = (seedNy * PRIOR_WEIGHT + entry.ny * entry.count) / total;
        return {
            nx: Math.clamp(nx, -MAX_OFFSET_X, MAX_OFFSET_X),
            ny: Math.clamp(ny, -MAX_OFFSET_Y, MAX_OFFSET_Y),
        };
    }

    /**
     * Stage a candidate touch sample for `keyId`. It will only be applied to
     * the running average when confirmed (not backspaced).
     */
    recordPendingTap(mode, keyId, rawNx, rawNy, relX) {
        if (this._destroyed || this._isRestricted())
            return;
        if (!mode || !keyId)
            return;
        if (!Number.isFinite(rawNx) || !Number.isFinite(rawNy))
            return;
        if (Math.abs(rawNx) > OUTLIER_LIMIT || Math.abs(rawNy) > OUTLIER_LIMIT)
            return;

        // Previous tap wasn't backspaced before this new tap arrived -> confirm it!
        this.confirmPending();

        const {seedNx, seedNy} = this.computeSeed(relX);
        this._pending = {
            mode,
            keyId,
            nx: Math.clamp(rawNx, -MAX_OFFSET_X, MAX_OFFSET_X),
            ny: Math.clamp(rawNy, -MAX_OFFSET_Y, MAX_OFFSET_Y),
            seedNx,
            seedNy,
        };

        this._clearConfirmTimer();
        this._confirmTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AUTO_CONFIRM_MS, () => {
            this._confirmTimerId = 0;
            this.confirmPending();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Confirm the pending tap and fold it into the per-key running average. */
    confirmPending() {
        this._clearConfirmTimer();
        const sample = this._pending;
        this._pending = null;
        if (!sample || this._isRestricted())
            return;

        if (!this._data.modes[sample.mode])
            this._data.modes[sample.mode] = {};
        const modeMap = this._data.modes[sample.mode];
        let entry = modeMap[sample.keyId];

        if (!entry) {
            entry = {nx: sample.nx, ny: sample.ny, count: 1};
            modeMap[sample.keyId] = entry;
        } else {
            const nextCount = entry.count + 1;
            const alpha = 1.0 / Math.min(nextCount, MAX_EMA_WINDOW);
            entry.nx = Math.clamp(
                entry.nx + alpha * (sample.nx - entry.nx),
                -MAX_OFFSET_X, MAX_OFFSET_X);
            entry.ny = Math.clamp(
                entry.ny + alpha * (sample.ny - entry.ny),
                -MAX_OFFSET_Y, MAX_OFFSET_Y);
            entry.count = nextCount;
        }

        this._dirty = true;
        this._scheduleSave();
    }

    /** Discard the pending tap (called on Backspace or cursor/focus jump). */
    discardPending() {
        this._clearConfirmTimer();
        this._pending = null;
    }
}
