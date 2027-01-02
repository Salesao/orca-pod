"""Throttle only our child. Never adjust system settings, other apps or power policies."""

import json
import re
import signal
import subprocess
import sys
import time
from pathlib import Path


def thermal():
    raw = subprocess.check_output(["pmset", "-g", "therm"], timeout=5).decode()
    return bool(
        re.search(
            r"(?:Thermal_Level|Performance_Level)\s*=\s*[1-9]|CPU_Speed_Limit\s*=\s*\d{1,2}\b",
            raw,
            re.IGNORECASE,
        )
    )


if __name__ == "__main__":
    dest = Path(sys.argv[1])
    start = last = time.monotonic()
    child = subprocess.Popen(sys.argv[2:])
    active = 0
    pauses = cycles = 0

    def report():
        data = dict(
            seconds=round(time.monotonic() - start, 2),
            allowed=round(active, 2),
            cycles=cycles,
            thermalPauses=pauses,
            pid=child.pid,
            exit=child.poll(),
        )
        dest.with_suffix(".tmp").write_text(json.dumps(data) + "\n")
        dest.with_suffix(".tmp").replace(dest)

    try:
        while child.poll() is None:
            begin = time.monotonic()
            try:
                child.wait(0.65)
            except subprocess.TimeoutExpired:
                pass
            active += time.monotonic() - begin
            if child.poll() is not None:
                break
            child.send_signal(signal.SIGSTOP)
            cycles += 1
            if time.monotonic() - last > 25:
                while thermal():
                    pauses += 1
                    report()
                    time.sleep(45)
                last = time.monotonic()
                report()
            time.sleep(1.40)
            child.send_signal(signal.SIGCONT)
    finally:
        if child.poll() is None:
            child.send_signal(signal.SIGCONT)
            child.terminate()
            child.wait()
        report()
    sys.exit(child.returncode)
