import asyncio
from pathlib import Path
from playwright.async_api import async_playwright, expect

BASE = "http://localhost:8080"
SHOTS = Path(__file__).parent / "screenshots"
SHOTS.mkdir(parents=True, exist_ok=True)


async def frame_counter(page):
    # Reads the "frame N/M" label from the TimeTravelBar.
    el = page.get_by_text("frame ", exact=False).filter(has_text="/")
    return (await el.first.inner_text()).strip()


async def main():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        ctx = await browser.new_context(viewport={"width": 1280, "height": 1800})
        page = await ctx.new_page()
        page.set_default_timeout(15000)

        await page.goto(BASE, wait_until="networkidle")
        await page.screenshot(path=str(SHOTS / "1_initial.png"))

        slider = page.get_by_role("slider")
        await expect(slider).to_be_visible()

        max_idx = int(await slider.get_attribute("max"))
        n_frames = max_idx + 1
        print("frames:", n_frames)

        # Initial state: last frame selected.
        start = await frame_counter(page)
        print("initial counter:", start)
        assert start == f"frame {n_frames}/{n_frames}", start

        # --- SCRUB: drag the slider to every frame and assert the counter updates ---
        for i in range(n_frames):
            await slider.fill(str(i))
            await page.wait_for_timeout(120)
            label = await frame_counter(page)
            assert label == f"frame {i + 1}/{n_frames}", f"scrub {i}: {label}"
        print("scrub across all frames OK")
        await page.screenshot(path=str(SHOTS / "2_scrubbed.png"))

        # --- DOT JUMP: click the 3rd frame dot, assert jump ---
        dots = page.locator('footer button[title]')
        dot_count = await dots.count()
        print("dot count:", dot_count)
        assert dot_count == n_frames, dot_count
        await dots.nth(2).click()
        await page.wait_for_timeout(120)
        label = await frame_counter(page)
        assert label == f"frame 3/{n_frames}", f"dot jump: {label}"
        print("dot jump OK")
        await page.screenshot(path=str(SHOTS / "3_dot_jump.png"))

        # --- AUTO-ADVANCE: jump to frame 1, press play, expect counter to advance ---
        await dots.nth(0).click()
        await page.wait_for_timeout(120)
        assert (await frame_counter(page)) == f"frame 1/{n_frames}"

        play = page.get_by_role("button", name="Play")
        await expect(play).to_be_visible()
        await play.click()
        # Pause control should now be present (playing).
        await expect(page.get_by_role("button", name="Pause")).to_be_visible()

        # Playback advances every 1200ms. Wait through a couple ticks.
        await page.wait_for_timeout(2800)
        advanced = await frame_counter(page)
        print("after auto-advance:", advanced)
        cur = int(advanced.split("frame ")[1].split("/")[0])
        assert cur > 1, f"auto-advance did not progress: {advanced}"
        print("auto-advance OK")
        await page.screenshot(path=str(SHOTS / "4_auto_advance.png"))

        # Pause to leave a clean state.
        await page.get_by_role("button", name="Pause").click()
        await expect(page.get_by_role("button", name="Play")).to_be_visible()

        print("ALL E2E CHECKS PASSED")
        await browser.close()


asyncio.run(main())
