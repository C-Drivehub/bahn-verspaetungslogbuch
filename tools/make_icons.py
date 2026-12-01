"""Renders src/pwa/icon.svg to the PNG app icons (run once after changing the SVG; PNGs are committed).
'any' icons get rounded corners; the maskable icon is scaled into the 80 % safe zone."""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SVG = (ROOT / "src/pwa/icon.svg").read_text()
BACKGROUND = "#2f9a68"
CORNER_RATIO = 0.19          # rounded corners for 'any' icons
MASKABLE_SCALE = 0.78        # keep content inside the maskable safe zone
ICONS = [("icon-192.png", 192, False), ("icon-512.png", 512, False), ("icon-maskable-512.png", 512, True)]

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    for name, size, maskable in ICONS:
        page = browser.new_page(viewport={"width": size, "height": size})
        radius = 0 if maskable else size * CORNER_RATIO
        scale = MASKABLE_SCALE if maskable else 1
        page.set_content(f"""<html><body style="margin:0;background:transparent">
<div style="width:{size}px;height:{size}px;border-radius:{radius}px;overflow:hidden;background:{BACKGROUND};
display:flex;align-items:center;justify-content:center">
<div style="width:{size*scale}px;height:{size*scale}px">{SVG.replace('<svg ', '<svg width="100%" height="100%" ')}</div>
</div></body></html>""")
        page.screenshot(path=str(ROOT / "src/pwa" / name), omit_background=True)
        page.close()
    browser.close()
print("icons written")
