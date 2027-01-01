#!/usr/bin/env python3
"""Repeatable touch-accuracy benchmark for PadOSK + IPTSD (event6).

Reads raw touch-down/up events from /dev/input/event6 (IPTSD Virtual
Touchscreen — no sudo needed when user is in the 'input' group) while you
type a 200-character pangram set 3 times, then reports:
  - Total hardware touch-downs received from IPTSD
  - Total characters typed vs. expected (with Levenshtein accuracy %)
  - Tap miss rate (dropped taps relative to hardware contacts)

Usage:
  python3 ~/padosk/tools/touch-accuracy-test.py
"""
import glob
import os
import select
import struct
import sys
import threading
import time

PANGRAMS = [
    "the quick brown fox jumps over the lazy dog while five boxing wizards jump quickly",
    "pack my box with five dozen liquor jugs and sphinx of black quartz judge my vow",
    "how vexingly quick daft zebras jump past bright vixens dozing on warm quartz",
]
# 237 chars per round (~200+ chars), 3 rounds.

EV_KEY = 0x01
EV_ABS = 0x03
BTN_TOUCH = 330
ABS_MT_TRACKING_ID = 57
FMT = "llHHi"
SZ = struct.calcsize(FMT)


def find_iptsd_event():
    for sysdev in sorted(glob.glob("/sys/class/input/event*")):
        try:
            name = open(sysdev + "/device/name", encoding="utf-8").read().strip()
        except OSError:
            continue
        if "IPTSD Virtual Touchscreen" in name:
            return "/dev/input/" + os.path.basename(sysdev), name
    return None, None


class TouchCounter:
    def __init__(self, dev_path):
        self.dev_path = dev_path
        self.taps = 0
        self.short_taps = 0
        self._stop = threading.Event()
        self._thread = None
        self._down_ts = {}

    def start(self):
        if not self.dev_path:
            return
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=1.0)

    def reset(self):
        self.taps = 0
        self.short_taps = 0

    def _run(self):
        try:
            fd = os.open(self.dev_path, os.O_RDONLY | os.O_NONBLOCK)
        except OSError as e:
            print(f"[warn] cannot open {self.dev_path}: {e}", file=sys.stderr)
            return
        try:
            while not self._stop.is_set():
                r, _, _ = select.select([fd], [], [], 0.2)
                if not r:
                    continue
                try:
                    data = os.read(fd, SZ * 64)
                except BlockingIOError:
                    continue
                for i in range(0, len(data) - SZ + 1, SZ):
                    sec, usec, t, c, v = struct.unpack(FMT, data[i:i + SZ])
                    if t == EV_ABS and c == ABS_MT_TRACKING_ID:
                        ts = sec + usec * 1e-6
                        if v >= 0:
                            self.taps += 1
                            self._down_ts[v] = ts
                        else:
                            # Release of most recent tracking id
                            if self._down_ts:
                                _, start_ts = self._down_ts.popitem()
                                if ts - start_ts < 0.04:
                                    self.short_taps += 1
        finally:
            os.close(fd)


def levenshtein(a, b):
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        curr = [i]
        for j, cb in enumerate(b, 1):
            cost = 0 if ca == cb else 1
            curr.append(min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost))
        prev = curr
    return prev[-1]


def main():
    dev_path, dev_name = find_iptsd_event()
    print("=== PadOSK + IPTSD Touch Accuracy Benchmark ===")
    if dev_path:
        print(f"Touch sensor: {dev_name} ({dev_path})")
    else:
        print("Touch sensor: not found (will measure typed text accuracy only)")
    print("Type each line below on PadOSK and press Return. (3 rounds, ~237 chars/round)\n")

    counter = TouchCounter(dev_path)
    counter.start()

    total_expected = 0
    total_typed = 0
    total_taps = 0
    total_edit_dist = 0

    try:
        for rnd in range(1, 4):
            print(f"--- Round {rnd}/3 ---")
            for idx, target in enumerate(PANGRAMS, 1):
                print(f"[{idx}/3] Target: {target}")
                counter.reset()
                typed = input("      Typed : ").strip()
                taps = counter.taps
                # Subtract 1 tap for pressing Return
                effective_taps = max(0, taps - 1) if taps > 0 else 0
                dist = levenshtein(target.lower(), typed.lower())
                total_expected += len(target)
                total_typed += len(typed)
                total_taps += effective_taps
                total_edit_dist += dist
                missed = max(0, effective_taps - len(typed))
                miss_pct = (100.0 * missed / effective_taps) if effective_taps else 0.0
                acc_pct = max(0.0, 100.0 * (1.0 - dist / max(1, len(target))))
                print(f"      -> chars={len(typed)}/{len(target)}, hw_taps={effective_taps}, "
                      f"dropped_taps={missed} ({miss_pct:.1f}%), accuracy={acc_pct:.1f}%\n")
    except (KeyboardInterrupt, EOFError):
        print("\nStopped early.")
    finally:
        counter.stop()

    if total_expected > 0:
        overall_acc = max(0.0, 100.0 * (1.0 - total_edit_dist / total_expected))
        dropped = max(0, total_taps - total_typed)
        miss_rate = (100.0 * dropped / total_taps) if total_taps else 0.0
        print("=== SUMMARY ===")
        print(f"Expected chars : {total_expected}")
        print(f"Typed chars    : {total_typed}")
        print(f"Hardware taps  : {total_taps}")
        print(f"Dropped taps   : {dropped} ({miss_rate:.1f}% miss rate)")
        print(f"Text accuracy  : {overall_acc:.1f}% (edit distance {total_edit_dist})")


if __name__ == "__main__":
    main()
