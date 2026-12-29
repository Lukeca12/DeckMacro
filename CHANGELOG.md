# Changelog

## v0.2.1 — Native input detection and recording fix

- Native Steam Deck HID supports digital button recording and ordinary combo/direct playback.
- Auto input detection prefers native HID and falls back to evdev.
- Added input diagnostics for HID reports, device nodes, evdev, root and uinput.
- 24 automated tests pass; device-specific behavior remains unverified on physical hardware.

## v0.2.0 — Four native rear-button bindings (experimental)

- Bind L4, L5, R4 and R5 independently to saved macros with individual repeat/gap settings.
- Read Valve Deck native HID state in Gaming Mode without writing device reports.
- Press the active rear button again to stop; another rear button safely switches macros.
- Persist rear-button assignments; never auto-arm on startup.
- Stop/release on emergency chord or lost HID stream.
- Sixteen automated tests pass; real Steam Deck hardware compatibility is not yet verified.

## v0.1.0 — Initial experimental release

- Record gamepad button press/release sequences in Gaming Mode.
- Edit each step and delay, insert/delete/duplicate/reorder steps.
- Save, rename, duplicate and delete macros.
- Trigger playback and repeat with a configurable gap; emergency stop.
- Eight automated backend tests and TypeScript build pass.
- Steam Deck hardware integration is not yet verified.
