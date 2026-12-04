# Development log

- Inspected the specification, reference image and workspace. No prior app or Git repository was present.
- Implemented the local Express and WebSocket foundation and versioned JSON store.
- Added resumable uploads, FFprobe validation, local thumbnails, range serving and single-job processing.
- Implemented separate native display decks and live cue progression. The controller renders actual projector state.
- Added the controller dashboard with reference-led visual cards, outgoing transition cards, stable cue IDs, touch grips and reordering actions.
- Added event tools, HTTPS configuration, Home Screen shell and startup scripts.
- Fixed startup when the runtime restricts network-interface enumeration. Restricted FFmpeg input demuxers and removed job callbacks from snapshots.
- Replaced browser-dependent transport glyphs after Chromium screenshot inspection and aligned all cards within a row.
- Test results and outstanding hardware checks are in TEST_REPORT.md.
