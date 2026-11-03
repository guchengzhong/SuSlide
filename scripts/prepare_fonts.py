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
    changed = not (output / f"NotoSansSC-{suffix}.woff2").exists() or source.read_bytes() != (output / f"NotoSansSC-{suffix}.woff2").read_bytes()
    shutil.copyfile(source, output / f"NotoSansSC-{suffix}.woff2")
    if changed or not (output / f"NotoSansSC-{suffix}.ttf").exists():
        font = TTFont(source, recalcTimestamp=False)
        font.flavor = None
        font.save(output / f"NotoSansSC-{suffix}.ttf")
shutil.copyfile(package / "LICENSE", output / "OFL.txt")
metadata = json.loads((package / "metadata.json").read_text())
metadata["preparation"] = "WOFF2 decompressed to SFNT for server preview; glyphs and font names unchanged"
(output / "SOURCE.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")
arimo = root / "node_modules/@fontsource/arimo"
for weight, suffix in [(400, "Regular"), (700, "Bold")]:
    for style, addition in [("normal", ""), ("italic", "Italic")]:
        source = arimo / f"files/arimo-latin-{weight}-{style}.woff2"
        name = f"Arimo-{suffix}{addition}"
        shutil.copyfile(source, output / f"{name}.woff2")
        font = TTFont(source, recalcTimestamp=False)
        font.flavor = None
        font.save(output / f"{name}.ttf")
shutil.copyfile(arimo / "LICENSE", output / "Arimo-OFL.txt")
metadata = json.loads((arimo / "metadata.json").read_text())
metadata["preparation"] = "Latin regular/bold/italic subsets; WOFF2 decompressed to SFNT; glyphs and font names unchanged. Arial uses Arimo when unavailable."
(output / "Arimo-SOURCE.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")
metrics = {}
for name in ["NotoSansSC-Regular", "NotoSansSC-Bold", "Arimo-Regular", "Arimo-Bold", "Arimo-RegularItalic", "Arimo-BoldItalic"]:
    font = TTFont(output / f"{name}.ttf")
    metrics[name] = {"units": font["head"].unitsPerEm, "widths": {str(code): font["hmtx"][glyph][0] for code, glyph in font.getBestCmap().items()}}
(output / "METRICS.json").write_text(json.dumps(metrics, separators=(",", ":")) + "\n")
(root / "packages/document/src/fontMetrics.json").write_text(json.dumps(metrics, separators=(",", ":")) + "\n")
print("Prepared Noto Sans SC, Arial-compatible Arimo, font metrics and OFL licenses")
