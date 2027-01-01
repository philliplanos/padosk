import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {FLICK_THRESHOLD_LOGICAL_PX} from './constants.js';

/**
 * Enhances a GNOME Shell native OSK Key with an iPadOS-style dual-label
 * keycap, capture-phase swipe-down "flick" gesture, and keycap preview bubble
 * hooks.
 *
 * - Normal tap -> native GNOME key press/release (unchanged).
 * - Long-press (holding still) -> native GNOME accent/subkey popover (unchanged).
 * - Swipe downward past threshold -> immediately cancels long-press, highlights
 *   the secondary hint, updates the keycap preview bubble, and commits the
 *   flick character on release.
 *
 * @param {object} key GNOME Shell Key actor (St.BoxLayout with .keyButton)
 * @param {string} primaryLabel Primary visible character on the key
 * @param {string} flickChar Secondary character committed on downward flick
 * @param {object} callbacks
 * @param {() => boolean} callbacks.isFlickEnabled
 * @param {() => boolean} callbacks.isGestureBlocked
 * @param {(char: string) => void} callbacks.onFlickCommit
 * @param {(btn: St.Button, text: string, isFlick: boolean) => void} [callbacks.onPopupShow]
 * @param {(btn: St.Button, immediate?: boolean) => void} [callbacks.onPopupHide]
 */
export function attachFlickToKey(key, primaryLabel, flickChar, callbacks) {
    const button = key.keyButton;
    if (!button || !flickChar)
        return;

    key._padoskFlickChar = flickChar;
    key._padoskPrimaryLabel = primaryLabel;

    // Build dual-label keycap inside the native St.Button.
    const cap = new St.Widget({
        layout_manager: new Clutter.BinLayout(),
        style_class: 'padosk-keycap',
        x_expand: true,
        y_expand: true,
    });

    const secondaryLbl = new St.Label({
        text: flickChar,
        style_class: 'padosk-flick-label',
        x_expand: true,
        y_expand: true,
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.START,
    });

    const mainLbl = new St.Label({
        text: primaryLabel,
        style_class: 'padosk-main-label',
        x_expand: true,
        y_expand: true,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });

    cap.add_child(secondaryLbl);
    cap.add_child(mainLbl);
    button.set_child(cap);
    button.add_style_class_name('padosk-flick-key');

    let tracking = false;
    let activeSlot = null;
    let startX = 0;
    let startY = 0;
    let flickTriggered = false;

    const getThresholdPx = () => {
        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return FLICK_THRESHOLD_LOGICAL_PX * sf;
    };

    const resetFlick = (immediatePopupHide = false) => {
        tracking = false;
        activeSlot = null;
        flickTriggered = false;
        button.remove_style_class_name('padosk-flick-active');
        callbacks.onPopupHide?.(button, immediatePopupHide);
    };

    key._padoskResetFlick = () => resetFlick(true);

    const cancelNativeKeyPress = () => {
        if (key._pressTimeoutId) {
            GLib.source_remove(key._pressTimeoutId);
            key._pressTimeoutId = 0;
        }
        key._pressed = false;
        key._touchPressSlot = null;
        button.remove_style_pseudo_class('active');
        button.set_hover(false);
        button.fake_release();
    };

    // Cancel flick tracking and hide keycap preview if long-press opens GNOME's native accent subkeys
    key.connect('long-press', () => {
        resetFlick(true);
    });

    const handleMove = (x, y) => {
        if (!tracking || !callbacks.isFlickEnabled() || callbacks.isGestureBlocked())
            return false;

        const dx = x - startX;
        const dy = y - startY;
        const threshold = getThresholdPx();

        if (dy >= threshold && dy > Math.abs(dx) * 1.15) {
            if (!flickTriggered) {
                flickTriggered = true;
                // Stop long-press subkeys timer so flicking never opens accents.
                if (key._pressTimeoutId) {
                    GLib.source_remove(key._pressTimeoutId);
                    key._pressTimeoutId = 0;
                }
                button.add_style_class_name('padosk-flick-active');
                callbacks.onPopupShow?.(button, flickChar, true);
            }
            return true;
        }

        if (flickTriggered && dy < threshold * 0.45) {
            flickTriggered = false;
            button.remove_style_class_name('padosk-flick-active');
            callbacks.onPopupShow?.(button, primaryLabel, false);
        }
        return false;
    };

    const handleEnd = () => {
        if (!tracking)
            return false;

        if (flickTriggered) {
            resetFlick(false);
            cancelNativeKeyPress();
            callbacks.onFlickCommit(flickChar);
            return true;
        }

        resetFlick(false);
        return false;
    };

    button.connect('captured-event', (_actor, event) => {
        if (callbacks.isGestureBlocked()) {
            if (tracking)
                resetFlick(true);
            return Clutter.EVENT_PROPAGATE;
        }

        const type = event.type();

        // Touch path
        if (type === Clutter.EventType.TOUCH_BEGIN) {
            if (!tracking) {
                tracking = true;
                activeSlot = event.get_event_sequence().get_slot();
                [startX, startY] = event.get_coords();
                flickTriggered = false;
                callbacks.onPopupShow?.(button, primaryLabel, false);
            }
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.TOUCH_UPDATE &&
            tracking && activeSlot !== null &&
            event.get_event_sequence().get_slot() === activeSlot) {
            if (!callbacks.isFlickEnabled())
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            if (handleMove(x, y))
                return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.TOUCH_END &&
            tracking && activeSlot !== null &&
            event.get_event_sequence().get_slot() === activeSlot) {
            if (handleEnd())
                return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.TOUCH_CANCEL &&
            tracking && activeSlot !== null &&
            event.get_event_sequence().get_slot() === activeSlot) {
            resetFlick(true);
            return Clutter.EVENT_PROPAGATE;
        }

        // Pointer path (useful with stylus / mouse testing)
        if (type === Clutter.EventType.BUTTON_PRESS &&
            event.get_button() === Clutter.BUTTON_PRIMARY) {
            tracking = true;
            activeSlot = null;
            [startX, startY] = event.get_coords();
            flickTriggered = false;
            callbacks.onPopupShow?.(button, primaryLabel, false);
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.MOTION && tracking && activeSlot === null) {
            if (!callbacks.isFlickEnabled())
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            if (handleMove(x, y))
                return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.BUTTON_RELEASE && tracking && activeSlot === null) {
            if (handleEnd())
                return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        }

        return Clutter.EVENT_PROPAGATE;
    });
}
