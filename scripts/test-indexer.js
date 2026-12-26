/**
 * Unit tests for the JSON indexer (pure Node — no VS Code required).
 * Run with:  npm run compile && npm test
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { extractEntries } = require('../out/indexer.js');

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (err) {
        failed++;
        console.error(`  ✗ ${name}`);
        console.error(`      ${err.message}`);
    }
}

const OPTS = { uuidKey: 'id', descriptionKey: 'description', sourcePath: '/fake/source.json' };

console.log('indexer tests:');

test('shape 1: top-level array of objects with default keys', () => {
    const root = [
        { id: 'F47AC10B-58CC-4372-A567-0E02B2C3D479', description: 'Auth service' },
        { id: '6ba7b810-9dad-11d1-80b4-00c04fd430c8', description: 'Billing' },
    ];
    const entries = extractEntries(root, OPTS);
    assert.strictEqual(entries.length, 2);
    assert.strictEqual(entries[0].normalizedUuid, 'f47ac10b-58cc-4372-a567-0e02b2c3d479');
    assert.strictEqual(entries[0].uuid, 'F47AC10B-58CC-4372-A567-0E02B2C3D479');
    assert.strictEqual(entries[0].description, 'Auth service');
    assert.strictEqual(entries[1].description, 'Billing');
});

test('shape 2: wrapper object containing an array', () => {
    const root = { services: [{ id: '123e4567-e89b-12d3-a456-426614174000', description: 'Gateway' }] };
    const entries = extractEntries(root, OPTS);
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].description, 'Gateway');
});

test('shape 2b: deeply nested wrappers', () => {
    const root = { a: { b: [{ c: [{ id: '123e4567-e89b-12d3-a456-426614174000', description: 'Deep' }] }] } };
    const entries = extractEntries(root, OPTS);
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].description, 'Deep');
});

test('shape 3: direct uuid -> string map', () => {
    const root = { '2f4a9c1e-3b8d-4e5f-9a01-b2c3d4e5f607': 'DB connection lost' };
    const entries = extractEntries(root, OPTS);
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].uuid, '2f4a9c1e-3b8d-4e5f-9a01-b2c3d4e5f607');
    assert.strictEqual(entries[0].description, 'DB connection lost');
});

test('shape 4: direct uuid -> object map using descriptionKey', () => {
    const root = { '2f4a9c1e-3b8d-4e5f-9a01-b2c3d4e5f607': { description: 'Timeout', severity: 'high' } };
    const entries = extractEntries(root, OPTS);
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].description, 'Timeout');
});

test('custom keys with dot paths', () => {
    const root = [{ meta: { guid: '3f2504e0-4f89-11d3-9a0c-0305e82c3301' }, details: { label: 'Dark mode' } }];
    const entries = extractEntries(root, {
        uuidKey: 'meta.guid',
        descriptionKey: 'details.label',
        sourcePath: '/fake.json',
    });
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].description, 'Dark mode');
});

test('non-UUID id values are ignored', () => {
    const root = [
        { id: 'not-a-uuid', description: 'Skip me' },
        { id: 42, description: 'Skip me too' },
        { description: 'No id at all' },
    ];
    const entries = extractEntries(root, OPTS);
    assert.strictEqual(entries.length, 0);
});

test('missing description yields empty string, not crash', () => {
    const root = [{ id: '123e4567-e89b-12d3-a456-426614174000' }];
    const entries = extractEntries(root, OPTS);
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].description, '');
});

test('object descriptions are JSON-stringified', () => {
    const root = [{ id: '123e4567-e89b-12d3-a456-426614174000', description: { en: 'Hello', de: 'Hallo' } }];
    const entries = extractEntries(root, OPTS);
    assert.strictEqual(entries[0].description, JSON.stringify({ en: 'Hello', de: 'Hallo' }));
});

test('sourcePath is propagated to every entry', () => {
    const root = [{ id: '123e4567-e89b-12d3-a456-426614174000', description: 'X' }];
    const entries = extractEntries(root, { ...OPTS, sourcePath: '/tmp/my-defs.json' });
    assert.strictEqual(entries[0].sourcePath, '/tmp/my-defs.json');
});

/* --------------------- tests against the real samples --------------------- */

