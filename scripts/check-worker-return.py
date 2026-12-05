"""Verify the local worker fixture before running the downloaded Windows player."""
import hashlib
import json
import sys
import uuid
import zipfile
from pathlib import Path


def sha(data):
    return hashlib.sha256(data).hexdigest()


def verify(folder):
    if sys.platform == "win32":
        folder = Path("\\\\?\\" + str(folder.resolve()))
    report = json.loads((folder / "worker.json").read_text("utf8"))
    job = report["job"]
    lab = folder / "worker-lab/VisionEngineArtRetouchLab"
    build = lab / str(uuid.UUID(job["workerId"])) / str(uuid.UUID(job["id"])) / "EmberkeeperFirstRoom"
    output, = (build / "Evidence").glob("Emberkeeper-Windows-*")
    archive = folder / "worker-player.zip"
    assert job["target"] == report["approved"] and job["status"] == "succeeded"
    assert sha(archive.read_bytes()) == job["bundle"]["sha256"]
    roots = {"Emberkeeper.exe", "UnityPlayer.dll", "UnityCrashHandler64.exe", "GameAssembly.dll",
             "build-result.txt", "packed-assets.json", "Emberkeeper_Data", "MonoBleedingEdge", "D3D12"}
    files = {p.relative_to(output).as_posix(): p for p in output.rglob("*")
             if p.is_file() and p.relative_to(output).parts[0] in roots}
    with zipfile.ZipFile(archive) as bundle:
        assert sorted(files) == sorted(bundle.namelist())
        for name, expected in files.items():
            assert bundle.read(name) == expected.read_bytes(), name
        inventory = json.loads(bundle.read("packed-assets.json"))
        manifest = dict(line.split("=",1) for line in bundle.read("build-result.txt").decode().splitlines())
        assert sha(bundle.read("packed-assets.json")) == manifest["PackedAssetsSHA256"]
        assert inventory["buildGuid"] == manifest["BuildGUID"] == job["result"]["buildGuid"]
        assert sha(bundle.read("Emberkeeper.exe")) == job["result"]["artifactSha256"]
    balance = "Assets/Resources/VisionEngine/BattleBalance.json"
    assert any(item["path"] == balance for item in inventory["assets"])
    longest = 0
    original = lab / "EmberkeeperFirstRoom"
    for item in inventory["assets"]:
        file = (build / item["path"]).resolve()
        assert file.is_relative_to((build / "Assets").resolve())
        assert sha(file.read_bytes()) == item["sha256"]
        baseline = (original / item["path"]).resolve()
        assert baseline.is_relative_to((original / "Assets").resolve())
        assert sha(baseline.read_bytes()) == item["sha256"], item["path"]
        longest = max(longest, len(str(file).removeprefix("\\\\?\\").encode("utf-16-le")) // 2)
    source = lab / "EmberkeeperFirstRoom" / balance
    assert source.read_bytes() == (build / balance).read_bytes()
    return dict(files=len(files), packed=len(inventory["assets"]), build=inventory["buildGuid"],
                longestPackedPath=longest, originalSourcesMatched=True,
                balance=json.loads(source.read_text("utf8")), archive=job["bundle"]["sha256"])


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions must be enabled")
    print(json.dumps(verify(Path(sys.argv[1])), indent=2))
