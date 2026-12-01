"""Loads dist/index.html in headless Chrome, serves the mock parquet file in place of
Hugging Face (with HTTP range support) and screenshots the result."""
import json
import re
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

MOCK = Path(sys.argv[1]).read_bytes()
TRAIN, DATE, SHOT = sys.argv[2], sys.argv[3], sys.argv[4]
WIDTH = int(sys.argv[5]) if len(sys.argv) > 5 else 400


def handle(route, request):
    url = request.url
    if "/api/datasets/" in url:
        body = json.dumps([{"path": "monthly_processed_data/data-2026-10.parquet", "size": len(MOCK)}])
        return route.fulfill(status=200, body=body, headers={"content-type": "application/json", "access-control-allow-origin": "*"})
    match = re.match(r"bytes=(\d+)-(\d*)", request.headers.get("range", ""))
    start = int(match.group(1)) if match else 0
    end = int(match.group(2)) + 1 if match and match.group(2) else len(MOCK)
    return route.fulfill(status=206, body=MOCK[start:end], headers={"access-control-allow-origin": "*",
                                                                    "content-range": f"bytes {start}-{end - 1}/{len(MOCK)}"})


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    page = browser.new_page(viewport={"width": WIDTH, "height": 900}, device_scale_factor=2)
    page.on("console", lambda m: print("console:", m.text))
    page.route(re.compile(r"https://huggingface\.co/.*"), handle)
    page.goto(f"file://{Path('dist/index.html').resolve()}")
    page.fill("#train-input", TRAIN)
    page.fill("#date-input", DATE)
    page.click("#submit-button")
    page.wait_for_function("!document.getElementById('submit-button').disabled", timeout=30000)
    print("status:", page.inner_text("#status"))
    page.screenshot(path=SHOT, full_page=True)
    browser.close()