const samplesDir = path.join(__dirname, '..', 'samples');

test('sample: service-registry.json (wrapper + default keys)', () => {
    const root = JSON.parse(fs.readFileSync(path.join(samplesDir, 'service-registry.json'), 'utf8'));
    const entries = extractEntries(root, OPTS);
    assert.strictEqual(entries.length, 6);
    const auth = entries.find(e => e.normalizedUuid === 'f47ac10b-58cc-4372-a567-0e02b2c3d479');
    assert.ok(auth && auth.description.includes('Authentication'));
});

test('sample: error-codes.json (direct uuid -> string map)', () => {
    const root = JSON.parse(fs.readFileSync(path.join(samplesDir, 'error-codes.json'), 'utf8'));
    const entries = extractEntries(root, OPTS);
    assert.strictEqual(entries.length, 5);
});

test('sample: feature-flags.json (custom dot-path keys)', () => {
    const root = JSON.parse(fs.readFileSync(path.join(samplesDir, 'feature-flags.json'), 'utf8'));
    const entries = extractEntries(root, {
        uuidKey: 'meta.guid',
        descriptionKey: 'details.label',
        sourcePath: 'feature-flags.json',
    });
    assert.strictEqual(entries.length, 3);
    assert.ok(entries.some(e => e.description === 'Feature flag: dark-mode rollout'));
});

/* ------------------------------ JSONC helpers ----------------------------- */

const { parseJsonc, appendTopLevelProperty, appendToTopLevelArray, inlineObjectJson, findLineOf } =
    require('../out/jsonc.js');

console.log('\njsonc tests:');

test('parseJsonc: comments and trailing commas', () => {
    const { value, hadComments } = parseJsonc('{\n  // c\n  "a": "x // not a comment", /* b */\n  "b": [1, 2,],\n}');
    assert.deepStrictEqual(value, { a: 'x // not a comment', b: [1, 2] });
    assert.strictEqual(hadComments, true);
});

test('parseJsonc: strings with escaped quotes and BOM', () => {
    const { value } = parseJsonc('\ufeff{ "a": "say \\"hi\\" /* x */" }');
    assert.deepStrictEqual(value, { a: 'say "hi" /* x */' });
});

test('parseJsonc: invalid JSON still throws', () => {
    assert.throws(() => parseJsonc('{ "a": }'));
});

test('appendTopLevelProperty: non-empty object keeps comments', () => {
    const src = '{\n  // note\n  "a": "1" // tail\n}\n';
    const out = appendTopLevelProperty(src, 'b', '"2"');
    assert.ok(out.includes('// note'));
    assert.deepStrictEqual(parseJsonc(out).value, { a: '1', b: '2' });
});

test('appendTopLevelProperty: trailing comma preserved and valid', () => {
    const out = appendTopLevelProperty('{\n  "a": "1",\n}', 'b', '"2"');
    assert.deepStrictEqual(parseJsonc(out).value, { a: '1', b: '2' });
});

test('appendTopLevelProperty: empty object with only comments', () => {
    const src = '{\n  // header comment\n}\n';
    const out = appendTopLevelProperty(src, 'k', '"v"');
    assert.deepStrictEqual(parseJsonc(out).value, { k: 'v' });
    assert.ok(out.indexOf('// header comment') < out.indexOf('"k"'), 'entry should go after comments');
});

test('appendTopLevelProperty: compact {} and CRLF', () => {
    assert.deepStrictEqual(parseJsonc(appendTopLevelProperty('{}', 'k', '"v"')).value, { k: 'v' });
    const crlf = appendTopLevelProperty('{\r\n  "a": 1\r\n}', 'b', '2');
    assert.ok(crlf.includes(',\r\n  "b": 2'));
});

