"""Compare two locally built Windows app trees, without running either."""
import hashlib
import json
import os
import sys
from pathlib import Path


def inventory(folder):
    entries = {}

    def visit(root):
        for entry in os.scandir(root):
            name = Path(entry.path).relative_to(folder).as_posix()
            if entry.is_symlink() or getattr(entry.stat(follow_symlinks=False), "st_file_attributes", 0) & 0x400:
                raise ValueError(f"Linked path: {name}")
            if entry.is_dir():
                visit(entry.path)
            else:
                checksum = hashlib.sha256()
                with open(entry.path, "rb") as f:
                    for chunk in iter(lambda: f.read(1048576), b""):
                        checksum.update(chunk)
                entries[name] = checksum.hexdigest()
    visit(folder)
    return entries


def compare(ref, actual):
    if ref.resolve() == actual.resolve():
        raise ValueError("Expected two independent folders")
    a, b = inventory(ref), inventory(actual)
    if not {"Vision Engine.exe", "resources/app.asar"} <= a.keys():
        raise ValueError("Incomplete reference")
    return dict(ok=a == b, files=len(a), actualFiles=len(b),
                treeSha256=hashlib.sha256(json.dumps(a, sort_keys=True).encode()).hexdigest(),
                missing=sorted(a.keys()-b.keys()), extra=sorted(b.keys()-a.keys()),
                changed=sorted(k for k in a.keys() & b.keys() if a[k] != b[k]))


if __name__ == "__main__":
    result = compare(*(Path(p) for p in sys.argv[1:]))
    print(json.dumps(result, indent=2))
    sys.exit(0 if result["ok"] else 1)
