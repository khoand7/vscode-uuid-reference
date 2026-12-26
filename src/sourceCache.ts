/**
 * Per-source incremental cache.
 *
 * When a source file changes (or the window regains focus), unchanged files are
 * skipped via `fs.stat` (mtimeMs + size) and SHA-256 content hash, so only the
 * file that actually changed is re-parsed.
 *
 * Pure Node module (no `vscode` import) so it can be unit-tested directly.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';

import { DefinitionEntry, extractEntries } from './indexer';
import { parseJsonc } from './jsonc';

export interface CachedSource {
    mtimeMs: number;
    size: number;
    hash: string;
    uuidKey: string;
    descriptionKey: string;
    entries: DefinitionEntry[];
}

export interface SourceLoadResult {
    entries: DefinitionEntry[];
    /** True when the file was re-read and its content or key mapping changed. */
    changed: boolean;
    /** True when served directly from cache without re-parsing. */
    fromCache: boolean;
    /** Non-empty when reading or parsing failed. */
    warning?: string;
    /** True when the file exists but could not be parsed as valid JSON/JSONC. */
    parseError?: boolean;
}

export function sha256(text: string): string {
    return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export class SourceCache {
    private readonly cache = new Map<string, CachedSource>();

    constructor(private readonly retryDelayMs = 200) {}

    /**
     * Load entries from `resolvedPath`, using the cache when `mtimeMs` + `size`
     * (or content hash) and key settings are unchanged.
     */
    async load(
        resolvedPath: string,
        uuidKey: string,
        descriptionKey: string,
        force = false
    ): Promise<SourceLoadResult> {
        const cached = this.cache.get(resolvedPath);
        const keysMatch =
            cached !== undefined &&
            cached.uuidKey === uuidKey &&
            cached.descriptionKey === descriptionKey;

        let stat: fs.Stats;
        try {
            stat = await fs.promises.stat(resolvedPath);
        } catch (err) {
            this.cache.delete(resolvedPath);
            return {
                entries: [],
                changed: cached !== undefined,
                fromCache: false,
                warning: `Cannot read ${resolvedPath}: ${(err as Error).message}`,
            };
        }

        // Fast path: stat metadata unchanged and keys unchanged → skip reading the file.
        if (!force && keysMatch && stat.mtimeMs === cached.mtimeMs && stat.size === cached.size) {
            return { entries: cached.entries, changed: false, fromCache: true };
        }

        // Read & parse (with 1 short retry on JSON parse error in case another process is mid-write).
        const parsed = await this.readAndParseWithRetry(resolvedPath);
        if ('warning' in parsed) {
            if (parsed.parseError) {
                // Keep previous cached entries on invalid JSON so a mid-edit typo never wipes
                // the dictionary or hides inline/hover annotations; only emit a warning.
                return {
                    entries: cached ? cached.entries : [],
                    changed: false,
                    fromCache: cached !== undefined,
                    warning: parsed.warning,
                    parseError: true,
                };
            }
            this.cache.delete(resolvedPath);
            return {
                entries: [],
                changed: cached !== undefined,
                fromCache: false,
                warning: parsed.warning,
            };
        }

        // Content hash unchanged (e.g. `touch` or no-op save) and keys unchanged → no logical change.
        if (!force && keysMatch && parsed.hash === cached.hash) {
            cached.mtimeMs = stat.mtimeMs;
            cached.size = stat.size;
            return { entries: cached.entries, changed: false, fromCache: true };
        }

        const entries = extractEntries(parsed.root, {
            uuidKey,
            descriptionKey,
            sourcePath: resolvedPath,
        });

        this.cache.set(resolvedPath, {
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            hash: parsed.hash,
            uuidKey,
            descriptionKey,
            entries,
        });

        return { entries, changed: true, fromCache: false };
    }

    private async readAndParseWithRetry(
        resolvedPath: string
    ): Promise<{ root: unknown; hash: string } | { warning: string; parseError: boolean }> {
        for (let attempt = 0; attempt < 2; attempt++) {
            let text: string;
            try {
                text = await fs.promises.readFile(resolvedPath, 'utf8');
            } catch (err) {
                return { warning: `Cannot read ${resolvedPath}: ${(err as Error).message}`, parseError: false };
            }

            try {
                const { value } = parseJsonc(text);
                return { root: value, hash: sha256(text) };
            } catch (err) {
                if (attempt === 0 && this.retryDelayMs > 0) {
                    await delay(this.retryDelayMs);
                    continue;
                }
                return { warning: `Invalid JSON in ${resolvedPath}: ${(err as Error).message}`, parseError: true };
            }
        }
        /* istanbul ignore next */
        return { warning: `Cannot read ${resolvedPath}`, parseError: false };
    }

    /** Drop cache entry for a specific file so the next load re-reads it. */
    invalidate(resolvedPath: string): void {
        this.cache.delete(resolvedPath);
    }

    /** Remove cached entries for files that are no longer configured. */
    prune(activePaths: Iterable<string>): void {
        const keep = new Set(activePaths);
        for (const key of this.cache.keys()) {
            if (!keep.has(key)) {
                this.cache.delete(key);
            }
        }
    }

    clear(): void {
        this.cache.clear();
    }
}