test('appendTopLevelProperty: rejects non-object root', () => {
    assert.throws(() => appendTopLevelProperty('[1]', 'k', '1'));
});

test('appendToTopLevelArray: appends to existing array (nested "sources" ignored)', () => {
    const src = '{\n  "x": { "sources": [] },\n  "sources": [\n    // example\n  ]\n}';
    const out = appendToTopLevelArray(src, 'sources', inlineObjectJson({ path: 'a.json', uuidKey: 'id' }));
    const v = parseJsonc(out).value;
    assert.deepStrictEqual(v.sources, [{ path: 'a.json', uuidKey: 'id' }]);
    assert.deepStrictEqual(v.x.sources, []);
});

test('appendToTopLevelArray: creates the array when missing', () => {
    const out = appendToTopLevelArray('{ "dictionary": "d.json" }', 'sources', '{ "path": "a.json" }');
    assert.deepStrictEqual(parseJsonc(out).value, { dictionary: 'd.json', sources: [{ path: 'a.json' }] });
});

test('findLineOf: case-insensitive line lookup', () => {
    assert.strictEqual(findLineOf('{\n  "a": 1,\n  "ABC": 2\n}', 'abc'), 2);
    assert.strictEqual(findLineOf('{}', 'zzz'), -1);
});

/* --------------------------- inline annotations --------------------------- */

const { buildLineAnnotation, MAX_ANNOTATED_LINE_LENGTH } = require('../out/annotate.js');

console.log('\nannotate tests:');

const A = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
const B = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const C = '9c858901-8a57-4791-81fe-4c455b099bc9';
const D = '123e4567-e89b-12d3-a456-426614174000';
const DESCS = { [A]: 'Auth Service', [B]: 'Billing\n  Service', [C]: 'Notifications', [D]: '' };
const lookup = u => DESCS[u.toLowerCase()];

test('annotate: single known UUID', () => {
    assert.strictEqual(buildLineAnnotation(`id = "${A}"`, lookup, { maxLength: 50 }), 'Auth Service');
});

test('annotate: none / unknown / empty description → undefined', () => {
    assert.strictEqual(buildLineAnnotation('x = 1', lookup, { maxLength: 50 }), undefined);
    assert.strictEqual(buildLineAnnotation('00000000-0000-4000-8000-000000000000', lookup, { maxLength: 50 }), undefined);
    assert.strictEqual(buildLineAnnotation(D, lookup, { maxLength: 50 }), undefined);
});

test('annotate: several UUIDs, case-insensitive de-dup, whitespace collapsed', () => {
    const line = `[${A}, ${B.toUpperCase()}, ${A}]`;
    assert.strictEqual(buildLineAnnotation(line, lookup, { maxLength: 50 }), 'Auth Service · Billing Service');
});

test('annotate: truncation and per-line limit', () => {
    assert.strictEqual(buildLineAnnotation(A, lookup, { maxLength: 5 }), 'Auth…');
    const line = `${A} ${B} ${C}`;
    assert.strictEqual(
        buildLineAnnotation(line, lookup, { maxLength: 50, maxPerLine: 2 }),
        'Auth Service · Billing Service (+1 more)'
    );
});

test('annotate: very long lines are skipped', () => {
    const line = A + ' '.repeat(MAX_ANNOTATED_LINE_LENGTH);
    assert.strictEqual(buildLineAnnotation(line, lookup, { maxLength: 50 }), undefined);
});

/* ------------------------------ 3-way sync tests -------------------------- */

const os = require('os');
const { mergeDictionary, parseDictionaryObject, formatDictionary } = require('../out/sync.js');
const { SourceCache } = require('../out/sourceCache.js');

console.log('\nsync tests:');

const U1 = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
const U2 = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const U3 = '9c858901-8a57-4791-81fe-4c455b099bc9';
const U4 = '123e4567-e89b-12d3-a456-426614174000';

