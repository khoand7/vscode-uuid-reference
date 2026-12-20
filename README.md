# UUID Reference (VS Code Extension)

Turn cryptic UUIDs into human-readable descriptions. Point the extension at one or more
**JSON definition files**, tell it **which key holds the UUID** and **which key holds the
description**, and it will:

- **Inline**: known UUIDs get their description shown as **faded text at the end of the line**
  (toggle with **“UUID Reference: Toggle Inline Descriptions”**)
- **Hover** over any known UUID in an editor → description tooltip
- **Select** a UUID → description appears in the **status bar** (click it for full details)
- Run **“UUID Reference: Look Up Selected UUID”** from the command palette or the editor
  right-click menu → QuickPick with *Copy description*, *Copy UUID* and *Open source file*
- Run **“UUID Reference: Browse All UUIDs”** → fuzzy-searchable list of every definition
- **Auto-aggregated, hand-editable dictionary** (`.vscode/uuid-dictionary.json`): all entries
  from your configured `sources` are automatically merged into one flat `"UUID": "description"`
  file. You can edit, add, or delete entries by hand — a 3-way merge preserves your manual edits
  whenever sources update
- List your definition files in a **project config file** (`.vscode/uuid-reference.json`)
  that you can edit by hand and commit with your project
- **Layered auto-reload**: detects changes to workspace files, external files (`~/…`, `/shared/…`),
  and saves inside `files.watcherExclude` folders, incrementally re-parsing only the files that
  actually changed (plus a quick stat check when VS Code regains focus after e.g. `git pull`)

All of these files accept **comments and trailing commas** (JSONC), and both the config
file and the dictionary get **autocomplete and validation** from bundled JSON Schemas.
The `uuidReference.sources` VS Code setting is still supported, and the guided
**“UUID Reference: Add Definition File…”** command can save to the config file or to settings.

---

## Installation

### From a packaged `.vsix`

```bash
npm install
npm run package        # produces vscode-uuid-reference-0.3.0.vsix
code --install-extension vscode-uuid-reference-0.3.0.vsix
```

(In VS Code: *Extensions* view → `…` menu → *Install from VSIX…*.)

### Run from source (development)

1. Open this folder in VS Code.
2. `npm install`
3. Press `F5` (launches an Extension Development Host with the extension loaded).

---

## Inline descriptions

```ts
const owner = "f47ac10b-58cc-4372-a567-0e02b2c3d479";   // User Authentication Service
notify(["9c858901-…", "6ba7b810-…"]);                    // Notification Hub · Billing Service
```

The faded text uses your theme's CodeLens color. Up to 3 UUIDs are described per line;
lines longer than 2000 characters and the definition files themselves are skipped.
Only the visible part of each editor is decorated, so large files stay fast.

---

## Configuration

### Project config file and auto-aggregated dictionary (recommended)

Run **“UUID Reference: Open Project Config File”** to create `.vscode/uuid-reference.json`:

```jsonc
{
  // Auto-aggregated dictionary: all entries from "sources" are synced here as a plain
  // "UUID": "description" map. Manual edits are preserved when sources update.
  "dictionary": ".vscode/uuid-dictionary.json",

  // Definition files to aggregate. Each may use its own key names (dot paths work).
  "sources": [
    { "path": "data/service-registry.json" },
    { "path": "~/team/feature-flags.json", "uuidKey": "meta.guid", "descriptionKey": "details.label" }
  ]
}
```

