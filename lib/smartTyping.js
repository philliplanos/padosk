import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    DOUBLE_TAP_SHIFT_MS,
    DOUBLE_TAP_SPACE_MS,
    isTerminalContext,
} from './constants.js';

const NO_SMART_TYPING_PURPOSES = new Set([
    Clutter.InputContentPurpose.DIGITS,
    Clutter.InputContentPurpose.NUMBER,
    Clutter.InputContentPurpose.PHONE,
    Clutter.InputContentPurpose.URL,
    Clutter.InputContentPurpose.EMAIL,
    Clutter.InputContentPurpose.PASSWORD,
    Clutter.InputContentPurpose.PIN,
    Clutter.InputContentPurpose.TERMINAL,
]);

const POST_SUGGESTION_PUNCT = new Set(['.', ',', '!', '?', ';', ':']);

/**
 * Smart iPadOS typing intelligence:
 *   1. Auto-capitalize at sentence start (field start, after Enter, after
 *      ". " / "! " / "? "), while staying out of terminals, URLs, emails, and passwords.
 *   2. Double-tap spacebar inserts ". " and arms auto-capitalization.
 *   3. Double-tap Shift locks Caps Lock (in addition to GNOME's long-press).
 *   4. QuickType live word predictions, high-confidence Auto-Correct on Space /
 *      punctuation, and Smart Post-Suggestion Punctuation.
 *   5. One-tap Backspace Undo for Auto-Correct, double-space period, and
 *      QuickPath swiped words.
 *   6. Auto-return from `?123` symbols layer to `ABC` after Space or Return.
 *   7. Smart Punctuation (`--` -> `—` em-dash).
 */
export class SmartTypingController {
    /**
     * @param {object} keyboard GNOME Shell Keyboard actor
     * @param {import('./keySynth.js').KeySynth} keySynth
     * @param {import('gi://Gio').default.Settings} settings
     * @param {import('./predictiveText.js').PredictiveTextEngine} predictor
     * @param {(suggestions: Array<object>) => void} onSuggestionsChanged
     */
    constructor(keyboard, keySynth, settings, predictor, onSuggestionsChanged) {
        this._keyboard = keyboard;
        this._keySynth = keySynth;
        this._settings = settings;
        this._predictor = predictor;
        this._onSuggestionsChanged = onSuggestionsChanged;

        this._lastChar = '';
        this._prevNonSpaceChar = '';
        this._currentWord = '';
        this._prevWord = '';
        this._isSentenceStart = true;

        this._lastSpaceTimeUs = 0;
        this._canDoubleSpacePeriod = false;
        this._lastShiftTapUs = 0;
        this._autoShifted = false;
        this._typedInSymbolsLayer = false;

        this._justAcceptedSuggestion = false;
        this._justSwipedWord = null; // {insertedText, altWords}
        this._lastAutoAction = null; // {type, insertedLen, originalText}

        this._pendingTimers = new Set();
    }

    destroy() {
        this._clearTimers();
    }

    getCurrentWord() {
        return this._currentWord ?? '';
    }

    _clearTimers() {
        for (const id of this._pendingTimers)
            GLib.source_remove(id);
        this._pendingTimers.clear();
    }

    _schedule(delayMs, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._pendingTimers.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._pendingTimers.add(id);
        return id;
    }

    resetForNewField() {
        this._clearTimers();
        this._lastChar = '';
        this._prevNonSpaceChar = '';
        this._currentWord = '';
        this._prevWord = '';
        this._isSentenceStart = true;
        this._lastSpaceTimeUs = 0;
        this._canDoubleSpacePeriod = false;
        this._lastShiftTapUs = 0;
        this._autoShifted = false;
        this._typedInSymbolsLayer = false;
        this._justAcceptedSuggestion = false;
        this._justSwipedWord = null;
        this._lastAutoAction = null;
    }

    isSmartTypingAllowed() {
        const purpose = this._keyboard._keyboardController?.purpose;
        if (NO_SMART_TYPING_PURPOSES.has(purpose))
            return false;
        if (isTerminalContext(global.display.focus_window, purpose))
            return false;
        return true;
    }

    _isAutoCapEnabled() {
        return this._settings.get_boolean('auto-capitalize') &&
            this.isSmartTypingAllowed();
    }

