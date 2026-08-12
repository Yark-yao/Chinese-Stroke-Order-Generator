const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { generateGIF } = require('../generate');

async function run() {
    const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hanzi-gif-smoke-'));
    const outputDir = path.join(temporaryRoot, 'output');
    const tempDir = path.join(temporaryRoot, 'frames');

    try {
        const outputPath = await generateGIF('永', {
            fps: 10,
            totalDuration: 1200,
            outputDir,
            tempDir
        });

        const probe = JSON.parse(execFileSync(
            'ffprobe',
            [
                '-v', 'error',
                '-count_frames',
                '-select_streams', 'v:0',
                '-show_entries', 'stream=width,height,nb_read_frames:format=duration',
                '-of', 'json',
                outputPath
            ],
            { encoding: 'utf8' }
        ));
        const stream = probe.streams[0];
        const duration = Number(probe.format.duration);
        const frameHashOutput = execFileSync(
            'ffmpeg',
            ['-v', 'error', '-i', outputPath, '-f', 'framemd5', '-'],
            { encoding: 'utf8' }
        );
        const frameHashes = frameHashOutput
            .split('\n')
            .filter((line) => line && !line.startsWith('#'))
            .map((line) => line.split(',').at(-1).trim());

        assert.equal(stream.width, 540);
        assert.equal(stream.height, 540);
        assert.ok(Number(stream.nb_read_frames) > 1, 'GIF must contain more than one frame.');
        assert.ok(new Set(frameHashes).size > 1, 'GIF frames must contain visible animation changes.');
        assert.ok(duration >= 0.5, 'GIF duration must be at least 0.5 seconds.');
        assert.equal(fs.existsSync(path.join(tempDir, '永')), false);
        assert.ok(fs.statSync(outputPath).size > 0);

        console.log(`Smoke test passed: ${outputPath}`);
    } finally {
        assert.equal(path.dirname(temporaryRoot), os.tmpdir());
        assert.match(path.basename(temporaryRoot), /^hanzi-gif-smoke-/u);
        fs.rmSync(temporaryRoot, { recursive: true, force: true });
    }
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
