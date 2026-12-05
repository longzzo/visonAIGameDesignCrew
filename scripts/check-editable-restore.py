"""Check the two-layer, uncompressed RGB PSD and OBJ used in the recovery fixture."""
import base64
import hashlib
import io
import json
import sys
from pathlib import Path

from PIL import Image


def check(folder):
    fixture = json.loads((folder / "source-fixture.json").read_text("utf8"))
    restored = json.loads((folder / "source-restore.json").read_text("utf8"))
    profile = Path(restored["profile"])
    imported = folder / "art-qa/VisionEngineArtRetouchLab/Assets/SourceProof"
    data = (profile / "source-0.psd").read_bytes()
    obj = (profile / "source-1.obj").read_bytes()
    assert data == (imported / "source-0.psd").read_bytes()
    assert obj == (imported / "source-1.obj").read_bytes()
    mesh = restored["restoredArt"]["meshReview"]
    assert mesh["copied"] and mesh["sha256"] == hashlib.sha256(obj).hexdigest()
    psd = Image.open(io.BytesIO(data))
    assert psd.size == (480, 224) and psd.n_frames == 2
    assert data[26:34] == bytes(8) and data[42:44] == bytes([0, 2])
    # 이 시험 파일에는 패딩이나 압축이 없다. 레이어 정보 끝에서 여섯 채널 크기를 뺀다.
    size = 480 * 224
    start = 42 + int.from_bytes(data[38:42], "big") - 6 * (size + 2)
    layers = {}
    for i, layer in enumerate(psd.layers):
        planes = []
        for _ in range(3):
            assert data[start:start+2] == bytes(2)
            planes.append(data[start+2:start+2+size])
            start += size + 2
        rgb = bytes(v for pixel in zip(*planes) for v in pixel)
        png = base64.b64decode(fixture["candidates"][i]["base64"])
        assert rgb == Image.open(io.BytesIO(png)).convert("RGB").tobytes()
        layers[layer[0]] = hashlib.sha256(rgb).hexdigest()
    assert psd.convert("RGB").tobytes() == rgb and len(layers) == 2
    lines = (folder / "source.log").read_text("utf8").splitlines()
    unity, = [line for line in lines if line.startswith("SOURCE_PROOF ")]
    assert "480x224" in unity and "8 triangles" in unity
    return dict(layers=layers, unity=unity, obj=mesh["sha256"], psd=hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions must be enabled")
    print(json.dumps(check(Path(sys.argv[1])), indent=2))
