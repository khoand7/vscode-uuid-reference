import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import {
    DEFAULT_DESCRIPTION_KEY,
    DEFAULT_DICTIONARY_FILE,
    DEFAULT_UUID_KEY,
    SourceConfig,
    collectSources,
    configFilePath,
    defaultGenerateVersion,
    dictionaryPath,
    hoverEnabled,
    inlineEnabled,
    inlineMaxLength,
    toggleInline,
    readProjectConfig,
    statusBarEnabled,
    statusBarMaxLength,
    workspaceRoot,
} from './config';
import { KeyCandidate, SourceInspection, inspectJsonSource } from './detect';
import { DefinitionEntry } from './indexer';
import { InlineDecorator, makeFileMatcher } from './inline';
import {
    appendToTopLevelArray,
    appendTopLevelProperty,
    findLineOf,
    inlineObjectJson,
    parseJsonc,
} from './jsonc';
import { SourceCache, sha256 } from './sourceCache';
import {
    DictEntry,
    SourceEntry,
    SyncSnapshot,
    formatDictionary,
    mergeDictionary,
    parseDictionaryObject,
} from './sync';
import {
    MAX_UUID,
    NIL_UUID,
    UUID_PATTERN,
    UuidCase,
    UuidVersion,
    firstUuidIn,
    generateUuid,
    isUuid,
} from './uuid';
import { LayeredWatcher } from './watcher';

const SNAPSHOT_STATE_KEY = 'uuidReference.syncSnapshot';

const CONFIG_TEMPLATE = (dictionary: string): string => `{
  // UUID Reference project configuration. Comments and trailing commas are allowed.
  // Paths may be absolute, ~/..., \${workspaceFolder}/... or relative to the workspace folder.

  // Auto-aggregated dictionary: all entries from "sources" are synced here as a plain
  // "UUID": "description" map. You can edit, add, or remove entries by hand — manual edits
  // are preserved when sources update.
  "dictionary": ${JSON.stringify(dictionary)},

  // Definition files to aggregate. Each may use its own key names (dot paths like "meta.id" work).
  "sources": [
    // { "path": "data/services.json", "uuidKey": "id", "descriptionKey": "description" }
  ]
}
`;

const DICTIONARY_TEMPLATE = `// Auto-aggregated UUID dictionary from your configured sources.
// You can edit, add, or remove entries by hand — your manual edits are preserved when sources update.
{
}
`;

async function fileExists(p: string): Promise<boolean> {
    try {
        await fs.promises.access(p);
        return true;
    } catch {
        return false;
    }
}

/** Create `file` with `content` unless it already exists. Returns true when created. */
async function createIfMissing(file: string, content: string): Promise<boolean> {
    if (await fileExists(file)) {
        return false;
    }
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, content, 'utf8');
    return true;
}

/** Workspace-relative, forward-slash path when `file` is inside the workspace. */
function toWorkspaceRelative(file: string): string {
    const root = workspaceRoot();
    if (root && file.startsWith(root + path.sep)) {
        return path.relative(root, file).split(path.sep).join('/');
    }
    return file;
}

/* -------------------------------------------------------------------------- */
/*  Index: incrementally loads sources, 3-way syncs the dictionary file,      */
/*  and serves lookups from the merged dictionary.                            */
/* -------------------------------------------------------------------------- */

function isSamePath(a: string, b: string): boolean {
    const na = path.normalize(a);
    const nb = path.normalize(b);
    return process.platform === 'linux' ? na === nb : na.toLowerCase() === nb.toLowerCase();
}

function isDocumentDirty(filePath: string): boolean {
    return (vscode.workspace.textDocuments ?? []).some(
        d => d.isDirty && d.uri.fsPath && isSamePath(d.uri.fsPath, filePath)
    );
}

function entriesEqual(
    a: Map<string, DefinitionEntry>,
    b: Map<string, DefinitionEntry>
): boolean {
    if (a.size !== b.size) {
        return false;
    }
    for (const [k, va] of a) {
        const vb = b.get(k);
        if (!vb || vb.description !== va.description || vb.sourcePath !== va.sourcePath) {
            return false;
        }
    }
    return true;
}

class UuidIndex {
    private entries = new Map<string, DefinitionEntry>();
    private warnings: string[] = [];
    private watched: string[] = [];
    private currentDictPath: string | undefined;
    private readonly sourceCache = new SourceCache();
    private loaded = false;
    private loading: Promise<boolean> | undefined;
    private fallbackSnapshot: SyncSnapshot | undefined;

    constructor(
        private readonly output: vscode.OutputChannel,
        private readonly state: vscode.Memento | undefined,
        private readonly onDictionaryWritten: (filePath: string, hash: string) => void,
        private readonly isSelfWrite: (filePath: string, hash: string) => boolean
    ) {}

    /** Loads the index once; safe to call from hot paths (hover, selection). */
    ensureLoaded(): Promise<boolean> {
        if (!this.loaded) {
            return this.reload();
        }
        return this.loading ?? Promise.resolve(false);
    }

