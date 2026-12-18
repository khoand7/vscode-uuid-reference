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
import { DefinitionEntry, extractEntries } from './indexer';
import { InlineDecorator, makeDefinitionFileMatcher } from './inline';
import {
    appendToTopLevelArray,
    appendTopLevelProperty,
    findLineOf,
    inlineObjectJson,
    parseJsonc,
} from './jsonc';
import { UUID_PATTERN, firstUuidIn, isUuid } from './uuid';

const CONFIG_TEMPLATE = (dictionary: string): string => `{
  // UUID Reference project configuration. Comments and trailing commas are allowed.
  // Paths may be absolute, ~/..., \${workspaceFolder}/... or relative to the workspace folder.

  // Personal dictionary: a plain "UUID": "description" map you can edit by hand.
  // It has the highest priority when a UUID is defined in several files.
  "dictionary": ${JSON.stringify(dictionary)},

  // More definition files. Each may use its own key names (dot paths like "meta.id" work).
  "sources": [
    // { "path": "data/services.json", "uuidKey": "id", "descriptionKey": "description" }
  ]
}
`;

const DICTIONARY_TEMPLATE = `{
  // Personal UUID dictionary: one "UUID": "description" pair per line.
  // Comments and trailing commas are allowed; changes are picked up automatically.
  // Example:
  // "f47ac10b-58cc-4372-a567-0e02b2c3d479": "User Authentication Service"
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
/*  Index: loads all configured JSON sources into one lookup map              */
/* -------------------------------------------------------------------------- */

class UuidIndex {
    private entries = new Map<string, DefinitionEntry>();
    private warnings: string[] = [];
    private watched: string[] = [];
    private loaded = false;
    private loading: Promise<void> | undefined;

    constructor(private readonly output: vscode.OutputChannel) {}

    /** Loads the index once; safe to call from hot paths (hover, selection). */
    ensureLoaded(): Promise<void> {
        if (!this.loaded) {
            return this.reload();
        }
        return this.loading ?? Promise.resolve();
    }

    /** (Re)reads every configured source file and rebuilds the lookup map. */
    async reload(): Promise<void> {
        if (!this.loading) {
            this.loading = this.reloadInternal().finally(() => {
                this.loading = undefined;
            });
        }
        return this.loading;
    }

    private async reloadInternal(): Promise<void> {
        this.loaded = true;
        const next = new Map<string, DefinitionEntry>();
        const warnings: string[] = [];
        let fileCount = 0;

        const collected = await collectSources();
        warnings.push(...collected.warnings);
        this.watched = collected.watchPaths;

        for (const src of collected.sources) {
            const resolved = src.resolvedPath;

            let text: string;
            try {
                text = await fs.promises.readFile(resolved, 'utf8');
            } catch (err) {
                if (!(src.optional && (err as NodeJS.ErrnoException).code === 'ENOENT')) {
                    warnings.push(`Cannot read ${resolved}: ${(err as Error).message}`);
                }
                continue;
            }

            let root: unknown;
            try {
                root = parseJsonc(text).value;
            } catch (err) {
                warnings.push(`Invalid JSON in ${resolved}: ${(err as Error).message}`);
                continue;
            }

            fileCount++;
            const extracted = extractEntries(root, {
                uuidKey: src.uuidKey,
                descriptionKey: src.descriptionKey,
                sourcePath: resolved,
            });

            let duplicates = 0;
            for (const entry of extracted) {
                if (next.has(entry.normalizedUuid)) {
                    duplicates++; // first source wins
                    continue;
                }
                next.set(entry.normalizedUuid, entry);
            }
            this.output.appendLine(
                `Loaded ${extracted.length} definition(s) from ${resolved} [${src.origin}]` +
                    (duplicates ? ` — skipped ${duplicates} duplicate UUID(s)` : '')
            );
        }

        this.entries = next;
        this.warnings = warnings;
        for (const w of warnings) {
            this.output.appendLine(`WARNING: ${w}`);
        }
        this.output.appendLine(`Index ready: ${next.size} UUID(s) from ${fileCount} file(s).`);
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

    /** Files to watch for changes (sources + project config file). */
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
    const index = new UuidIndex(output);
    context.subscriptions.push(output);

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
        isDefinitionFile: makeDefinitionFileMatcher(() => index.watchPaths()),
        enabled: inlineEnabled,
        maxLength: inlineMaxLength,
    });
    context.subscriptions.push(inline);

    /* --------------------------- File watching ---------------------------- */

    let watcherDisposables: vscode.Disposable[] = [];
    context.subscriptions.push({ dispose: () => watcherDisposables.forEach(d => d.dispose()) });

    const rebuildWatchers = (): void => {
        watcherDisposables.forEach(d => d.dispose());
        watcherDisposables = [];

        const dirToNames = new Map<string, Set<string>>();
        for (const resolved of index.watchPaths()) {
            const dir = path.dirname(resolved);
            if (!dirToNames.has(dir)) {
                dirToNames.set(dir, new Set());
            }
            dirToNames.get(dir)!.add(path.basename(resolved));
        }

        dirToNames.forEach((names, dir) => {
            const nameList = [...names];
            const pattern = nameList.length === 1 ? nameList[0] : `{${nameList.join(',')}}`;
            try {
                const watcher = vscode.workspace.createFileSystemWatcher(
                    new vscode.RelativePattern(vscode.Uri.file(dir), pattern)
                );
                const onFileEvent = () => {
                    // Reload everything: the project config file may have changed the source list.
                    void refresh();
                };
                watcherDisposables.push(
                    watcher,
                    watcher.onDidChange(onFileEvent),
                    watcher.onDidCreate(onFileEvent),
                    watcher.onDidDelete(onFileEvent)
                );
            } catch {
                // watching is best-effort (e.g. unsupported path); reload command still works
            }
        });
    };

    /** Reload all definitions, re-create file watchers and refresh the status bar. */
    const refresh = async (): Promise<void> => {
        await index.reload();
        rebuildWatchers();
        updateStatusBar();
        inline.refreshAll();
    };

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

    /** Details QuickPick for a single entry (copy description / UUID, open file). */
    const showEntryDetails = (entry: DefinitionEntry): void => {
        const qp = vscode.window.createQuickPick();
        qp.title = entry.uuid;
        qp.placeholder = collapseWhitespace(entry.description) || '(no description)';
        qp.matchOnDescription = false;
        qp.matchOnDetail = false;
        qp.items = [
            { label: '$(copy) Copy description', detail: collapseWhitespace(entry.description) || '(empty)' },
            { label: '$(copy) Copy UUID', detail: entry.uuid },
            { label: '$(file) Open source file', detail: entry.sourcePath },
        ];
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
            await refresh();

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

    context.subscriptions.push(
        vscode.commands.registerCommand('uuidReference.addSource', async () => {
            const uris = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                openLabel: 'Select JSON definition file',
                filters: { 'JSON Files': ['json'] },
            });
            if (!uris || uris.length === 0) {
                return;
            }
            const fileUri = uris[0];

            const uuidKey = await vscode.window.showInputBox({
                title: 'UUID key (1/2)',
                prompt: 'Key that contains the UUID — dot paths supported (e.g. meta.id)',
                value: DEFAULT_UUID_KEY,
            });
            if (uuidKey === undefined) {
                return;
            }
            const descriptionKey = await vscode.window.showInputBox({
                title: 'Description key (2/2)',
                prompt: 'Key that contains the description — dot paths supported (e.g. details.label)',
                value: DEFAULT_DESCRIPTION_KEY,
            });
            if (descriptionKey === undefined) {
                return;
            }

            const newSource: SourceConfig = {
                path: fileUri.fsPath,
                uuidKey: uuidKey.trim() || DEFAULT_UUID_KEY,
                descriptionKey: descriptionKey.trim() || DEFAULT_DESCRIPTION_KEY,
            };

            type Scope = 'configFile' | 'workspace' | 'global';
            interface ScopeItem extends vscode.QuickPickItem {
                scope: Scope;
            }
            const scopeItems: ScopeItem[] = [];
            const cfgFile = configFilePath();
            if (cfgFile) {
                scopeItems.push({
                    label: '$(file-code) Project config file',
                    description: `Saved in ${toWorkspaceRelative(cfgFile)} (easy to edit by hand)`,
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
                newSource.path = toWorkspaceRelative(fileUri.fsPath);
            }

            try {
                if (scope === 'configFile' && cfgFile) {
                    const dict = toWorkspaceRelative(dictionaryPath({}) ?? DEFAULT_DICTIONARY_FILE);
                    await createIfMissing(cfgFile, CONFIG_TEMPLATE(dict));
                    const text = await fs.promises.readFile(cfgFile, 'utf8');
                    const updated = appendToTopLevelArray(
                        text,
                        'sources',
                        inlineObjectJson({ ...newSource })
                    );
                    await fs.promises.writeFile(cfgFile, updated, 'utf8');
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

            // 2. Already in the dictionary? Then just open it there.
            const existing = index.get(uuid);
            if (existing && path.normalize(existing.sourcePath) === path.normalize(file)) {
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
                prompt: existing
                    ? `Currently defined in ${path.basename(existing.sourcePath)}; your dictionary entry will take priority.`
                    : 'Description for this UUID',
                value: existing?.description ?? '',
                validateInput: v => (v.trim() ? undefined : 'Description cannot be empty'),
            });
            if (description === undefined) {
                return;
            }

            // 4. Write it (comment-preserving textual insert).
            const openDoc = (vscode.workspace.textDocuments ?? []).find(
                d => d.uri.fsPath && path.normalize(d.uri.fsPath) === path.normalize(file)
            );
            if (openDoc?.isDirty) {
                void vscode.window.showWarningMessage(
                    'UUID Reference: the dictionary has unsaved changes. Save it first, then try again.'
                );
                return;
            }
            try {
                await createIfMissing(file, DICTIONARY_TEMPLATE);
                const text = await fs.promises.readFile(file, 'utf8');
                const updated = appendTopLevelProperty(text, uuid, JSON.stringify(description.trim()));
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
