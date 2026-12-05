"""Read the embedded 7z from a trusted local electron-builder NSIS build."""
import hashlib
import json
import mmap
import struct
import sys
import zlib
from pathlib import Path


def read_payload(folder, output):
    report = json.loads((folder / "package-report.json").read_text("utf-8-sig"))
    installer = folder / Path(report["installer"]).name
    with installer.open("rb") as source, mmap.mmap(source.fileno(), 0, access=mmap.ACCESS_READ) as data:
        if report["ok"] is not True or hashlib.sha256(data).hexdigest() != report["sha256"]:
            raise ValueError("Installer does not match the verified package")
        start = data.find(bytes.fromhex("377abcaf271c"))
        if start < 0 or start + 32 > len(data):
            raise ValueError("Unsupported installer")
        crc, offset, size, next_crc = struct.unpack_from("<IQQI", data, start+8)
        end = start + 32 + offset + size
        if (not size or end > len(data) or zlib.crc32(data[start+12:start+32]) != crc
                or zlib.crc32(data[end-size:end]) != next_crc):
            raise ValueError("Invalid archive header")
        with memoryview(data)[start:end] as archive:
            checksum = hashlib.sha256(archive).hexdigest()
            if output:
                with output.open("xb") as dest:
                    dest.write(archive)
            return dict(installer=report["sha256"], offset=start, bytes=end-start, sha256=checksum)


if __name__ == "__main__":
    print(json.dumps(read_payload(Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv)>2 else None)))