    /**
     * Incrementally reload changed sources, 3-way merge into the dictionary
     * file, and update the lookup map. Returns true when entries changed.
     */
    async reload(opts?: { force?: boolean; changedPaths?: string[] }): Promise<boolean> {
        if (opts?.force) {
            this.sourceCache.clear();
        } else if (opts?.changedPaths) {
            for (const p of opts.changedPaths) {
                this.sourceCache.invalidate(p);
            }
        }
        if (!this.loading) {
            this.loading = this.reloadInternal(Boolean(opts?.force)).finally(() => {
                this.loading = undefined;
            });
        }
        return this.loading;
    }

    private getSnapshot(): SyncSnapshot | undefined {
        if (this.state) {
            return this.state.get<SyncSnapshot>(SNAPSHOT_STATE_KEY);
        }
        return this.fallbackSnapshot;
    }

    private async saveSnapshot(snapshot: SyncSnapshot): Promise<void> {
        this.fallbackSnapshot = snapshot;
        if (this.state) {
            await this.state.update(SNAPSHOT_STATE_KEY, snapshot);
        }
    }

    private async reloadInternal(force: boolean): Promise<boolean> {
        this.loaded = true;
        const warnings: string[] = [];

        const collected = await collectSources();
        warnings.push(...collected.warnings);
        this.watched = collected.watchPaths;
        this.currentDictPath = collected.dictionaryPath;
        this.sourceCache.prune(collected.sources.map(s => s.resolvedPath));

        // 1. Incrementally load all configured sources (unchanged files hit cache).
        const fromSources = new Map<string, SourceEntry>();
        let loadedCount = 0;
        let cachedCount = 0;
        let hadParseError = false;

        for (const src of collected.sources) {
            const res = await this.sourceCache.load(
                src.resolvedPath,
                src.uuidKey,
                src.descriptionKey,
                force
            );
            if (res.parseError) {
                hadParseError = true;
            }
            if (res.warning) {
                warnings.push(res.warning);
                if (res.entries.length === 0) {
                    continue;
                }
            }
            if (res.fromCache) {
                cachedCount++;
            } else {
                loadedCount++;
            }

            let duplicates = 0;
            for (const entry of res.entries) {
                if (fromSources.has(entry.normalizedUuid)) {
                    duplicates++; // first source wins
                    continue;
                }
                fromSources.set(entry.normalizedUuid, {
                    uuid: entry.uuid,
                    description: entry.description,
                    sourcePath: entry.sourcePath,
                });
            }
            if (res.changed) {
                this.output.appendLine(
                    `Loaded ${res.entries.length} definition(s) from ${src.resolvedPath} [${src.origin}]` +
                        (duplicates ? ` — skipped ${duplicates} duplicate UUID(s)` : '')
                );
            }
        }

        // 2. Sync with the aggregated dictionary file (if a path is resolvable).
        const next = new Map<string, DefinitionEntry>();
        const dictPath = collected.dictionaryPath;

        if (dictPath) {
            let fileExisted = false;
            let existingText: string | undefined;
            let currentDict = new Map<string, DictEntry>();
            let dictReadable = true;

            try {
                existingText = await fs.promises.readFile(dictPath, 'utf8');
                fileExisted = true;
                const parsed = parseJsonc(existingText).value;
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    warnings.push(`Dictionary file ${dictPath} must contain a JSON object.`);
                    dictReadable = false;
                } else {
                    currentDict = parseDictionaryObject(parsed);
                }
            } catch (err) {
                if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
                    warnings.push(`Cannot read dictionary ${dictPath}: ${(err as Error).message}`);
                    dictReadable = false;
                }
            }

