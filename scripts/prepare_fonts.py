"""Prepare licensed local fonts from the pinned @fontsource dependency."""
import json
import shutil
from pathlib import Path
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parent.parent
package = root / "node_modules/@fontsource/noto-sans-sc"
output = root / "apps/web/public/fonts"
output.mkdir(parents=True, exist_ok=True)
for weight, suffix in [(400, "Regular"), (700, "Bold")]:
    source = package / f"files/noto-sans-sc-chinese-simplified-{weight}-normal.woff2"
    shutil.copyfile(source, output / f"NotoSansSC-{suffix}.woff2")
    font = TTFont(source)
    font.flavor = None
    font.save(output / f"NotoSansSC-{suffix}.ttf")
shutil.copyfile(package / "LICENSE", output / "OFL.txt")
metadata = json.loads((package / "metadata.json").read_text())
metadata["preparation"] = "WOFF2 decompressed to SFNT for server preview; glyphs and font names unchanged"
(output / "SOURCE.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")
print("Prepared regular/bold Chinese fonts and OFL license")
