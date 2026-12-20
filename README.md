# UUID Reference

Turn cryptic UUIDs in your code into human-readable descriptions — inline at the end of the line, on hover, in the status bar, and via quick lookup — backed by your own JSON/JSONC definition files.

```ts
const owner = "f47ac10b-58cc-4372-a567-0e02b2c3d479";   // User Authentication Service
notify(["9c858901-…", "6ba7b810-…"]);                    // Notification Hub · Billing Service
```

---

## Features

- **Inline faded descriptions:** Known UUIDs display `// <description>` in faded italic text at the end of the line (toggle anytime with **UUID Reference: Toggle Inline Descriptions**). Only the visible viewport is decorated, so large files stay fast.
- **Hover tooltips:** Hover over any known UUID to see its full description and source file.
- **Status bar preview:** Select a UUID to see its description in the status bar; click it for quick actions.
- **Quick Lookup & Browse:**
  - **Look Up Selected UUID** (Command Palette or editor right-click menu) → *Copy description*, *Copy UUID*, *Edit in dictionary*, or *Open source file* (jumps straight to the matching line).
  - **Browse All UUIDs** → fuzzy-search every indexed definition by description, UUID, or file.
- **Auto-aggregated, hand-editable dictionary (`.vscode/uuid-dictionary.json`):** All entries from your configured `sources` are automatically merged into one flat `"UUID": "description"` file. Edit, add, or delete entries directly — a **3-way merge** preserves your manual edits whenever sources update.
- **Add Current File as Definition File:** Right-click any `.json`/`.jsonc` file in the Explorer, editor, or editor tab to register it as a definition source in seconds.
- **Layered auto-reload:** Detects changes to workspace files, saves inside `files.watcherExclude` folders, external files (`~/…`, `/shared/…`), and updates made outside VS Code (e.g. `git pull`) when the window regains focus — incrementally re-parsing only files whose content actually changed.
- **JSONC & Schema support:** Comments and trailing commas are supported in all definition and config files, with bundled JSON Schemas for autocomplete and validation in `uuid-reference.json` and `uuid-dictionary.json`.

---

## Installation

### From the VS Code Marketplace

1. Open the **Extensions** view (`Ctrl+Shift+X` / `Cmd+Shift+X`).
2. Search for **UUID Reference**.
3. Click **Install**.

Or install from the terminal:

```bash
code --install-extension khoand7.vscode-uuid-reference
```

---

## Quick Start

1. Open any JSON file that maps UUIDs to descriptions, right-click it, and choose **UUID Reference: Add Current File as Definition File** (or run **UUID Reference: Add Definition File…** from the Command Palette).
2. The extension automatically inspects the file and extracts the UUID and description keys whenever possible (direct `UUID → description` maps, standard `id`/`description` objects, or unambiguous custom/nested keys). Only if it cannot determine the keys automatically will it prompt you — suggesting the JSON keys found in your file (with sample values) to pick from instead of typing them manually.
3. Save it to the **Project config file** (`.vscode/uuid-reference.json`).
4. Open any code file containing those UUIDs — descriptions immediately appear as `// …` faded text, on hover, and in the status bar.

---

## Inline descriptions

```ts
const owner = "f47ac10b-58cc-4372-a567-0e02b2c3d479";   // User Authentication Service
notify(["9c858901-…", "6ba7b810-…"]);                    // Notification Hub · Billing Service
```

- Uses your theme's `editorCodeLens.foreground` color.
- Up to 3 distinct UUIDs are described per line (extra ones appear as `(+N more)`).
- Lines longer than 2000 characters (such as minified files) and the definition/dictionary files themselves are skipped.

---

## Configuration

### Project config file and auto-aggregated dictionary (recommended)

Run **UUID Reference: Open Project Config File** to create `.vscode/uuid-reference.json`:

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

When sources are loaded or updated, the extension automatically aggregates them into `.vscode/uuid-dictionary.json` using a **3-way merge** (with a sync snapshot stored in VS Code's `workspaceState`):

- **New UUID in a source** → automatically added to `.vscode/uuid-dictionary.json`.
- **UUID updated in a source** → automatically updated if you haven't edited it; **your manual edit is preserved** if you changed it.
- **UUID removed from a source** → automatically removed if untouched; **kept** if you edited it.
- **UUID added manually** (by editing the file or via **Add UUID to Dictionary…**) → always kept.

**Source priority** (when the same UUID appears in several sources): config file `sources` (in order) → `uuidReference.sources` setting (in order). Any manual edit in the dictionary always takes precedence.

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

#### Example (`settings.json`)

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

Load status and any warnings (missing file, invalid JSON…) are logged to **Output → UUID Reference**.

---

## Supported JSON shapes

All of these shapes work automatically (see `samples/` in the repository):

**1. Array of objects (anywhere, even nested under wrapper keys)** — uses `uuidKey` / `descriptionKey`:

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

Non-string descriptions are JSON-stringified; entries whose key value is not a valid `8-4-4-4-12` UUID are silently skipped.

---

## Commands

| Command | What it does |
| --- | --- |
| `UUID Reference: Look Up Selected UUID` | Looks up the selection (or the UUID under the cursor) and shows details with copy/open actions |
| `UUID Reference: Browse All UUIDs` | Searchable QuickPick over every indexed definition |
| `UUID Reference: Add UUID to Dictionary…` | Adds the selected UUID (or one you type in) with a description to the dictionary. Also available from the editor right-click menu and from “No definition found” messages |
| `UUID Reference: Open Dictionary File` | Opens the auto-aggregated dictionary, creating it from a template if needed |
| `UUID Reference: Open Project Config File` | Opens `.vscode/uuid-reference.json`, creating it from a template if needed |
| `UUID Reference: Toggle Inline Descriptions` | Turns the end-of-line descriptions on/off (user setting) |
| `UUID Reference: Reload Definition Files` | Force-reloads all sources, re-syncs the dictionary, and reports counts/problems |
| `UUID Reference: Add Definition File…` | Guided flow: pick a JSON file → enter its UUID/description keys → save to project config or settings |
| `UUID Reference: Add Current File as Definition File` | Adds the currently open JSON/JSONC file (or a file right-clicked in the Explorer / editor tab) as a definition source |
| `UUID Reference: Open Settings` | Jumps to the extension's settings |

---

## License

MIT