            if (dictReadable) {
                const prevSnapshot = this.getSnapshot();
                const merged = mergeDictionary(
                    currentDict,
                    prevSnapshot ?? {},
                    fromSources,
                    {
                        fileExisted,
                        hasSnapshot: prevSnapshot !== undefined,
                        skipRemovals: hadParseError,
                    }
                );

                // Write back only when the 3-way merge actually changed the dictionary.
                if (merged.changed) {
                    if (isDocumentDirty(dictPath)) {
                        warnings.push(
                            `Skipped auto-updating ${path.basename(dictPath)} because it has unsaved edits.`
                        );
                    } else {
                        try {
                            const formatted = formatDictionary(merged.entries, existingText);
                            const hash = sha256(formatted);
                            this.onDictionaryWritten(dictPath, hash);
                            await fs.promises.mkdir(path.dirname(dictPath), { recursive: true });
                            await fs.promises.writeFile(dictPath, formatted, 'utf8');
                            this.output.appendLine(
                                `Synced dictionary ${dictPath} (+${merged.stats.added} ~${merged.stats.updated} -${merged.stats.removed}, ${merged.stats.preserved} preserved).`
                            );
                        } catch (err) {
                            warnings.push(
                                `Cannot write dictionary ${dictPath}: ${(err as Error).message}`
                            );
                        }
                    }
                }

                await this.saveSnapshot(merged.nextSnapshot);

                for (const [norm, entry] of merged.entries) {
                    const src = fromSources.get(norm);
                    next.set(norm, {
                        uuid: entry.uuid,
                        normalizedUuid: norm,
                        description: entry.description,
                        sourcePath: src ? src.sourcePath : dictPath,
                    });
                }
            } else {
                // Dictionary unreadable — still serve definitions from sources so editor keeps working.
                for (const [norm, src] of fromSources) {
                    next.set(norm, {
                        uuid: src.uuid,
                        normalizedUuid: norm,
                        description: src.description,
                        sourcePath: src.sourcePath,
                    });
                }
            }
        } else {
            // No workspace / dictionary path — serve directly from sources in memory.
            for (const [norm, src] of fromSources) {
                next.set(norm, {
                    uuid: src.uuid,
                    normalizedUuid: norm,
                    description: src.description,
                    sourcePath: src.sourcePath,
                });
            }
        }

        const changed = !entriesEqual(this.entries, next);
        this.entries = next;
        this.warnings = warnings;
        for (const w of warnings) {
            this.output.appendLine(`WARNING: ${w}`);
        }
        if (changed || loadedCount > 0 || force) {
            this.output.appendLine(
                `Index ready: ${next.size} UUID(s) (${loadedCount} parsed, ${cachedCount} cached).`
            );
        }
        return changed;
    }

    /** Check whether a change event on `filePath` was caused by our own dictionary write. */
    async shouldIgnoreSelfWrite(filePath: string): Promise<boolean> {
        if (!this.currentDictPath || !isSamePath(filePath, this.currentDictPath)) {
            return false;
        }
        try {
            const text = await fs.promises.readFile(filePath, 'utf8');
            return this.isSelfWrite(filePath, sha256(text));
        } catch {
            return false;
        }
    }

    get(uuid: string): DefinitionEntry | undefined {
        return this.entries.get(uuid.trim().toLowerCase());
    }

    all(): DefinitionEntry[] {
        return [...this.entries.values()];
    }

    getWarnings(): string[] {
        return [...this.warnings];
    }

    /** Resolved path of the auto-aggregated dictionary file, if any. */
    getDictionaryPath(): string | undefined {
        return this.currentDictPath;
    }

    /** Files to watch for changes (sources + dictionary + project config file). */
    watchPaths(): string[] {
        return [...this.watched];
    }

    size(): number {
        return this.entries.size;
    }
}

/* -------------------------------------------------------------------------- */
/*  Small helpers                                                             */
/* -------------------------------------------------------------------------- */

