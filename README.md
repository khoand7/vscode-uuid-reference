# UUID Reference

Turn cryptic UUIDs in your code into human-readable descriptions — inline, on hover, in the status bar, and via quick lookup — plus generate or insert UUIDs directly at your cursor.

![UUID Reference demo](images/demo.gif)

---

## Features

- **Inline faded descriptions:** Displays `// <description>` at the end of lines containing known UUIDs (toggle anytime).
- **Hover & status bar:** Hover or select any known UUID to see its description and jump to its definition.
- **Generate & insert UUIDs:** Generate random **v4**, time-ordered **v7**, **Nil**, or **Max** UUIDs (lowercase or UPPERCASE), or search and insert a UUID from your dictionary directly at the cursor.
- **Quick lookup & browse:** Fuzzy-search all indexed UUIDs by description, UUID, or file.
- **Auto-aggregated dictionary:** Automatically merges all configured JSON/JSONC sources into `.vscode/uuid-dictionary.json` while preserving your manual edits.
- **1-click setup & auto-reload:** Right-click any `.json`/`.jsonc` file to add it as a source; changes reload automatically.

---

## Generate & Insert UUIDs

![Generate and insert UUIDs demo](images/insert-demo.gif)

- **Generate UUID (lowercase)** — inserts a lowercase UUID at the cursor (default `v4`, configurable to `v7` via `uuidReference.generate.version`).
- **Generate UUID (UPPERCASE)** — inserts an UPPERCASE UUID at the cursor.
- **Generate UUID (Choose Type…)** — pick **UUID v4**, **UUID v7**, **Nil**, or **Max** in lowercase or UPPERCASE.
- **Insert UUID from Dictionary…** — search your dictionary by description or UUID and insert it directly at the cursor.

---

## Installation

Install **UUID Reference** from the VS Code Marketplace, or from the terminal:

```bash
code --install-extension khoand7.vscode-uuid-reference
```

---

## Quick Start

1. Open any JSON/JSONC file mapping UUIDs to descriptions, right-click it, and choose **UUID Reference: Add Current File as Definition File**.
2. Keys are auto-detected for common shapes (arrays of objects, direct `UUID → description` maps, or nested keys); save to `.vscode/uuid-reference.json`.
3. Open your code — descriptions appear inline, on hover, and in the status bar.

---

## Configuration

Run **UUID Reference: Open Project Config File** to edit `.vscode/uuid-reference.json`:

```jsonc
{
  "dictionary": ".vscode/uuid-dictionary.json",
  "sources": [
    { "path": "data/service-registry.json" },
    { "path": "~/team/feature-flags.json", "uuidKey": "meta.guid", "descriptionKey": "details.label" }
  ]
}
```

Open VS Code Settings (`Ctrl+,` / `Cmd+,`) and search for `uuidReference` to customize inline descriptions, hover, status bar, sources, or the default generated UUID version (`v4` / `v7`).

---

## Commands

| Command | Description |
| --- | --- |
| `UUID Reference: Generate UUID (lowercase)` | Insert a lowercase UUID at the cursor |
| `UUID Reference: Generate UUID (UPPERCASE)` | Insert an UPPERCASE UUID at the cursor |
| `UUID Reference: Generate UUID (Choose Type…)` | Choose v4, v7, Nil, or Max (lower/UPPER) and insert at the cursor |
| `UUID Reference: Insert UUID from Dictionary…` | Search indexed UUIDs and insert the selected one at the cursor |
| `UUID Reference: Look Up Selected UUID` | Look up the selected UUID (or UUID under cursor) |
| `UUID Reference: Browse All UUIDs` | Search all indexed UUID definitions |
| `UUID Reference: Add UUID to Dictionary…` | Add a UUID and description to the dictionary |
| `UUID Reference: Add Current File as Definition File` | Register the current `.json`/`.jsonc` file as a source |
| `UUID Reference: Add Definition File…` | Pick a JSON file to add as a source |
| `UUID Reference: Toggle Inline Descriptions` | Toggle end-of-line descriptions on/off |
| `UUID Reference: Open Dictionary File` | Open `.vscode/uuid-dictionary.json` |
| `UUID Reference: Open Project Config File` | Open `.vscode/uuid-reference.json` |
| `UUID Reference: Reload Definition Files` | Force-reload all sources and re-sync the dictionary |
| `UUID Reference: Open Settings` | Open extension settings |

---

## Support

If you find this extension useful, you can support its development: [☕ Buy me a coffee on Ko-fi](https://ko-fi.com/khoandanvy)

Feeling tired from work? Take a short break and practice guided breathing exercises on my website: [zen.anvyhome.net](https://zen.anvyhome.net)

---

## License

MIT
