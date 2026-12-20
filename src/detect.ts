/**
 * Inspects a parsed JSON file to auto-detect its UUID and description keys,
 * and collects ranked key candidates (with sample values) for QuickPick
 * suggestions whenever automatic extraction is ambiguous.
 *
 * Pure module (no `vscode` import) so it can be unit-tested with plain Node.
 */

import { isUuid } from './uuid';

export interface KeyCandidate {
    /** Dot-path key, e.g. `id`, `meta.guid`, `details.label`. */
    key: string;
    /** Number of inspected objects where this key matched. */
    count: number;
    /** Sample value from the first matching object (for QuickPick preview). */
    sample: string;
}

export interface SourceInspection {
    /** Detected JSON shape. */
    shape: 'uuid-string' | 'uuid-object' | 'objects' | 'unknown';
    /** Auto-detected UUID key (undefined for direct UUID-keyed maps or when ambiguous). */
    detectedUuidKey?: string;
    /** Auto-detected description key (undefined for direct UUID→string maps or when ambiguous). */
    detectedDescriptionKey?: string;
    /** True when the user should be asked to pick/enter a UUID key. */
    needsUuidKey: boolean;
    /** True when the user should be asked to pick/enter a description key. */
    needsDescriptionKey: boolean;
    /** Ranked UUID key candidates (dot-paths) for QuickPick suggestion. */
    uuidCandidates: KeyCandidate[];
    /** Ranked description key candidates (dot-paths) for QuickPick suggestion. */
    descriptionCandidates: KeyCandidate[];
}

const MAX_DEPTH = 10;
const MAX_SAMPLE_OBJECTS = 50;

interface PathStat {
    uuidCount: number;
    uuidSample?: string;
    textCount: number;
    textSample?: string;
}

function truncateSample(text: string, max = 60): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

/** Collect leaf dot-paths (ignoring nested arrays) of a single entry object. */
function collectLeafFields(
    obj: Record<string, unknown>,
    prefix: string,
    depth: number,
    stats: Map<string, PathStat>
): void {
    if (depth > 5) {
        return;
    }
    for (const [k, v] of Object.entries(obj)) {
        if (k.startsWith('$') && depth === 0) {
            continue; // skip JSON metadata like $schema / $comment
        }
        const path = prefix ? `${prefix}.${k}` : k;
        if (typeof v === 'string') {
            const trimmed = v.trim();
            if (!trimmed) {
                continue;
            }
            let st = stats.get(path);
            if (!st) {
                st = { uuidCount: 0, textCount: 0 };
                stats.set(path, st);
            }
            if (isUuid(trimmed)) {
                st.uuidCount++;
                if (!st.uuidSample) {
                    st.uuidSample = trimmed;
                }
            } else {
                st.textCount++;
                if (!st.textSample) {
                    st.textSample = truncateSample(trimmed);
                }
            }
        } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
            collectLeafFields(v as Record<string, unknown>, path, depth + 1, stats);
        }
    }
}

/** Check if an object contains at least one UUID string at any leaf path. */
function hasUuidField(obj: Record<string, unknown>, depth = 0): boolean {
    if (depth > 5) {
        return false;
    }
    for (const v of Object.values(obj)) {
        if (typeof v === 'string' && isUuid(v)) {
            return true;
        }
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
            if (hasUuidField(v as Record<string, unknown>, depth + 1)) {
                return true;
            }
        }
    }
    return false;
}