    _isDoubleSpaceEnabled() {
        return this._settings.get_boolean('double-space-period') &&
            this.isSmartTypingAllowed();
    }

    _isAutoCorrectEnabled() {
        return this._settings.get_boolean('enable-autocorrect') &&
            this.isSmartTypingAllowed();
    }

    _isPredictiveEnabled() {
        return this._settings.get_boolean('enable-predictive-text') &&
            this.isSmartTypingAllowed();
    }

    _isSmartPunctEnabled() {
        return this._settings.get_boolean('enable-smart-punctuation') &&
            this.isSmartTypingAllowed();
    }

    _isSymbolsLayerActive() {
        const page = this._keyboard._currentPage;
        if (!page || !this._keyboard._layers)
            return false;
        return page !== this._keyboard._layers['default'] &&
            page !== this._keyboard._layers['shift'];
    }

    _returnToLettersLayerIfNeeded() {
        if (!this._typedInSymbolsLayer)
            return;
        this._typedInSymbolsLayer = false;
        if (this._isSymbolsLayerActive() && this._keyboard._layers?.['default'])
            this._keyboard._setActiveLevel('default');
    }

    _engageAutoShift() {
        if (!this._isAutoCapEnabled())
            return;
        if (this._keyboard._latched)
            return;
        if (!this._keyboard._layers?.['shift'])
            return;
        if (this._keyboard._currentPage !== this._keyboard._layers['default'] &&
            this._keyboard._currentPage !== this._keyboard._layers['shift'])
            return;

        this._autoShifted = true;
        this._keyboard._setActiveLevel('shift');
    }

    /**
     * Replace `deleteChars` characters immediately before the cursor with
     * `replacement`, using Wayland text-input when available or KeySynth fallback.
     *
     * @param {number} deleteChars
     * @param {string} replacement
     * @param {() => void} [onDone]
     */
    _replaceBeforeCursor(deleteChars, replacement, onDone) {
        if (Main.inputMethod?.currentFocus) {
            if (deleteChars > 0)
                Main.inputMethod.delete_surrounding(-deleteChars, deleteChars);
            if (replacement)
                Main.inputMethod.commit(replacement);
            onDone?.();
            return;
        }

        for (let i = 0; i < deleteChars; i++)
            this._keySynth.backspace();

        if (!replacement) {
            onDone?.();
            return;
        }

        const delay = Math.min(90, 22 + deleteChars * 4);
        this._schedule(delay, () => {
            this._keyboard._keyboardController.commit(replacement, new Set())
                .then(() => onDone?.())
                .catch(console.error);
        });
    }

    _refreshSuggestions() {
        if (!this._isPredictiveEnabled() || !this._predictor) {
            this._onSuggestionsChanged?.([]);
            return;
        }

        // If user just swiped a QuickPath word, keep its alternates visible
        if (this._justSwipedWord && this._justSwipedWord.altWords.length > 0) {
            const chips = this._justSwipedWord.altWords.map((w, idx) => ({
                text: w,
                display: w,
                isAutocorrect: idx === 0,
                isLiteral: false,
                isSwipeSwap: true,
            }));
            this._onSuggestionsChanged?.(chips);
            return;
        }

        const suggestions = this._predictor.getSuggestions(
            this._currentWord, this._prevWord, this._isSentenceStart);
        this._onSuggestionsChanged?.(suggestions);
    }

