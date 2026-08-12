const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
    generatePreparedGIF,
    getCharactersFromJSON,
    loadCharacterData,
    main,
    normalizeCharacter,
    parseCharacterList,
    parseConcurrency,
    prepareCharacter,
    resolveTargetPaths,
    runWithConcurrencyLimit
} = require('../generate');

function createTemporaryRoot(t, prefix = 'hanzi-generator-test-') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => {
        assert.equal(path.dirname(root), os.tmpdir());
        fs.rmSync(root, { recursive: true, force: true });
    });
    return root;
}

function createFakeBrowser(options = {}) {
    let evaluateCount = 0;
    const state = { closed: false, screenshots: 0 };
    const page = {
        on() {},
        async setRequestInterception() {},
        async evaluateOnNewDocument() {},
        async setViewport() {},
        async goto() {
            if (options.failAt === 'goto') {
                throw new Error('page load failed');
            }
        },
        async waitForFunction() {},
        async evaluate() {
            evaluateCount += 1;
            if (evaluateCount === 1) {
                return { ready: !options.animationError, error: options.animationError || null };
            }
            if (evaluateCount === 3) {
                return true;
            }
            return undefined;
        },
        async screenshot(screenshotOptions) {
            state.screenshots += 1;
            if (options.failAt === 'screenshot') {
                throw new Error('screenshot failed');
            }
            fs.writeFileSync(screenshotOptions.path, 'png');
        }
    };
    const browser = {
        async newPage() {
            return page;
        },
        async close() {
            state.closed = true;
            if (options.failAt === 'close') {
                throw new Error('browser close failed');
            }
        }
    };

    return { browser, state };
}

function createTask(t, character = '中') {
    const root = createTemporaryRoot(t);
    const config = {
        outputDir: path.join(root, 'output'),
        tempDir: path.join(root, 'temp')
    };
    return {
        config,
        task: prepareCharacter(character, config)
    };
}

function fakeFFmpeg(options = {}) {
    return (command, args) => {
        assert.equal(command, 'ffmpeg');
        if (args[0] === '-version') {
            return;
        }
        if (options.failEncoding) {
            throw new Error('ffmpeg failed');
        }
        fs.writeFileSync(args.at(-1), 'GIF89a');
    };
}

test('normalizes one safe Unicode character', () => {
    assert.equal(normalizeCharacter(' 中 '), '中');
    assert.throws(() => normalizeCharacter(''), /exactly one Unicode character/u);
    assert.throws(() => normalizeCharacter('中文'), /exactly one Unicode character/u);
    assert.throws(() => normalizeCharacter('.'), /Unsafe character/u);
    assert.throws(() => normalizeCharacter('/'), /Unsafe character/u);
    assert.throws(() => normalizeCharacter(123), /must be strings/u);
});

test('parses concurrency as a positive integer', () => {
    assert.equal(parseConcurrency(undefined), 3);
    assert.equal(parseConcurrency('4'), 4);
    for (const value of ['0', '-1', '1.5', 'many']) {
        assert.throws(() => parseConcurrency(value), /positive integer/u);
    }
});

test('parses, trims, and deduplicates supported JSON shapes', () => {
    assert.deepEqual(parseCharacterList(['中', ' 文 ', '中']), ['中', '文']);
    assert.deepEqual(
        parseCharacterList({ data: { records: [{ word: '中' }, {}, { word: '文' }] } }),
        ['中', '文']
    );
    assert.throws(() => parseCharacterList({ characters: ['中'] }), /must be an array/u);
    assert.throws(() => parseCharacterList([]), /does not contain/u);
});

