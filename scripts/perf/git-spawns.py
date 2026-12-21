#!/usr/bin/env python3
"""Sample MonoCode's direct git children on macOS. Short-lived processes can be missed."""
import argparse
import ctypes
import ctypes.util
import math
import os
import struct
import sys
import time
from collections import Counter

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("pid", type=int, help="MonoCode app PID")
parser.add_argument("seconds", type=float)
args = parser.parse_args()
if sys.platform != "darwin" or args.pid <= 0 or not 0 < args.seconds < math.inf:
    parser.error("use a positive app PID and duration on macOS")

libc = ctypes.CDLL(ctypes.util.find_library("c"), use_errno=True)
children = (ctypes.c_int * 4096)()
name = ctypes.create_string_buffer(128)
buffer = ctypes.create_string_buffer(1 << 18)


def child_pids():
    count = libc.proc_listchildpids(args.pid, children, ctypes.sizeof(children))
    if count < 0:
        raise OSError(ctypes.get_errno(), "could not list app children")
    return children[:count]


def checkout(pid):
    # KERN_PROCARGS2 starts with argc and a padded executable path, then argv.
    # Only report Git's -C folder, never the full command or environment.
    mib = (ctypes.c_int * 3)(1, 49, pid)
    size = ctypes.c_size_t(len(buffer))
    if libc.sysctl(mib, 3, buffer, ctypes.byref(size), None, 0) == 0 and size.value > 4:
        argc = struct.unpack_from("i", buffer)[0]
        argv = buffer[4:size.value].partition(b"\0")[2].lstrip(b"\0").split(b"\0")[:argc]
        for option, value in zip(argv, argv[1:]):
            if option == b"-C":
                return os.fsdecode(value)
    return "(unknown)"


seen = set(child_pids())
folders = Counter()
per_second = [0] * math.ceil(args.seconds)
start = time.monotonic()
while (elapsed := time.monotonic() - start) < args.seconds:
    for pid in child_pids():
        if pid in seen or libc.proc_name(pid, name, len(name)) <= 0:
            continue
        # A newly forked child can still have its parent's name before exec.
        if name.value == b"git":
            seen.add(pid)
            folders[checkout(pid)] += 1
            per_second[int(elapsed)] += 1
    time.sleep(0.001)

total = sum(per_second)
print(f"Observed {total} git processes ({total / args.seconds:.2f}/s)")
print("Per second", *per_second)
for folder, count in folders.most_common():
    print(count, folder)
