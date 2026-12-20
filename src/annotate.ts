/**
 * Builds the faded end-of-line annotation text for a line of code.
 * Pure module (no `vscode` import) so it can be unit-tested with plain Node.
 */

import { UUID_PATTERN, normalizeUuid } from './uuid';

/** Lines longer than this (minified bundles, data blobs) are never annotated. */
export const MAX_ANNOTATED_LINE_LENGTH = 2000;

export interface AnnotationOptions {
    /** Maximum characters of a single description. */
    maxLength: number;
    /** Maximum number of descriptions shown on one line. */
    maxPerLine?: number;
}

function collapse(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

function truncate(text: string, max: number): string {
    return text.length > max ? text.slice(0, Math.max(1, max - 1)) + '…' : text;
}

/**
 * Returns e.g. `"Auth Service · Billing Service"` for a line containing two
 * known UUIDs, or `undefined` when nothing on the line is known.
 * Each distinct UUID is shown once, in order of appearance.
 */
export function buildLineAnnotation(
    lineText: string,
    lookup: (uuid: string) => string | undefined,
    opts: AnnotationOptions
): string | undefined {
    if (lineText.length > MAX_ANNOTATED_LINE_LENGTH) {
        return undefined;
    }
    const matches = lineText.match(new RegExp(UUID_PATTERN, 'g'));
    if (!matches) {
        return undefined;
    }

    const maxPerLine = opts.maxPerLine ?? 3;
    const seen = new Set<string>();
    const parts: string[] = [];
    let hidden = 0;

    for (const raw of matches) {
        const key = normalizeUuid(raw);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const desc = lookup(raw);
        if (desc === undefined) {
            continue;
        }
        const text = collapse(desc);
        if (!text) {
            continue;
        }
        if (parts.length >= maxPerLine) {
            hidden++;
            continue;
        }
        parts.push(truncate(text, opts.maxLength));
    }

    if (parts.length === 0) {
        return undefined;
    }
    return parts.join(' · ') + (hidden > 0 ? ` (+${hidden} more)` : '');
}
