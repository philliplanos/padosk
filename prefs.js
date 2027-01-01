import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class PadOskPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'PadOSK',
            icon_name: 'input-keyboard-symbolic',
        });
        window.add(page);

        // --- Layout & Appearance ---
        const layoutGroup = new Adw.PreferencesGroup({
            title: 'Layout & Appearance',
            description: 'Configure keyboard geometry, mode, visual theme, and feedback.',
        });
        page.add(layoutGroup);

        const modeModel = new Gtk.StringList({
            strings: ['Docked (Full Width)', 'Split (Landscape)', 'Floating (One-Hand)'],
        });
        const modeKeys = ['docked', 'split', 'floating'];
        const modeRow = new Adw.ComboRow({
            title: 'Keyboard Mode',
            subtitle: 'Switch anytime via the shortcut bar, pinch gestures, or long-pressing Dismiss',
            model: modeModel,
            selected: Math.max(0, modeKeys.indexOf(settings.get_string('layout-mode'))),
        });
        modeRow.connect('notify::selected', () => {
            settings.set_string('layout-mode', modeKeys[modeRow.selected] ?? 'docked');
        });
        layoutGroup.add(modeRow);

        const themeModel = new Gtk.StringList({
            strings: ['Automatic (Follow System)', 'Light', 'Dark'],
        });
        const themeKeys = ['auto', 'light', 'dark'];
        const themeRow = new Adw.ComboRow({
            title: 'Theme Style',
            subtitle: 'Matches system Light / Dark color scheme automatically',
            model: themeModel,
            selected: Math.max(0, themeKeys.indexOf(settings.get_string('theme-style'))),
        });
        themeRow.connect('notify::selected', () => {
            settings.set_string('theme-style', themeKeys[themeRow.selected] ?? 'auto');
        });
        layoutGroup.add(themeRow);

        this._addSwitch(layoutGroup, settings, 'show-panel-indicator',
            'Top Bar Keyboard Button',
            'Show a keyboard icon in the top menu bar to toggle the on-screen keyboard with one tap');

        this._addSwitch(layoutGroup, settings, 'show-shortcut-bar',
            'Shortcut & QuickType Bar',
            'Show Undo, Redo, Cut, Copy, Paste, QuickType suggestions, Esc, Tab, and arrow keys above the keyboard');

        this._addSwitch(layoutGroup, settings, 'show-number-row',
            'Dedicated Number Row',
            'Display a 1–0 number row above the top letter row');

        this._addSwitch(layoutGroup, settings, 'enable-key-popups',
            'Keycap Pop-Up Previews',
            'Show an enlarged preview bubble above pressed keys so your finger never hides the letter');

        this._addSwitch(layoutGroup, settings, 'enable-key-clicks',
            'Subtle Key Click Sounds',
            'Play crisp iPadOS-inspired acoustic clicks when tapping keys');

        const floatWidthRow = new Adw.SpinRow({
            title: 'Floating Keyboard Width',
            subtitle: 'Width in logical pixels when in Floating (mini) mode',
            adjustment: new Gtk.Adjustment({
                lower: 440,
                upper: 740,
                step_increment: 10,
                page_increment: 20,
                value: settings.get_int('floating-width'),
            }),
        });
        settings.bind('floating-width', floatWidthRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        layoutGroup.add(floatWidthRow);

        // --- Gestures & Trackpad ---
        const gestureGroup = new Adw.PreferencesGroup({
            title: 'Touch Gestures & Trackpad',
            description: 'iPadOS-style swipe typing, flick keys, pinch modes, and cursor navigation.',
        });
        page.add(gestureGroup);

        this._addSwitch(gestureGroup, settings, 'enable-quickpath',
            'Slide to Type (QuickPath)',
            'Glide your finger across letter keys to type whole words with a glowing trail');

        this._addSwitch(gestureGroup, settings, 'enable-flick-keys',
            'Swipe-Down Flick Keys',
            'Swipe downward on a key to type its secondary number or symbol');

        this._addSwitch(gestureGroup, settings, 'enable-pinch-gestures',
            'Two-Finger Pinch to Float / Split',
            'Pinch inward on Docked to float (or merge Split); spread outward to dock or split');

        this._addSwitch(gestureGroup, settings, 'enable-trackpad',
            'Spacebar & Two-Finger Trackpad',
            'Long-press the spacebar or drag with two fingers to move the cursor; combine with Shift or a second finger to select');

        const sensRow = new Adw.SpinRow({
            title: 'Trackpad Step Size',
            subtitle: 'Logical pixels per cursor step (lower = faster)',
            adjustment: new Gtk.Adjustment({
                lower: 8,
                upper: 36,
                step_increment: 1,
                page_increment: 4,
                value: settings.get_int('trackpad-sensitivity'),
            }),
        });
        settings.bind('trackpad-sensitivity', sensRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        gestureGroup.add(sensRow);

        // --- Smart Typing & Viewport ---
        const typingGroup = new Adw.PreferencesGroup({
            title: 'QuickType, Smart Typing & Window Handling',
            description: 'Predictive text, auto-correct, smart punctuation, and viewport management.',
        });
        page.add(typingGroup);

        this._addSwitch(typingGroup, settings, 'enable-predictive-text',
            'QuickType Predictive Text',
            'Show live word completions and next-word predictions in the top bar');

        this._addSwitch(typingGroup, settings, 'enable-autocorrect',
            'Smart Auto-Correct',
            'Automatically fix common typos and contractions on Space or punctuation (tap Backspace to undo)');

        this._addSwitch(typingGroup, settings, 'auto-capitalize',
            'Auto-Capitalize Sentences',
            'Engage Shift automatically at the start of sentences (disabled in terminals, URLs, and passwords)');

        this._addSwitch(typingGroup, settings, 'double-space-period',
            'Double-Tap Space for Period',
            'Tapping Space twice quickly inserts a period and a space (tap Backspace to undo)');

        this._addSwitch(typingGroup, settings, 'double-tap-shift-caps',
            'Double-Tap Shift for Caps Lock',
            'Tap Shift twice quickly to lock uppercase mode');

        this._addSwitch(typingGroup, settings, 'enable-smart-punctuation',
            'Smart Punctuation',
            'Convert -- to em-dash (—) and trim extra space before punctuation after suggestions');

        this._addSwitch(typingGroup, settings, 'smart-window-lift',
            'Keep Focused Input Visible',
            'Automatically lift active windows (including maximized windows) so the keyboard never covers your text field');
    }

    _addSwitch(group, settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({
            title,
            subtitle,
        });
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
        return row;
    }
}
