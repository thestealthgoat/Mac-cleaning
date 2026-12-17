# Ask Silt: a Claude chat about your storage

Status: built on `claude/ask-silt`. Ask Silt is its own view (⌘8) and a sheet over any view (⌘K), sharing one conversation.

## How it connects (no API key in Silt)

1. **Inside Silt, through the user's own Claude Code.** Silt finds the `claude` program the user installed and signed in
   to themselves, and runs it unmodified (`claude -p`, stream-json). Silt's tools are served on a private
   `127.0.0.1` address with a per-launch token; `--strict-mcp-config` and `--disallowedTools` keep Claude Code to Silt's
   tools only (no shell, no file edits). Silt never reads, stores or passes Claude credentials.
   - Usage is the user's: Anthropic bills `claude -p` to their plan's Agent SDK monthly credit or their API key.
2. **In the Claude desktop app**, the same way Oliver Cut connects: Silt adds one `silt` entry to
   `claude_desktop_config.json` (old file kept as `.before-silt`). Claude starts `Silt --mcp` (stdio, no window).
   Cleanups proposed there land in Silt's inbox and show as cards when Silt is open.

The Claude desktop app's own chat can't be embedded in another app, so people with only the desktop app chat there.

## Safety

- Claude can read what Silt measured and call `propose_cleanup`. Nothing else changes anything.
- A proposal is checked by Silt (catalog items re-resolved by Silt; paths through `checkCleanable`), shown as a card,
  and only the user's click runs it, through the same `clean:catalog` / `clean:paths` handlers and Trash
  confirmation as the rest of Silt. Admin-owned items still use the macOS password prompt.
- What leaves the Mac, only when the user asks: sizes, item names and folder paths (home shown as `~`). No file contents.
  The README says so. The privacy page on clayandcable.com should say the same before this ships.

## Files

- `src/core/assistant/protocol.js`: in-house MCP server (JSON-RPC; stdio and local HTTP).
- `src/core/assistant/tools.js`: storage_overview, system_data, large_files, apps, what_changed, propose_cleanup.
- `src/core/assistant/proposals.js`: proposal checks.
- `src/core/assistant/claude-cli.js`: finds and runs Claude Code; parses its stream.
- `src/core/assistant/desktop-connector.js`: Claude desktop app setup.
- `src/main/assistant.js`: IPC (`assistant:*`), the `--mcp` connector mode, inbox, finish notification.
- `test/assistant.test.js`.
