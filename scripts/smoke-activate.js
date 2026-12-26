/**
 * Runtime smoke test: loads the compiled extension against a minimal `vscode`
 * API mock and exercises the main flows (activate, index loading from real
 * sample files, status bar update, hover, command handlers).
 *
 * Run with:  npm run compile && node scripts/smoke-activate.js
 */
'use strict';

const Module = require('module');
const path = require('path');
const assert = require('assert');

const SAMPLE_FILE = path.join(__dirname, '..', 'samples', 'service-registry.json');
const KNOWN_UUID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
const DICT_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const FLAG_UUID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const NEW_UUID = '12345678-1234-4234-8234-123456789abc';

// Temporary workspace with a hand-written project config file + dictionary.
const fs = require('fs');
const os = require('os');
const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), 'uuid-ref-smoke-'));
fs.mkdirSync(path.join(WORKSPACE, '.vscode'));
const DICT_FILE = path.join(WORKSPACE, '.vscode', 'uuid-dictionary.json');
const CONFIG_FILE = path.join(WORKSPACE, '.vscode', 'uuid-reference.json');
const DYNAMIC_SRC = path.join(WORKSPACE, 'dynamic-source.json');
const DYN_UUID = '99999999-1111-4222-8333-444444444444';
fs.writeFileSync(DYNAMIC_SRC, JSON.stringify({ [DYN_UUID]: 'Dynamic v1' }, null, 2));
fs.writeFileSync(DICT_FILE, `// my personal notes
{
  "${DICT_UUID}": "Dictionary entry",
  "${KNOWN_UUID}": "Overridden by dictionary"
}
`);
fs.writeFileSync(CONFIG_FILE, `{
  // project config
  "sources": [
    { "path": "dynamic-source.json" },
    { "path": ${JSON.stringify(path.join(__dirname, '..', 'samples', 'feature-flags.json'))}, "uuidKey": "meta.guid", "descriptionKey": "details.label" },
  ],
}
`);
let nextInput; // value returned by the mocked showInputBox
let nextQuickPick; // value returned by the mocked showQuickPick

/** Minimal TextEditor mock that records the decorations applied to it. */
function makeEditor(fsPath, lines) {
    const editor = {
        decorations: undefined,
        visibleRanges: [],
        document: {
            uri: { fsPath, scheme: 'file' },
            lineCount: lines.length,
            lineAt: (i) => ({
                text: lines[i],
                range: { start: { line: i, character: 0 }, end: { line: i, character: lines[i].length } },
            }),
        },
        setDecorations(type, options) { this.decorations = options; },
    };
    return editor;
}
const codeEditor = makeEditor(path.join(WORKSPACE, 'app.ts'), [
    `const auth = "${KNOWN_UUID}";`,
    'const nothing = 42;',
    'const unknown = "00000000-0000-4000-8000-000000000000";',
    `pair("${DICT_UUID}", "${FLAG_UUID}", "${DICT_UUID}");`,
]);
const dictEditor = makeEditor(DICT_FILE, [`  "${DICT_UUID}": "Dictionary entry",`]);
const sourceEditor = makeEditor(SAMPLE_FILE, [`      "id": "${KNOWN_UUID}",`]);
const decorationTypes = [];

/* ------------------------------ vscode mock ------------------------------ */

const registeredCommands = new Map();
const statusItems = [];
const hoverProviders = [];
let mockSources = [{ path: SAMPLE_FILE }];

const disposable = () => ({ dispose() {} });

