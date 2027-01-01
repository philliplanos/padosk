import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

/**
 * Subtle, low-latency iPadOS acoustic key click feedback using GNOME Shell's
 * native Meta.SoundPlayer (respects system volume and mute settings).
 */
export class KeySoundPlayer {
    /**
     * @param {string} extensionPath Absolute path to extension root directory
     * @param {import('gi://Gio').default.Settings} settings
     */
    constructor(extensionPath, settings) {
        this._settings = settings;
        this._lastPlayUs = 0;
        this._files = {
            tap: Gio.File.new_for_path(`${extensionPath}/sounds/key-tap.wav`),
            mod: Gio.File.new_for_path(`${extensionPath}/sounds/key-mod.wav`),
            del: Gio.File.new_for_path(`${extensionPath}/sounds/key-del.wav`),
        };
    }

    destroy() {
        this._files = null;
    }

    /**
     * Play one of 'tap', 'mod', or 'del'.
     *
     * @param {'tap'|'mod'|'del'} kind
     */
    play(kind = 'tap') {
        if (!this._files || !this._settings?.get_boolean('enable-key-clicks'))
            return;

        const nowUs = GLib.get_monotonic_time();
        if (nowUs - this._lastPlayUs < 18_000)
            return;
        this._lastPlayUs = nowUs;

        const file = this._files[kind] ?? this._files.tap;
        if (!file)
            return;

        try {
            const player = global.display?.get_sound_player?.();
            player?.play_from_file(file, `padosk-${kind}`, null);
        } catch {
            // Silently ignore if audio backend is unavailable
        }
    }
}
