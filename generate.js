const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const puppeteer = require('puppeteer');

const DEFAULT_CONFIG = Object.freeze({
    character: '中',
    width: 500,
    height: 500,
    fps: 15,
    totalDuration: 10000,
    outputDir: './output',
    tempDir: './temp'
});

const DEFAULT_CONCURRENCY = 3;
const CHARACTER_DATA_ROOT = path.dirname(require.resolve('hanzi-writer-data/package.json'));

function delay(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function normalizeCharacter(value) {
    if (typeof value !== 'string') {
        throw new TypeError('Character entries must be strings.');
    }

    const character = value.trim();
    if (Array.from(character).length !== 1) {
        throw new Error(`Expected exactly one Unicode character, received: ${JSON.stringify(value)}`);
    }
    if (/[.\/\\\u0000-\u001F\u007F\s]/u.test(character)) {
        throw new Error(`Unsafe character value: ${JSON.stringify(character)}`);
    }

    return character;
}

function parseConcurrency(value, fallback = DEFAULT_CONCURRENCY) {
    if (value === undefined) {
        return fallback;
    }

    const concurrency = Number(value);
    if (!Number.isInteger(concurrency) || concurrency <= 0) {
        throw new Error(`Concurrency must be a positive integer, received: ${value}`);
    }

    return concurrency;
}

function parseCharacterList(data) {
    let entries;

    if (Array.isArray(data)) {
        entries = data;
    } else if (data && Array.isArray(data.data?.records)) {
        entries = data.data.records
            .filter((record) => record && record.word !== undefined)
            .map((record) => record.word);
    } else {
        throw new Error('Character JSON must be an array or contain data.records[].word.');
    }

    const characters = entries.map(normalizeCharacter);
    if (characters.length === 0) {
        throw new Error('Character JSON does not contain any characters.');
    }

    return [...new Set(characters)];
}

function getCharactersFromJSON(jsonPath, fsImpl = fs) {
    let data;
    try {
        data = JSON.parse(fsImpl.readFileSync(jsonPath, 'utf8'));
    } catch (error) {
        throw new Error(`Failed to read character JSON at ${jsonPath}: ${error.message}`, { cause: error });
    }

    return parseCharacterList(data);
}

function assertDirectChild(rootPath, childPath, label) {
    const root = path.resolve(rootPath);
    const child = path.resolve(childPath);

    if (path.dirname(child) !== root || child === root) {
        throw new Error(`${label} must be a direct child of ${root}.`);
    }

    return child;
}

function resolveTargetPaths(character, config = DEFAULT_CONFIG) {
    const outputRoot = path.resolve(config.outputDir);
    const tempRoot = path.resolve(config.tempDir);
    const outputPath = assertDirectChild(outputRoot, path.join(outputRoot, `${character}.gif`), 'Output path');
    const tempFrameDir = assertDirectChild(tempRoot, path.join(tempRoot, character), 'Temporary path');
    const temporaryGifPath = assertDirectChild(tempFrameDir, path.join(tempFrameDir, 'encoded.gif'), 'Temporary GIF path');

    return {
        outputRoot,
        tempRoot,
        outputPath,
        tempFrameDir,
        temporaryGifPath
    };
}

function loadCharacterData(character, options = {}) {
    const fsImpl = options.fsImpl || fs;
    const dataRoot = path.resolve(options.dataRoot || CHARACTER_DATA_ROOT);
    const dataPath = assertDirectChild(dataRoot, path.join(dataRoot, `${character}.json`), 'Character data path');

    if (!fsImpl.existsSync(dataPath)) {
        throw new Error(`No local Hanzi Writer data is available for "${character}".`);
    }

    try {
        return JSON.parse(fsImpl.readFileSync(dataPath, 'utf8'));
    } catch (error) {
        throw new Error(`Failed to load local Hanzi Writer data for "${character}": ${error.message}`, { cause: error });
    }
}

function prepareCharacter(value, config = DEFAULT_CONFIG, options = {}) {
    const character = normalizeCharacter(value);
    const characterData = loadCharacterData(character, options);
    const paths = resolveTargetPaths(character, config);

    return {
        character,
        characterData,
        paths,
        skip: (options.fsImpl || fs).existsSync(paths.outputPath)
    };
}

function ensureFFmpeg(execFileSyncFn = execFileSync) {
    try {
        execFileSyncFn('ffmpeg', ['-version'], { stdio: 'ignore' });
    } catch (error) {
        throw new Error('FFmpeg is required. Install it before generating GIF files.', { cause: error });
    }
}

function removeTemporaryDirectory(paths, fsImpl = fs) {
    const safeTarget = assertDirectChild(paths.tempRoot, paths.tempFrameDir, 'Temporary cleanup path');
    fsImpl.rmSync(safeTarget, { recursive: true, force: true });
}

function reportSecondaryErrors(primaryError, secondaryErrors, logger = console) {
    if (secondaryErrors.length === 0) {
        return;
    }

    if (primaryError) {
        for (const error of secondaryErrors) {
            logger.warn(`Cleanup warning: ${error.message}`);
        }
        return;
    }

    throw new AggregateError(secondaryErrors, 'Generation completed, but cleanup failed.');
}

async function generatePreparedGIF(task, options = {}, dependencies = {}) {
    const config = { ...DEFAULT_CONFIG, ...options };
    const fsImpl = dependencies.fsImpl || fs;
    const execFileSyncFn = dependencies.execFileSyncFn || execFileSync;
    const launchBrowser = dependencies.launchBrowser || ((launchOptions) => puppeteer.launch(launchOptions));
    const delayFn = dependencies.delayFn || delay;
    const logger = dependencies.logger || console;
    const { character, characterData, paths } = task;

    if (task.skip) {
        return paths.outputPath;
    }

    if (!options.skipFFmpegCheck) {
        ensureFFmpeg(execFileSyncFn);
    }

    fsImpl.mkdirSync(paths.outputRoot, { recursive: true });
    fsImpl.mkdirSync(paths.tempRoot, { recursive: true });
    fsImpl.mkdirSync(paths.tempFrameDir, { recursive: true });

    let browser;
    let primaryError;
    let result;

    try {
        const disableSandbox = options.noSandbox === true || process.env.PUPPETEER_NO_SANDBOX === '1';
        browser = await launchBrowser({
            headless: 'shell',
            args: disableSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : []
        });

        const page = await browser.newPage();
        const blockedRequests = [];
        const pageErrors = [];

        page.on('pageerror', (error) => {
            pageErrors.push(error);
        });
        await page.setRequestInterception(true);
        page.on('request', (request) => {
            const requestUrl = request.url();
            if (/^(file|data|about):/u.test(requestUrl)) {
                void request.continue().catch((error) => pageErrors.push(error));
                return;
            }

            blockedRequests.push(requestUrl);
            void request.abort('blockedbyclient').catch((error) => pageErrors.push(error));
        });

        await page.evaluateOnNewDocument((data) => {
            window.hanziCharacterData = data;
        }, characterData);

        await page.setViewport({
            width: config.width + 40,
            height: config.height + 40
        });

        const pageUrl = new URL(pathToFileURL(path.join(__dirname, 'index.html')));
        pageUrl.searchParams.set('char', character);
        await page.goto(pageUrl.href, { waitUntil: 'load' });

        await page.waitForFunction(
            () => window.animationReady === true || window.animationError !== null,
            { timeout: 15000 }
        );

        const animationState = await page.evaluate(() => ({
            ready: window.animationReady,
            error: window.animationError
        }));
        if (animationState.error) {
            throw new Error(`Hanzi Writer failed to load "${character}": ${animationState.error}`);
        }
        if (!animationState.ready) {
            throw new Error(`Hanzi Writer did not become ready for "${character}".`);
        }
        if (blockedRequests.length > 0) {
            throw new Error(`Generation attempted external requests: ${blockedRequests.join(', ')}`);
        }
        if (pageErrors.length > 0) {
            throw new Error(`Page error: ${pageErrors[0].message}`);
        }

        await delayFn(500);
        await page.evaluate(() => {
            window.animationStarted = true;
            window.writer.animateCharacter({
                onProgress: (progress) => {
                    window.animationProgress = progress;
                }
            });
        });

        let animationDetected = false;
        for (let check = 0; check < 60; check += 1) {
            await delayFn(50);
            animationDetected = await page.evaluate(() => {
                const svg = document.querySelector('svg');
                if (!svg) {
                    return false;
                }

                return [...svg.querySelectorAll('path')].some((strokePath) => {
                    const style = window.getComputedStyle(strokePath);
                    return (
                        (style.strokeDasharray && style.strokeDasharray !== 'none' && style.strokeDasharray !== '0px') ||
                        (strokePath.getAttribute('stroke') && strokePath.getAttribute('stroke') !== 'none')
                    );
                });
            });

            if (animationDetected) {
                break;
            }
        }

        if (!animationDetected) {
            await delayFn(500);
        }

        const frameInterval = 1000 / config.fps;
        const totalFrames = Math.ceil(config.totalDuration / frameInterval);
        for (let index = 0; index < totalFrames; index += 1) {
            const framePath = path.join(paths.tempFrameDir, `frame${String(index).padStart(4, '0')}.png`);
            await page.screenshot({
                path: framePath,
                clip: {
                    x: 0,
                    y: 0,
                    width: config.width + 40,
                    height: config.height + 40
                }
            });
            await delayFn(frameInterval);
        }

        if (blockedRequests.length > 0) {
            throw new Error(`Generation attempted external requests: ${blockedRequests.join(', ')}`);
        }
        if (pageErrors.length > 0) {
            throw new Error(`Page error: ${pageErrors[0].message}`);
        }

        const outputWidth = config.width + 40;
        const outputHeight = config.height + 40;
        execFileSyncFn(
            'ffmpeg',
            [
                '-y',
                '-framerate', String(config.fps),
                '-i', path.join(paths.tempFrameDir, 'frame%04d.png'),
                '-vf', `scale=${outputWidth}:${outputHeight}:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
                paths.temporaryGifPath
            ],
            { stdio: 'inherit' }
        );

        if (!fsImpl.existsSync(paths.temporaryGifPath) || fsImpl.statSync(paths.temporaryGifPath).size === 0) {
            throw new Error('FFmpeg did not create a non-empty GIF.');
        }

        fsImpl.renameSync(paths.temporaryGifPath, paths.outputPath);
        result = paths.outputPath;
    } catch (error) {
        primaryError = error;
    }

    const secondaryErrors = [];
    if (browser) {
        try {
            await browser.close();
        } catch (error) {
            secondaryErrors.push(error);
        }
    }
    try {
        removeTemporaryDirectory(paths, fsImpl);
    } catch (error) {
        secondaryErrors.push(error);
    }

    reportSecondaryErrors(primaryError, secondaryErrors, logger);
    if (primaryError) {
        throw primaryError;
    }

    return result;
}

async function generateGIF(character, options = {}, dependencies = {}) {
    const config = { ...DEFAULT_CONFIG, ...options };
    const task = prepareCharacter(character, config, dependencies);
    return generatePreparedGIF(task, options, dependencies);
}

async function runWithConcurrencyLimit(tasks, concurrency, runner = generatePreparedGIF) {
    const results = [];
    const errors = [];
    const skipped = [];
    let index = 0;

    const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
        while (index < tasks.length) {
            const taskIndex = index;
            index += 1;
            const task = tasks[taskIndex];

            if (task.skip) {
                skipped.push({ character: task.character, path: task.paths.outputPath });
                continue;
            }

            try {
                const generatedPath = await runner(task);
                results.push({ character: task.character, path: generatedPath, success: true });
            } catch (error) {
                errors.push({ character: task.character, error: error.message });
            }
        }
    });

    await Promise.all(workers);
    return { results, errors, skipped };
}

function getCliCharacters(argv, fsImpl = fs) {
    const firstArgument = argv[0];
    if (firstArgument && firstArgument.endsWith('.json')) {
        return getCharactersFromJSON(firstArgument, fsImpl);
    }

    return [normalizeCharacter(firstArgument || DEFAULT_CONFIG.character)];
}

async function main(argv = process.argv.slice(2), dependencies = {}) {
    const fsImpl = dependencies.fsImpl || fs;
    const execFileSyncFn = dependencies.execFileSyncFn || execFileSync;
    const logger = dependencies.logger || console;
    const characters = getCliCharacters(argv, fsImpl);
    const concurrency = argv[0]?.endsWith('.json')
        ? parseConcurrency(argv[1])
        : DEFAULT_CONCURRENCY;
    const config = { ...DEFAULT_CONFIG, ...(dependencies.config || {}) };
    const tasks = characters.map((character) => prepareCharacter(character, config, dependencies));

    if (tasks.some((task) => !task.skip)) {
        ensureFFmpeg(execFileSyncFn);
    }

    const runner = (task) => generatePreparedGIF(
        task,
        { ...config, skipFFmpegCheck: true },
        dependencies
    );
    const summary = await runWithConcurrencyLimit(tasks, concurrency, runner);

    logger.log('========== Generation complete ==========');
    logger.log(`Succeeded: ${summary.results.length}`);
    logger.log(`Skipped: ${summary.skipped.length}`);
    logger.log(`Failed: ${summary.errors.length}`);
    for (const failure of summary.errors) {
        logger.error(`- ${failure.character}: ${failure.error}`);
    }

    return summary;
}

if (require.main === module) {
    main()
        .then((summary) => {
            if (summary.errors.length > 0) {
                process.exitCode = 1;
            }
        })
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
}

module.exports = {
    DEFAULT_CONFIG,
    assertDirectChild,
    ensureFFmpeg,
    generateGIF,
    generatePreparedGIF,
    getCharactersFromJSON,
    getCliCharacters,
    loadCharacterData,
    main,
    normalizeCharacter,
    parseCharacterList,
    parseConcurrency,
    prepareCharacter,
    removeTemporaryDirectory,
    resolveTargetPaths,
    runWithConcurrencyLimit
};