    _syncFromSurrounding() {
        const [text, cursor] = this._getSurroundingSafe();
        if (text === null)
            return false;

        const before = text.slice(0, Math.max(0, cursor));
        this._isSentenceStart = this._shouldCapBeforeCursor(text, cursor);

        const wordMatch = before.match(/([A-Za-z']+)$/);
        if (wordMatch) {
            this._currentWord = wordMatch[1];
            const prior = before.slice(0, before.length - this._currentWord.length).trimEnd();
            const prevMatch = prior.match(/([A-Za-z']+)$/);
            this._prevWord = prevMatch ? prevMatch[1] : '';
            this._lastChar = this._currentWord.slice(-1);
        } else {
            this._currentWord = '';
            const trimmed = before.trimEnd();
            const prevMatch = trimmed.match(/([A-Za-z']+)$/);
            this._prevWord = prevMatch ? prevMatch[1] : '';
            this._lastChar = before.slice(-1) ?? '';
        }
        return true;
    }

    /**
     * Called when the keyboard opens or focus moves to a new text field.
     */
    onKeyboardOpened() {
        this.resetForNewField();
        if (!this._isAutoCapEnabled()) {
            if (!this._keyboard._latched &&
                this._keyboard._currentPage === this._keyboard._layers?.['shift'])
                this._keyboard._setActiveLevel('default');
            this._refreshSuggestions();
            return;
        }

        const synced = this._syncFromSurrounding();
        if (synced) {
            if (this._isSentenceStart)
                this._engageAutoShift();
        } else {
            this._isSentenceStart = true;
            this._engageAutoShift();
        }

        this._refreshSuggestions();
    }

    /**
     * Called when user moves cursor via arrows/trackpad or invokes Undo/Cut/Paste.
     */
    onNavigationAction() {
        this._canDoubleSpacePeriod = false;
        this._lastSpaceTimeUs = 0;
        this._justAcceptedSuggestion = false;
        this._justSwipedWord = null;
        this._lastAutoAction = null;

        if (!this._syncFromSurrounding()) {
            this._currentWord = '';
            this._lastChar = '';
        }
        this._refreshSuggestions();
    }

    _getSurroundingSafe() {
        try {
            if (!Main.inputMethod?.currentFocus)
                return [null, 0];
            const res = Main.inputMethod.getSurroundingText();
            if (!res || res[0] === null || res[0] === undefined)
                return [null, 0];
            return [res[0], res[1] ?? 0];
        } catch {
            return [null, 0];
        }
    }

    _shouldCapBeforeCursor(text, cursor) {
        if (!text || cursor <= 0)
            return true;
        const before = text.slice(0, cursor);
        if (before.trim().length === 0)
            return true;
        return /(?:[.!?]\s+|\n)$/.test(before);
    }

    /**
     * Intercept Shift key taps to support double-tap for Caps Lock.
     *
     * @param {object} keySpec Original layout key spec
     * @returns {boolean} true if handled (suppresses default levelSwitch)
     */
    handleShiftTap(keySpec) {
        if (!this._settings.get_boolean('double-tap-shift-caps'))
            return false;

        const nowUs = GLib.get_monotonic_time();
        const isShiftLayer = this._keyboard._currentPage === this._keyboard._layers?.['shift'];
        const isLatched = this._keyboard._latched;

        // Case 1: Currently in unlatched shift layer (user just tapped Shift)
        if (isShiftLayer && !isLatched) {
            if (!this._autoShifted &&
                (nowUs - this._lastShiftTapUs) <= DOUBLE_TAP_SHIFT_MS * 1000) {
                // Double-tap Shift -> engage Caps Lock!
                this._lastShiftTapUs = 0;
                this._autoShifted = false;
                this._keyboard._setActiveLevel('shift');
                this._keyboard._setLatched(true);
                return true;
            }
            // Normal tap out of shift -> back to default
            this._lastShiftTapUs = 0;
            this._autoShifted = false;
            return false;
        }

        // Case 2: Currently in Caps Lock -> tap turns it off
        if (isShiftLayer && isLatched) {
            this._lastShiftTapUs = 0;
            this._autoShifted = false;
            this._keyboard._setLatched(false);
            this._keyboard._setActiveLevel('default');
            return true;
        }

        // Case 3: Entering shift from default layer
        if (keySpec.level === 'shift') {
            this._lastShiftTapUs = nowUs;
            this._autoShifted = false;
            return false;
        }

        return false;
    }

    /**
     * Intercept spacebar commits for:
     *   - Double-tap space -> ". "
     *   - High-confidence Auto-Correct on Space
     *   - Auto-return from `?123` symbols layer to `ABC`
     *
     * @returns {boolean} true if handled internally (skip normal space commit)
     */
    handleSpaceCommit() {
        const nowUs = GLib.get_monotonic_time();
        const elapsedMs = (nowUs - this._lastSpaceTimeUs) / 1000;
        this._justAcceptedSuggestion = false;
        this._justSwipedWord = null;

        // Auto-return from ?123 to ABC on Space (iPadOS behavior)
        this._returnToLettersLayerIfNeeded();

        // 1. Double-tap space -> ". "
        if (this._isDoubleSpaceEnabled() &&
            this._canDoubleSpacePeriod &&
            elapsedMs > 0 &&
            elapsedMs <= DOUBLE_TAP_SPACE_MS) {
            this._canDoubleSpacePeriod = false;
            this._lastSpaceTimeUs = 0;
            this._lastChar = ' ';
            this._prevNonSpaceChar = '.';
            this._currentWord = '';
            this._isSentenceStart = true;

            this._lastAutoAction = {
                type: 'double-space-period',
                insertedLen: 2, // ". "
                originalText: ' ',
            };

            this._replaceBeforeCursor(1, '. ', () => {
                this._engageAutoShift();
                this._refreshSuggestions();
            });
            return true;
        }

        // 2. High-confidence Auto-Correct before inserting space
        if (this._isAutoCorrectEnabled() && this._currentWord) {
            const origWord = this._currentWord;
            const corrected = this._predictor?.getAutoCorrection(origWord);
            if (corrected && corrected !== origWord) {
                this._predictor.learnWord(corrected);
                this._prevWord = corrected;
                this._currentWord = '';
                this._lastChar = ' ';
                this._canDoubleSpacePeriod = true;
                this._lastSpaceTimeUs = nowUs;
                this._isSentenceStart = false;

                this._lastAutoAction = {
                    type: 'autocorrect',
                    insertedLen: corrected.length + 1,
                    originalText: `${origWord} `,
                };

                this._replaceBeforeCursor(origWord.length, `${corrected} `, () => {
                    this._refreshSuggestions();
                });
                return true;
            }
        }

        // 3. Normal space
        if (this._currentWord) {
            this._predictor?.learnWord(this._currentWord);
            this._prevWord = this._currentWord;
            this._currentWord = '';
        }

        const wasWordChar = /[A-Za-z0-9)"'\]\u00C0-\u024F]/.test(this._lastChar);
        this._canDoubleSpacePeriod = wasWordChar;
        this._lastSpaceTimeUs = nowUs;
        this._lastAutoAction = null;

        const endedSentence = /[.!?]/.test(this._lastChar);
        this._lastChar = ' ';
        this._isSentenceStart = endedSentence;

        if (endedSentence)
            this._engageAutoShift();

        this._refreshSuggestions();
        return false;
    }

    /**
     * Intercept non-space character commits before GNOME sends them, for:
     *   - Smart post-suggestion punctuation (remove extra space before . , ! ? ; :)
     *   - Smart em-dash (`--` -> `—`)
     *   - Auto-correct before punctuation (e.g., `dont,` -> `don't,`)
     *
     * @param {string} str
     * @returns {boolean} true if handled internally (skip default commit)
     */
    handlePreCharacterCommit(str) {
        if (!str || str === ' ')
            return false;

        // 1. Smart post-suggestion punctuation: "hello " + "." -> "hello."
        if (this._justAcceptedSuggestion &&
            str.length === 1 &&
            POST_SUGGESTION_PUNCT.has(str)) {
            this._justAcceptedSuggestion = false;
            this._lastAutoAction = null;
            this._lastChar = str;
            this._prevNonSpaceChar = str;
            this._currentWord = '';
            this._isSentenceStart = /[.!?]/.test(str);
            this._replaceBeforeCursor(1, str, () => {
                this._refreshSuggestions();
            });
            return true;
        }

        // 2. Smart em-dash: "--" -> "—"
        if (this._isSmartPunctEnabled() && str === '-' && this._lastChar === '-') {
            this._lastChar = '—';
            this._prevNonSpaceChar = '—';
            this._currentWord = '';
            this._lastAutoAction = {
                type: 'em-dash',
                insertedLen: 1,
                originalText: '--',
            };
            this._replaceBeforeCursor(1, '—', () => this._refreshSuggestions());
            return true;
        }

        // 3. Auto-correct right before sentence punctuation (e.g. "dont," -> "don't,")
        if (this._isAutoCorrectEnabled() &&
            str.length === 1 &&
            POST_SUGGESTION_PUNCT.has(str) &&
            this._currentWord) {
            const origWord = this._currentWord;
            const corrected = this._predictor?.getAutoCorrection(origWord);
            if (corrected && corrected !== origWord) {
                this._predictor.learnWord(corrected);
                this._prevWord = corrected;
                this._currentWord = '';
                this._lastChar = str;
                this._prevNonSpaceChar = str;
                this._isSentenceStart = false;
                this._lastAutoAction = {
                    type: 'autocorrect',
                    insertedLen: corrected.length + 1,
                    originalText: `${origWord}${str}`,
                };
                this._replaceBeforeCursor(origWord.length, `${corrected}${str}`, () => {
                    this._refreshSuggestions();
                });
                return true;
            }
        }

        return false;
    }

    /**
     * Notify after any non-space character is committed.
     *
     * @param {string} str Committed text
     */
    onCharacterCommitted(str) {
        if (!str || str === ' ')
            return;

        this._canDoubleSpacePeriod = false;
        this._lastSpaceTimeUs = 0;
        this._justAcceptedSuggestion = false;
        this._justSwipedWord = null;
        this._lastAutoAction = null;

        if (this._isSymbolsLayerActive())
            this._typedInSymbolsLayer = true;

        this._lastChar = str.slice(-1);
        this._prevNonSpaceChar = this._lastChar;
        this._autoShifted = false;

        if (/^[A-Za-z']+$/.test(str)) {
            this._currentWord += str;
            this._isSentenceStart = false;
        } else {
            if (this._currentWord) {
                this._predictor?.learnWord(this._currentWord);
                this._prevWord = this._currentWord;
            }
            this._currentWord = '';
            this._isSentenceStart = false;
        }

        // Release one-shot shift after typing a character.
        if (!this._keyboard._latched &&
            this._keyboard._currentPage === this._keyboard._layers?.['shift']) {
            this._keyboard._setActiveLevel('default');
        }

        this._refreshSuggestions();
    }

    /**
     * Handle one-tap Backspace Undo for auto-correct / double-space period /
     * QuickPath swiped word.
     *
     * @returns {boolean} true if Backspace was handled by reverting the auto action
     */
    handleSmartBackspace() {
        if (!this._lastAutoAction)
            return false;

        const action = this._lastAutoAction;
        this._lastAutoAction = null;
        this._justSwipedWord = null;
        this._justAcceptedSuggestion = false;

        if (action.type === 'quickpath') {
            // Delete the entire swiped word (+ auto-prepended space if any) in 1 tap!
            this._currentWord = '';
            this._lastChar = '';
            this._replaceBeforeCursor(action.insertedLen, '', () => {
                this._refreshSuggestions();
            });
            return true;
        }

        // Revert auto-correct / double-space period / em-dash back to original text
        this._replaceBeforeCursor(action.insertedLen, action.originalText, () => {
            this._lastChar = action.originalText.slice(-1);
            this._currentWord = '';
            this._refreshSuggestions();
        });
        return true;
    }

    /**
     * Delete the previous word immediately (used by swipe-left on Backspace).
     */
    deletePreviousWord() {
        this._lastAutoAction = null;
        this._justSwipedWord = null;
        this._justAcceptedSuggestion = false;

        if (Main.inputMethod?.currentFocus) {
            const [text, cursor] = this._getSurroundingSafe();
            if (text && cursor > 0) {
                const before = text.slice(0, cursor);
                const m = before.match(/(\s*\S+\s*)$/);
                const delLen = m ? m[1].length : 1;
                Main.inputMethod.delete_surrounding(-delLen, delLen);
                this._syncFromSurrounding();
                this._refreshSuggestions();
                return;
            }
        }

        // Fallback: Ctrl+BackSpace deletes previous word in GTK, Qt, Firefox, Electron, and terminals
        this._keySynth.tapChord([Clutter.KEY_Control_L], Clutter.KEY_BackSpace);
        this._currentWord = '';
        this._lastChar = '';
        this._refreshSuggestions();
    }

    /**
     * Apply a QuickType suggestion chip tapped by the user.
     *
     * @param {{text: string, isSwipeSwap?: boolean}} item
     */
    applySuggestion(item) {
        if (!item?.text)
            return;

        this._canDoubleSpacePeriod = false;
        this._lastSpaceTimeUs = 0;

        // Swapping an alternate word right after a QuickPath swipe
        if (item.isSwipeSwap && this._justSwipedWord) {
            const prevInserted = this._justSwipedWord.insertedText;
            const hasLeadingSpace = prevInserted.startsWith(' ');
            const replacement = (hasLeadingSpace ? ' ' : '') + item.text;
            this._justSwipedWord.insertedText = replacement;
            this._lastAutoAction = {
                type: 'quickpath',
                insertedLen: replacement.length,
                originalText: '',
            };
            this._prevWord = item.text;
            this._predictor?.learnWord(item.text);
            this._replaceBeforeCursor(prevInserted.length, replacement, () => {
                this._refreshSuggestions();
            });
            return;
        }

        const replaceLen = this._currentWord.length;
        const word = item.text;
        this._predictor?.learnWord(word);

        this._prevWord = word;
        this._currentWord = '';
        this._lastChar = ' ';
        this._isSentenceStart = false;
        this._justSwipedWord = null;
        this._justAcceptedSuggestion = true;
        this._lastAutoAction = null;

        // Release one-shot shift
        if (!this._keyboard._latched &&
            this._keyboard._currentPage === this._keyboard._layers?.['shift'])
            this._keyboard._setActiveLevel('default');

        this._replaceBeforeCursor(replaceLen, `${word} `, () => {
            this._refreshSuggestions();
        });
    }

    /**
     * Commit the top matched QuickPath swiped word and display alternates
     * in the QuickType bar for 1-tap replacement.
     *
     * @param {string[]} words Ranked matches from QuickPathController
     */
    commitSwipedWords(words) {
        if (!words || words.length === 0)
            return;

        const isShift = this._keyboard._latched ||
            this._keyboard._currentPage === this._keyboard._layers?.['shift'];

        const casedWords = words.map(w => {
            if (this._keyboard._latched)
                return w.toUpperCase();
            if (isShift || this._isSentenceStart)
                return w[0].toUpperCase() + w.slice(1);
            return w;
        });

        const top = casedWords[0];
        const needsLeadingSpace = this._lastChar &&
            !/[\s(\[{"'\/\-]/.test(this._lastChar);
        const insertedText = (needsLeadingSpace ? ' ' : '') + top;

        this._predictor?.learnWord(top);
        this._prevWord = top;
        this._currentWord = '';
        this._lastChar = top.slice(-1);
        this._prevNonSpaceChar = this._lastChar;
        this._isSentenceStart = false;
        this._canDoubleSpacePeriod = true;
        this._lastSpaceTimeUs = 0;
        this._justAcceptedSuggestion = false;

        this._justSwipedWord = {
            insertedText,
            altWords: casedWords,
        };
        this._lastAutoAction = {
            type: 'quickpath',
            insertedLen: insertedText.length,
            originalText: '',
        };

        if (!this._keyboard._latched &&
            this._keyboard._currentPage === this._keyboard._layers?.['shift'])
            this._keyboard._setActiveLevel('default');

        this._replaceBeforeCursor(0, insertedText, () => {
            this._refreshSuggestions();
        });
    }

    /**
     * Notify when a non-character keyval (Return, BackSpace, etc.) is sent.
     *
     * @param {number} keyval Clutter keysym
     */
    onKeyvalSent(keyval) {
        this._canDoubleSpacePeriod = false;
        this._lastSpaceTimeUs = 0;
        this._justAcceptedSuggestion = false;
        this._justSwipedWord = null;
        this._lastAutoAction = null;

        if (keyval === Clutter.KEY_Return || keyval === Clutter.KEY_KP_Enter) {
            this._returnToLettersLayerIfNeeded();
            if (this._currentWord) {
                this._predictor?.learnWord(this._currentWord);
                this._prevWord = this._currentWord;
            }
            this._currentWord = '';
            this._lastChar = '\n';
            this._isSentenceStart = true;
            this._engageAutoShift();
            this._refreshSuggestions();
        } else if (keyval === Clutter.KEY_BackSpace) {
            if (this._currentWord.length > 0) {
                this._currentWord = this._currentWord.slice(0, -1);
                this._lastChar = this._currentWord.slice(-1) ?? '';
            } else {
                this._lastChar = '';
                this._syncFromSurrounding();
            }
            this._refreshSuggestions();
        }
    }
}
