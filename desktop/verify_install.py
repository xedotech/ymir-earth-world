"""Verify the complete file inventory of a local desktop preview against its manifest."""

import hashlib
import json
import sys
from pathlib import Path


def verify(folder: Path) -> None:
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    recorded = manifest["files"]
    found = {
        p.relative_to(folder).as_posix() for p in folder.rglob("*")
        if p.is_file() and p != folder / "manifest.json"
    }
    errors = sorted(set(recorded) ^ found)
    size = 0
    for name in sorted(found.intersection(recorded)):
        path = folder / name
        with path.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != recorded[name]:
                errors.append(name)
        size += path.stat().st_size
    if errors:
        raise ValueError(f"File inventory or hash mismatch in {len(errors)} entries: {errors[:10]}")
    print(f"Verified {len(recorded)} files, {size} bytes")
    with (folder / "manifest.json").open("rb") as source:
        print("Manifest SHA-256", hashlib.file_digest(source, "sha256").hexdigest())


if __name__ == "__main__":
    verify(Path(sys.argv[1]).resolve())
