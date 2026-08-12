# Chinese Stroke Order Generator (GIF)

Generate Chinese character stroke-order animation GIFs with Hanzi Writer, Puppeteer, and FFmpeg.

> **Live demo and dictionary:** [HanziStroke.com](https://hanzistroke.com) provides stroke order, meanings, and HSK information.
>
> **Printable worksheets:** Use the [HanziStroke Worksheet Maker](https://www.hanzistroke.com/worksheet-generator) for custom PDF writing practice sheets.

## Prerequisites

- Node.js 22.12 or newer
- [pnpm 10.34.5](https://pnpm.io/installation) through Corepack
- [FFmpeg](https://ffmpeg.org/download.html), including `ffprobe`

Install FFmpeg on macOS:

```bash
brew install ffmpeg
```

Install FFmpeg on Debian or Ubuntu:

```bash
sudo apt-get update
sudo apt-get install ffmpeg
```

## Installation

Enable Corepack and install the lockfile-pinned dependencies:

```bash
corepack enable
corepack pnpm install --frozen-lockfile
```

Puppeteer normally installs its matching Chrome Headless Shell build during dependency installation. If that step was skipped, run:

```bash
corepack pnpm exec puppeteer browsers install chrome-headless-shell
```

You can also use an existing Chrome installation by setting `PUPPETEER_EXECUTABLE_PATH`.

## Usage

Generate a GIF for one character:

```bash
corepack pnpm generate 中
```

The equivalent npm-script invocation also works after dependencies are installed:

```bash
npm run generate -- 中
```

If no character is specified, the generator uses `中`.

### Batch generation

The default batch command reads `input/characters.json`:

```bash
corepack pnpm batch-generate
```

Use another JSON file and an optional positive concurrency value:

```bash
node generate.js path/to/characters.json 3
```

Simple array format:

```json
["中", "文"]
```

Legacy record format remains supported:

```json
{
  "data": {
    "records": [
      { "word": "中" },
      { "word": "文" }
    ]
  }
}
```

Every entry is validated before Chrome starts. Each entry must contain exactly one Unicode character with local Hanzi Writer stroke data. Duplicate characters are generated once.

## Output

GIF files are written to `output/{character}.gif`.

- Hanzi Writer canvas: 500 by 500 pixels
- Captured GIF viewport: 540 by 540 pixels
- Default frame rate: 15 FPS
- Default capture duration: 10 seconds

Existing output files are skipped. FFmpeg writes to a target-specific temporary file and publishes it atomically, so a failed encode cannot leave a corrupt final GIF.

## Offline and security behavior

After installation, generation loads both Hanzi Writer and character stroke data from local packages. HTTP and HTTPS page requests are blocked during rendering so accidental CDN access fails visibly.

Chromium sandboxing is enabled by default. In a trusted container that cannot provide a browser sandbox, you may explicitly opt out:

```bash
PUPPETEER_NO_SANDBOX=1 corepack pnpm generate 中
```

Disabling the sandbox reduces browser isolation and should not be the default on developer machines or general-purpose servers.

## Development checks

Run syntax checks and unit/CLI/lifecycle tests:

```bash
corepack pnpm run check
corepack pnpm test
```

Run the real offline GIF smoke test:

```bash
corepack pnpm run test:smoke
```

The smoke test creates an isolated temporary output, verifies a multi-frame 540 by 540 GIF with `ffprobe`, and removes the artifact afterward.

## Configuration

Default rendering settings are defined in `generate.js`:

- `width`: character canvas width, 500 pixels
- `height`: character canvas height, 500 pixels
- `fps`: frame rate, 15
- `totalDuration`: capture duration, 10,000 milliseconds
- `outputDir`: final GIF directory, `./output`
- `tempDir`: temporary frame directory, `./temp`

Visual colors, stroke timing, and the HanziStroke watermark are defined in `index.html`.

## License

The original code in this repository is released under the [MIT License](LICENSE).

Character stroke data is provided by [`hanzi-writer-data`](https://github.com/chanind/hanzi-writer-data), derived from Arphic fonts and distributed under the Arphic Public License included with that package. Hanzi Writer and other dependencies retain their respective upstream licenses.
