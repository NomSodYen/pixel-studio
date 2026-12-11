"""Build the app icons from one square source image (the ChatGPT-made app icon).

Usage: python -I tools/icon_from_png.py <source.png>
Writes icons/icon-512.png, icon-192.png, apple-touch-icon.png (180) and icon-512-maskable.png.
The background is unified to --bunker #20241b so the icon matches the splash/theme colour.
(tools/make-icons.mjs draws the older code-made icon; do not run both.)
"""
import sys
from pathlib import Path
from PIL import Image

BG = (0x20, 0x24, 0x1B)
ICONS = Path(__file__).resolve().parent.parent / "icons"


def unify_background(img: Image.Image, tol: int = 18) -> Image.Image:
    """Snap near-background pixels (sampled from the corners) to exactly BG."""
    img = img.convert("RGB")
    w, h = img.size
    px = img.load()
    corners = [px[2, 2], px[w - 3, 2], px[2, h - 3], px[w - 3, h - 3]]
    ref = tuple(sum(c[i] for c in corners) // 4 for i in range(3))
    for y in range(h):
        for x in range(w):
            p = px[x, y]
            if max(abs(p[i] - ref[i]) for i in range(3)) <= tol:
                px[x, y] = BG
    return img


def main(src: str) -> None:
    img = Image.open(src)
    w, h = img.size
    side = min(w, h)
    img = img.crop(((w - side) // 2, (h - side) // 2, (w - side) // 2 + side, (h - side) // 2 + side))
    img = unify_background(img)
    for size, name in ((512, "icon-512.png"), (192, "icon-192.png"), (180, "apple-touch-icon.png")):
        img.resize((size, size), Image.LANCZOS).save(ICONS / name, optimize=True)
    # maskable: whole picture shrunk to 84% on a BG square so the subject sits in the 80% safe circle
    inner = img.resize((430, 430), Image.LANCZOS)
    m = Image.new("RGB", (512, 512), BG)
    m.paste(inner, ((512 - 430) // 2, (512 - 430) // 2))
    m.save(ICONS / "icon-512-maskable.png", optimize=True)
    print("icons written to", ICONS)


if __name__ == "__main__":
    main(sys.argv[1])
