import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    ARROW_REPEAT_DELAY_MS,
    ARROW_REPEAT_INTERVAL_MS,
} from './constants.js';

const MAX_RECENT_EMOJIS = 30;
const DEFAULT_RECENT_EMOJIS = [
    '😂', '❤️', '👍', '🔥', '😊', '🙏', '✨', '😍', '🤔', '🎉',
    '😭', '😎', '👏', '💯', '🚀', '🙌', '😅', '💪', '👀', '✅',
];

/**
 * Repairs and upgrades GNOME Shell's built-in EmojiSelection panel and
 * KeyboardController.commit() so emoji input works reliably in every app
 * (GNOME/GTK, Firefox, Chromium/Electron, and terminals), adds an iPadOS-style
 * Frequently/Recently Used emoji tab (persisted in GSettings), and adds a
 * hold-to-repeat Backspace key right inside the emoji bar.
 */

/**
 * Check whether a commit string contains non-ASCII / emoji characters that
 * XKB virtual-keyval injection would drop.
 *
 * @param {string} str
 * @returns {boolean}
 */
export function isNonAsciiOrEmoji(str) {
    if (!str)
        return false;
    for (const ch of str) {
        if (ch.codePointAt(0) > 0x7F)
            return true;
    }
    return false;
}

/**
 * Patch a KeyboardController instance's commit() method so emoji and
 * non-ASCII strings never get silently dropped by virtual keyval injection.
 *
 * @param {object} controller KeyboardController instance
 * @param {import('./keySynth.js').KeySynth} keySynth
 * @returns {() => void} Restore function
 */
export function patchControllerCommitForEmoji(controller, keySynth) {
    const origCommit = controller.commit.bind(controller);

    controller.commit = async function (str, modifiers) {
        const hasModifiers = modifiers && modifiers.size > 0;

        if (!hasModifiers && isNonAsciiOrEmoji(str)) {
            // 1. If a Wayland text-input client is focused, commit directly
            //    to InputMethod (bypassing IBus handleVirtualKey / XKB keyval
            //    which drops high Unicode / emoji codepoints).
            if (Main.inputMethod?.currentFocus) {
                Main.inputMethod.commit(str);
                return;
            }

            // 2. No Wayland text-input focus (Chromium/Electron without
            //    text-input-v3, XWayland, terminals): paste via clipboard
            //    while preserving prior clipboard contents.
            keySynth.pasteTextPreservingClipboard(str, controller.purpose);
            return;
        }

        return origCommit(str, modifiers);
    };

    return () => {
        controller.commit = origCommit;
    };
}

/**
 * Enhance GNOME Shell's built-in EmojiSelection panel:
 *   - Add an iPadOS-style Recently Used emojis section (persisted in GSettings).
 *   - Mark section buttons as action keys (prevents GNOME Shell console error
 *     "Need keyval, commitString or an action" on category switches).
 *   - Add a hold-to-repeat Backspace button next to the Hide key in the bottom bar.
 *   - Provide responsive grid density for Floating vs Docked/Split modes.
 *
 * @param {object} emojiSelection EmojiSelection instance on Keyboard
 * @param {import('./keySynth.js').KeySynth} keySynth
 * @param {import('gi://Gio').default.Settings} settings
 * @param {() => void} [onDeleteSound]
 * @returns {() => void} Cleanup function
 */
