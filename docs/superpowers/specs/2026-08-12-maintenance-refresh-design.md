# Maintenance Refresh Design

## Goal

Make Chinese Stroke Order Generator unambiguously open source and refresh its maintenance baseline without changing the intended GIF appearance or command-line workflow.

The completed update should:

- add an explicit MIT license;
- run on Node.js 22.12 or newer with current Puppeteer and Hanzi Writer releases;
- avoid fetching Hanzi Writer code or stroke data from a CDN at generation time;
- reject invalid CLI input instead of silently doing no work or writing unsafe paths;
- include fast automated tests plus a real one-character GIF smoke test;
- document the actual prerequisites, dimensions, commands, and output behavior.

## Current State

- `package.json` declares MIT, but the repository has no `LICENSE` file.
- Puppeteer is pinned through `^21.5.0`; the lockfile resolves 21.11.0.
- Hanzi Writer is declared as `^2.2.2`, the lockfile resolves 2.3.0, and `index.html` independently loads 2.2.2 from jsDelivr.
- Even with a local Hanzi Writer script, the default loader would still fetch each character's stroke data from jsDelivr.
- The README says the canvas is 200 by 200 even though the implementation uses a 500 by 500 character canvas and a 540 by 540 captured viewport.
- FFmpeg is required for GIF output but is not listed as a prerequisite.
- A non-positive concurrency value can produce a successful-looking run with no workers.
- Temporary frame files are removed only after a successful encode.

## Chosen Approach

### Licensing and package metadata

Add the standard MIT license with `Copyright (c) 2025-2026 Yao Li`. MIT covers this repository's original code, not bundled third-party data. Keep the package license field as `MIT`, add `engines.node: ">=22.12.0"`, and declare pnpm as the authoritative package manager used to regenerate the lockfile.

Upgrade the direct runtime dependencies to:

- Puppeteer 25.6.x;
- Hanzi Writer 3.7.x.
- hanzi-writer-data 2.0.1.

The lockfile remains the reproducible source for exact transitive versions. `pnpm install --frozen-lockfile` is the verified reproducible installation path. The README may mention that the npm scripts can still be invoked through npm after dependencies exist, but it must not describe `npm install` as a lockfile-reproducible installation.

The `hanzi-writer-data` package is derived from Arphic fonts and is distributed under the Arphic Public License. Preserve its upstream license file through normal package installation and add a third-party data attribution to the README so the repository does not imply that the stroke data is MIT-licensed.

### Reproducible rendering

Replace the remote jsDelivr script in `index.html` with the browser bundle from the installed `hanzi-writer` package. The generator already opens the page from the repository with a `file://` URL, so a repository-relative `node_modules` script path loads the library locally after dependency installation.

Before navigation, Node reads the requested character JSON from the installed `hanzi-writer-data` package and injects that parsed object into the page. `index.html` supplies a custom `charDataLoader` that returns only the injected data. Load-success and load-error callbacks set explicit page state, and generation waits for the success state rather than a fixed timer. Puppeteer rejects any HTTP or HTTPS page request so an accidental return to remote code or data loading fails visibly. The smoke test therefore validates offline rendering instead of merely validating a local script tag.

The existing visual settings—500 by 500 canvas, colors, timing, watermark, and 540 by 540 capture—remain unchanged. A generated GIF is compared structurally rather than pixel-for-pixel because browser rendering and GIF palettes may vary across platforms.

### CLI hardening and cleanup

Keep the existing commands and JSON formats. Replace every removed `page.waitForTimeout()` call with a small Promise-based delay helper compatible with Puppeteer 25. Add independently testable helpers for:

- validating exactly one Unicode code point, rejecting whitespace, control characters, dots, and path separators, and confirming matching local stroke data exists;
- parsing concurrency as a positive integer;
- loading and deduplicating both supported JSON shapes;
- resolving target-specific paths and proving that each temporary directory is a direct child of the configured temporary root before any create or delete;
- cleaning a target's temporary frame directory on both success and failure.

