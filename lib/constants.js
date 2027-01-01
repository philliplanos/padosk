// PadOSK constants, flick keymaps, extended subkeys, and terminal detection.
import Clutter from 'gi://Clutter';

export const FLICK_THRESHOLD_LOGICAL_PX = 24;
export const TWO_FINGER_DRAG_THRESHOLD_PX = 24;
export const DOUBLE_TAP_SPACE_MS = 400;
export const DOUBLE_TAP_SHIFT_MS = 350;
export const ARROW_REPEAT_DELAY_MS = 340;
export const ARROW_REPEAT_INTERVAL_MS = 55;
export const BACKSPACE_SWIPE_LEFT_LOGICAL_PX = 36;
export const BACKSPACE_FAST_WORD_DELETE_THRESHOLD = 10;
export const FLOATING_MIN_HEIGHT_PX = 300;
export const FLOATING_MAX_HEIGHT_PX = 460;

// Flick-down secondary characters when the dedicated number row is OFF
// (classic iPadOS layout: digits on the top QWERTY row).
export const FLICK_MAP_NO_NUMROW = {
    // Top row -> digits
    'q': '1', 'w': '2', 'e': '3', 'r': '4', 't': '5',
    'y': '6', 'u': '7', 'i': '8', 'o': '9', 'p': '0',
    'Q': '1', 'W': '2', 'E': '3', 'R': '4', 'T': '5',
    'Y': '6', 'U': '7', 'I': '8', 'O': '9', 'P': '0',
    // Home row -> common symbols
    'a': '@', 's': '#', 'd': '$', 'f': '&', 'g': '*',
    'h': '(', 'j': ')', 'k': "'", 'l': '"',
    'A': '@', 'S': '#', 'D': '$', 'F': '&', 'G': '*',
    'H': '(', 'J': ')', 'K': "'", 'L': '"',
    // Bottom row -> punctuation & math
    'z': '%', 'x': '-', 'c': '+', 'v': '=', 'b': '/',
    'n': ';', 'm': ':', ',': '!', '.': '?',
    'Z': '%', 'X': '-', 'C': '+', 'V': '=', 'B': '/',
    'N': ';', 'M': ':',
};

// Flick-down secondary characters when the dedicated number row is ON
// (number row gets shifted symbols; QWERTY top row gets brackets & operators).
export const FLICK_MAP_WITH_NUMROW = {
    // Number row -> shifted US symbols
    '1': '!', '2': '@', '3': '#', '4': '$', '5': '%',
    '6': '^', '7': '&', '8': '*', '9': '(', '0': ')', '-': '_',
    // Top row -> brackets & programming symbols
    'q': '`', 'w': '~', 'e': '_', 'r': '-', 't': '+',
    'y': '=', 'u': '[', 'i': ']', 'o': '{', 'p': '}',
    'Q': '`', 'W': '~', 'E': '_', 'R': '-', 'T': '+',
    'Y': '=', 'U': '[', 'I': ']', 'O': '{', 'P': '}',
    // Home row -> common symbols
    'a': '@', 's': '#', 'd': '$', 'f': '&', 'g': '*',
    'h': '(', 'j': ')', 'k': "'", 'l': '"',
    'A': '@', 'S': '#', 'D': '$', 'F': '&', 'G': '*',
    'H': '(', 'J': ')', 'K': "'", 'L': '"',
    // Bottom row -> punctuation & slashes
    'z': '%', 'x': '\\', 'c': '|', 'v': '<', 'b': '>',
    'n': ';', 'm': ':', ',': '!', '.': '?',
    'Z': '%', 'X': '\\', 'C': '|', 'V': '<', 'B': '>',
    'N': ';', 'M': ':',
};

// Curated period ('.') extended subkeys: compact 6-item strip with '?' placed
// right above the '.' key for effortless slide-up or 1-tap selection.
export const PERIOD_SUBKEYS_TEXT = ['…', ',', '-', '?', '!', "'"];
export const PERIOD_SUBKEYS_URL = ['.com', '.org', '.net', '.io', '?', '!'];

// iPadOS-style long-press subkey extras merged into GNOME's layout keys
// (e.g., hold '-' for en/em dashes, hold '$' for currencies).
export const IPADOS_EXTENDED_KEYS = {
    '-': ['–', '—', '•'],
    '$': ['€', '£', '¥', '¢'],
    '?': ['¿'],
    '!': ['¡'],
    "'": ['’', '‘', '`'],
    '"': ['“', '”', '«', '»'],
    '&': ['§'],
    '%': ['‰'],
    '0': ['°'],
};

export const NUMBER_ROW_KEYS = [
    {strings: ['1']},
    {strings: ['2']},
    {strings: ['3']},
    {strings: ['4']},
    {strings: ['5']},
    {strings: ['6']},
    {strings: ['7']},
    {strings: ['8']},
    {strings: ['9']},
    {strings: ['0']},
    {strings: ['-'], width: 1.5},
];

// Known Linux terminal emulator WM_CLASS / app-id substrings (lowercase).
export const TERMINAL_WM_PATTERNS = [
    'ptyxis',
    'gnome-terminal',
    'org.gnome.console',
    'kgx',
    'tilix',
    'alacritty',
    'kitty',
    'wezterm',
    'konsole',
    'terminator',
    'foot',
    'xterm',
    'urxvt',
    'rxvt',
    'ghostty',
    'blackbox',
    'contour',
    'rio',
    'sakura',
    'guake',
    'yakuake',
    'st-256color',
    'xfce4-terminal',
    'mate-terminal',
    'hyper',
    'tabby',
    'warp',
    'antigravity',
];

/**
 * Determine whether the currently focused window is a terminal emulator.
 *
 * @param {Meta.Window|null} window
 * @param {number} [purpose] Clutter.InputContentPurpose value
 * @returns {boolean}
 */
export function isTerminalContext(window, purpose) {
    if (purpose === Clutter.InputContentPurpose.TERMINAL)
        return true;

    if (!window)
        return false;

    const wmClass = (window.get_wm_class?.() ?? '').toLowerCase();
    const wmInstance = (window.get_wm_class_instance?.() ?? '').toLowerCase();
    const appId = (window.get_gtk_application_id?.() ?? '').toLowerCase();
    const combined = `${wmClass} ${wmInstance} ${appId}`;

    return TERMINAL_WM_PATTERNS.some(pat => combined.includes(pat));
}

/**
 * Determine whether the active text input is a password or sensitive field.
 *
 * @param {number} [purpose]
 * @param {number} [hints]
 * @returns {boolean}
 */
export function isPasswordContext(purpose, hints = 0) {
    if (purpose === Clutter.InputContentPurpose.PASSWORD)
        return true;
    const sensitiveMask =
        Clutter.InputContentHintFlags.SENSITIVE_DATA |
        Clutter.InputContentHintFlags.HIDDEN_TEXT;
    return (hints & sensitiveMask) !== 0;
}

/**
 * Read a boolean PadOSK setting without ever aborting GNOME Shell.
 *
 * GLib aborts the whole process (SIGABRT) when a GSettings key is missing
 * from the schema the process loaded. If the compiled schema on disk is
 * replaced while the Shell is running, the Shell can end up with a schema
 * that lacks a newly added key. Check has_key() first and fall back to the
 * schema default instead.
 */
export function getBoolSetting(settings, key, fallback = true) {
    try {
        if (!settings || !settings.settings_schema?.has_key(key))
            return fallback;
        return settings.get_boolean(key);
    } catch (e) {
        return fallback;
    }
}
