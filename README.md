# NEON LIVE

[Project website](https://jeremyleungfotos-commits.github.io/neon-live/)

NEON LIVE runs an event playlist on a projector connected to the host laptop. The controller runs on that host, another laptop, or an iPad. It sends commands over the local network. The projector browser reads media directly from the host SSD.

## Quick start on Windows

1. Install **Node.js 22 or newer** and **FFmpeg with FFprobe and libx264**. Add them to PATH.
2. Extract this project to a writable folder on the host SSD. Run `setup.bat`, then `start.bat`. Setup downloads npm dependencies once. Keep the terminal open during the event.
3. Open [Host Management](http://localhost:8080/host) and [Controller Mode](http://localhost:8080/controller) on the host.
4. Choose **Add Media**, upload files, and arrange the cues. Drag their number tiles or use the cue actions menu.
5. Open [Display Mode](http://localhost:8080/display) in a separate window. Move it to the projector on an extended desktop. Click the black window once to initialize playback and request fullscreen.
6. Scan the QR code shown in Host Management with the iPad, or enter the printed LAN controller URL. Pair using the six-digit code.
7. Choose fallback media in Controller Settings. Run **Prepare All Media** and **Run checks** in Host Management. Rehearse, enable **Live Event**, and take the first cue.

On macOS and Linux run `sh ./setup.sh` followed by `sh ./start.sh`. The equivalent commands are `npm ci --omit=dev` and `npm start`. Localhost authorizes the host interface.

## Projector and kiosk

In Windows use **Win + P → Extend**. Move a dedicated Chrome or Edge window to the projector before entering fullscreen. Take a test cue before opening the event. Audio starts muted by default.

For a dedicated Edge kiosk session, close any previous dedicated kiosk window. Run the following PowerShell command with the path to your Edge executable.

    & "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe" --kiosk http://localhost:8080/display --edge-kiosk-type=fullscreen --no-first-run

Chrome accepts the corresponding `--kiosk http://localhost:8080/display` argument. Verify monitor placement with the equipment on site. The ordinary extended-desktop workflow lets you position the window before entering fullscreen.

## Controller

- The numbered cards run in reading order. A transition card shows its destination cue number, including across a row break. An outgoing transition follows its media card when moved.
- Tap the centre button to take a card live or play/pause the current cue. The time slider seeks the active cue. **⋯** opens cue settings, FX, preview, duplicate, and reorder actions.
- Use the playlist selector for **Sequential**, **Manual**, **Shuffle** and **Repeat playlist**. **Quick Launch** holds up to nine pins. Preview has a separate **TAKE** action. The program monitor shows the current thumbnail with real playback state.
- **Media Library** supports search, category tags, favorites and media type. Import from file or folder selection or drop media onto the dashboard. Files are uploaded to the host once.
- Use H.264 8-bit 4:2:0 / AAC in MP4 for predictable playback. WebM and MOV depend on the installed decoder and source streams. Host Management can produce AVC copies for supported sources that need conversion. Test 4K and long files on the actual projector host.
- JPG, PNG, WebP, GIF and AVIF are accepted subject to FFmpeg and browser support. GIFs animate natively. An image duration of zero holds until another cue is taken. **Fit** adds letterboxing and **Fill** crops.
- **Performance mode** uses cuts and reduced effects and skips speculative preloading. Use it if transitions overload the projector host.
- Host Management shows storage, RAM, available CPU load, WebSocket latency, rendered video frames, reported errors and processing jobs.

## Loops and recovery

One Normal loop is one forward leg. One Ping-Pong loop is a forward and reverse cycle. Set count to zero for infinite playback, or choose an elapsed-time target and boundary behavior. The range applies when a loop mode is enabled. Use **Prepare Reverse** after changing a Ping-Pong range. Reverse defaults to silent and uses a locally generated file. For a short animation, **Use combined silent clip** prepares a 360p forward-plus-reverse file to avoid a decoder switch on the turn.

**Skip Loop** skips one cycle. **Exit Loop** can end repetition immediately, after the current direction, or after the current cycle. Cue settings define what happens next. **Freeze** pauses the public playback. **Blackout** covers it while playback continues. **Fallback** and **Return to playlist** are in the playback menu. A failed cue attempts the configured fallback.

The projector continues if the controller disconnects. Reopening the controller retrieves the confirmed playback state. After a host restart, reopen and initialize the display and select the original playlist. In Host Management, **Restore cue** restores the available checkpoint paused. Resume explicitly.

## iPad and local networking

Use an event router or hotspot if the school Wi-Fi isolates clients. Connect the host and iPad to the same network. An Ethernet-connected host works with a Wi-Fi iPad when they can reach each other. On Windows, allow Node.js on the private event network if the firewall prompts. If the connection fails, verify the printed IP and port, firewall, client isolation, and certificate trust.

In Safari open the printed LAN controller address. Tap **Share → Add to Home Screen**, enable **Open as Web App** when offered, then tap **Add**. Launch the installed app and enter the pairing code if requested.

HTTP supports LAN pairing and control. The offline controller shell requires a secure context. Use trusted HTTPS for the full iPad PWA workflow.

1. Reserve a LAN IP or use a stable LAN name. Issue a certificate with that IP or name as a subject alternative name, together with `localhost` and `127.0.0.1`.
2. For example, use [mkcert](https://github.com/FiloSottile/mkcert) and run `mkcert -install` on the host. Replace the example IP with the host address.

       mkcert -cert-file neon-cert.pem -key-file neon-key.pem localhost 127.0.0.1 192.168.50.10
       $env:NEON_CERT = 'neon-cert.pem'
       $env:NEON_KEY = 'neon-key.pem'
       ./start.bat

3. On the iPad, install the event CA public root certificate. In **Settings → General → About → Certificate Trust Settings**, enable full trust. Keep both private keys on the host. Use Safari to open the HTTPS LAN address and confirm it connects without a certificate warning.
4. For a custom DNS name, add that hostname to `NEON_HOSTNAMES` and use it in Safari. WebSocket traffic uses WSS automatically over HTTPS.

[Apple iPad Home Screen guide](https://support.apple.com/en-gb/guide/ipad/ipad8f1f7a29/27/ipados/27) · [Apple certificate trust instructions](https://support.apple.com/en-ie/102390)

| Environment variable | Default or purpose |
| --- | --- |
| `NEON_DATA` | `data`, the SSD directory for media and session state |
| `NEON_PORT` | 8080 for HTTP, 8443 for HTTPS |
| `NEON_BIND` | `0.0.0.0` |
| `NEON_CERT`, `NEON_KEY` | Paths to a trusted HTTPS certificate and its key |
| `NEON_HOSTNAMES` | Comma-separated extra allowed LAN hostnames |
| `NEON_FFMPEG`, `NEON_FFPROBE` | Optional executable paths |

## Backups and tests

Export a playlist from **Playlists** or export the event from **Host Management**. When importing on another host, upload the same originals before importing the playlist. For a full backup, stop the host, copy its whole data directory, then restart. To restore into a clean installation, point `NEON_DATA` at a copy of that backup. Pairing credentials are reissued at startup.

    npm test
    python -m pip install playwright
    python -m playwright install chromium
    python tests/browser.py

See [Event checklist](EVENT_CHECKLIST.md), [architecture](ARCHITECTURE.md) and [test results and known limitations](TEST_REPORT.md).
