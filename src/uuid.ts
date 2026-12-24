/**
 * Shared UUID helpers. No `vscode` import here so this module stays unit-testable.
 */

import * as crypto from 'crypto';

/** Regex source for the canonical 8-4-4-4-12 hex UUID form. */
export const UUID_PATTERN =
    '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

export type UuidVersion = 'v4' | 'v7' | 'nil' | 'max';
export type UuidCase = 'lower' | 'upper';

export const NIL_UUID = '00000000-0000-0000-0000-000000000000';
export const MAX_UUID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const UUID_EXACT_REGEX = new RegExp(`^${UUID_PATTERN}$`);

/** True when the whole string is a UUID (surrounding whitespace allowed). */
export function isUuid(value: string): boolean {
    return UUID_EXACT_REGEX.test(value.trim());
}

/** Canonical lowercase form used as the index key. */
export function normalizeUuid(value: string): string {
    return value.trim().toLowerCase();
}

/** All UUIDs contained in a text blob, in order of appearance. */
export function findUuidsIn(text: string): string[] {
    return text.match(new RegExp(UUID_PATTERN, 'g')) ?? [];
}

/** First UUID contained in a text blob, if any. */
export function firstUuidIn(text: string): string | undefined {
    const match = new RegExp(UUID_PATTERN).exec(text);
    return match ? match[0] : undefined;
}

/** Generate a random RFC 9562 UUID v4 (lowercase). */
export function generateUuidV4(): string {
    return crypto.randomUUID();
}

/** Generate a time-ordered RFC 9562 UUID v7 (lowercase). */
export function generateUuidV7(timestampMs: number = Date.now()): string {
    const bytes = crypto.randomBytes(16);
    const ms = Math.max(0, Math.floor(timestampMs));

    // 48-bit big-endian Unix timestamp in milliseconds
    bytes[0] = Math.floor(ms / 0x10000000000) & 0xff;
    bytes[1] = Math.floor(ms / 0x100000000) & 0xff;
    bytes[2] = (ms >>> 24) & 0xff;
    bytes[3] = (ms >>> 16) & 0xff;
    bytes[4] = (ms >>> 8) & 0xff;
    bytes[5] = ms & 0xff;

    // Version 7 (0111) and RFC 9562 variant (10)
    bytes[6] = (bytes[6] & 0x0f) | 0x70;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Generate a UUID of the requested version and letter case. */
export function generateUuid(version: UuidVersion = 'v4', letterCase: UuidCase = 'lower'): string {
    let value: string;
    switch (version) {
        case 'v7':
            value = generateUuidV7();
            break;
        case 'nil':
            value = NIL_UUID;
            break;
        case 'max':
            value = MAX_UUID;
            break;
        case 'v4':
        default:
            value = generateUuidV4();
            break;
    }
    return letterCase === 'upper' ? value.toUpperCase() : value.toLowerCase();
}