function collapseWhitespace(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

function truncate(text: string, max: number): string {
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/* -------------------------------------------------------------------------- */
/*  Activation                                                                */
/* -------------------------------------------------------------------------- */

export function activate(context: vscode.ExtensionContext) {
    const output = vscode.window.createOutputChannel('UUID Reference');
    context.subscriptions.push(output);

    let watcher: LayeredWatcher;
    const index = new UuidIndex(
        output,
        context.workspaceState,
        (filePath, hash) => watcher.markWritten(filePath, hash),
        (filePath, hash) => watcher.isSelfWrite(filePath, hash)
    );

    /* ----------------------------- Status bar ----------------------------- */

    const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    statusItem.command = 'uuidReference.lookup';
    context.subscriptions.push(statusItem);

    let statusToken = 0; // guards against stale async updates
    const updateStatusBar = (): void => {
        const token = ++statusToken;

        if (!statusBarEnabled()) {
            statusItem.hide();
            return;
        }
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            statusItem.hide();
            return;
        }

        const selected = editor.document.getText(editor.selection).trim();
        const uuid = firstUuidIn(selected);
        if (!uuid) {
            statusItem.hide();
            return;
        }

        void index.ensureLoaded().then(() => {
            if (token !== statusToken) {
                return; // selection changed while we were loading
            }
            const entry = index.get(uuid);
            if (entry) {
                const desc = collapseWhitespace(entry.description);
                statusItem.text = desc
                    ? `$(book) ${truncate(desc, statusBarMaxLength())}`
                    : `$(book) ${uuid}`;
                statusItem.tooltip = new vscode.MarkdownString(
                    `**${uuid}**\n\n${entry.description || '_No description_'}\n\n_Source: ${entry.sourcePath}_`
                );
            } else {
                statusItem.text = `$(question) ${uuid.slice(0, 8)}… — not in definitions`;
                statusItem.tooltip = `No definition found for ${uuid}.\nClick to look it up or add it to your dictionary.`;
            }
            statusItem.show();
        });
    };

    context.subscriptions.push(
        vscode.window.onDidChangeTextEditorSelection(updateStatusBar),
        vscode.window.onDidChangeActiveTextEditor(updateStatusBar)
    );

    /* ------------------------ Inline annotations -------------------------- */

    const inline = new InlineDecorator({
        lookup: uuid => index.get(uuid)?.description,
        // Allow inline annotations inside source files (useful for cross-referenced UUIDs);
        // only skip the auto-aggregated dictionary file itself.
        isSkippedFile: makeFileMatcher(() => [index.getDictionaryPath()]),
        enabled: inlineEnabled,
        maxLength: inlineMaxLength,
    });
    context.subscriptions.push(inline);

    /* --------------------------- File watching ---------------------------- */

    const refresh = async (opts?: {
        force?: boolean;
        changedPaths?: string[];
        onlyIfChanged?: boolean;
    }): Promise<void> => {
        const changed = await index.reload({
            force: opts?.force,
            changedPaths: opts?.changedPaths,
        });
        watcher.watch(index.watchPaths());
        if (changed || !opts?.onlyIfChanged) {
            updateStatusBar();
            inline.refreshAll();
        }
    };

    watcher = new LayeredWatcher(
        changedPaths => {
            void (async () => {
                // Skip events caused by our own write to the aggregated dictionary.
                const meaningful: string[] = [];
                for (const p of changedPaths) {
                    if (!(await index.shouldIgnoreSelfWrite(p))) {
                        meaningful.push(p);
                    }
                }
                if (meaningful.length === 0) {
                    return;
                }
                await refresh({ changedPaths: meaningful, onlyIfChanged: true });
            })();
        },
        () => {
            // Window regained focus: cheap stat-based check catches external updates (e.g. git pull).
            void refresh({ onlyIfChanged: true });
        }
    );
    context.subscriptions.push(watcher);

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('uuidReference')) {
                void refresh();
            }
        })
    );

    /* --------------------------- Hover provider ---------------------------- */

    context.subscriptions.push(
        vscode.languages.registerHoverProvider(
            [{ scheme: 'file' }, { scheme: 'untitled' }],
            {
                provideHover(document, position) {
                    if (!hoverEnabled()) {
                        return undefined;
                    }
                    void index.ensureLoaded();

                    const line = document.lineAt(position.line).text;
                    const re = new RegExp(UUID_PATTERN, 'g');
                    let m: RegExpExecArray | null;
                    while ((m = re.exec(line)) !== null) {
                        const start = m.index;
                        const end = start + m[0].length;
                        if (position.character < start) {
                            break;
                        }
                        if (position.character > end) {
                            continue;
                        }
                        const entry = index.get(m[0]);
                        if (!entry) {
                            return undefined; // unknown UUID → stay quiet
                        }
                        const md = new vscode.MarkdownString();
                        md.appendMarkdown('**$(book) UUID Reference**\n\n');
                        md.appendMarkdown(`\`${entry.uuid}\`\n\n`);
                        md.appendMarkdown(`${entry.description || '_No description_'}\n\n`);
                        md.appendMarkdown(`_Source: ${entry.sourcePath}_`);
                        return new vscode.Hover(md, new vscode.Range(
                            position.line, start,
                            position.line, end
                        ));
                    }
                    return undefined;
                },
            }
        )
    );

    /* ------------------------------ Commands ------------------------------- */

    /** Open a file and, when given, reveal the first line mentioning `needle`. */
    const openFileAt = async (file: string, needle?: string): Promise<void> => {
        try {
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
            const editor = await vscode.window.showTextDocument(doc);
            const line = needle ? findLineOf(doc.getText(), needle) : -1;
            if (line >= 0) {
                const range = doc.lineAt(line).range;
                editor.selection = new vscode.Selection(range.start, range.end);
                editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
            }
        } catch (err) {
            void vscode.window.showErrorMessage(`Cannot open ${file}: ${(err as Error).message}`);
        }
    };

    /** Details QuickPick for a single entry (copy description / UUID, open dictionary / source). */
    const showEntryDetails = (entry: DefinitionEntry): void => {
        const qp = vscode.window.createQuickPick();
        qp.title = entry.uuid;
        qp.placeholder = collapseWhitespace(entry.description) || '(no description)';
        qp.matchOnDescription = false;
        qp.matchOnDetail = false;
        const dictPath = index.getDictionaryPath();
        const items: vscode.QuickPickItem[] = [
            { label: '$(copy) Copy description', detail: collapseWhitespace(entry.description) || '(empty)' },
            { label: '$(copy) Copy UUID', detail: entry.uuid },
        ];
        if (dictPath) {
            items.push({ label: '$(book) Edit in dictionary', detail: dictPath });
        }
        if (!dictPath || !isSamePath(entry.sourcePath, dictPath)) {
            items.push({ label: '$(file) Open source file', detail: entry.sourcePath });
        }
        qp.items = items;
        qp.onDidAccept(async () => {
            const item = qp.selectedItems[0];
            qp.hide();
            if (!item) {
                return;
            }
            if (item.label.includes('Copy description')) {
                await vscode.env.clipboard.writeText(entry.description);
                vscode.window.setStatusBarMessage('$(check) Description copied', 2000);
            } else if (item.label.includes('Copy UUID')) {
                await vscode.env.clipboard.writeText(entry.uuid);
                vscode.window.setStatusBarMessage('$(check) UUID copied', 2000);
            } else if (item.label.includes('Edit in dictionary') && dictPath) {
                await openFileAt(dictPath, entry.uuid);
            } else if (item.label.includes('Open source file')) {
                await openFileAt(entry.sourcePath, entry.uuid);
            }
        });
        qp.onDidHide(() => qp.dispose());
        qp.show();
    };

    /** Text to look up: current selection, else the UUID under the cursor. */
    const getLookupText = (): string | undefined => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            return undefined;
        }
        const selected = editor.document.getText(editor.selection).trim();
        if (selected) {
            return selected;
        }
        const range = editor.document.getWordRangeAtPosition(
            editor.selection.active,
            new RegExp(UUID_PATTERN)
        );
        if (range) {
            return editor.document.getText(range);
        }
        return undefined;
    };

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.lookup', async () => {
            await index.ensureLoaded();

            const text = getLookupText();
            if (text === undefined) {
                const pick = await vscode.window.showErrorMessage(
                    'Select a UUID (or place the cursor on one) to look it up.',
                    'Browse All UUIDs',
                    'Open Settings'
                );
                if (pick === 'Browse All UUIDs') {
                    void vscode.commands.executeCommand('uuidReference.browse');
                } else if (pick === 'Open Settings') {
                    void vscode.commands.executeCommand('uuidReference.openSettings');
                }
                return;
            }

            const uuid = firstUuidIn(text);
            if (!uuid) {
                void vscode.window.showWarningMessage(
                    `“${truncate(collapseWhitespace(text), 40)}” does not look like a UUID.`
                );
                return;
            }

            const entry = index.get(uuid);
            if (!entry) {
                const pick = await vscode.window.showWarningMessage(
                    `No definition found for ${uuid}`,
                    'Add to Dictionary…',
                    'Browse All UUIDs',
                    'Reload Definition Files'
                );
                if (pick === 'Add to Dictionary…') {
                    void vscode.commands.executeCommand('uuidReference.addToDictionary', uuid);
                } else if (pick === 'Browse All UUIDs') {
                    void vscode.commands.executeCommand('uuidReference.browse');
                } else if (pick === 'Reload Definition Files') {
                    void vscode.commands.executeCommand('uuidReference.reload');
                }
                return;
            }
            showEntryDetails(entry);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.browse', async () => {
            await index.ensureLoaded();
            const entries = index.all();
            if (entries.length === 0) {
                const pick = await vscode.window.showInformationMessage(
                    'No UUID definitions loaded yet. Add entries to your dictionary or point the extension at JSON files.',
                    'Add to Dictionary…',
                    'Add Definition File…',
                    'Open Project Config'
                );
                if (pick === 'Add to Dictionary…') {
                    void vscode.commands.executeCommand('uuidReference.addToDictionary');
                } else if (pick === 'Add Definition File…') {
                    void vscode.commands.executeCommand('uuidReference.addSource');
                } else if (pick === 'Open Project Config') {
                    void vscode.commands.executeCommand('uuidReference.openConfigFile');
                }
                return;
            }

            type BrowseItem = vscode.QuickPickItem & { entry: DefinitionEntry };
            const qp = vscode.window.createQuickPick<BrowseItem>();
            qp.placeholder = `Search ${entries.length} UUID definition(s) by description, UUID or file…`;
            qp.matchOnDescription = true;
            qp.matchOnDetail = true;
            qp.items = entries.map(entry => ({
                label: collapseWhitespace(entry.description) || '(no description)',
                description: entry.uuid,
                detail: `$(file-json) ${path.basename(entry.sourcePath)}`,
                entry,
            }));
            qp.onDidAccept(() => {
                const item = qp.selectedItems[0];
                qp.hide();
                if (item) {
                    showEntryDetails(item.entry);
                }
            });
            qp.onDidHide(() => qp.dispose());
            qp.show();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.reload', async () => {
            await refresh({ force: true });

            const message = `UUID Reference: ${index.size()} definition(s) loaded.`;
            const warnings = index.getWarnings();
            if (warnings.length > 0) {
                const pick = await vscode.window.showWarningMessage(
                    `${message} ${warnings.length} problem(s) — see output for details.`,
                    'Show Output'
                );
                if (pick === 'Show Output') {
                    output.show();
                }
            } else {
                vscode.window.setStatusBarMessage(`$(check) ${message}`, 3000);
            }
            output.show(true);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.toggleInline', async () => {
            const on = await toggleInline();
            vscode.window.setStatusBarMessage(
                `$(check) UUID Reference: inline descriptions ${on ? 'on' : 'off'}`,
                2000
            );
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.openSettings', () =>
            vscode.commands.executeCommand('workbench.action.openSettings', 'uuidReference')
        )
    );

    /** Prompt the user to pick a JSON key from detected candidates, or type a custom one. */
    const pickOrEnterKey = async (opts: {
        title: string;
        placeholder: string;
        prompt: string;
        defaultValue: string;
        candidates: KeyCandidate[];
    }): Promise<string | undefined> => {
        if (opts.candidates.length > 0) {
            interface KeyItem extends vscode.QuickPickItem {
                key?: string;
                custom?: boolean;
            }
            const items: KeyItem[] = opts.candidates.map(c => ({
                label: `$(symbol-key) ${c.key}`,
                description: c.sample,
                detail: `Found in ${c.count} entr${c.count === 1 ? 'y' : 'ies'}`,
                key: c.key,
            }));
            items.push({
                label: '$(edit) Enter custom key…',
                description: 'Type a key or dot path manually (e.g. meta.id)',
                custom: true,
            });
            const picked = await vscode.window.showQuickPick<KeyItem>(items, {
                title: opts.title,
                placeHolder: opts.placeholder,
            });
            if (!picked) {
                return undefined;
            }
            if (!picked.custom && picked.key) {
                return picked.key;
            }
        }

        const entered = await vscode.window.showInputBox({
            title: opts.title,
            prompt: opts.prompt,
            value: opts.defaultValue,
        });
        if (entered === undefined) {
            return undefined;
        }
        return entered.trim() || opts.defaultValue;
    };

    /** Guided flow to add a JSON file (picked via dialog or already open) as a definition source. */
    const addSourceFile = async (fileUri: vscode.Uri): Promise<void> => {
        if (fileUri.scheme !== 'file') {
            void vscode.window.showWarningMessage(
                'UUID Reference: save the file to disk before adding it as a definition file.'
            );
            return;
        }

        await index.ensureLoaded();
        const filePath = path.normalize(fileUri.fsPath);
        const dictPath = index.getDictionaryPath();
        const cfgPath = configFilePath();

        if (dictPath && isSamePath(filePath, dictPath)) {
            void vscode.window.showWarningMessage(
                `UUID Reference: ${path.basename(filePath)} is already the aggregated dictionary file.`
            );
            return;
        }
        if (cfgPath && isSamePath(filePath, cfgPath)) {
            void vscode.window.showWarningMessage(
                `UUID Reference: ${path.basename(filePath)} is the project config file, not a definition source.`
            );
            return;
        }

        const existingSources = (await collectSources()).sources;
        if (existingSources.some(s => isSamePath(s.resolvedPath, filePath))) {
            void vscode.window.showInformationMessage(
                `UUID Reference: ${path.basename(filePath)} is already configured as a definition file.`
            );
            return;
        }

        // Auto-inspect the file: only prompt when UUID or description keys cannot be inferred unambiguously.
        let inspection: SourceInspection = {
            shape: 'unknown',
            needsUuidKey: true,
            needsDescriptionKey: true,
            uuidCandidates: [],
            descriptionCandidates: [],
        };
        try {
            const raw = parseJsonc(await fs.promises.readFile(filePath, 'utf8')).value;
            inspection = inspectJsonSource(raw);
        } catch {
            // Unreadable or invalid JSON right now — fall back to prompting.
        }

        const newSource: SourceConfig = { path: filePath };
        const fileName = path.basename(filePath);

        if (inspection.needsUuidKey) {
            const chosen = await pickOrEnterKey({
                title: `Select UUID key — ${fileName}`,
                placeholder: 'Which JSON key holds the UUID?',
                prompt: 'Key that contains the UUID (dot paths like meta.id work)',
                defaultValue: DEFAULT_UUID_KEY,
                candidates: inspection.uuidCandidates,
            });
            if (chosen === undefined) {
                return;
            }
            newSource.uuidKey = chosen;
        } else if (inspection.detectedUuidKey && inspection.detectedUuidKey !== DEFAULT_UUID_KEY) {
            newSource.uuidKey = inspection.detectedUuidKey;
        }

        if (inspection.needsDescriptionKey) {
            const chosen = await pickOrEnterKey({
                title: `Select description key — ${fileName}`,
                placeholder: 'Which JSON key holds the description?',
                prompt: 'Key that contains the description (dot paths like details.label work)',
                defaultValue: DEFAULT_DESCRIPTION_KEY,
                candidates: inspection.descriptionCandidates,
            });
            if (chosen === undefined) {
                return;
            }
            newSource.descriptionKey = chosen;
        } else if (
            inspection.detectedDescriptionKey &&
            inspection.detectedDescriptionKey !== DEFAULT_DESCRIPTION_KEY
        ) {
            newSource.descriptionKey = inspection.detectedDescriptionKey;
        }

        type Scope = 'configFile' | 'workspace' | 'global';
        interface ScopeItem extends vscode.QuickPickItem {
            scope: Scope;
        }
        const scopeItems: ScopeItem[] = [];
        if (cfgPath) {
            scopeItems.push({
                label: '$(file-code) Project config file',
                description: `Saved in ${toWorkspaceRelative(cfgPath)} (easy to edit by hand)`,
                scope: 'configFile',
            });
        }
        if (workspaceRoot()) {
            scopeItems.push({
                label: '$(repo) Workspace settings',
                description: 'Saved in .vscode/settings.json (this workspace only)',
                scope: 'workspace',
            });
        }
        scopeItems.push({
            label: '$(account) User settings',
            description: 'Saved in your user settings (all workspaces)',
            scope: 'global',
        });

        let scope: Scope = 'global';
        if (scopeItems.length > 1) {
            const scopePick = await vscode.window.showQuickPick<ScopeItem>(scopeItems, {
                title: 'Where should this source be saved?',
            });
            if (!scopePick) {
                return;
            }
            scope = scopePick.scope;
        }
        if (scope !== 'global') {
            newSource.path = toWorkspaceRelative(filePath);
        }

        try {
            if (scope === 'configFile' && cfgPath) {
                const dict = toWorkspaceRelative(dictionaryPath({}) ?? DEFAULT_DICTIONARY_FILE);
                await createIfMissing(cfgPath, CONFIG_TEMPLATE(dict));
                const text = await fs.promises.readFile(cfgPath, 'utf8');
                const updated = appendToTopLevelArray(
                    text,
                    'sources',
                    inlineObjectJson({ ...newSource })
                );
                await fs.promises.writeFile(cfgPath, updated, 'utf8');
            } else {
                const cfg = vscode.workspace.getConfiguration('uuidReference');
                const sources = [...(cfg.get<SourceConfig[]>('sources') ?? []), newSource];
                await cfg.update(
                    'sources',
                    sources,
                    scope === 'workspace' ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global
                );
            }
        } catch (err) {
            void vscode.window.showErrorMessage(`UUID Reference: could not save source — ${(err as Error).message}`);
            return;
        }

        await refresh();
        void vscode.window.showInformationMessage(
            `UUID Reference: added ${path.basename(newSource.path)} — ${index.size()} definition(s) indexed.`
        );
    };

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.addSource', async () => {
            const uris = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                openLabel: 'Select JSON definition file',
                filters: { 'JSON Files': ['json', 'jsonc'] },
            });
            if (!uris || uris.length === 0) {
                return;
            }
            await addSourceFile(uris[0]);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.addCurrentFile', async (uri?: vscode.Uri) => {
            const target = uri ?? vscode.window.activeTextEditor?.document.uri;
            if (!target) {
                void vscode.window.showWarningMessage(
                    'UUID Reference: no active file to add. Open a JSON file first.'
                );
                return;
            }
            await addSourceFile(target);
        })
    );

    /* ----------------------- Dictionary & config file ----------------------- */

    /** Resolve the personal dictionary path from the project config file. */
    const getDictionaryFile = async (): Promise<string | undefined> => {
        const project = await readProjectConfig();
        const file = dictionaryPath(project.config);
        if (!file) {
            void vscode.window.showErrorMessage(
                'UUID Reference: cannot locate the dictionary file. Open a folder, or set an absolute "dictionary" path in the project config file.'
            );
        }
        return file;
    };

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.openConfigFile', async () => {
            const file = configFilePath();
            if (!file) {
                void vscode.window.showErrorMessage(
                    'UUID Reference: open a folder first, or set "uuidReference.configFile" to an absolute path.'
                );
                return;
            }
            try {
                const dict = toWorkspaceRelative(dictionaryPath({}) ?? DEFAULT_DICTIONARY_FILE);
                if (await createIfMissing(file, CONFIG_TEMPLATE(dict))) {
                    output.appendLine(`Created project config file ${file}`);
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`UUID Reference: cannot create ${file} — ${(err as Error).message}`);
                return;
            }
            await refresh();
            await openFileAt(file);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.openDictionary', async () => {
            const file = await getDictionaryFile();
            if (!file) {
                return;
            }
            try {
                if (await createIfMissing(file, DICTIONARY_TEMPLATE)) {
                    output.appendLine(`Created dictionary file ${file}`);
                }
            } catch (err) {
                void vscode.window.showErrorMessage(`UUID Reference: cannot create ${file} — ${(err as Error).message}`);
                return;
            }
            await refresh();
            await openFileAt(file);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.addToDictionary', async (preset?: unknown) => {
            await index.ensureLoaded();

            // 1. Which UUID? Argument → selection / cursor → ask.
            let uuid = typeof preset === 'string' && isUuid(preset) ? preset.trim() : undefined;
            if (!uuid) {
                const text = getLookupText();
                uuid = text ? firstUuidIn(text) : undefined;
            }
            if (!uuid) {
                uuid = (
                    await vscode.window.showInputBox({
                        title: 'Add to Dictionary — UUID',
                        prompt: 'UUID to describe (8-4-4-4-12 hex form)',
                        validateInput: v => (isUuid(v) ? undefined : 'Not a valid UUID'),
                    })
                )?.trim();
                if (!uuid) {
                    return;
                }
            }

            const file = await getDictionaryFile();
            if (!file) {
                return;
            }

            // 2. Already in the dictionary? Then just open it there for editing.
            const existing = index.get(uuid);
            if (existing) {
                const pick = await vscode.window.showInformationMessage(
                    `${uuid} is already in your dictionary: “${truncate(collapseWhitespace(existing.description), 60)}”`,
                    'Edit in Dictionary'
                );
                if (pick === 'Edit in Dictionary') {
                    await openFileAt(file, uuid);
                }
                return;
            }

            // 3. Description.
            const description = await vscode.window.showInputBox({
                title: `Add to Dictionary — ${uuid}`,
                prompt: 'Description for this UUID',
                value: '',
                validateInput: v => (v.trim() ? undefined : 'Description cannot be empty'),
            });
            if (description === undefined) {
                return;
            }

            // 4. Write it (comment-preserving textual insert).
            if (isDocumentDirty(file)) {
                void vscode.window.showWarningMessage(
                    'UUID Reference: the dictionary has unsaved changes. Save it first, then try again.'
                );
                return;
            }
            try {
                await createIfMissing(file, DICTIONARY_TEMPLATE);
                const text = await fs.promises.readFile(file, 'utf8');
                const updated = appendTopLevelProperty(text, uuid, JSON.stringify(description.trim()));
                watcher.markWritten(file, sha256(updated));
                await fs.promises.writeFile(file, updated, 'utf8');
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `UUID Reference: could not update ${path.basename(file)} — ${(err as Error).message}`
                );
                return;
            }

            await refresh();
            const pick = await vscode.window.showInformationMessage(
                `UUID Reference: added ${uuid} to ${path.basename(file)}.`,
                'Open Dictionary'
            );
            if (pick === 'Open Dictionary') {
                await openFileAt(file, uuid);
            }
        })
    );

    /* ----------------------- Generate & insert UUIDs ------------------------ */

    /** Insert (or replace the primary selection with) a UUID at the single primary cursor. */
    const insertAtPrimaryCursor = async (uuid: string): Promise<boolean> => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            void vscode.window.showWarningMessage(
                'UUID Reference: open a text editor to insert a UUID.'
            );
            return false;
        }
        return editor.edit(editBuilder => {
            editBuilder.replace(editor.selection, uuid);
        });
    };

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.generateLowercase', async () => {
            const uuid = generateUuid(defaultGenerateVersion(), 'lower');
            await insertAtPrimaryCursor(uuid);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.generateUppercase', async () => {
            const uuid = generateUuid(defaultGenerateVersion(), 'upper');
            await insertAtPrimaryCursor(uuid);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.generate', async () => {
            if (!vscode.window.activeTextEditor) {
                void vscode.window.showWarningMessage(
                    'UUID Reference: open a text editor to insert a UUID.'
                );
                return;
            }
            interface GenerateItem extends vscode.QuickPickItem {
                version: UuidVersion;
                letterCase: UuidCase;
            }
            const items: GenerateItem[] = [
                {
                    label: '$(sparkle) UUID v4 — Random (lowercase)',
                    description: 'e.g. f47ac10b-58cc-4372-a567-0e02b2c3d479',
                    version: 'v4',
                    letterCase: 'lower',
                },
                {
                    label: '$(sparkle) UUID v4 — Random (UPPERCASE)',
                    description: 'e.g. F47AC10B-58CC-4372-A567-0E02B2C3D479',
                    version: 'v4',
                    letterCase: 'upper',
                },
                {
                    label: '$(clock) UUID v7 — Time-ordered (lowercase)',
                    description: 'Sortable Unix epoch timestamp (RFC 9562)',
                    version: 'v7',
                    letterCase: 'lower',
                },
                {
                    label: '$(clock) UUID v7 — Time-ordered (UPPERCASE)',
                    description: 'Sortable Unix epoch timestamp (RFC 9562)',
                    version: 'v7',
                    letterCase: 'upper',
                },
                {
                    label: '$(circle-slash) Nil UUID',
                    description: NIL_UUID,
                    version: 'nil',
                    letterCase: 'lower',
                },
                {
                    label: '$(symbol-numeric) Max UUID (lowercase)',
                    description: MAX_UUID,
                    version: 'max',
                    letterCase: 'lower',
                },
                {
                    label: '$(symbol-numeric) Max UUID (UPPERCASE)',
                    description: MAX_UUID.toUpperCase(),
                    version: 'max',
                    letterCase: 'upper',
                },
            ];
            const picked = await vscode.window.showQuickPick<GenerateItem>(items, {
                title: 'Generate UUID',
                placeHolder: 'Select UUID version and case to insert at cursor…',
            });
            if (!picked) {
                return;
            }
            const uuid = generateUuid(picked.version, picked.letterCase);
            await insertAtPrimaryCursor(uuid);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.insertFromDictionary', async () => {
            if (!vscode.window.activeTextEditor) {
                void vscode.window.showWarningMessage(
                    'UUID Reference: open a text editor to insert a UUID.'
                );
                return;
            }
            await index.ensureLoaded();
            const entries = index.all();
            if (entries.length === 0) {
                const pick = await vscode.window.showInformationMessage(
                    'No UUID definitions loaded yet. Add entries to your dictionary or point the extension at JSON files.',
                    'Add to Dictionary…',
                    'Add Definition File…',
                    'Open Project Config'
                );
                if (pick === 'Add to Dictionary…') {
                    void vscode.commands.executeCommand('uuidReference.addToDictionary');
                } else if (pick === 'Add Definition File…') {
                    void vscode.commands.executeCommand('uuidReference.addSource');
                } else if (pick === 'Open Project Config') {
                    void vscode.commands.executeCommand('uuidReference.openConfigFile');
                }
                return;
            }

            type InsertItem = vscode.QuickPickItem & { entry: DefinitionEntry };
            const items: InsertItem[] = entries.map(entry => ({
                label: collapseWhitespace(entry.description) || '(no description)',
                description: entry.uuid,
                detail: `$(file-json) ${path.basename(entry.sourcePath)}`,
                entry,
            }));
            const picked = await vscode.window.showQuickPick<InsertItem>(items, {
                title: 'Insert UUID from Dictionary',
                placeHolder: `Search ${entries.length} UUID definition(s) to insert at cursor…`,
                matchOnDescription: true,
                matchOnDetail: true,
            });
            if (!picked) {
                return;
            }
            await insertAtPrimaryCursor(picked.entry.uuid);
        })
    );

    /* ------------------------------ Startup -------------------------------- */

    void refresh().then(() => {
        output.appendLine('UUID Reference activated.');
    });

    // Small API for other extensions / tests.
    return {
        lookup: (uuid: string) => index.get(uuid),
        all: () => index.all(),
        reload: () => index.reload(),
    };
}

export function deactivate(): void {
    // Disposables are handled via context.subscriptions.
}
