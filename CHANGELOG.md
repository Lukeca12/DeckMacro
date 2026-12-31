# Changelog

## v0.4.0 — Experimental merged Steam Input output

- Default to an existing validated Steam virtual gamepad evdev node; no additional controller, no exclusive input grab.
- Explicit output-device selection and optional previous separate virtual-pad mode. Fail closed if no compatible device or ambiguous candidates.
- Preserve unrelated physical input and release only macro-owned keys/axes; guard trigger feedback.
- 61 backend and 18 frontend logic tests pass. Hardware/SteamOS game compatibility still needs testing.

## v0.3.5 — In-editor manual button selection

- Replace editor dropdowns with dedicated in-editor button and action selection pages, and numeric jump-to-step.
- Add-key opens its picker directly, returning to the same step without changing unrelated actions or delays.
- 69 automated tests pass; real-device menu navigation verification pending.

## v0.3.4 — Recording navigation isolation

- Capture gamepad and synthetic navigation events during recording in the current QAM window, keep the recording focus, and leave system escape buttons available.
- Touch-only save/cancel controls while recording; restore ordinary navigation when recording ends or the panel is hidden.
- 51 backend, 8 timing and 6 navigation guard tests pass; real Steam navigation verification pending.

## v0.3.3 — Secure SteamOS CA trust fix

- Explicitly load OS CA bundles for update HTTPS checks, preserving certificate and hostname verification.
- Clearer TLS, HTTP and rate-limit errors; no insecure fallback.
- 51 backend and 8 timing tests pass; network and native installation still need real-device verification.

## v0.3.2 — Uniform timing shortcut

- Batch set press duration and release-to-next-input interval independently, with 30/50/100/200 ms presets.
- Preview total duration, apply to the draft only, undo before subsequent step edits. Preserve input order and explicit waits; warn about overlapping buttons.
- 47 backend tests and 8 timing tests pass; physical-device UI verification pending.

## v0.3.1 — Rear-key binding and timing improvements

- Choose a macro on a dedicated selection page; save from the individual rear-key page and keep the menu open after arming. Show saved/armed/failed state and last detected rear key.
- Per-key once, toggle-repeat, and hold-repeat modes, with release cancellation and no overlapping playback.
- Clear post-record delay editing entry, direct timing adjustments, previous/next step and save from the step page.
- 47 automated tests, including Legion Y2 hold, trigger modes, and failed activation persistence; physical-device verification pending.

## v0.3.0 — Organized interface and in-plugin updates

- Four-entry home; separate record, macro library, macro detail, playback, rear-key settings, diagnostics and update pages.
- Separate macro timeline and per-step editor, with paginated macro list.
- Explicit GitHub release check, numeric version comparison and SHA-256 validation; request Decky Loader native update confirmation. No custom installer.
- 40 backend tests pass and TypeScript/rollup build pass; Decky UI and self-update require physical-device verification.

## v0.2.3 — Legion Go S support and live recording

- Read Legion Go S physical HID and InputPlumber virtual Deck HID (28de:12ff).
- Keep the recording page open, showing current held keys, recent steps, delays, count and elapsed time.
- Touch stop/save or cancel, with optional L3+R3 stop; add Steam UI input fallback.
- Support Y1/Y2 independent rear-key bindings on Legion Go S.
- 34 backend tests pass; physical-device and Steam UI compatibility not yet verified.

## v0.2.2 — Root permission and one-step tap

- Use the Decky root manifest flag; show effective UID and all input nodes.
- Fall back to read-only HID raw identity ioctl when sysfs does not identify the Deck.
- Add editable tap steps with independent pre-delay and hold duration.
- Allow short finite direct playback without input monitoring in Auto mode; require UI stop.
- 29 automated tests pass; real hardware remains unverified.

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
