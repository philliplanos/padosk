import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {isPasswordContext} from './constants.js';

const MAX_HISTORY_ITEMS = 10;
const MAX_HISTORY_ITEM_CHARS = 100000;
const CONFIRM_CHAR_THRESHOLD = 2000;
const PREVIEW_MAX_CHARS = 44;

/**
 * In-memory clipboard history & "Type clipboard" controller for PadOSK.
 *
 * - Keeps the last 10 unique text clipboard items in memory only (never
 *   persisted to disk or GSettings), cleared immediately on screen lock.
 * - Skips capturing items copied while a password/sensitive field is focused.
 * - Provides a "Type clipboard" fallback that types text as virtual key events
 *   for TUIs/terminals without a paste binding, stripping trailing newlines so
 *   Enter is never auto-pressed, and asking for confirmation before typing
 *   anything > 2,000 characters or containing multiple lines.
 */
export class ClipboardManager {
    /**
     * @param {import('./keySynth.js').KeySynth} keySynth
     * @param {object} callbacks
     * @param {() => number} callbacks.getPurpose
     * @param {() => number} callbacks.getContentHints
     * @param {() => void} [callbacks.onNavigationAction]
     * @param {(kind?: string) => void} [callbacks.onPlaySound]
     */
    constructor(keySynth, callbacks) {
        this._keySynth = keySynth;
        this._cb = callbacks;
        this._history = [];
        this._menu = null;
        this._stageCaptureId = 0;
        this._destroyed = false;

        this._selection = global.display.get_selection();
        this._ownerChangedId = this._selection?.connect(
            'owner-changed', (_sel, selectionType) => {
                if (selectionType === Meta.SelectionType.SELECTION_CLIPBOARD)
                    this._onClipboardChanged();
            }) ?? 0;

        // Seed history with whatever is currently on the clipboard (if safe).
        this._onClipboardChanged();
    }

    destroy() {
        this._destroyed = true;
        this.closePopups();
        this.clearHistory();
        if (this._ownerChangedId && this._selection) {
            try {
                this._selection.disconnect(this._ownerChangedId);
            } catch {
                // Ignore
            }
            this._ownerChangedId = 0;
        }
        this._selection = null;
    }

    clearHistory() {
        this._history = [];
    }