/** Inspect a parsed JSON document to auto-detect keys or suggest candidates. */
export function inspectJsonSource(root: unknown): SourceInspection {
    const empty: SourceInspection = {
        shape: 'unknown',
        needsUuidKey: true,
        needsDescriptionKey: true,
        uuidCandidates: [],
        descriptionCandidates: [],
    };
    if (root === null || root === undefined || typeof root !== 'object') {
        return empty;
    }

    // 1. Check direct UUID-keyed map (e.g. { "<uuid>": "desc" } or { "<uuid>": { ... } }).
    if (!Array.isArray(root)) {
        const uuidEntries = Object.entries(root as Record<string, unknown>).filter(([k]) => isUuid(k));
        if (uuidEntries.length > 0) {
            const objectValues = uuidEntries
                .map(([, v]) => v)
                .filter((v): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v));

            if (objectValues.length === 0) {
                return {
                    shape: 'uuid-string',
                    needsUuidKey: false,
                    needsDescriptionKey: false,
                    uuidCandidates: [],
                    descriptionCandidates: [],
                };
            }

            const stats = new Map<string, PathStat>();
            for (const obj of objectValues.slice(0, MAX_SAMPLE_OBJECTS)) {
                collectLeafFields(obj, '', 0, stats);
            }
            const descCandidates = buildTextCandidates(stats);
            const detectedDesc = pickDescriptionKey(descCandidates);
            return {
                shape: 'uuid-object',
                detectedDescriptionKey: detectedDesc,
                needsUuidKey: false,
                needsDescriptionKey: detectedDesc === undefined,
                uuidCandidates: [],
                descriptionCandidates: descCandidates,
            };
        }
    }

    // 2. Walk arrays and wrapper objects to find entry objects carrying UUIDs.
    const entryObjects: Record<string, unknown>[] = [];
    const walk = (node: unknown, depth: number): void => {
        if (depth > MAX_DEPTH || entryObjects.length >= MAX_SAMPLE_OBJECTS || node === null || node === undefined) {
            return;
        }
        if (Array.isArray(node)) {
            for (const item of node) {
                if (entryObjects.length >= MAX_SAMPLE_OBJECTS) {
                    break;
                }
                walk(item, depth + 1);
            }
            return;
        }
        if (typeof node !== 'object') {
            return;
        }
        const rec = node as Record<string, unknown>;
        if (hasUuidField(rec)) {
            entryObjects.push(rec);
            return;
        }
        for (const value of Object.values(rec)) {
            if (value !== null && typeof value === 'object') {
                walk(value, depth + 1);
            }
        }
    };
    walk(root, 0);

    if (entryObjects.length === 0) {
        return empty;
    }

    const stats = new Map<string, PathStat>();
    for (const obj of entryObjects) {
        collectLeafFields(obj, '', 0, stats);
    }

    const uuidCandidates = buildUuidCandidates(stats);
    const descriptionCandidates = buildTextCandidates(stats);

    const detectedUuidKey = uuidCandidates.length === 1 ? uuidCandidates[0].key : undefined;
    const detectedDescriptionKey = pickDescriptionKey(descriptionCandidates);

    return {
        shape: 'objects',
        detectedUuidKey,
        detectedDescriptionKey,
        needsUuidKey: detectedUuidKey === undefined,
        needsDescriptionKey: detectedDescriptionKey === undefined,
        uuidCandidates,
        descriptionCandidates,
    };
}

function buildUuidCandidates(stats: Map<string, PathStat>): KeyCandidate[] {
    const out: KeyCandidate[] = [];
    for (const [key, st] of stats) {
        if (st.uuidCount > 0 && st.uuidSample) {
            out.push({ key, count: st.uuidCount, sample: st.uuidSample });
        }
    }
    return out.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

function buildTextCandidates(stats: Map<string, PathStat>): KeyCandidate[] {
    const out: KeyCandidate[] = [];
    for (const [key, st] of stats) {
        if (st.textCount > 0 && st.textSample) {
            out.push({ key, count: st.textCount, sample: st.textSample });
        }
    }
    return out.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/**
 * Auto-pick a description key when unambiguous:
 *  - Only 1 non-UUID text key exists in the objects, OR
 *  - A key literally named `description` (or ending in `.description`) exists.
 */
function pickDescriptionKey(candidates: KeyCandidate[]): string | undefined {
    if (candidates.length === 1) {
        return candidates[0].key;
    }
    const exact = candidates.find(c => c.key === 'description');
    if (exact) {
        return exact.key;
    }
    const suffix = candidates.filter(c => c.key.endsWith('.description'));
    if (suffix.length === 1) {
        return suffix[0].key;
    }
    return undefined;
}