let lastEdits = [];
const vscodeMock = {
    workspace: {
        workspaceFolders: [{ uri: { fsPath: WORKSPACE } }],
        textDocuments: [],
        getConfiguration: () => ({
            get: (key, def) => (key === 'sources' ? mockSources : def),
            update: async () => {},
        }),
        onDidChangeConfiguration: () => disposable(),
        createFileSystemWatcher: () => ({
            onDidChange: () => disposable(),
            onDidCreate: () => disposable(),
            onDidDelete: () => disposable(),
            dispose() {},
        }),
        openTextDocument: async () => ({}),
        onDidChangeTextDocument: () => disposable(),
        onDidSaveTextDocument: () => disposable(),
    },
    window: {
        activeTextEditor: {
            document: { getText: () => `selected: ${KNOWN_UUID}` },
            selection: { active: { line: 0, character: 0 }, start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
            selections: [
                { active: { line: 0, character: 0 }, start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                { active: { line: 1, character: 0 }, start: { line: 1, character: 0 }, end: { line: 1, character: 0 } },
            ],
            edit: async (cb) => {
                const calls = [];
                cb({
                    replace: (range, text) => calls.push({ range, text }),
                    insert: (pos, text) => calls.push({ pos, text }),
                });
                lastEdits = calls;
                return true;
            },
        },
        createOutputChannel: () => ({ appendLine: () => {}, show: () => {}, dispose() {} }),
        createStatusBarItem: () => {
            const item = { text: '', tooltip: '', command: '', shown: false, show() { this.shown = true; }, hide() { this.shown = false; }, dispose() {} };
            statusItems.push(item);
            return item;
        },
        onDidChangeTextEditorSelection: () => disposable(),
        onDidChangeActiveTextEditor: () => disposable(),
        onDidChangeVisibleTextEditors: () => disposable(),
        onDidChangeTextEditorVisibleRanges: () => disposable(),
        onDidChangeWindowState: () => disposable(),
        visibleTextEditors: [codeEditor, dictEditor, sourceEditor],
        createTextEditorDecorationType: (opts) => {
            const t = { opts, dispose() {} };
            decorationTypes.push(t);
            return t;
        },
        showInformationMessage: async () => undefined,
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined,
        showQuickPick: async (items) => (typeof nextQuickPick === 'function' ? nextQuickPick(items) : nextQuickPick),
        showInputBox: async () => nextInput,
        showTextDocument: async () => ({}),
        showOpenDialog: async () => undefined,
        setStatusBarMessage: () => disposable(),
        createQuickPick: () => ({
            items: [], title: '', placeholder: '',
            matchOnDescription: false, matchOnDetail: false,
            onDidAccept: () => disposable(), onDidHide: () => disposable(),
            show() {}, hide() {}, dispose() {},
        }),
    },
    languages: {
        registerHoverProvider: (selector, provider) => {
            hoverProviders.push(provider);
            return disposable();
        },
    },
    commands: {
        registerCommand: (id, cb) => {
            registeredCommands.set(id, cb);
            return disposable();
        },
        executeCommand: async () => undefined,
    },
    env: { clipboard: { readText: async () => '', writeText: async () => {} } },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    MarkdownString: class {
        constructor(v) { this.value = v || ''; }
        appendMarkdown(s) { this.value += s; return this; }
    },
    Range: class {
        constructor(a, b, c, d) {
            if (typeof a === 'object') { this.start = a; this.end = b; }
            else { this.start = { line: a, character: b }; this.end = { line: c, character: d }; }
        }
    },
    ThemeColor: class { constructor(id) { this.id = id; } },
    DecorationRangeBehavior: { OpenOpen: 0, ClosedClosed: 1, OpenClosed: 2, ClosedOpen: 3 },
    Hover: class {
        constructor(md, range) { this.contents = [md]; this.range = range; }
    },
    RelativePattern: class {
        constructor(base, pattern) { this.base = base; this.pattern = pattern; }
    },
    Uri: { file: (p) => ({ fsPath: p, scheme: 'file' }) },
};

const origLoad = Module._load;
Module._load = function (request) {
    if (request === 'vscode') {
        return vscodeMock;
    }
    return origLoad.apply(this, arguments);
};

/* --------------------------------- run ----------------------------------- */

const ext = require('../out/extension.js');
const mockState = new Map();
const api = ext.activate({
    subscriptions: [],
    workspaceState: {
        get: (k) => mockState.get(k),
        update: async (k, v) => { mockState.set(k, v); },
    },
});

setTimeout(async () => {
    const errors = [];
    const check = (name, fn) => {
        try { fn(); console.log(`  ✓ ${name}`); }
        catch (e) { errors.push(name); console.error(`  ✗ ${name}\n      ${e.message}`); }
    };

    console.log('smoke tests:');

    check('all 14 commands registered', () => {
        for (const c of ['uuidReference.lookup', 'uuidReference.browse', 'uuidReference.reload', 'uuidReference.addSource', 'uuidReference.openSettings',
            'uuidReference.addToDictionary', 'uuidReference.openDictionary', 'uuidReference.openConfigFile',
            'uuidReference.toggleInline', 'uuidReference.addCurrentFile',
            'uuidReference.generateLowercase', 'uuidReference.generateUppercase',
            'uuidReference.generate', 'uuidReference.insertFromDictionary']) {
            assert.ok(registeredCommands.has(c), `missing ${c}`);
        }
    });

    check('index loaded definitions from configured sample source', () => {
        assert.strictEqual(typeof api.lookup, 'function');
        assert.ok(api.all().length >= 6, `expected >=6 entries, got ${api.all().length}`);
        const entry = api.lookup(KNOWN_UUID);
        assert.ok(entry, 'known UUID not found in index');
        assert.strictEqual(entry.description, 'Overridden by dictionary', 'dictionary should take priority');
        assert.strictEqual(entry.sourcePath, SAMPLE_FILE);
    });

    check('personal dictionary (JSONC with comments) is loaded', () => {
        const entry = api.lookup(DICT_UUID);
        assert.ok(entry, 'dictionary UUID not found');
        assert.strictEqual(entry.description, 'Dictionary entry');
    });

    check('project config file sources are loaded (custom keys)', () => {
        const entry = api.lookup(FLAG_UUID);
        assert.ok(entry, 'config-file source UUID not found');
        assert.strictEqual(entry.description, 'Feature flag: dark-mode rollout');
    });

    check('settings sources still load alongside the config file', () => {
        assert.ok(api.lookup('6ba7b810-9dad-11d1-80b4-00c04fd430c8'), 'settings source UUID not found');
    });

    check('dictionary file was auto-aggregated from all sources while keeping manual edits', () => {
        const { parseJsonc } = require('../out/jsonc.js');
        const onDisk = parseJsonc(fs.readFileSync(DICT_FILE, 'utf8')).value;
        assert.strictEqual(onDisk[DICT_UUID], 'Dictionary entry', 'manual entry missing');
        assert.strictEqual(onDisk[KNOWN_UUID], 'Overridden by dictionary', 'user edit was overwritten');
        assert.strictEqual(onDisk[FLAG_UUID], 'Feature flag: dark-mode rollout', 'config source not aggregated');
        assert.strictEqual(onDisk[DYN_UUID], 'Dynamic v1', 'dynamic source not aggregated');
        assert.strictEqual(
            onDisk['6ba7b810-9dad-11d1-80b4-00c04fd430c8'],
            'Billing Service — invoices, payments and refunds',
            'settings source not aggregated'
        );
    });

    check('case-insensitive lookup works', () => {
        assert.ok(api.lookup(KNOWN_UUID.toUpperCase()), 'uppercase lookup failed');
    });

    check('status bar shows description for selected UUID', () => {
        assert.ok(statusItems.length === 1, 'status bar item not created');
        const item = statusItems[0];
        assert.ok(item.shown, 'status bar item not shown');
        assert.ok(item.text.includes('Overridden by dictionary'), `unexpected status text: "${item.text}"`);
        assert.strictEqual(item.command, 'uuidReference.lookup');
    });

    check('hover provider returns description for known UUID', () => {
        assert.strictEqual(hoverProviders.length, 1);
        const line = `const serviceId = "${KNOWN_UUID}";`;
        const fakeDoc = { lineAt: () => ({ text: line }) };
        const pos = { line: 0, character: line.indexOf(KNOWN_UUID) + 5 };
        const hover = hoverProviders[0].provideHover(fakeDoc, pos, {});
        assert.ok(hover, 'no hover returned');
        assert.ok(hover.contents[0].value.includes('Overridden by dictionary'), 'hover missing description');
        assert.strictEqual(hover.range.start.character, line.indexOf(KNOWN_UUID));
    });

    check('inline descriptions are shown at the end of lines with known UUIDs', () => {
        assert.strictEqual(decorationTypes.length, 1, 'decoration type not created');
        const decos = codeEditor.decorations;
        assert.ok(Array.isArray(decos), 'no decorations applied to code editor');
        assert.strictEqual(decos.length, 2, `expected 2 annotated lines, got ${decos.length}`);
        assert.strictEqual(decos[0].range.start.line, 0);
        assert.strictEqual(decos[0].range.end.character, codeEditor.document.lineAt(0).text.length);
        assert.strictEqual(decos[0].renderOptions.after.contentText, '// Overridden by dictionary');
        assert.strictEqual(decos[1].range.start.line, 3);
        assert.strictEqual(
            decos[1].renderOptions.after.contentText,
            '// Dictionary entry · Feature flag: dark-mode rollout',
            'duplicates should be shown once, in order'
        );
    });

    check('source files are annotated, while the dictionary file itself is skipped', () => {
        assert.deepStrictEqual(dictEditor.decorations, []);
        assert.ok(Array.isArray(sourceEditor.decorations) && sourceEditor.decorations.length === 1, 'source file should be annotated');
        assert.strictEqual(sourceEditor.decorations[0].renderOptions.after.contentText, '// Overridden by dictionary');
    });

    check('hover stays quiet for unknown UUID', () => {
        const unknown = '00000000-0000-4000-8000-000000000000';
        const line = `x = "${unknown}"`;
        const fakeDoc = { lineAt: () => ({ text: line }) };
        const hover = hoverProviders[0].provideHover(fakeDoc, { line: 0, character: 8 }, {});
        assert.strictEqual(hover, undefined, 'unexpected hover for unknown UUID');
    });

    const run = async (name, cmd) => {
        try { await registeredCommands.get(cmd)(); console.log(`  ✓ command "${name}" executed`); }
        catch (e) { errors.push(name); console.error(`  ✗ command "${name}" threw: ${e.message}`); }
    };
    await run('lookup', 'uuidReference.lookup');
    await run('browse', 'uuidReference.browse');
    await run('reload', 'uuidReference.reload');
    await run('openSettings', 'uuidReference.openSettings');
    await run('toggleInline', 'uuidReference.toggleInline');
    await run('addSource (dialog cancelled)', 'uuidReference.addSource');

    // addCurrentFile: adds a new JSON file to .vscode/uuid-reference.json and indexes it.
    try {
        const EXTRA_UUID = '77777777-1111-4222-8333-444444444444';
        const EXTRA_FILE = path.join(WORKSPACE, 'extra-defs.json');
        fs.writeFileSync(EXTRA_FILE, JSON.stringify({ [EXTRA_UUID]: 'Extra current file entry' }, null, 2));
        nextInput = 'id';
        nextQuickPick = (items) => items[0]; // Project config file
        await registeredCommands.get('uuidReference.addCurrentFile')({ fsPath: EXTRA_FILE, scheme: 'file' });
        const entry = api.lookup(EXTRA_UUID);
        assert.ok(entry && entry.description === 'Extra current file entry', 'extra file not indexed');
        const { parseJsonc } = require('../out/jsonc.js');
        const cfg = parseJsonc(fs.readFileSync(CONFIG_FILE, 'utf8')).value;
        assert.ok(cfg.sources.some(s => s.path === 'extra-defs.json'), 'extra file not saved to project config');
        console.log('  ✓ command "addCurrentFile" added file to project config and indexed it');
    } catch (e) {
        errors.push('addCurrentFile');
        console.error(`  ✗ command "addCurrentFile" failed: ${e.message}`);
    }
    // addCurrentFile on an ambiguous JSON file: picks suggested keys from QuickPick without typing.
    try {
        const AMB_UUID = '88888888-1111-4222-8333-444444444444';
        const AMB_PARENT = '88888888-2222-4222-8333-444444444444';
        const AMB_FILE = path.join(WORKSPACE, 'ambiguous-defs.json');
        fs.writeFileSync(AMB_FILE, JSON.stringify([
            { serviceUuid: AMB_UUID, parentUuid: AMB_PARENT, title: 'Suggested Title', owner: 'Team A' },
        ], null, 2));
        const quickPickCalls = [];
        nextQuickPick = (items) => {
            quickPickCalls.push(items.map(i => i.label));
            // Pick serviceUuid, then title, then Project config file.
            return (
                items.find(i => i.key === 'serviceUuid') ||
                items.find(i => i.key === 'title') ||
                items[0]
            );
        };
        await registeredCommands.get('uuidReference.addCurrentFile')({ fsPath: AMB_FILE, scheme: 'file' });
        assert.strictEqual(quickPickCalls.length, 3, `expected 3 QuickPicks (uuid, desc, scope), got ${quickPickCalls.length}`);
        const entry = api.lookup(AMB_UUID);
        assert.ok(entry && entry.description === 'Suggested Title', 'ambiguous file not indexed with picked keys');
        console.log('  ✓ command "addCurrentFile" suggested JSON keys in QuickPick and indexed selected keys');
    } catch (e) {
        errors.push('addCurrentFile (key suggestions)');
        console.error(`  ✗ command "addCurrentFile" (key suggestions) failed: ${e.message}`);
    }
    nextInput = undefined;
    nextQuickPick = undefined;
    await run('openConfigFile (existing file)', 'uuidReference.openConfigFile');
    await run('openDictionary (existing file)', 'uuidReference.openDictionary');

    // generateLowercase, generateUppercase, generate, insertFromDictionary (single primary cursor only).
    try {
        const { isUuid } = require('../out/uuid.js');

        lastEdits = [];
        await registeredCommands.get('uuidReference.generateLowercase')();
        assert.strictEqual(lastEdits.length, 1, 'should insert at single primary cursor only');
        assert.ok(isUuid(lastEdits[0].text), 'generated lowercase text is not a UUID');
        assert.strictEqual(lastEdits[0].text, lastEdits[0].text.toLowerCase(), 'should be lowercase');
        assert.strictEqual(lastEdits[0].range, vscodeMock.window.activeTextEditor.selection, 'should target primary selection');

        lastEdits = [];
        await registeredCommands.get('uuidReference.generateUppercase')();
        assert.strictEqual(lastEdits.length, 1, 'should insert at single primary cursor only');
        assert.ok(isUuid(lastEdits[0].text), 'generated uppercase text is not a UUID');
        assert.strictEqual(lastEdits[0].text, lastEdits[0].text.toUpperCase(), 'should be UPPERCASE');

        lastEdits = [];
        nextQuickPick = (items) => items.find(i => i.version === 'v7' && i.letterCase === 'upper');
        await registeredCommands.get('uuidReference.generate')();
        assert.strictEqual(lastEdits.length, 1, 'should insert chosen UUID at single primary cursor');
        assert.ok(isUuid(lastEdits[0].text), 'generated v7 text is not a UUID');
        assert.strictEqual(lastEdits[0].text[14], '7', 'should be UUID v7');
        assert.strictEqual(lastEdits[0].text, lastEdits[0].text.toUpperCase(), 'should be UPPERCASE');

        lastEdits = [];
        nextQuickPick = (items) => items.find(i => i.entry && i.entry.normalizedUuid === DICT_UUID);
        await registeredCommands.get('uuidReference.insertFromDictionary')();
        assert.strictEqual(lastEdits.length, 1, 'should insert dictionary UUID at single primary cursor');
        assert.strictEqual(lastEdits[0].text, DICT_UUID, 'should insert selected dictionary UUID');
        nextQuickPick = undefined;

        console.log('  ✓ generate (lower/upper/choose) and insertFromDictionary work on single cursor');
    } catch (e) {
        errors.push('generate/insert');
        console.error(`  ✗ generate/insert failed: ${e.message}`);
    }

    // addToDictionary: preset UUID + mocked description input.
    nextInput = 'Added from smoke test';
    try {
        await registeredCommands.get('uuidReference.addToDictionary')(NEW_UUID);
        const text = fs.readFileSync(DICT_FILE, 'utf8');
        assert.ok(text.includes('// my personal notes'), 'comments were not preserved');
        assert.ok(text.includes(`"${NEW_UUID}": "Added from smoke test"`), 'entry not written');
        const entry = api.lookup(NEW_UUID);
        assert.ok(entry && entry.description === 'Added from smoke test', 'new entry not indexed');
        console.log('  ✓ command "addToDictionary" wrote a comment-preserving entry and re-indexed');
    } catch (e) {
        errors.push('addToDictionary');
        console.error(`  ✗ command "addToDictionary" failed: ${e.message}`);
    }
    nextInput = undefined;

    // Source update & removal: untouched entry auto-updates then auto-removes; user edit stays intact.
    try {
        const { parseJsonc } = require('../out/jsonc.js');
        fs.writeFileSync(DYNAMIC_SRC, JSON.stringify({ [DYN_UUID]: 'Dynamic v2' }, null, 2));
        await api.reload();
        let onDisk = parseJsonc(fs.readFileSync(DICT_FILE, 'utf8')).value;
        assert.strictEqual(onDisk[DYN_UUID], 'Dynamic v2', 'untouched entry did not auto-update');
        assert.strictEqual(onDisk[KNOWN_UUID], 'Overridden by dictionary', 'user edit lost on source update');

        // Corrupt DYNAMIC_SRC with invalid JSON: cached entry must stay in index and dictionary.
        fs.writeFileSync(DYNAMIC_SRC, '{ "broken": ');
        await api.reload();
        onDisk = parseJsonc(fs.readFileSync(DICT_FILE, 'utf8')).value;
        assert.strictEqual(onDisk[DYN_UUID], 'Dynamic v2', 'invalid JSON should not remove dictionary entry');
        assert.strictEqual(api.lookup(DYN_UUID)?.description, 'Dynamic v2', 'invalid JSON should keep cached lookup');

        fs.writeFileSync(DYNAMIC_SRC, JSON.stringify({}, null, 2));
        await api.reload();
        onDisk = parseJsonc(fs.readFileSync(DICT_FILE, 'utf8')).value;
        assert.strictEqual(onDisk[DYN_UUID], undefined, 'untouched entry was not auto-removed');
        assert.strictEqual(onDisk[DICT_UUID], 'Dictionary entry', 'manual entry was wrongly removed');
        console.log('  ✓ 3-way sync auto-updates/removes untouched entries and preserves user edits');
    } catch (e) {
        errors.push('3-way sync live');
        console.error(`  ✗ 3-way sync live failed: ${e.message}`);
    }

    // openDictionary creates a missing dictionary from the template.
    try {
        fs.unlinkSync(DICT_FILE);
        await registeredCommands.get('uuidReference.openDictionary')();
        assert.ok(fs.existsSync(DICT_FILE), 'dictionary was not created');
        require('../out/jsonc.js').parseJsonc(fs.readFileSync(DICT_FILE, 'utf8'));
        console.log('  ✓ command "openDictionary" created a valid dictionary template');
    } catch (e) {
        errors.push('openDictionary (create)');
        console.error(`  ✗ command "openDictionary" (create) failed: ${e.message}`);
    }

    // openConfigFile creates a missing config file from a valid JSONC template.
    try {
        fs.unlinkSync(CONFIG_FILE);
        await registeredCommands.get('uuidReference.openConfigFile')();
        const cfg = require('../out/jsonc.js').parseJsonc(fs.readFileSync(CONFIG_FILE, 'utf8')).value;
        assert.strictEqual(cfg.dictionary, '.vscode/uuid-dictionary.json');
        assert.deepStrictEqual(cfg.sources, []);
        console.log('  ✓ command "openConfigFile" created a valid config template');
    } catch (e) {
        errors.push('openConfigFile (create)');
        console.error(`  ✗ command "openConfigFile" (create) failed: ${e.message}`);
    }

    fs.rmSync(WORKSPACE, { recursive: true, force: true });

    if (errors.length) {
        console.error(`\nSMOKE FAILED: ${errors.length} problem(s)`);
        process.exit(1);
    }
    console.log('\nSMOKE OK — activation, indexing, status bar, hover, inline descriptions and all commands work.');
    process.exit(0);
}, 300);