    closePopups() {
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

    _isRestricted() {
        return Main.sessionMode.isLocked || Main.sessionMode.isGreeter;
    }

    _onClipboardChanged() {
        if (this._destroyed || this._isRestricted())
            return;

        const purpose = this._cb.getPurpose?.() ?? 0;
        const hints = this._cb.getContentHints?.() ?? 0;
        if (isPasswordContext(purpose, hints))
            return;

        const clipboard = St.Clipboard.get_default();
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
            if (this._destroyed || this._isRestricted())
                return;
            if (!text || text.length > MAX_HISTORY_ITEM_CHARS)
                return;
            if (text.trim().length === 0)
                return;

            const curPurpose = this._cb.getPurpose?.() ?? 0;
            const curHints = this._cb.getContentHints?.() ?? 0;
            if (isPasswordContext(curPurpose, curHints))
                return;

            this._recordItem(text);
        });
    }

    _recordItem(text) {
        const existingIdx = this._history.indexOf(text);
        if (existingIdx !== -1)
            this._history.splice(existingIdx, 1);
        this._history.unshift(text);
        if (this._history.length > MAX_HISTORY_ITEMS)
            this._history.length = MAX_HISTORY_ITEMS;
    }

    _normalizeForTyping(rawText) {
        if (!rawText)
            return '';
        // Normalize CRLF -> LF and strip trailing newlines so we NEVER
        // auto-press Enter after a pasted command.
        return rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
    }

    _formatPreview(text, maxLen = PREVIEW_MAX_CHARS) {
        const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const lines = normalized.split('\n');
        const firstLine = lines.find(l => l.trim().length > 0) ?? lines[0] ?? '';
        let snippet = firstLine.trim().replace(/\s+/g, ' ');
        if (snippet.length > maxLen)
            snippet = `${snippet.slice(0, maxLen - 1)}…`;
        if (lines.length > 1)
            return `${snippet}  [${lines.length}L]`;
        return snippet;
    }

    /**
     * Read current CLIPBOARD text and type it via key events (asking for
     * confirmation if > 2,000 chars or multi-line).
     *
     * @param {St.Widget} anchorActor
     */
    triggerTypeClipboard(anchorActor) {
        if (this._destroyed || this._isRestricted())
            return;

        const clipboard = St.Clipboard.get_default();
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, rawText) => {
            if (this._destroyed || this._isRestricted())
                return;
            const text = this._normalizeForTyping(rawText);
            if (!text) {
                this._openInfoPopover(anchorActor, 'Clipboard is empty');
                return;
            }
            this._typeWithOptionalConfirm(anchorActor, text);
        });
    }

    _typeWithOptionalConfirm(anchorActor, rawText) {
        const text = this._normalizeForTyping(rawText);
        if (!text)
            return;

        const isMultiLine = text.includes('\n');
        const isLong = text.length > CONFIRM_CHAR_THRESHOLD;

        if (!isMultiLine && !isLong) {
            this.closePopups();
            this._cb.onNavigationAction?.();
            this._keySynth.typeText(text);
            return;
        }

        this._openConfirmPopover(anchorActor, text);
    }

    _attachMenuChrome(menu) {
        this._menu = menu;
        Main.layoutManager.addTopChrome(menu.actor);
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
                type === Clutter.EventType.TOUCH_END)
                this.closePopups();

            return Clutter.EVENT_STOP;
        });
    }

    _openInfoPopover(anchorActor, message) {
        this.closePopups();
        const menu = new PopupMenu.PopupMenu(anchorActor, 0.5, St.Side.BOTTOM);
        menu.actor.add_style_class_name('padosk-clipboard-menu');

        const info = new PopupMenu.PopupMenuItem(message, {reactive: false});
        info.can_focus = false;
        menu.addMenuItem(info);

        this._attachMenuChrome(menu);
    }

    _openConfirmPopover(anchorActor, text) {
        this.closePopups();
        const menu = new PopupMenu.PopupMenu(anchorActor, 0.5, St.Side.BOTTOM);
        menu.actor.add_style_class_name('padosk-clipboard-menu padosk-type-confirm-menu');

        const lineCount = text.split('\n').length;
        const headerText = lineCount > 1
            ? `Type ${lineCount} lines (${text.length.toLocaleString()} chars)?`
            : `Type ${text.length.toLocaleString()} characters?`;

        const headerItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'padosk-type-confirm-box',
            x_expand: true,
        });
        box.add_child(new St.Label({
            text: headerText,
            style_class: 'padosk-type-confirm-title',
        }));
        box.add_child(new St.Label({
            text: `${this._formatPreview(text, 64)} (no trailing Enter)`,
            style_class: 'padosk-type-confirm-preview',
        }));
        headerItem.add_child(box);
        menu.addMenuItem(headerItem);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const confirmItem = menu.addAction('Type clipboard text', () => {
            this.closePopups();
            this._cb.onPlaySound?.('mod');
            this._cb.onNavigationAction?.();
            this._keySynth.typeText(text);
        });
        confirmItem.can_focus = false;

        if (lineCount > 1) {
            const singleLineText = text.replace(/\n+/g, ' ');
            const oneLineItem = menu.addAction('Type as single line (newlines → spaces)', () => {
                this.closePopups();
                this._cb.onPlaySound?.('mod');
                this._cb.onNavigationAction?.();
                this._keySynth.typeText(singleLineText);
            });
            oneLineItem.can_focus = false;
        }

        const cancelItem = menu.addAction('Cancel', () => {
            this.closePopups();
        });
        cancelItem.can_focus = false;

        this._attachMenuChrome(menu);
    }

    /**
     * Open the Clipboard History & Type Clipboard popover anchored above the
     * shortcut bar.
     *
     * @param {St.Widget} anchorActor
     */
    openHistoryMenu(anchorActor) {
        if (this._destroyed || this._isRestricted())
            return;

        if (this._menu) {
            this.closePopups();
            return;
        }

        const clipboard = St.Clipboard.get_default();
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, currentText) => {
            if (this._destroyed || this._isRestricted())
                return;

            const normalizedCurrent = this._normalizeForTyping(currentText);
            if (currentText && currentText.trim().length > 0 &&
                currentText.length <= MAX_HISTORY_ITEM_CHARS) {
                const purpose = this._cb.getPurpose?.() ?? 0;
                const hints = this._cb.getContentHints?.() ?? 0;
                if (!isPasswordContext(purpose, hints))
                    this._recordItem(currentText);
            }

            const menu = new PopupMenu.PopupMenu(anchorActor, 0.5, St.Side.BOTTOM);
            menu.actor.add_style_class_name('padosk-clipboard-menu');

            const typeLabel = normalizedCurrent
                ? `Type clipboard: ${this._formatPreview(normalizedCurrent, 28)}`
                : 'Type clipboard (empty)';
            const typeItem = menu.addAction(typeLabel, () => {
                this.closePopups();
                if (!normalizedCurrent)
                    return;
                this._cb.onPlaySound?.('mod');
                this._typeWithOptionalConfirm(anchorActor, normalizedCurrent);
            });
            typeItem.can_focus = false;
            typeItem.reactive = Boolean(normalizedCurrent);

            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            if (this._history.length === 0) {
                const empty = new PopupMenu.PopupMenuItem('No clipboard history yet', {
                    reactive: false,
                });
                empty.can_focus = false;
                menu.addMenuItem(empty);
            } else {
                for (const itemText of this._history) {
                    const row = new PopupMenu.PopupBaseMenuItem({
                        can_focus: false,
                        style_class: 'padosk-clipboard-row',
                    });

                    const label = new St.Label({
                        text: this._formatPreview(itemText),
                        style_class: 'padosk-clipboard-item-label',
                        x_expand: true,
                        y_align: Clutter.ActorAlign.CENTER,
                    });
                    row.add_child(label);

                    const typeBtn = new St.Button({
                        label: 'Type',
                        style_class: 'padosk-clipboard-type-pill',
                        can_focus: false,
                        reactive: true,
                        y_align: Clutter.ActorAlign.CENTER,
                    });
                    const fireType = () => {
                        this.closePopups();
                        this._cb.onPlaySound?.('mod');
                        this._typeWithOptionalConfirm(anchorActor, itemText);
                    };
                    typeBtn.connect('button-release-event', () => {
                        fireType();
                        return Clutter.EVENT_STOP;
                    });
                    typeBtn.connect('touch-event', (_a, ev) => {
                        if (ev.type() === Clutter.EventType.TOUCH_END) {
                            fireType();
                            return Clutter.EVENT_STOP;
                        }
                        if (ev.type() === Clutter.EventType.TOUCH_BEGIN)
                            return Clutter.EVENT_STOP;
                        return Clutter.EVENT_PROPAGATE;
                    });
                    row.add_child(typeBtn);

                    row.connect('activate', () => {
                        this.closePopups();
                        this._cb.onPlaySound?.('mod');
                        this._cb.onNavigationAction?.();
                        clipboard.set_text(St.ClipboardType.CLIPBOARD, itemText);
                        this._keySynth.paste(this._cb.getPurpose?.() ?? 0);
                    });
                    menu.addMenuItem(row);
                }

                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

                const clearItem = menu.addAction('Clear clipboard history', () => {
                    this.clearHistory();
                    this.closePopups();
                });
                clearItem.can_focus = false;
            }

            this._attachMenuChrome(menu);
        });
    }
}