const toSrcMap = (pairs) =>
    new Map(pairs.map(([u, d, sp]) => [u.toLowerCase(), { uuid: u, description: d, sourcePath: sp || '/src.json' }]));

test('sync: fresh dictionary aggregates all sources', () => {
    const res = mergeDictionary(
        new Map(),
        {},
        toSrcMap([[U1, 'Auth'], [U2, 'Billing']]),
        { fileExisted: false, hasSnapshot: false }
    );
    assert.strictEqual(res.changed, true);
    assert.strictEqual(res.stats.added, 2);
    assert.strictEqual(res.entries.get(U1).description, 'Auth');
    assert.strictEqual(res.entries.get(U2).description, 'Billing');
    assert.deepStrictEqual(res.nextSnapshot, { [U1]: 'Auth', [U2]: 'Billing' });
});

test('sync: source update auto-updates untouched entry, preserves user-edited entry', () => {
    const current = parseDictionaryObject({
        [U1]: 'Auth',          // untouched (matches snapshot)
        [U2]: 'My Billing',    // edited by user (differs from snapshot)
    });
    const lastSynced = { [U1]: 'Auth', [U2]: 'Billing' };
    const fromSources = toSrcMap([[U1, 'Auth v2'], [U2, 'Billing v2'], [U3, 'Notify']]);

    const res = mergeDictionary(current, lastSynced, fromSources, { fileExisted: true, hasSnapshot: true });
    assert.strictEqual(res.changed, true);
    assert.strictEqual(res.entries.get(U1).description, 'Auth v2');
    assert.strictEqual(res.entries.get(U2).description, 'My Billing');
    assert.strictEqual(res.entries.get(U3).description, 'Notify');
    assert.strictEqual(res.stats.updated, 1);
    assert.strictEqual(res.stats.preserved, 1);
    assert.strictEqual(res.stats.added, 1);
});

test('sync: source removal auto-removes untouched entry, keeps user-edited & manual entries', () => {
    const current = parseDictionaryObject({
        [U1]: 'Auth',          // untouched → should be removed
        [U2]: 'My Billing',    // user edited → should be kept
        [U4]: 'Manual note',   // added manually → should be kept
    });
    const lastSynced = { [U1]: 'Auth', [U2]: 'Billing' };
    const fromSources = toSrcMap([]); // all removed from sources

    const res = mergeDictionary(current, lastSynced, fromSources, { fileExisted: true, hasSnapshot: true });
    assert.strictEqual(res.changed, true);
    assert.strictEqual(res.entries.has(U1), false);
    assert.strictEqual(res.entries.get(U2).description, 'My Billing');
    assert.strictEqual(res.entries.get(U4).description, 'Manual note');
    assert.strictEqual(res.stats.removed, 1);
    assert.strictEqual(res.stats.preserved, 2);
});

test('sync: respects manual deletion when file is non-empty, repopulates when file deleted', () => {
    const current = parseDictionaryObject({ [U2]: 'Billing' }); // user deleted U1
    const lastSynced = { [U1]: 'Auth', [U2]: 'Billing' };
    const fromSources = toSrcMap([[U1, 'Auth'], [U2, 'Billing']]);

    const kept = mergeDictionary(current, lastSynced, fromSources, { fileExisted: true, hasSnapshot: true });
    assert.strictEqual(kept.entries.has(U1), false);
    assert.strictEqual(kept.changed, false);

    const regen = mergeDictionary(new Map(), lastSynced, fromSources, { fileExisted: false, hasSnapshot: true });
    assert.strictEqual(regen.entries.has(U1), true);
    assert.strictEqual(regen.entries.has(U2), true);
    assert.strictEqual(regen.changed, true);
});

test('sync: skipRemovals preserves untouched entries and snapshot when a source has invalid JSON', () => {
    const current = parseDictionaryObject({ [U1]: 'Auth' });
    const lastSynced = { [U1]: 'Auth' };
    const res = mergeDictionary(current, lastSynced, toSrcMap([]), {
        fileExisted: true,
        hasSnapshot: true,
        skipRemovals: true,
    });
    assert.strictEqual(res.changed, false);
    assert.strictEqual(res.entries.get(U1).description, 'Auth');
    assert.strictEqual(res.nextSnapshot[U1], 'Auth');
});

