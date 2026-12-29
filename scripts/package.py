"""Build a Decky-compatible ZIP from the already compiled frontend."""
import hashlib
from pathlib import Path
import zipfile

root = Path(__file__).resolve().parents[1]
files = ["plugin.json", "package.json", "main.py", "dist/index.js", "README.md", "LICENSE", "THIRD_PARTY_NOTICES"]
out = root / "releases" / "DeckMacro.zip"
out.parent.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for f in files:
        zf.write(root / f, "DeckMacro/" + f)
with zipfile.ZipFile(out) as zf:
    assert zf.testzip() is None
digest = hashlib.sha256(out.read_bytes()).hexdigest()
(out.parent / "SHA256SUMS").write_text(digest + "  DeckMacro.zip\n")
print(out, digest)