export function enhanceEmojiSelection(emojiSelection, keySynth, settings, onDeleteSound) {
    if (!emojiSelection)
        return () => {};

    // 1. Mark all existing category tab keys as action keys to silence GNOME's error log.
    if (Array.isArray(emojiSelection._sections)) {
        for (const section of emojiSelection._sections) {
            if (section.button)
                section.button._hasAction = true;
        }
    }

    // 2. Build Recently Used section & tab button
    const loadRecents = () => {
        try {
            const saved = settings?.get_strv('recent-emojis') ?? [];
            return saved.length > 0 ? saved.slice(0, MAX_RECENT_EMOJIS) : DEFAULT_RECENT_EMOJIS.slice();
        } catch {
            return DEFAULT_RECENT_EMOJIS.slice();
        }
    };

    const recentSection = {
        first: '__padosk_recent__',
        label: '🕒️',
        keys: loadRecents().map(ch => ({label: ch, variants: []})),
        button: null,
    };

    let recentBtnWrapper = null;
    let emojiSelectedId = 0;
    let sectionInserted = false;

    try {
        const bottomContainer = emojiSelection._bottomRow?.get_first_child?.();
        if (Array.isArray(emojiSelection._sections) &&
            bottomContainer && typeof bottomContainer.appendKey === 'function') {
            emojiSelection._sections.unshift(recentSection);
            sectionInserted = true;

            const recentBtn = new St.Button({
                style_class: 'keyboard-key padosk-emoji-recent-tab',
                x_expand: true,
                can_focus: false,
                reactive: true,
                label: '🕒',
                accessible_name: 'Recently Used Emojis',
            });

            const recentWrapper = new St.BoxLayout({style_class: 'key-container'});
            recentWrapper.keyButton = recentBtn;
            recentWrapper.setLatched = latched => {
                if (latched)
                    recentBtn.add_style_pseudo_class('latched');
                else
                    recentBtn.remove_style_pseudo_class('latched');
            };
            recentWrapper.add_child(recentBtn);

            const openRecents = () => {
                emojiSelection._emojiPager?.setCurrentSection(recentSection, 0);
            };

            let recSlot = null;
            recentBtn.connect('button-press-event', () => {
                recentBtn.add_style_pseudo_class('active');
                return Clutter.EVENT_STOP;
            });
            recentBtn.connect('button-release-event', () => {
                recentBtn.remove_style_pseudo_class('active');
                openRecents();
                return Clutter.EVENT_STOP;
            });
            recentBtn.connect('touch-event', (_a, event) => {
                const type = event.type();
                const slot = event.get_event_sequence().get_slot();
                if (type === Clutter.EventType.TOUCH_BEGIN && recSlot === null) {
                    recSlot = slot;
                    recentBtn.add_style_pseudo_class('active');
                    return Clutter.EVENT_STOP;
                }
                if (type === Clutter.EventType.TOUCH_END && recSlot === slot) {
                    recSlot = null;
                    recentBtn.remove_style_pseudo_class('active');
                    openRecents();
                    return Clutter.EVENT_STOP;
                }
                if (type === Clutter.EventType.TOUCH_CANCEL && recSlot === slot) {
                    recSlot = null;
                    recentBtn.remove_style_pseudo_class('active');
                    return Clutter.EVENT_PROPAGATE;
                }
                return Clutter.EVENT_PROPAGATE;
            });

            recentSection.button = recentWrapper;
            bottomContainer.appendKey(recentWrapper, 1);
            recentBtnWrapper = recentWrapper;

            // Update recents whenever user selects an emoji
            emojiSelectedId = emojiSelection.connect('emoji-selected', (_sel, emoji) => {
                if (!emoji)
                    return;
                const list = loadRecents().filter(e => e !== emoji);
                list.unshift(emoji);
                const trimmed = list.slice(0, MAX_RECENT_EMOJIS);
                try {
                    settings?.set_strv('recent-emojis', trimmed);
                } catch {
                    // Ignore
                }
                recentSection.keys = trimmed.map(ch => ({label: ch, variants: []}));
                emojiSelection._emojiPager?._initPagingInfo?.();
            });
        }
    } catch (e) {
        console.error('PadOSK: Could not add Recent Emojis tab:', e);
    }

    // 3. Add a hold-to-repeat Backspace button to the emoji bottom row.
    let addedBackspace = null;
    let repeatDelayId = 0;
    let repeatIntervalId = 0;

    const stopRepeat = () => {
        if (repeatDelayId) {
            GLib.source_remove(repeatDelayId);
            repeatDelayId = 0;
        }
        if (repeatIntervalId) {
            GLib.source_remove(repeatIntervalId);
            repeatIntervalId = 0;
        }
    };

    try {
        const bottomContainer = emojiSelection._bottomRow?.get_first_child?.();
        if (bottomContainer && typeof bottomContainer.appendKey === 'function') {
            const bkspBtn = new St.Button({
                style_class: 'keyboard-key default-key padosk-emoji-bksp',
                x_expand: true,
                can_focus: false,
                reactive: true,
                accessible_name: 'Backspace',
            });
            bkspBtn.set_child(new St.Icon({icon_name: 'osk-delete-symbolic'}));

            const fireBksp = () => {
                onDeleteSound?.();
                keySynth.backspace();
            };

            const startBksp = () => {
                stopRepeat();
                bkspBtn.add_style_pseudo_class('active');
                fireBksp();
                repeatDelayId = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT, ARROW_REPEAT_DELAY_MS, () => {
                        repeatDelayId = 0;
                        repeatIntervalId = GLib.timeout_add(
                            GLib.PRIORITY_DEFAULT, ARROW_REPEAT_INTERVAL_MS + 25, () => {
                                fireBksp();
                                return GLib.SOURCE_CONTINUE;
                            });
                        return GLib.SOURCE_REMOVE;
                    });
            };

            const endBksp = () => {
                bkspBtn.remove_style_pseudo_class('active');
                stopRepeat();
            };

            let activeSlot = null;

            bkspBtn.connect('button-press-event', () => {
                startBksp();
                return Clutter.EVENT_STOP;
            });
            bkspBtn.connect('button-release-event', () => {
                endBksp();
                return Clutter.EVENT_STOP;
            });
            bkspBtn.connect('leave-event', () => {
                endBksp();
                return Clutter.EVENT_PROPAGATE;
            });
            bkspBtn.connect('touch-event', (_actor, event) => {
                const type = event.type();
                const slot = event.get_event_sequence().get_slot();
                if (type === Clutter.EventType.TOUCH_BEGIN && activeSlot === null) {
                    activeSlot = slot;
                    startBksp();
                    return Clutter.EVENT_STOP;
                }
                if ((type === Clutter.EventType.TOUCH_END ||
                     type === Clutter.EventType.TOUCH_CANCEL) &&
                    activeSlot === slot) {
                    activeSlot = null;
                    endBksp();
                    return type === Clutter.EventType.TOUCH_CANCEL
                        ? Clutter.EVENT_PROPAGATE
                        : Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });

            const wrapper = new St.BoxLayout({style_class: 'key-container'});
            wrapper.add_child(bkspBtn);
            bottomContainer.appendKey(wrapper, 1);
            addedBackspace = wrapper;
        }
    } catch (e) {
        console.error('PadOSK: Could not add emoji backspace button:', e);
    }

    // 4. Wrap setRatio so EmojiPager always gets valid, ergonomic column/row
    //    counts even in compact floating or tall number-row modes.
    const origSetRatio = emojiSelection.setRatio.bind(emojiSelection);
    emojiSelection.setRatio = function (nCols, nRows) {
        const clampedCols = Math.max(6, Math.min(12, Math.floor(nCols)));
        const clampedRows = Math.max(4, Math.min(5, Math.floor(nRows)));
        origSetRatio(clampedCols, clampedRows);
        emojiSelection._bottomRow?.setRatio?.(13.5, 1);
    };

    return () => {
        stopRepeat();
        if (emojiSelectedId) {
            try {
                emojiSelection.disconnect(emojiSelectedId);
            } catch {
                // Ignore
            }
            emojiSelectedId = 0;
        }
        if (sectionInserted && Array.isArray(emojiSelection._sections)) {
            const idx = emojiSelection._sections.indexOf(recentSection);
            if (idx !== -1)
                emojiSelection._sections.splice(idx, 1);
        }
        emojiSelection.setRatio = origSetRatio;
        if (recentBtnWrapper) {
            recentBtnWrapper.destroy();
            recentBtnWrapper = null;
        }
        if (addedBackspace) {
            addedBackspace.destroy();
            addedBackspace = null;
        }
    };
}
