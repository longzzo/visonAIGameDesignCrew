"""Check the isolated Windows art-flow fixture against Unity Play Mode captures."""
import hashlib
import json
import re
import sys
from pathlib import Path

from PIL import Image, ImageChops


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check(folder):
    lab = folder / "art-qa/VisionEngineArtRetouchLab"
    record = json.loads((folder / "art-flow.json").read_text(encoding="utf-8"))
    versions = record["versions"]
    require(record["fixture"] and record["restartMatch"], "Missing restart check")
    require([v["id"] for v in versions] == [record[k] for k in ("base", "first", "last")]
            and record["base"] == record["restored"], "Wrong versions")
    for parent, child in zip(versions, versions[1:]):
        require(child["retouch"]["parentId"] == parent["id"] and child["license"] == "unknown",
                "Wrong lineage or rights")
    rows = re.findall(r"^LEDGER_FRAME (\d) (\S+) ([0-9a-f]{32}) (.+)$",
                      (folder / "art.log").read_text(encoding="utf-8"), re.M)
    require(len(rows) == len(record["transfers"]) == 3, "Expected three transfers and frames")
    frames = []
    for i, (index, unity, guid, relative) in enumerate(rows):
        require(int(index) == i and relative == record["transfers"][i], "Wrong transfer")
        image = (lab / relative).resolve(strict=True)
        require(image.is_relative_to((lab / "Assets/VisionEngineGenerated").resolve()), "Wrong directory")
        require(digest(image) == versions[(0, 2, 0)[i]]["sha"], "Image mismatch")
        require("guid: " + guid in image.with_suffix(".png.meta").read_text().splitlines(), "GUID mismatch")
        frames.append(dict(unity=unity, guid=guid, image=digest(image), frame=digest(folder / f"ledger{i}.png")))
    require(frames[0] == frames[2] and frames[0]["guid"] != frames[1]["guid"], "Restore mismatch")
    a, b = [Image.open(folder / f"ledger{i}.png").convert("RGB") for i in range(2)]
    require(a.size == b.size, "Frame size mismatch")
    red, green, blue = ImageChops.difference(a, b).split()
    changed = sum(ImageChops.lighter(ImageChops.lighter(red, green), blue).histogram()[1:])
    require(changed > 0, "No visible difference")
    return dict(scope="fixture comparison scene", changed=changed, frames=frames,
                app=digest(folder / "win-unpacked/resources/app.asar"),
                artHarness=digest(folder / "art.mjs"), editorHarness=digest(lab / "Assets/Editor/LedgerRender.cs"))


if __name__ == "__main__":
    print(json.dumps(check(Path(sys.argv[1])), indent=2))
