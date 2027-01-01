import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';

/**
 * Enhances a GNOME Shell native Key actor's press-and-hold extended subkeys
 * popover with iPadOS-grade ergonomics:
 *
 *   1. True press-hold -> slide-to-select -> lift-to-commit on touch & pointer,
 *      with live blue selection highlighting and generous vertical hit-testing.
 *   2. Preserves tap-to-select if the user lifts straight off the base key
 *      without sliding, and dismisses cleanly on outside tap.
 *   3. Fixes GNOME Shell's `targetActor === null` crash in `_onCapturedEvent`
 *      and avoids Clutter `EVENT_STOP` warnings on `TOUCH_CANCEL` / `LEAVE`.
 *   4. Applies Apple HIG minimum 44x44 pt sizing and auto-widths for multi-char
 *      subkeys (e.g. `.com`, `.org`).
 *
 * @param {object} keyActor GNOME Shell Key actor
 * @param {object} keyboard GNOME Shell Keyboard actor
 * @param {object} [callbacks]
 * @param {(kind?: string) => void} [callbacks.onPlaySound]
 */
export function enhanceSubkeysForKey(keyActor, keyboard, callbacks = {}) {
    const baseBtn = keyActor?.keyButton;
    if (!baseBtn || !Array.isArray(keyActor._extendedKeys) || keyActor._extendedKeys.length === 0)
        return;

    let holdSlot = null;
    let holdIsPointer = false;
    let holdStartX = 0;
    let holdStartY = 0;

    let stageCaptureId = 0;
    let mappedSignalId = 0;
    let isInitialHold = false;
    let tapStartedOutside = false;
    let hoveredBtn = null;
    let subkeyButtons = [];

    const scaleFactor = () =>
        St.ThemeContext.get_for_stage(global.stage).scale_factor;

    const setHovered = btn => {
        if (hoveredBtn === btn)
            return;
        if (hoveredBtn)
            hoveredBtn.remove_style_class_name('padosk-subkey-selected');
        hoveredBtn = btn;
        if (hoveredBtn)
            hoveredBtn.add_style_class_name('padosk-subkey-selected');
    };

    const syncTheme = () => {
        if (!keyActor._boxPointer)
            return;
        const isDark = keyboard.has_style_class_name('padosk-dark');
        if (isDark) {
            keyActor._boxPointer.add_style_class_name('padosk-subkeys-dark');
            keyActor._boxPointer.remove_style_class_name('padosk-subkeys-light');
        } else {
            keyActor._boxPointer.add_style_class_name('padosk-subkeys-light');
            keyActor._boxPointer.remove_style_class_name('padosk-subkeys-dark');
        }
    };

    const disconnectStage = () => {
        if (stageCaptureId) {
            global.stage.disconnect(stageCaptureId);
            stageCaptureId = 0;
        }
        if (mappedSignalId) {
            try {
                baseBtn.disconnect(mappedSignalId);
            } catch {
                // Ignore if already destroyed
            }
            mappedSignalId = 0;
        }
    };

    /**
     * Hit-test stage (x, y) against subkey buttons.
     * In slide mode (`generous = true`), tolerates fingers sliding slightly
     * above or below the popup strip so selecting `?` or accents feels effortless.
     */
    const hitTestSubkey = (x, y, generous) => {
        if (subkeyButtons.length === 0 || !keyActor._boxPointer?.visible)
            return null;

        const sf = scaleFactor();
        const [bx, by] = keyActor._boxPointer.bin.get_transformed_position();
        const [bw, bh] = keyActor._boxPointer.bin.get_transformed_size();
        if (bw <= 2 || bh <= 2)
            return null;

        const padX = generous ? 32 * sf : 10 * sf;
        const padTop = generous ? 64 * sf : 12 * sf;
        const padBottom = generous ? 44 * sf : 12 * sf;

        if (x < bx - padX || x > bx + bw + padX ||
            y < by - padTop || y > by + bh + padBottom)
            return null;

        let best = null;
        let bestDist = Infinity;
        for (const btn of subkeyButtons) {
            const [kx, ky] = btn.get_transformed_position();
            const [kw, kh] = btn.get_transformed_size();
            if (kw <= 0 || kh <= 0)
                continue;
            const cx = kx + kw / 2;
            const dx = Math.abs(x - cx);
            if (x >= kx && x <= kx + kw) {
                return btn;
            }
            if (dx < bestDist) {
                bestDist = dx;
                best = btn;
            }
        }
        return best;
    };

    const commitAndClose = btn => {
        const str = btn?._padoskSubkeyText ?? null;
        keyActor._pressed = false;
        keyActor._hideSubkeys();
        if (str) {
            keyActor.emit('commit', str);
            keyActor.emit('released');
        }
    };

    // Record press coordinates & touch slot before GNOME's long-press fires.
    baseBtn.connect('captured-event', (_actor, event) => {
        const type = event.type();
        if (type === Clutter.EventType.TOUCH_BEGIN) {
            holdSlot = event.get_event_sequence().get_slot();
            holdIsPointer = false;
            [holdStartX, holdStartY] = event.get_coords();
        } else if (type === Clutter.EventType.BUTTON_PRESS &&
            event.get_button() === Clutter.BUTTON_PRIMARY) {
            holdSlot = null;
            holdIsPointer = true;
            [holdStartX, holdStartY] = event.get_coords();
        }
        return Clutter.EVENT_PROPAGATE;
    });

    // Replace GNOME's _getExtendedKeys with Apple HIG sized, theme-aware buttons.
    keyActor._getExtendedKeys = function () {
        this._boxPointer.add_style_class_name('padosk-subkeys-boxpointer');
        syncTheme();

        this._extendedKeyboard = new St.BoxLayout({
            style_class: 'key-container padosk-subkeys-row',
            orientation: Clutter.Orientation.HORIZONTAL,
        });
        subkeyButtons = [];

        const sizeSubkey = (btn, text) => {
            const sf = scaleFactor();
            const [allocW, allocH] = this.keyButton.allocation.get_size();
            const minTouch = Math.round(44 * sf);
            const charMinW = text.length > 1
                ? Math.round((text.length * 10 + 22) * sf)
                : minTouch;
            const w = Math.max(Math.round(allocW), minTouch, charMinW);
            const h = Math.max(Math.round(allocH), minTouch);
            btn.set_size(w, h);
        };

        for (let i = 0; i < this._extendedKeys.length; ++i) {
            const extendedKey = this._extendedKeys[i];
            const btn = new St.Button({
                style_class: 'keyboard-key padosk-subkey-btn',
                label: extendedKey,
                can_focus: false,
                reactive: true,
            });
            btn.extendedKey = extendedKey;
            btn._padoskSubkeyText = extendedKey;
            this._extendedKeyboard.add_child(btn);
            subkeyButtons.push(btn);

            sizeSubkey(btn, extendedKey);
            this.keyButton.connect('notify::allocation', () => sizeSubkey(btn, extendedKey));
        }

        this._boxPointer.bin.add_child(this._extendedKeyboard);
    };

    // Replace _showSubkeys to drive iPadOS slide-to-select + tap-to-select.
    keyActor._showSubkeys = function () {
        if (!this._boxPointer)
            return;

        // Immediately cancel any active flick gesture on this key.
        this._padoskResetFlick?.();

        syncTheme();
        this._boxPointer.setPosition(this.keyButton, 0.5);
        this._boxPointer.open(BoxPointer.PopupAnimation.FULL);

        callbacks.onPlaySound?.('mod');

        disconnectStage();
        isInitialHold = true;
        tapStartedOutside = false;
        setHovered(null);

        mappedSignalId = baseBtn.connect('notify::mapped', () => {
            if (!baseBtn.is_mapped())
                this._hideSubkeys();
        });

        stageCaptureId = global.stage.connect('captured-event', (_stage, event) => {
            const type = event.type();

            if (type === Clutter.EventType.TOUCH_CANCEL) {
                this._hideSubkeys();
                return Clutter.EVENT_PROPAGATE;
            }

            const isTouch =
                type === Clutter.EventType.TOUCH_BEGIN ||
                type === Clutter.EventType.TOUCH_UPDATE ||
                type === Clutter.EventType.TOUCH_END;
            const isMouse =
                type === Clutter.EventType.BUTTON_PRESS ||
                type === Clutter.EventType.MOTION ||
                type === Clutter.EventType.BUTTON_RELEASE;

            if (!isTouch && !isMouse)
                return Clutter.EVENT_PROPAGATE;

            const [x, y] = event.get_coords();

            // Phase 1: Original holding finger is still down -> slide to highlight, lift to commit!
            if (isInitialHold) {
                if (isTouch) {
                    const slot = event.get_event_sequence().get_slot();
                    if (holdSlot !== null && slot !== holdSlot)
                        return Clutter.EVENT_STOP;

                    if (type === Clutter.EventType.TOUCH_UPDATE) {
                        const sf = scaleFactor();
                        const movedTowardPopup = (holdStartY - y) >= 10 * sf;
                        const hit = hitTestSubkey(x, y, true);
                        if (hit && (movedTowardPopup || hitTestSubkey(x, y, false)))
                            setHovered(hit);
                        else if (!hit)
                            setHovered(null);
                        return Clutter.EVENT_STOP;
                    }

                    if (type === Clutter.EventType.TOUCH_END) {
                        isInitialHold = false;
                        holdSlot = null;
                        if (hoveredBtn) {
                            commitAndClose(hoveredBtn);
                        } else {
                            // User lifted straight off the base key -> stay open for 1-tap selection
                            this._pressed = false;
                        }
                        return Clutter.EVENT_STOP;
                    }
                    return Clutter.EVENT_STOP;
                }

                // Pointer / stylus path
                if (holdIsPointer) {
                    if (type === Clutter.EventType.MOTION) {
                        const sf = scaleFactor();
                        const movedTowardPopup = (holdStartY - y) >= 10 * sf;
                        const hit = hitTestSubkey(x, y, true);
                        if (hit && (movedTowardPopup || hitTestSubkey(x, y, false)))
                            setHovered(hit);
                        else if (!hit)
                            setHovered(null);
                        return Clutter.EVENT_STOP;
                    }
                    if (type === Clutter.EventType.BUTTON_RELEASE) {
                        isInitialHold = false;
                        holdIsPointer = false;
                        if (hoveredBtn)
                            commitAndClose(hoveredBtn);
                        else
                            this._pressed = false;
                        return Clutter.EVENT_STOP;
                    }
                }
                return Clutter.EVENT_STOP;
            }

            // Phase 2: Tap-to-select mode (popup stayed open after lifting off base key)
            if (type === Clutter.EventType.TOUCH_BEGIN ||
                type === Clutter.EventType.BUTTON_PRESS) {
                const hit = hitTestSubkey(x, y, false);
                if (hit) {
                    tapStartedOutside = false;
                    setHovered(hit);
                } else {
                    tapStartedOutside = true;
                    setHovered(null);
                }
                return Clutter.EVENT_STOP;
            }

            if (type === Clutter.EventType.TOUCH_UPDATE ||
                type === Clutter.EventType.MOTION) {
                if (!tapStartedOutside)
                    setHovered(hitTestSubkey(x, y, true));
                return Clutter.EVENT_STOP;
            }

            if (type === Clutter.EventType.TOUCH_END ||
                type === Clutter.EventType.BUTTON_RELEASE) {
                if (hoveredBtn && !tapStartedOutside) {
                    commitAndClose(hoveredBtn);
                } else {
                    this._pressed = false;
                    this._hideSubkeys();
                }
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_PROPAGATE;
        });
    };

    keyActor._hideSubkeys = function () {
        setHovered(null);
        isInitialHold = false;
        tapStartedOutside = false;
        disconnectStage();
        if (this._boxPointer)
            this._boxPointer.close(BoxPointer.PopupAnimation.FULL);
        try {
            global.stage.disconnectObject(this);
            this.keyButton.disconnectObject(this);
        } catch {
            // Ignore
        }
        this._capturedPress = false;
    };

    keyActor.connect('destroy', () => {
        disconnectStage();
        subkeyButtons = [];
        hoveredBtn = null;
    });
}