test('sync: formatDictionary preserves leading header comments', () => {
    const existing = '// My custom header\n{\n  "a": "b"\n}\n';
    const out = formatDictionary(parseDictionaryObject({ [U1]: 'Auth' }), existing);
    assert.ok(out.startsWith('// My custom header\n{'));
    assert.deepStrictEqual(parseJsonc(out).value, { [U1]: 'Auth' });
});

/* ---------------------------- key detection tests ------------------------- */

const { inspectJsonSource } = require('../out/detect.js');

console.log('\ndetect tests:');

test('detect: direct UUID -> string map needs no prompts', () => {
    const res = inspectJsonSource({ [U1]: 'Auth Service', [U2]: 'Billing' });
    assert.strictEqual(res.shape, 'uuid-string');
    assert.strictEqual(res.needsUuidKey, false);
    assert.strictEqual(res.needsDescriptionKey, false);
});

test('detect: direct UUID -> object map with ambiguous text fields suggests description keys', () => {
    const res = inspectJsonSource({
        [U1]: { title: 'Auth', owner: 'Core' },
        [U2]: { title: 'Billing', owner: 'Payments' },
    });
    assert.strictEqual(res.shape, 'uuid-object');
    assert.strictEqual(res.needsUuidKey, false);
    assert.strictEqual(res.needsDescriptionKey, true);
    assert.deepStrictEqual(res.descriptionCandidates.map(c => c.key), ['owner', 'title']);
});

test('detect: nested custom keys (feature-flags.json) auto-detected with zero prompts', () => {
    const flags = JSON.parse(fs.readFileSync(path.join(samplesDir, 'feature-flags.json'), 'utf8'));
    const res = inspectJsonSource(flags);
    assert.strictEqual(res.shape, 'objects');
    assert.strictEqual(res.needsUuidKey, false);
    assert.strictEqual(res.needsDescriptionKey, false);
    assert.strictEqual(res.detectedUuidKey, 'meta.guid');
    assert.strictEqual(res.detectedDescriptionKey, 'details.label');
});

test('detect: ambiguous objects suggest both UUID and description keys with samples', () => {
    const res = inspectJsonSource({
        items: [
            { primaryId: U1, parentId: U2, title: 'Auth', summary: 'Handles OAuth' },
            { primaryId: U3, parentId: U4, title: 'Notify', summary: 'Sends emails' },
        ],
    });
    assert.strictEqual(res.shape, 'objects');
    assert.strictEqual(res.needsUuidKey, true);
    assert.strictEqual(res.needsDescriptionKey, true);
    assert.deepStrictEqual(res.uuidCandidates.map(c => c.key), ['parentId', 'primaryId']);
    assert.deepStrictEqual(res.descriptionCandidates.map(c => c.key), ['summary', 'title']);
    assert.strictEqual(res.descriptionCandidates.find(c => c.key === 'title').sample, 'Auth');
});

/* ---------------------------- UUID generator tests ------------------------ */

const { generateUuidV4, generateUuidV7, generateUuid, isUuid, NIL_UUID, MAX_UUID } =
    require('../out/uuid.js');

console.log('\nuuid generator tests:');

test('generateUuidV4: valid RFC 9562 v4 lowercase UUID', () => {
    const u1 = generateUuidV4();
    const u2 = generateUuidV4();
    assert.ok(isUuid(u1));
    assert.strictEqual(u1, u1.toLowerCase());
    assert.strictEqual(u1[14], '4', 'version nibble must be 4');
    assert.ok(['8', '9', 'a', 'b'].includes(u1[19]), 'variant nibble must be 8/9/a/b');
    assert.notStrictEqual(u1, u2);
});

