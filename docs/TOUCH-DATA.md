# Contributing Touch Data

PadOSK learns where each user taps the on-screen keyboard. You can share your learned model to help tune the default seeds for each device.

## What is stored

The adaptive touch model is saved in `~/.local/share/padosk/touch-model.json`. If `XDG_DATA_HOME` is set to a different location, the file is in `$XDG_DATA_HOME/padosk/touch-model.json`.

The file stores per-key offsets only, with no typed text:

- `version`: the format version (currently `1`).
- `modes`: the keyboard layout modes, such as `docked`, `split`, and `floating`.
- For each key in a mode:
  - `nx`: the average horizontal offset from the center of the key, as a fraction of the key's width.
  - `ny`: the average vertical offset from the center of the key, as a fraction of the key's height.
  - `count`: the number of confirmed taps for that key.

PadOSK updates these averages only for confirmed taps. It does not record key press order or timestamps, and it skips password and sensitive fields as well as lock and login screen sessions. The file stays on your computer unless you choose to share it.

## Sample

[`docs/data/touch-model-surface-pro-6-sample.json`](data/touch-model-surface-pro-6-sample.json) is a real learned model from one Surface Pro 6 user, collected after the typing benchmark. It is included as reference data for tuning the default seed. PadOSK does not load it automatically.

## How to contribute

1. Review `~/.local/share/padosk/touch-model.json` before sharing it. Anything you contribute to this repository or its issues will be public.
2. Open a [pull request](https://github.com/philliplanos/padosk/pulls) that adds a copy under `docs/data/`, named `touch-model-<device>-<n>.json`. Use the next available number for that device, for example `docs/data/touch-model-surface-pro-6-1.json`.
3. In the pull request description, include:
   - **Device**: the make and model, for example Microsoft Surface Pro 6.
   - **Screen scale**: the display scaling setting, for example 100% or 200%.
   - **Keyboard mode**: `docked`, `split`, `floating`, or each mode present in the file.

If you would rather not open a pull request, [open a touch data issue](https://github.com/philliplanos/padosk/issues/new?template=touch-data.md) and attach the file there with the same details.

Contributed data will be used to tune the default seeds for each device.