Validate an entire batch—including local stroke-data availability—before starting any Chromium instance. Top-level failures and any per-character batch failure must set a non-zero process exit code.

Browser shutdown remains in `finally`. Temporary-frame cleanup also moves to a `finally` path. Cleanup or browser-close failures are reported but must not replace the primary generation error.

FFmpeg writes to a target-specific temporary `.gif` inside the validated temporary directory. Only a successful encode is atomically renamed to the final `output/{character}.gif` path. A failed encode therefore cannot leave a corrupt final artifact that a later run would skip. Final-path existence is still checked before work begins to preserve the current skip behavior.

Do not add a new CLI framework or change the output naming convention.

### Tests and verification

Use Node's built-in `node:test` runner to avoid another development dependency. Unit tests cover:

- simple-array and legacy-record JSON parsing;
- whitespace trimming and deduplication;
- empty, malformed, and unsupported input;
- positive concurrency parsing and rejection of zero, negative, fractional, and non-numeric values;
- unsafe character/path input and missing local stroke data;
- temporary and final path containment.

Subprocess-level CLI tests cover invalid JSON, invalid concurrency, absent FFmpeg, and mixed-success batches. Lifecycle tests use narrow dependency injection for browser launch and command execution to prove that page-load, data-load, screenshot, and FFmpeg failures close the browser, remove temporary files, do not create a final GIF, and preserve the primary error when cleanup also fails.

Verification consists of:

1. clean dependency installation with the updated lockfile;
2. unit tests;
3. production dependency audit with any unresolved advisory reported explicitly;
4. syntax/static checks available in the repository;
5. generation of one fresh Chinese-character GIF in an isolated temporary output root with all HTTP/HTTPS page requests blocked;
6. `ffprobe` confirmation that the GIF is non-empty, has the expected 540 by 540 dimensions, contains more than one frame, has a plausible duration, and leaves no temporary frame directory or partial GIF behind.

The generated smoke-test artifact is not committed.

### Documentation

Update the README with:

- MIT license badge/text;
- Node.js 22.12+ and FFmpeg prerequisites;
- pnpm installation plus npm-compatible script invocation examples, with pnpm identified as the reproducible path;
- the actual 500 by 500 canvas and 540 by 540 output dimensions;
- batch concurrency constraints;
- local dependency behavior and troubleshooting notes;
- test and license sections, including Arphic Public License attribution for `hanzi-writer-data`.

## Error Handling

- Missing or malformed JSON produces a concise error and a non-zero exit code.
- Invalid characters, missing local stroke data, or invalid concurrency fail before launching Chromium.
- Missing FFmpeg is detected once before any Chromium instance is launched.
- Data-load, page, screenshot, and encoding failures close Chromium and remove only the validated target-specific temporary directory and temporary GIF.
- Any batch task failure produces a non-zero overall exit status after the summary is printed.
- Cleanup errors are reported but do not replace the primary generation error.

## Compatibility and Risk

The deliberate compatibility break is the minimum Node.js version, raised to 22.12 because Puppeteer 25 requires it. CLI command names, JSON schemas, visual settings, and output paths remain compatible.

The highest-risk change is the two-major-version Puppeteer upgrade. Puppeteer 25 has removed `page.waitForTimeout()`, so replacing those calls is a planned compatibility change rather than a fallback discovered during testing. The offline GIF smoke test is the release gate. If another Puppeteer 25 or Hanzi Writer 3 API incompatibility appears, implementation updates the affected call while keeping the user-approved dependency versions; it does not silently downgrade dependencies or weaken the smoke test.

## Out of Scope

- redesigning the GIF appearance or watermark;
- adding a hosted API or graphical interface;
- adding GitHub Actions or release automation;
- publishing an npm package;
- changing HanziStroke.com;
- committing generated GIF or temporary frame files.

## Rollback

The update is contained in one maintenance branch. Reverting its implementation commit restores the previous dependencies and behavior; no database, service, or hosted migration is involved.
