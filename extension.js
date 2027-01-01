import Clutter from 'gi://Clutter';

import {
    IPADOS_EXTENDED_KEYS,
    NUMBER_ROW_KEYS,
    PERIOD_SUBKEYS_TEXT,
    PERIOD_SUBKEYS_URL,
    getBoolSetting,
} from './lib/constants.js';
import {
    ACCENT_RETURN_PURPOSES,
    KeyboardEnhancer,
    NUMROW_SKIP_PURPOSES,
} from './lib/keyboardEnhancer.js';
import {AndroidBridgeController} from './lib/androidBridge.js';
import {AutoPopupController} from './lib/autoPopup.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {InputMethod} from 'resource:///org/gnome/shell/misc/inputMethod.js';
import {
    Keyboard,
    KeyboardManager,
} from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {PadOskPanelIndicator} from './lib/panelIndicator.js';

export default class PadOskExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._injectionManager = new InjectionManager();
        this._enhancers = new WeakMap();
        this._activeEnhancer = null;
        this._panelIndicator = null;
        this._androidBridge = null;

        this._panelSettingId = this._settings.connect(
            'changed::show-panel-indicator', () => this._syncPanelIndicator());
        this._sessionModeId = Main.sessionMode.connect(
            'updated', () => this._syncSessionMode());

        this._patchPrototypes();

        this._autoPopup = new AutoPopupController(this._settings);
        this._syncSessionMode();

        if (Main.keyboard?._keyboard) {
            this._attachToKeyboard(Main.keyboard._keyboard);
            Main.keyboard._keyboard._updateKeys();
            Main.keyboard._keyboard._relayout();
            if (Main.keyboard._keyboard._keyboardVisible)
                this._activeEnhancer?._applyImmediatePosition();
        }
    }

    disable() {
        if (this._sessionModeId) {
            Main.sessionMode.disconnect(this._sessionModeId);
            this._sessionModeId = 0;
        }
        if (this._panelSettingId) {
            this._settings?.disconnect(this._panelSettingId);
            this._panelSettingId = 0;
        }
        this._androidBridge?.destroy();
        this._androidBridge = null;

        this._autoPopup?.destroy();
        this._autoPopup = null;

        this._destroyPanelIndicator();

        this._injectionManager.clear();
        this._injectionManager = null;

        const existingKb = Main.keyboard?._keyboard ?? null;
        if (this._activeEnhancer) {
            this._activeEnhancer.destroy(false);
            this._activeEnhancer = null;
        }
        this._enhancers = null;

        if (existingKb) {
            try {
                existingKb._updateKeys();
                existingKb._relayout();
                if (existingKb._keyboardVisible) {
                    existingKb.translation_x = 0;
                    existingKb.translation_y = -existingKb.height;
                }
            } catch (e) {
                console.error('PadOSK: Error restoring stock keyboard:', e);
            }
        }

        this._settings = null;
    }

    _isRestrictedSession() {
        return Main.sessionMode.isLocked || Main.sessionMode.isGreeter;
    }

    _syncSessionMode() {
        const restricted = this._isRestrictedSession();
        this._syncPanelIndicator();

        if (restricted) {
            if (this._androidBridge) {
                this._androidBridge.destroy();
                this._androidBridge = null;
            }
        } else if (!this._androidBridge && this._settings) {
            this._androidBridge = new AndroidBridgeController(this._settings, this._autoPopup);
        }

        this._activeEnhancer?.onSessionModeChanged(restricted);
    }

    _syncPanelIndicator() {
        // Never mount the top-bar indicator (which exposes user preferences)
        // on the lock screen or GDM greeter.
        if (this._isRestrictedSession()) {
            this._destroyPanelIndicator();
            return;
        }
        const show = getBoolSetting(this._settings, 'show-panel-indicator', true);
        if (show && !this._panelIndicator) {
            this._panelIndicator = new PadOskPanelIndicator(
                this._settings, () => this.openPreferences());
            Main.panel.addToStatusArea('padosk-indicator', this._panelIndicator, 0, 'right');
        } else if (!show && this._panelIndicator) {
            this._destroyPanelIndicator();
        }
    }

    _destroyPanelIndicator() {
        if (this._panelIndicator) {
            this._panelIndicator.destroy();
            this._panelIndicator = null;
        }
    }

    _attachToKeyboard(kb) {
        if (!kb || this._enhancers.has(kb))
            return this._enhancers?.get(kb) ?? null;

        if (this._activeEnhancer)
            this._activeEnhancer.destroy(true);

        const enhancer = new KeyboardEnhancer(
            kb, this._settings, this.path, () => this.openPreferences());
        this._enhancers.set(kb, enhancer);
        this._activeEnhancer = enhancer;
        return enhancer;
    }

    _getEnhancer(kb) {
        if (!kb || !this._enhancers)
            return null;
        return this._enhancers.get(kb) ?? this._attachToKeyboard(kb);
    }

    _patchPrototypes() {
        const ext = this;

        this._injectionManager.overrideMethod(
            InputMethod.prototype,
            'update',
            origMethod => {
                return function (...args) {
                    const ret = origMethod.apply(this, args);
                    ext._autoPopup?.notifyInputMethodUpdate();
                    return ret;
                };
            });

        this._injectionManager.overrideMethod(
            KeyboardManager.prototype,
            '_syncEnabled',
            origMethod => {
                return function (...args) {
                    const prevKb = this._keyboard;
                    const ret = origMethod.apply(this, args);
                    if (this._keyboard && this._keyboard !== prevKb) {
                        ext._attachToKeyboard(this._keyboard);
                        this._keyboard._updateKeys();
                        this._keyboard._relayout();
                    }
                    return ret;
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_addRowKeys',
            origMethod => {
                return function (keys, layout, emojiVisible) {
                    const enhancer = ext._getEnhancer(this);
                    if (!enhancer)
                        return origMethod.call(this, keys, layout, emojiVisible);

                    const purpose = this._keyboardController?.purpose;
                    const wantNumRow = ext._settings.get_boolean('show-number-row') &&
                        !NUMROW_SKIP_PURPOSES.has(purpose) &&
                        (layout.mode === 'default' || layout.mode === 'latched');

                    if (wantNumRow && !layout._padoskNumRowInserted) {
                        layout._padoskNumRowInserted = true;
                        const numSpecs = NUMBER_ROW_KEYS.map(k => {
                            const extras = IPADOS_EXTENDED_KEYS[k.strings[0]] ?? [];
                            return {
                                ...k,
                                strings: [...k.strings, ...extras],
                                _padoskCommitString: k.strings[0],
                                _padoskEffectiveWidth: k.width ?? 1,
                            };
                        });
                        const beforeNum = layout.get_n_children();
                        origMethod.call(this, numSpecs, layout, emojiVisible);
                        enhancer.onRowKeysAdded(numSpecs, layout, beforeNum);
                        layout.appendRow();
                    }

                    const isUrlOrEmail = ACCENT_RETURN_PURPOSES.has(purpose);
                    for (let i = 0; i < keys.length; i++) {
                        const s = keys[i].strings;
                        if (Array.isArray(s) && s.length > 0) {
                            if (s[0] === '.') {
                                const curated = isUrlOrEmail
                                    ? PERIOD_SUBKEYS_URL
                                    : PERIOD_SUBKEYS_TEXT;
                                keys[i].strings = ['.', ...curated];
                                continue;
                            }
                            const extras = IPADOS_EXTENDED_KEYS[s[0]];
                            if (extras) {
                                for (const ex of extras) {
                                    if (!s.includes(ex))
                                        s.push(ex);
                                }
                            }
                        }
                    }

                    const snapshot = keys.map(k => ({
                        ...k,
                        _padoskCommitString: k.strings?.[0] ?? null,
                        _padoskEffectiveWidth: k.width ?? 1,
                    }));

                    const beforeCount = layout.get_n_children();
                    const ret = origMethod.call(this, keys, layout, emojiVisible);

                    for (let i = 0; i < keys.length; i++)
                        snapshot[i]._padoskEffectiveWidth = keys[i].width ?? 1;

                    enhancer.onRowKeysAdded(snapshot, layout, beforeCount);
                    return ret;
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_updateLayout',
            origMethod => {
                return function (groupName, purpose) {
                    const ret = origMethod.call(this, groupName, purpose);
                    const enhancer = ext._getEnhancer(this);
                    enhancer?.maybeApplySplitLayout();
                    return ret;
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_setActiveLevel',
            origMethod => {
                return function (activeLevel) {
                    const ret = origMethod.call(this, activeLevel);
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer) {
                        enhancer.onActiveLevelChanged();
                        enhancer.relayout();
                        enhancer.syncShiftVisualState();
                        if (enhancer.getMode() === 'floating')
                            this._emojiSelection?.setRatio(6, 4);
                        else
                            this._emojiSelection?.setRatio(10, 4);
                    }
                    return ret;
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_setLatched',
            origMethod => {
                return function (latched) {
                    const ret = origMethod.call(this, latched);
                    ext._getEnhancer(this)?.syncShiftVisualState();
                    return ret;
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_relayout',
            origMethod => {
                return function () {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer)
                        enhancer.relayout();
                    else
                        origMethod.call(this);
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_animateShow',
            origMethod => {
                return function () {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer)
                        enhancer.animateShow();
                    else
                        origMethod.call(this);
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_animateShowComplete',
            origMethod => {
                return function () {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer)
                        enhancer.animateShowComplete();
                    else
                        origMethod.call(this);
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_animateHide',
            origMethod => {
                return function () {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer)
                        enhancer.animateHide();
                    else
                        origMethod.call(this);
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            'setCursorLocation',
            origMethod => {
                return function (window, x, y, w, h) {
                    const enhancer = ext._getEnhancer(this);
                    if (enhancer && getBoolSetting(ext._settings, 'smart-window-lift', true))
                        enhancer.onCursorLocation(window, x, y, w, h);
                    else
                        origMethod.call(this, window, x, y, w, h);
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            '_updateLevelFromHints',
            origMethod => {
                return function (userInputHappened) {
                    const enhancer = ext._getEnhancer(this);
                    // Cursor and content-hint changes must not leave a manually
                    // selected numbers/symbols layer.
                    if (enhancer && this._keyboardVisible && enhancer.isSymbolsLayerActive())
                        return;
                    if (enhancer && ext._settings.get_boolean('auto-capitalize')) {
                        if (this._latched)
                            return;
                        if ((this._contentHint & Clutter.InputContentHintFlags.LOWERCASE) !== 0) {
                            this._setActiveLevel('default');
                            return;
                        }
                        if ((this._contentHint & Clutter.InputContentHintFlags.UPPERCASE) !== 0 &&
                            this._layers?.['shift']) {
                            this._setActiveLevel('shift');
                            return;
                        }
                        return;
                    }
                    return origMethod.call(this, userInputHappened);
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            'addSuggestion',
            origMethod => {
                return function (text, callback) {
                    const ret = origMethod.call(this, text, callback);
                    ext._getEnhancer(this)?.onSuggestionsChanged();
                    return ret;
                };
            });

        this._injectionManager.overrideMethod(
            Keyboard.prototype,
            'resetSuggestions',
            origMethod => {
                return function () {
                    const ret = origMethod.call(this, ...arguments);
                    ext._getEnhancer(this)?.onSuggestionsChanged();
                    return ret;
                };
            });
    }
}
