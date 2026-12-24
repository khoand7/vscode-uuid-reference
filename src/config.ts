/**
 * Reads the extension's configuration and resolves source file paths.
 *
 * All configured `sources` (from `.vscode/uuid-reference.json` and the
 * `uuidReference.sources` VS Code setting) are automatically aggregated into
 * one hand-editable dictionary file (`.vscode/uuid-dictionary.json` by default).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { parseJsonc } from './jsonc';

export interface SourceConfig {
    /** Path to the JSON definition file (absolute, `~`, `${workspaceFolder}` or workspace-relative). */
    path: string;
    /** Key containing the UUID. Defaults to {@link DEFAULT_UUID_KEY}. */
    uuidKey?: string;
    /** Key containing the description. Defaults to {@link DEFAULT_DESCRIPTION_KEY}. */
    descriptionKey?: string;
}

/** Shape of the hand-editable project config file. */
export interface ProjectConfig {
    /** Path of the personal dictionary file. */
    dictionary?: string;
    /** Additional definition files. */
    sources?: SourceConfig[];
}

export type SourceOrigin = 'configFile' | 'settings';

export interface ResolvedSource {
    /** Absolute path of the definition file. */
    resolvedPath: string;
    uuidKey: string;
    descriptionKey: string;
    origin: SourceOrigin;
}

export const DEFAULT_UUID_KEY = 'id';
export const DEFAULT_DESCRIPTION_KEY = 'description';
export const DEFAULT_CONFIG_FILE = '.vscode/uuid-reference.json';
export const DEFAULT_DICTIONARY_FILE = '.vscode/uuid-dictionary.json';

const SECTION = 'uuidReference';

function cfg(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration(SECTION);
}

function isValidSource(s: unknown): s is SourceConfig {
    return (
        !!s &&
        typeof s === 'object' &&
        typeof (s as SourceConfig).path === 'string' &&
        (s as SourceConfig).path.trim().length > 0
    );
}

/** Sources from the `uuidReference.sources` setting, with empty/invalid entries filtered out. */
export function getSettingsSources(): SourceConfig[] {
    const raw = cfg().get<SourceConfig[]>('sources') ?? [];
    return Array.isArray(raw) ? raw.filter(isValidSource) : [];
}

export function hoverEnabled(): boolean {
    return cfg().get<boolean>('hover.enabled', true);
}

export function inlineEnabled(): boolean {
    return cfg().get<boolean>('inline.enabled', true);
}

export function inlineMaxLength(): number {
    const n = cfg().get<number>('inline.maxLength', 50);
    return Number.isFinite(n) && n >= 10 ? Math.floor(n) : 50;
}

/** Flip `uuidReference.inline.enabled` in user settings; returns the new value. */
export async function toggleInline(): Promise<boolean> {
    const next = !inlineEnabled();
    await cfg().update('inline.enabled', next, vscode.ConfigurationTarget.Global);
    return next;
}

export function statusBarEnabled(): boolean {
    return cfg().get<boolean>('statusBar.enabled', true);
}

export function statusBarMaxLength(): number {
    const n = cfg().get<number>('statusBar.maxLength', 60);
    return Number.isFinite(n) && n >= 10 ? Math.floor(n) : 60;
}

export type DefaultGenerateVersion = 'v4' | 'v7';

export function defaultGenerateVersion(): DefaultGenerateVersion {
    const v = cfg().get<string>('generate.version', 'v4');
    return v === 'v7' ? 'v7' : 'v4';
}

/** First workspace folder path, if any. */
export function workspaceRoot(): string | undefined {
    const folders = vscode.workspace.workspaceFolders;
    return folders && folders.length > 0 ? folders[0].uri.fsPath : undefined;
}

/**
 * Turn a user-provided path into an absolute filesystem path.
 * Supports `~/…`, `${workspaceFolder}/…`, workspace-relative and absolute paths.
 */
export function resolveSourcePath(rawPath: string): string | undefined {
    const root = workspaceRoot();
    let p = rawPath.trim();
    if (!p) {
        return undefined;
    }
    if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) {
        p = path.join(os.homedir(), p.slice(1).replace(/^[\\/]+/, ''));
    }
    if (p.includes('${workspaceFolder}')) {
        if (!root) {
            return undefined; // cannot resolve without a workspace
        }
        p = p.replace(/\$\{workspaceFolder\}/g, root);
    }
    if (path.isAbsolute(p)) {
        return path.normalize(p);
    }
    if (root) {
        return path.normalize(path.join(root, p));
    }
    return undefined; // relative path without a workspace
}

