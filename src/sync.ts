/**
 * 3-way merge between:
 *  - `currentDict` : what is currently in `uuid-dictionary.json` (may have user edits)
 *  - `lastSynced`  : snapshot of source descriptions from the previous sync
 *  - `fromSources` : freshly aggregated entries from all configured `sources`
 *
 * Pure module (no `vscode` import) so it can be unit-tested with plain Node.
 */

import { isUuid, normalizeUuid } from './uuid';

export interface DictEntry {
    /** UUID as written (casing preserved). */
    uuid: string;
    description: string;
}

export interface SourceEntry extends DictEntry {
    sourcePath: string;
}

/** Snapshot stored in `workspaceState`: normalizedUuid → description from sources. */
export type SyncSnapshot = Record<string, string>;

export interface MergeOptions {
    /** True when the dictionary file already existed on disk before this sync. */
    fileExisted: boolean;
    /** True when a previous sync snapshot exists in workspaceState. */
    hasSnapshot: boolean;
    /** When true (e.g. a source file has invalid JSON), never auto-remove entries. */
    skipRemovals?: boolean;
}

export interface MergeResult {
    /** Final dictionary entries, keyed by normalizedUuid. */
    entries: Map<string, DictEntry>;
    /** Next snapshot to persist in workspaceState. */
    nextSnapshot: SyncSnapshot;
    /** True when `entries` differs from `currentDict` (or file did not exist yet and we have entries). */
    changed: boolean;
    stats: {
        added: number;
        updated: number;
        removed: number;
        preserved: number;
    };
}

/**
 * Parse a flat `"UUID": "description"` (or `"UUID": { "description": "…" }`) object
 * into a map keyed by normalizedUuid. Non-UUID keys (like `$schema`) are ignored.
 */
export function parseDictionaryObject(root: unknown): Map<string, DictEntry> {
    const out = new Map<string, DictEntry>();
    if (!root || typeof root !== 'object' || Array.isArray(root)) {
        return out;
    }
    for (const [key, value] of Object.entries(root as Record<string, unknown>)) {
        if (!isUuid(key)) {
            continue;
        }
        let desc = '';
        if (typeof value === 'string') {
            desc = value;
        } else if (value && typeof value === 'object' && !Array.isArray(value)) {
            const d = (value as Record<string, unknown>).description;
            desc = typeof d === 'string' ? d : d === undefined || d === null ? '' : JSON.stringify(d);
        } else if (value !== null && value !== undefined) {
            desc = String(value);
        }
        const uuid = key.trim();
        out.set(normalizeUuid(uuid), { uuid, description: desc });
    }
    return out;
}

/**
 * Perform a 3-way merge that automatically aggregates entries from `fromSources`
 * while preserving any manual edits, additions, or deletions made by the user.
 */
export function mergeDictionary(
    currentDict: Map<string, DictEntry>,
    lastSynced: SyncSnapshot,
    fromSources: Map<string, SourceEntry>,
    opts: MergeOptions
): MergeResult {
    const entries = new Map<string, DictEntry>();
    const nextSnapshot: SyncSnapshot = {};
    const stats = { added: 0, updated: 0, removed: 0, preserved: 0 };

    const treatAsFresh = !opts.fileExisted || currentDict.size === 0;

    // 1. Walk existing entries in the dictionary file.
    for (const [norm, cur] of currentDict) {
        const src = fromSources.get(norm);
        const prev = opts.hasSnapshot && Object.prototype.hasOwnProperty.call(lastSynced, norm)
            ? lastSynced[norm]
            : undefined;

        if (src) {
            if (cur.description === src.description) {
                entries.set(norm, { uuid: cur.uuid, description: cur.description });
            } else if (opts.hasSnapshot && prev === cur.description) {
                // User never edited this entry, and source updated it → auto-update.
                entries.set(norm, { uuid: cur.uuid, description: src.description });
                stats.updated++;
            } else {
                // User edited this entry (or no prior snapshot on a new machine) → preserve user's edit.
                entries.set(norm, { uuid: cur.uuid, description: cur.description });
                stats.preserved++;
            }
        } else {
            // UUID is no longer present in any source.
            if (!opts.skipRemovals && opts.hasSnapshot && prev !== undefined && prev === cur.description) {
                // Came from a source and user never edited it → auto-remove.
                stats.removed++;
            } else {
                // Added manually by user, edited by user, or removals paused due to parse error → keep it.
                entries.set(norm, { uuid: cur.uuid, description: cur.description });
                if (opts.skipRemovals && prev !== undefined) {
                    nextSnapshot[norm] = prev;
                }
                stats.preserved++;
            }
        }
    }

    // 2. Walk entries coming from sources to add new ones & build the next snapshot.
    for (const [norm, src] of fromSources) {
        nextSnapshot[norm] = src.description;

        if (currentDict.has(norm)) {
            continue; // Already handled in step 1.
        }

        const wasSyncedBefore =
            opts.hasSnapshot && Object.prototype.hasOwnProperty.call(lastSynced, norm);

        if (treatAsFresh || !wasSyncedBefore) {
            entries.set(norm, { uuid: src.uuid, description: src.description });
            stats.added++;
        }
        // Else: file existed, wasn't empty, and this UUID was previously synced →
        // user manually deleted it from the dictionary; respect that deletion.
    }

    const changed =
        stats.added > 0 ||
        stats.updated > 0 ||
        stats.removed > 0 ||
        (!opts.fileExisted && entries.size > 0);

    return { entries, nextSnapshot, changed, stats };
}

const DEFAULT_HEADER = [
    '// Auto-aggregated UUID dictionary from your configured sources.',
    '// You can edit, add, or remove entries by hand — your manual edits are preserved when sources update.',
].join('\n');

/**
 * Format the merged dictionary as clean JSONC, keeping any leading `//` comment
 * lines that were at the top of the existing file (or inserting a default header).
 */
export function formatDictionary(
    entries: Map<string, DictEntry>,
    existingText?: string
): string {
    let header = DEFAULT_HEADER;
    if (existingText) {
        const openIdx = existingText.indexOf('{');
        if (openIdx >= 0) {
            // Look for leading comment lines right inside `{` (our template style) or before `{`.
            const before = existingText.slice(0, openIdx).trim();
            if (before.startsWith('//') || before.startsWith('/*')) {
                header = before;
            }
        }
    }

    const bodyLines: string[] = [];
    for (const { uuid, description } of entries.values()) {
        bodyLines.push(`  ${JSON.stringify(uuid)}: ${JSON.stringify(description)}`);
    }

    if (bodyLines.length === 0) {
        return `${header}\n{}\n`;
    }
    return `${header}\n{\n${bodyLines.join(',\n')}\n}\n`;
}