test('reports malformed JSON with its path', (t) => {
    const root = createTemporaryRoot(t);
    const jsonPath = path.join(root, 'characters.json');
    fs.writeFileSync(jsonPath, '{broken');
    assert.throws(() => getCharactersFromJSON(jsonPath), new RegExp(jsonPath.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'));
});

test('loads local stroke data and rejects missing data', () => {
    assert.ok(loadCharacterData('中').strokes.length > 0);
    assert.throws(() => loadCharacterData('a'), /No local Hanzi Writer data/u);
});

test('keeps output and temporary targets directly under their roots', () => {
    const paths = resolveTargetPaths('中', { outputDir: './output', tempDir: './temp' });
    assert.equal(path.dirname(paths.outputPath), paths.outputRoot);
    assert.equal(path.dirname(paths.tempFrameDir), paths.tempRoot);
    assert.throws(
        () => resolveTargetPaths('../escape', { outputDir: './output', tempDir: './temp' }),
        /must be a direct child/u
    );
});

test('publishes a successful encode atomically and removes temporary frames', async (t) => {
    const { config, task } = createTask(t);
    const { browser, state } = createFakeBrowser();
    let launchOptions;
    const outputPath = await generatePreparedGIF(
        task,
        { ...config, fps: 1, totalDuration: 1 },
        {
            delayFn: async () => {},
            execFileSyncFn: fakeFFmpeg(),
            launchBrowser: async (options) => {
                launchOptions = options;
                return browser;
            }
        }
    );

    assert.equal(outputPath, task.paths.outputPath);
    assert.equal(fs.readFileSync(outputPath, 'utf8'), 'GIF89a');
    assert.equal(fs.existsSync(task.paths.tempFrameDir), false);
    assert.equal(state.closed, true);
    assert.equal(state.screenshots, 1);
    assert.equal(launchOptions.headless, 'shell');
    assert.deepEqual(launchOptions.args, []);
});

test('removes frames and leaves no final GIF after a screenshot failure', async (t) => {
    const { config, task } = createTask(t);
    const { browser, state } = createFakeBrowser({ failAt: 'screenshot' });

    await assert.rejects(
        generatePreparedGIF(
            task,
            { ...config, fps: 1, totalDuration: 1 },
            {
                delayFn: async () => {},
                execFileSyncFn: fakeFFmpeg(),
                launchBrowser: async () => browser
            }
        ),
        /screenshot failed/u
    );

    assert.equal(fs.existsSync(task.paths.outputPath), false);
    assert.equal(fs.existsSync(task.paths.tempFrameDir), false);
    assert.equal(state.closed, true);
});

test('cleans up after page navigation fails', async (t) => {
    const { config, task } = createTask(t);
    const { browser, state } = createFakeBrowser({ failAt: 'goto' });

    await assert.rejects(
        generatePreparedGIF(
            task,
            { ...config, fps: 1, totalDuration: 1 },
            {
                delayFn: async () => {},
                execFileSyncFn: fakeFFmpeg(),
                launchBrowser: async () => browser
            }
        ),
        /page load failed/u
    );

    assert.equal(fs.existsSync(task.paths.outputPath), false);
    assert.equal(fs.existsSync(task.paths.tempFrameDir), false);
    assert.equal(state.closed, true);
});

test('cleans up after local character data is rejected by the page', async (t) => {
    const { config, task } = createTask(t);
    const { browser, state } = createFakeBrowser({ animationError: 'invalid stroke data' });

    await assert.rejects(
        generatePreparedGIF(
            task,
            { ...config, fps: 1, totalDuration: 1 },
            {
                delayFn: async () => {},
                execFileSyncFn: fakeFFmpeg(),
                launchBrowser: async () => browser
            }
        ),
        /invalid stroke data/u
    );

    assert.equal(fs.existsSync(task.paths.outputPath), false);
    assert.equal(fs.existsSync(task.paths.tempFrameDir), false);
    assert.equal(state.closed, true);
});

test('removes a partial encode and leaves no final GIF after FFmpeg fails', async (t) => {
    const { config, task } = createTask(t);
    const { browser, state } = createFakeBrowser();

    await assert.rejects(
        generatePreparedGIF(
            task,
            { ...config, fps: 1, totalDuration: 1 },
            {
                delayFn: async () => {},
                execFileSyncFn: fakeFFmpeg({ failEncoding: true }),
                launchBrowser: async () => browser
            }
        ),
        /ffmpeg failed/u
    );

    assert.equal(fs.existsSync(task.paths.outputPath), false);
    assert.equal(fs.existsSync(task.paths.tempFrameDir), false);
    assert.equal(state.closed, true);
});

test('preserves the primary error when cleanup and browser close also fail', async (t) => {
    const { config, task } = createTask(t);
    const { browser } = createFakeBrowser({ failAt: 'close' });
    browser.newPage = async () => {
        throw new Error('primary page failure');
    };
    const warnings = [];
    const fsWithBrokenCleanup = new Proxy(fs, {
        get(target, property) {
            if (property === 'rmSync') {
                return () => {
                    throw new Error('cleanup failed');
                };
            }
            const value = target[property];
            return typeof value === 'function' ? value.bind(target) : value;
        }
    });

    await assert.rejects(
        generatePreparedGIF(
            task,
            { ...config, fps: 1, totalDuration: 1 },
            {
                delayFn: async () => {},
                execFileSyncFn: fakeFFmpeg(),
                fsImpl: fsWithBrokenCleanup,
                launchBrowser: async () => browser,
                logger: { warn: (message) => warnings.push(message) }
            }
        ),
        /primary page failure/u
    );
    assert.equal(warnings.length, 2);
});

test('collects mixed success, skip, and failure results', async () => {
    const makeTask = (character, skip = false) => ({
        character,
        skip,
        paths: { outputPath: `/output/${character}.gif` }
    });
    const tasks = [makeTask('中', true), makeTask('文'), makeTask('字')];
    const summary = await runWithConcurrencyLimit(tasks, 2, async (task) => {
        if (task.character === '字') {
            throw new Error('intentional failure');
        }
        return task.paths.outputPath;
    });

    assert.equal(summary.skipped.length, 1);
    assert.equal(summary.results.length, 1);
    assert.deepEqual(summary.errors, [{ character: '字', error: 'intentional failure' }]);
});

test('validates a complete batch before launching Chromium', async (t) => {
    const root = createTemporaryRoot(t);
    const jsonPath = path.join(root, 'characters.json');
    fs.writeFileSync(jsonPath, JSON.stringify(['中', 'a']));
    let launchCount = 0;

    await assert.rejects(
        main([jsonPath], {
            config: {
                outputDir: path.join(root, 'output'),
                tempDir: path.join(root, 'temp')
            },
            execFileSyncFn: fakeFFmpeg(),
            launchBrowser: async () => {
                launchCount += 1;
                return createFakeBrowser().browser;
            }
        }),
        /No local Hanzi Writer data/u
    );

    assert.equal(launchCount, 0);
});

test('CLI rejects invalid concurrency before launching Chromium', () => {
    const result = spawnSync(process.execPath, ['generate.js', 'input/characters.json', '0'], {
        cwd: path.resolve(__dirname, '..'),
        encoding: 'utf8'
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /positive integer/u);
});

test('CLI reports missing FFmpeg before launching Chromium', () => {
    const result = spawnSync(process.execPath, ['generate.js', '永'], {
        cwd: path.resolve(__dirname, '..'),
        encoding: 'utf8',
        env: { ...process.env, PATH: '' }
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /FFmpeg is required/u);
});
