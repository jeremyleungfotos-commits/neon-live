"""Chromium acceptance checks. See TEST_REPORT.md for setup and hardware scope."""
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from urllib.request import urlopen
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def fixture(folder, index):
    if index == 4:
        file = folder / "Afterparty.png"
        source = "color=c=purple:s=640x360"
        output = ["-frames:v", "1", "-threads", "1"]
    else:
        file = folder / f"Light Study {index + 1}.mp4"
        source = "testsrc2=size=640x360:rate=30:duration=2.8"
        output = ["-vf", f"hue=h={index * 62 + 18}", "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p"]
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", source, *output, str(file)], check=True)
    return file


def run(url, files):
    with sync_playwright() as pw:
        options = {"args": ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"]}
        if os.environ.get("CHROMIUM"):
            options["executable_path"] = os.environ["CHROMIUM"]
        browser = pw.chromium.launch(**options)
        desktop = browser.new_context(viewport={"width": 1512, "height": 950})
        projection = browser.new_context(viewport={"width": 1280, "height": 720})
        controller = desktop.new_page()
        display = projection.new_page()
        errors = []
        for page in [controller, display]:
            page.on("pageerror", lambda error: errors.append(str(error)))

        controller.goto(url + "/controller")
        display.goto(url + "/display")
        display.locator("body").click(position={"x": 45, "y": 45})
        expect(controller.locator("#connection")).to_have_attribute("data-state", "online")
        expect(display.locator("body")).to_have_text("")
        controller.locator("#file").set_input_files([str(file) for file in files])
        expect(controller.locator(".card")).to_have_count(5, timeout=25000)
        expect(controller.locator(".transition-card")).to_have_count(4)
        expect(controller.locator(".transition-card").nth(2)).to_have_attribute("aria-label", "Transition from cue 3 to cue 4")
        expect(controller.locator("#uploads")).to_contain_text("Ready")
        controller.get_by_text("Minimize", exact=True).click()

        controller.locator(".transition-card").first.click()
        controller.locator('select[name="type"]').select_option("Crossfade")
        controller.locator('input[name="duration"]').fill("0.4")
        controller.get_by_role("button", name="Apply", exact=True).click()
        expect(controller.locator(".transition-card").first).to_contain_text("Crossfade")
        controller.locator(".card").first.get_by_role("button", name="Loop", exact=True).click()
        controller.locator('select[name="type"]').select_option("Ping-Pong")
        controller.locator('input[name="count"]').fill("3")
        controller.locator('input[name="start"]').fill("0.2")
        controller.locator('input[name="end"]').fill("2.4")
        if os.environ.get("NEON_COMBINED") == "1":
            controller.locator('input[name="combined"]').check()
        controller.get_by_role("button", name="Prepare Reverse").click()
        expect(controller.locator(".card").first.locator(".badge")).not_to_have_text("NOT READY", timeout=15000)
        expect(controller.locator(".card").first.locator(".badge")).not_to_have_text("PROCESSING", timeout=15000)
        controller.get_by_role("button", name="Settings", exact=True).click()
        controller.locator('select[name="fallback"]').select_option(label="Afterparty.png")
        controller.get_by_role("button", name="Save settings").click()
        expect(controller.locator("#dialog")).not_to_be_visible()

        controller.locator(".cue-play").first.click()
        expect(controller.locator(".card").first.locator(".badge")).to_have_text("● LIVE", timeout=8000)
        expect(controller.locator(".card").first.locator(".loop-badge")).to_have_text("↔ 1/3")
        expect(controller.locator(".card").first.locator(".loop-badge")).to_have_text("↔ ← 1/3", timeout=6000)
        expect(display.locator("body")).to_have_text("")
        screenshot = os.environ.get("NEON_SCREENSHOTS")
        if screenshot:
            controller.screenshot(path=str(Path(screenshot) / "dashboard-desktop.png"))
        controller.get_by_role("button", name="Skip Loop", exact=True).click()
        expect(controller.locator(".card").first.locator(".loop-badge")).to_have_text("↔ 2/3")
        controller.get_by_role("button", name="Freeze", exact=True).click()
        expect(controller.locator("#program-badge")).to_have_text("FROZEN")
        displayed_video = display.locator(".deck").filter(has=display.locator("video")).first.locator("video")
        frozen_at = displayed_video.evaluate("v => v.currentTime")
        controller.wait_for_timeout(750)
        assert abs(displayed_video.evaluate("v => v.currentTime") - frozen_at) < .05
        controller.get_by_role("button", name="Blackout", exact=True).click()
        expect(display.locator("#blackout")).to_have_class("active")
        controller.get_by_role("button", name="Blackout", exact=True).click()
        controller.get_by_role("button", name="Freeze", exact=True).click()
        controller.get_by_role("button", name="Exit Loop", exact=True).click()
        controller.get_by_role("button", name="Exit now").click()
        expect(controller.locator(".card").nth(1).locator(".badge")).to_have_text("● LIVE", timeout=8000)
        controller.close()
        expect(display.locator("video[src]")).not_to_have_count(0)
        display.wait_for_timeout(3600)
        controller = desktop.new_page()
        controller.goto(url + "/controller")
        expect(controller.locator("#program-name")).not_to_have_text("Light Study 2.mp4", timeout=8000)

        controller.locator(".card").last.get_by_role("button", name="Actions for Afterparty.png").click()
        controller.get_by_role("button", name="Move to first").click()
        expect(controller.locator(".card-title").first).to_have_text("Afterparty.png")
        controller.locator(".cue-play").first.click()
        expect(display.locator("#stage img")).to_have_count(1)
        expect(controller.locator("#program-name")).to_have_text("Afterparty.png")
        controller.locator(".cue-play").nth(2).click()
        expect(controller.locator("#program-name")).to_have_text("Light Study 2.mp4")
        controller.get_by_role("button", name="More playback controls").click()
        controller.get_by_role("button", name="Fallback", exact=True).click()
        expect(controller.locator("#program-name")).to_have_text("Afterparty.png")
        controller.get_by_role("button", name="More playback controls").click()
        controller.get_by_role("button", name="Return to playlist").click()
        expect(controller.locator("#program-name")).to_have_text("Light Study 2.mp4")

        controller.set_viewport_size({"width": 820, "height": 1180})
        assert controller.locator("#grid").evaluate("el => getComputedStyle(el).gridTemplateColumns.split(' ').length") == 2
        if screenshot:
            controller.screenshot(path=str(Path(screenshot) / "dashboard-tablet.png"))
        controller.get_by_role("button", name="Settings", exact=True).click()
        controller.locator('select[name="theme"]').select_option("light")
        controller.get_by_role("button", name="Save settings").click()
        expect(controller.locator("html")).to_have_attribute("data-theme", "light")
        assert not errors, errors

        touch = browser.new_context(viewport={"width": 820, "height": 1180}, is_mobile=True, has_touch=True, device_scale_factor=2)
        touch_page = touch.new_page()
        touch_page.goto(url + "/controller")
        expect(touch_page.locator(".card")).to_have_count(5)
        boxes = [touch_page.locator(".position").nth(0).bounding_box(), touch_page.locator(".card").nth(2).bounding_box()]
        points = [{"x": box["x"] + box["width"] / 2, "y": box["y"] + min(box["height"] / 2, 70)} for box in boxes]
        touch_session = touch.new_cdp_session(touch_page)
        touch_session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [points[0]]})
        touch_session.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [points[1]]})
        touch_session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        expect(touch_page.locator(".card-title").nth(2)).to_have_text("Afterparty.png")
        touch.close()

        if os.environ.get("NEON_ENDURANCE_SECONDS"):
            normal = controller.locator(".card").first
            normal.locator(".loop-badge").click()
            controller.locator('select[name="type"]').select_option("Normal")
            controller.locator('input[name="count"]').fill("0")
            controller.locator('input[name="end"]').fill("0.55")
            controller.get_by_role("button", name="Save cue").click()
            normal.locator(".cue-play").click()
            expect(normal.locator(".badge")).to_have_text("● LIVE")
            controller.close()
            display.wait_for_timeout(int(os.environ["NEON_ENDURANCE_SECONDS"]) * 1000)
            controller = desktop.new_page()
            controller.goto(url + "/controller")
            expect(controller.locator(".card").first.locator(".badge")).to_have_text("● LIVE")
            loop_count = int(controller.locator(".card").first.locator(".loop-badge").inner_text().split("/")[0].split()[-1])
            assert loop_count > 20, loop_count
            print(f"Controller disconnected for {os.environ['NEON_ENDURANCE_SECONDS']} seconds, then observed cycle {loop_count}")

        controller.evaluate("navigator.serviceWorker.ready.then(() => true)")
        assert controller.evaluate("caches.has('neon-shell-v1')")
        desktop.set_offline(True)
        offline = desktop.new_page()
        offline.goto(url + "/controller")
        expect(offline.get_by_role("button", name="Add Media")).to_have_count(1)
        desktop.set_offline(False)
        browser.close()
    print("Chromium checks passed: uploads, dashboard, transitions, reverse, skip/exit, freeze, blackout, reconnect, image and fallback, reordering, tablet layout, themes and PWA shell")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="neon-browser-") as tmp:
        folder = Path(tmp)
        files = [fixture(folder, i) for i in range(5)]
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        env = dict(os.environ, NEON_DATA=str(folder / "data"), NEON_PORT=str(port), NEON_BIND="127.0.0.1", NEON_CERT="", NEON_KEY="")
        with subprocess.Popen(["node", "server.js"], cwd=ROOT, env=env) as server:
            try:
                for attempt in range(100):
                    try:
                        urlopen(url + "/api/me", timeout=.5).close()
                        break
                    except OSError:
                        if server.poll() is not None:
                            raise RuntimeError("Test host exited")
                        time.sleep(.1)
                else:
                    raise RuntimeError("Test host failed to start")
                run(url, files)
            finally:
                server.terminate()