When sources are loaded or updated, the extension automatically aggregates them into
`.vscode/uuid-dictionary.json` using a **3-way merge** (with a sync snapshot stored in
VS Code's `workspaceState`):

- **New UUID in a source** → automatically added to `.vscode/uuid-dictionary.json`
- **UUID updated in a source** → automatically updated if you haven't edited it; **your manual edit is preserved** if you changed it
- **UUID removed from a source** → automatically removed if untouched; **kept** if you edited it
- **UUID added manually** (by editing the file or via **“Add UUID to Dictionary…”**) → always kept

**Source priority** (when the same UUID appears in several sources): config file `sources`
(in order) → `uuidReference.sources` setting (in order). Any manual edit in the dictionary
always takes precedence.

### VS Code settings

Open Settings (`Ctrl/Cmd+,`) and search for `uuidReference`:

| Setting | Type | Default | Meaning |
| --- | --- | --- | --- |
| `uuidReference.configFile` | string | `.vscode/uuid-reference.json` | Location of the project config file |
| `uuidReference.sources` | array | `[]` | One entry **per JSON definition file** (see below), added after the config-file sources |
| `uuidReference.inline.enabled` | boolean | `true` | Show descriptions as faded text at the end of lines |
| `uuidReference.inline.maxLength` | number | `50` | Truncate each inline description to N characters |
| `uuidReference.hover.enabled` | boolean | `true` | Show description on hover |
| `uuidReference.statusBar.enabled` | boolean | `true` | Show description of the selected UUID in the status bar |
| `uuidReference.statusBar.maxLength` | number | `60` | Truncate status-bar description to N characters |

Each item of `uuidReference.sources` has:

| Property | Default | Meaning |
| --- | --- | --- |
| `path` | *(required)* | Path to the JSON file. Supports **absolute paths**, `~/…`, `${workspaceFolder}/…`, or a path **relative to the first workspace folder**. |
| `uuidKey` | `id` | Key that contains the UUID. **Dot paths** supported (e.g. `meta.guid`). |
| `descriptionKey` | `description` | Key that contains the description. **Dot paths** supported (e.g. `details.label`). |

### Example (`settings.json`)

```jsonc
{
  "uuidReference.sources": [
    {
      // default keys: "id" + "description"
      "path": "${workspaceFolder}/data/service-registry.json"
    },
    {
      // custom keys via dot paths
      "path": "~/team/feature-flags.json",
      "uuidKey": "meta.guid",
      "descriptionKey": "details.label"
    },
    {
      "path": "C:/shared/error-codes.json",
      "uuidKey": "code",
      "descriptionKey": "message"
    }
  ]
}
```

If the same UUID appears in several sources, **the first source listed wins**.
Load status and any warnings (missing file, invalid JSON…) are logged to the
**Output panel → “UUID Reference”**.

---

## Supported JSON shapes

The extension is tolerant — all of these work (see the `samples/` folder in the extension source):

**1. Array of objects (anywhere, even nested under wrapper keys)** — uses `uuidKey`/`descriptionKey`:

```json
{
  "services": [
    { "id": "f47ac10b-58cc-4372-a567-0e02b2c3d479", "description": "Auth Service" }
  ]
}
```

**2. Direct `UUID → string` map** (keys are used as-is):

```json
{
  "2f4a9c1e-3b8d-4e5f-9a01-b2c3d4e5f607": "Database connection lost"
}
```

**3. Direct `UUID → object` map** (description read from `descriptionKey`):

```json
{
  "2f4a9c1e-3b8d-4e5f-9a01-b2c3d4e5f607": { "description": "Database connection lost", "severity": "high" }
}
```

Non-string descriptions are JSON-stringified; entries whose key value is not a valid
`8-4-4-4-12` UUID are silently skipped.

---

## Commands

| Command | What it does |
| --- | --- |
| `UUID Reference: Look Up Selected UUID` | Looks up the selection (or the UUID under the cursor) and shows details with copy/open actions |
| `UUID Reference: Browse All UUIDs` | Searchable QuickPick over every indexed definition |
| `UUID Reference: Add UUID to Dictionary…` | Adds the selected UUID (or one you type in) with a description to your personal dictionary. Also available from the editor right-click menu and from “No definition found” messages |
| `UUID Reference: Open Dictionary File` | Opens the personal dictionary, creating it from a template if needed |
| `UUID Reference: Open Project Config File` | Opens `.vscode/uuid-reference.json`, creating it from a template if needed |
| `UUID Reference: Toggle Inline Descriptions` | Turns the end-of-line descriptions on/off (user setting) |
| `UUID Reference: Reload Definition Files` | Re-reads all sources and reports counts/problems |
| `UUID Reference: Add Definition File…` | Guided flow: pick a JSON file → enter its UUID/description keys → save it to the project config file, workspace settings or user settings |
| `UUID Reference: Add Current File as Definition File` | Adds the currently open JSON/JSONC file (or a file right-clicked in the Explorer / editor tab) as a definition source |
| `UUID Reference: Open Settings` | Jumps to the extension’s settings |

---

## Development

```bash
npm run compile   # tsc → out/
npm run watch     # incremental compile
npm test          # indexer unit tests + extension smoke tests (pure Node, no VS Code needed)
npm run package   # build the .vsix
```

The smoke test (`scripts/smoke-activate.js`) loads the compiled extension against a mock
of the VS Code API and verifies activation, indexing from a real sample file, the status
bar, the hover provider, and every command handler.

Project layout:

```
src/uuid.ts       UUID regex helpers (pure)
src/indexer.ts    JSON → entries extraction (pure, unit-tested)
src/jsonc.ts       JSONC parsing + comment-preserving inserts (pure, unit-tested)
src/sync.ts        3-way dictionary merge + formatter (pure, unit-tested)
src/sourceCache.ts incremental per-source mtime/hash cache (pure, unit-tested)
src/watcher.ts     3-layer file watcher (workspace, save hook, external fs.watch, focus check)
src/annotate.ts    end-of-line annotation text (pure, unit-tested)
src/inline.ts      faded end-of-line decorations (visible range only, debounced)
src/config.ts      settings, project config file, dictionary + path resolution
src/extension.ts  activation, hover, status bar, commands, watchers
samples/          example definition files for all supported shapes
schemas/          JSON Schemas for uuid-reference.json and uuid-dictionary.json
scripts/          indexer unit tests
```

## License

MIT
