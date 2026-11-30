import asyncio
from pathlib import Path
from playwright.async_api import async_playwright, expect

BASE = "http://localhost:8080"
SHOTS = Path(__file__).parent / "screenshots"
SHOTS.mkdir(parents=True, exist_ok=True)


async def main():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        ctx = await browser.new_context(viewport={"width": 1400, "height": 1000})
        page = await ctx.new_page()
        page.set_default_timeout(15000)
        await page.goto(BASE, wait_until="networkidle")

        # Switch center tab to Graph
        await page.get_by_role("button", name="graph", exact=True).click()
        await page.wait_for_timeout(300)

        # Switch to workflow mode
        await page.get_by_role("button", name="workflow", exact=True).click()
        await page.wait_for_timeout(400)

        slider = page.get_by_role("slider")
        # incident frame = error (index 5). scrub there.
        await slider.fill("5")
        await page.wait_for_timeout(400)
        await page.screenshot(path=str(SHOTS / "wf_error.png"))
        # Image Pull node should show FAILED
        assert await page.get_by_text("FAILED").count() >= 1, "no FAILED stage at incident"
        print("workflow error frame OK")

        # recovered frame = last (healthy)
        await slider.fill("7")
        await page.wait_for_timeout(400)
        await page.screenshot(path=str(SHOTS / "wf_healthy.png"))
        assert await page.get_by_text("FAILED").count() == 0, "still FAILED after recovery"
        assert await page.get_by_text("ok").count() >= 4, "stages not ok after recovery"
        print("workflow recovered frame OK")

        # degraded frame -> retrying
        await slider.fill("3")
        await page.wait_for_timeout(400)
        assert await page.get_by_text("retrying…").count() >= 1, "no retrying stage when degraded"
        await page.screenshot(path=str(SHOTS / "wf_degraded.png"))
        print("workflow degraded frame OK")

        print("ALL WORKFLOW CHECKS PASSED")
        await browser.close()


asyncio.run(main())