test('generateUuidV7: valid RFC 9562 v7 lowercase UUID and time-ordered', () => {
    const earlier = generateUuidV7(1700000000000);
    const later = generateUuidV7(1700000001000);
    assert.ok(isUuid(earlier));
    assert.ok(isUuid(later));
    assert.strictEqual(earlier, earlier.toLowerCase());
    assert.strictEqual(earlier[14], '7', 'version nibble must be 7');
    assert.ok(['8', '9', 'a', 'b'].includes(earlier[19]), 'variant nibble must be 8/9/a/b');
    assert.ok(earlier < later, 'UUID v7 should sort chronologically');
});

test('generateUuid: supports v4, v7, nil, max in lowercase and UPPERCASE', () => {
    const v4Upper = generateUuid('v4', 'upper');
    assert.ok(isUuid(v4Upper));
    assert.strictEqual(v4Upper, v4Upper.toUpperCase());
    assert.strictEqual(v4Upper[14], '4');

    const v7Upper = generateUuid('v7', 'upper');
    assert.ok(isUuid(v7Upper));
    assert.strictEqual(v7Upper, v7Upper.toUpperCase());
    assert.strictEqual(v7Upper[14], '7');

    assert.strictEqual(generateUuid('nil', 'lower'), NIL_UUID);
    assert.strictEqual(generateUuid('nil', 'upper'), NIL_UUID);
    assert.strictEqual(generateUuid('max', 'lower'), MAX_UUID);
    assert.strictEqual(generateUuid('max', 'upper'), MAX_UUID.toUpperCase());
});

/* ---------------------------- SourceCache tests --------------------------- */

const asyncTests = [];
function asyncTest(name, fn) {
    asyncTests.push({ name, fn });
}

asyncTest('sourceCache: hits cache on unchanged file and reloads on content change', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uuid-ref-cache-'));
    const file = path.join(dir, 'src.json');
    try {
        fs.writeFileSync(file, JSON.stringify({ [U1]: 'v1' }));
        const cache = new SourceCache(10);

        const r1 = await cache.load(file, 'id', 'description');
        assert.strictEqual(r1.fromCache, false);
        assert.strictEqual(r1.changed, true);
        assert.strictEqual(r1.entries[0].description, 'v1');

        // Second load without changes → fast-path stat cache hit.
        const r2 = await cache.load(file, 'id', 'description');
        assert.strictEqual(r2.fromCache, true);
        assert.strictEqual(r2.changed, false);

        // Rewrite identical content with bumped mtime → hash cache hit.
        const future = new Date(Date.now() + 5000);
        fs.utimesSync(file, future, future);
        const r3 = await cache.load(file, 'id', 'description');
        assert.strictEqual(r3.fromCache, true);
        assert.strictEqual(r3.changed, false);

        // Invalid JSON → preserves previous cached entries and reports parseError warning.
        fs.writeFileSync(file, '{ "broken": ');
        const rErr = await cache.load(file, 'id', 'description');
        assert.strictEqual(rErr.parseError, true);
        assert.ok(rErr.warning && rErr.warning.includes('Invalid JSON'));
        assert.strictEqual(rErr.fromCache, true);
        assert.strictEqual(rErr.entries.length, 1);
        assert.strictEqual(rErr.entries[0].description, 'v1');

        // Real content change → reloads and parses.
        fs.writeFileSync(file, JSON.stringify({ [U1]: 'v2' }));
        const r4 = await cache.load(file, 'id', 'description');
        assert.strictEqual(r4.fromCache, false);
        assert.strictEqual(r4.changed, true);
        assert.strictEqual(r4.entries[0].description, 'v2');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

(async () => {
    console.log('\nsourceCache tests:');
    for (const t of asyncTests) {
        try {
            await t.fn();
            passed++;
            console.log(`  ✓ ${t.name}`);
        } catch (err) {
            failed++;
            console.error(`  ✗ ${t.name}`);
            console.error(`      ${err.message}`);
        }
    }
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
})();

