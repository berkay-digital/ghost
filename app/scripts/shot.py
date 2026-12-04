"""Screenshot app pages headlessly for visual checks.

Usage: uv run --with playwright python app/scripts/shot.py URL OUT.png [--wait 4] [--size 1440x900] [--js "..."]
"""

import argparse
import asyncio
import os

from playwright.async_api import async_playwright


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("out")
    ap.add_argument("--wait", type=float, default=4)
    ap.add_argument("--size", default="1440x900")
    ap.add_argument("--js", default="", help="script to run before the screenshot")
    args = ap.parse_args()
    w, h = map(int, args.size.split("x"))
    async with async_playwright() as p:
        exe = os.environ.get("CHROME_PATH")
        b = await p.chromium.launch(**({"executable_path": exe} if exe else {}))
        page = await b.new_page(viewport={"width": w, "height": h}, device_scale_factor=1)
        logs = []
        page.on("console", lambda m: logs.append(f"{m.type}: {m.text}"))
        page.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
        await page.goto(args.url, wait_until="networkidle")
        await page.wait_for_timeout(args.wait * 1000)
        if args.js:
            await page.evaluate(args.js)
            await page.wait_for_timeout(1500)
        await page.screenshot(path=args.out)
        await b.close()
        for line in logs:
            if "error" in line.lower() or "warn" in line.lower():
                print(line)


asyncio.run(main())