/** Absolute path of the project config file (`uuidReference.configFile`). */
export function configFilePath(): string | undefined {
    const raw = cfg().get<string>('configFile', DEFAULT_CONFIG_FILE);
    return resolveSourcePath(typeof raw === 'string' && raw.trim() ? raw : DEFAULT_CONFIG_FILE);
}

export interface ProjectConfigResult {
    /** Absolute path of the config file, when it can be resolved. */
    path?: string;
    /** Parsed content; `{}` when the file does not exist. */
    config: ProjectConfig;
    exists: boolean;
    warnings: string[];
}

/** Read and validate the project config file. Never throws. */
export async function readProjectConfig(): Promise<ProjectConfigResult> {
    const file = configFilePath();
    const result: ProjectConfigResult = { path: file, config: {}, exists: false, warnings: [] };
    if (!file) {
        return result;
    }

    let text: string;
    try {
        text = await fs.promises.readFile(file, 'utf8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            result.warnings.push(`Cannot read config file ${file}: ${(err as Error).message}`);
        }
        return result;
    }
    result.exists = true;

    let raw: unknown;
    try {
        raw = parseJsonc(text).value;
    } catch (err) {
        result.warnings.push(`Invalid JSON in config file ${file}: ${(err as Error).message}`);
        return result;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        result.warnings.push(`Config file ${file} must contain a JSON object.`);
        return result;
    }

    const obj = raw as Record<string, unknown>;
    if (typeof obj.dictionary === 'string' && obj.dictionary.trim()) {
        result.config.dictionary = obj.dictionary;
    } else if (obj.dictionary !== undefined) {
        result.warnings.push(`"dictionary" in ${file} must be a non-empty string.`);
    }
    if (Array.isArray(obj.sources)) {
        const valid = obj.sources.filter(isValidSource);
        if (valid.length !== obj.sources.length) {
            result.warnings.push(
                `${obj.sources.length - valid.length} entr(y/ies) in "sources" of ${file} ignored (each needs a "path").`
            );
        }
        result.config.sources = valid;
    } else if (obj.sources !== undefined) {
        result.warnings.push(`"sources" in ${file} must be an array.`);
    }
    return result;
}

/** Absolute path of the personal dictionary, based on an already-read project config. */
export function dictionaryPath(project: ProjectConfig): string | undefined {
    return resolveSourcePath(project.dictionary ?? DEFAULT_DICTIONARY_FILE);
}

function toResolved(src: SourceConfig, origin: SourceOrigin, warnings: string[]): ResolvedSource | undefined {
    const resolvedPath = resolveSourcePath(src.path);
    if (!resolvedPath) {
        warnings.push(`Could not resolve path "${src.path}" (is a workspace folder open?)`);
        return undefined;
    }
    return {
        resolvedPath,
        uuidKey: (src.uuidKey ?? '').trim() || DEFAULT_UUID_KEY,
        descriptionKey: (src.descriptionKey ?? '').trim() || DEFAULT_DESCRIPTION_KEY,
        origin,
    };
}

export interface CollectedSources {
    /** Configured definition sources (config file first, then settings), de-duplicated. */
    sources: ResolvedSource[];
    /** Absolute path of the auto-aggregated dictionary file, if resolvable. */
    dictionaryPath?: string;
    /** Absolute path of the project config file, if resolvable. */
    configFilePath?: string;
    warnings: string[];
    /** All files to watch (sources + dictionary + config file). */
    watchPaths: string[];
}

function pathKey(p: string): string {
    const n = path.normalize(p);
    return process.platform === 'linux' ? n : n.toLowerCase();
}

/** All definition sources in priority order, de-duplicated by resolved path. */
export async function collectSources(): Promise<CollectedSources> {
    const project = await readProjectConfig();
    const warnings = [...project.warnings];
    const dict = dictionaryPath(project.config);
    const dictKey = dict ? pathKey(dict) : undefined;
    const list: ResolvedSource[] = [];

    for (const src of project.config.sources ?? []) {
        const r = toResolved(src, 'configFile', warnings);
        if (r) {
            list.push(r);
        }
    }
    for (const src of getSettingsSources()) {
        const r = toResolved(src, 'settings', warnings);
        if (r) {
            list.push(r);
        }
    }

    const seen = new Set<string>();
    const sources = list.filter(s => {
        const key = pathKey(s.resolvedPath);
        if (key === dictKey || seen.has(key)) {
            return false; // avoid self-feeding the dictionary or duplicate sources
        }
        seen.add(key);
        return true;
    });

    const watchPaths = sources.map(s => s.resolvedPath);
    if (dict) {
        watchPaths.push(dict);
    }
    if (project.path) {
        watchPaths.push(project.path);
    }
    return {
        sources,
        dictionaryPath: dict,
        configFilePath: project.path,
        warnings,
        watchPaths,
    };
}
