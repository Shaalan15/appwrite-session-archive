# pi bundle patch: stop the TUI before switch-time session_shutdown

Upstream home: `github.com/earendil-works/pi` (`packages/coding-agent`) — this patch
holds the installed bundle until the change lands in pi source.

## Problem

On `/new` and `/clear`, pi emits `session_shutdown` while the interactive render loop
is still alive and repainting its footer between writes. This extension streams
multi-line progress on raw stdout during shutdown (the quit path stops the TUI first,
which is exactly why quit streams are clean), so the footer gets stamped through the
middle of the progress block and the block lands on the *new* session's screen.

## Fix

Wrap the switch entry points so the renderer is stopped while the shutdown event fires
(same order the interactive quit path already uses):

```
this.ui.stop({ preserveScreen: true });
try { result = await this.runtimeHost.newSession(options); }
finally { this.ui.start(); }
```

Two call sites in `dist/modes/interactive/interactive-mode.js`:
- `handleClearCommand()` (built-in `/new`)
- `commandContextActions.newSession` (extension API — `/clear` alias uses it)

`.bak` next to `chunk-I52WLI6L.js` is the unpatched original; the `.patch` file here is
the diff. Reapply with `git apply` after a `pi update` (paths are bundle-relative).

## Verified

2026-12-28: `/clear` with a synced session streams the whole block contiguous
(syncing → uploading → messages → ✓ done), the fresh session starts below it clean,
and an empty session's quit stays silent.
