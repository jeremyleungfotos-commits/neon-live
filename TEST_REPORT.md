# Test report

| Test | Observed result |
| --- | --- |
| Node.js unit and integration suite | 6 tests passed. Covered loop math, startup, host authorization, remote pairing and revocation, origin checks, QR, interrupted upload rollback and resume, duplicate detection, invalid media, range responses, thumbnails, prepared reverse and combined files, reuse, stable cue IDs after reordering, protected deletion, command validation and persistence after restarting the server. |
| Chromium desktop and simulated tablet | Passed uploads of real H.264 and PNG fixtures, active playback and loop badges, crossfade selection, reverse playback, Skip Loop, Exit Loop, Freeze, Blackout, next cue advancement without the controller, media fallback and return, accessible reordering, simulated touch dragging, responsive grid, themes and offline PWA shell. |
| Chromium combined cycle | The same browser flow passed with prepared combined Ping-Pong playback. |
| Short endurance and disconnect | The controller closed for 60 seconds during an infinite normal loop over a 0.35-second range. The projector continued. The reconnected controller reported cycle 166 in the observed run. |
| HTTPS and WSS | Trusted temporary certificate accepted, Secure session cookie issued, and WebSocket state received over WSS. |
| Visual review | Rendered a 1512 × 950 desktop layout and 820 × 1180 tablet layout with actual imported fixture thumbnails. Checked the glowing active card, centred controls, row-wrap transitions and consistent card heights against the supplied design direction. |

## Limits of verification

Real iPad Safari, Home Screen installation on an iPad, Windows installation scripts, HDMI and kiosk placement, multi-hour playback, 4K, and multi-gigabyte event files remain to be rehearsed. The event checklist covers those steps. The browser suite ran on Linux Chromium. Its touch viewport does not substitute for an iPad.

## Current implementation limits

- One active projector per host. Additional device states are controller or monitor connections.
- Uploads resume within the running host and current authenticated session. Partial uploads are cleaned on host restart. Original media and completed assets persist.
- Reverse processing caps selected ranges at 180 seconds and prepares them at up to 720p and 30 fps. Combined cycles cover 0.2–20 seconds at up to 360p, 30 fps and without audio. Reverse mode can shift at boundaries in unusual VFR sources. Reverse audio is muted.
- SVG import, reverse audio modes, a live video program proxy, and optional advanced effect presets are outside this build. The program monitor uses a thumbnail and confirmed playback state.
- Uses numeric loop markers, a live seek slider and marker capture. The dialog has approximate transition previews and no drag handles for an independent range timeline.
- Freeze pauses playback. Blackout covers the output while playback continues. Full backups use the data-directory workflow and JSON event exports.
- iPad-safe shell caching requires trusted HTTPS. Authorization is local to the current host process.

## Reproduction

Run `npm test` for the Node suite. Install Python Playwright and its Chromium runtime for `python tests/browser.py`. Set `CHROMIUM` to use an already installed Chromium executable. Set `NEON_COMBINED=1` for the combined playback case or `NEON_ENDURANCE_SECONDS=60` for the timed controller disconnect case.
