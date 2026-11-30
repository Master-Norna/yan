# Storage and backup

[← Docs](README.md) · [中文](../storage.md)

Chats, Files, attachments and settings all live in one storage folder (`~/.yan/` by default). The folder names are in Chinese:

- `对话/` (chats): one JSON file per chat. For a manual backup, copy `对话/行迹/` too: reasoning and subagent runs from long, finished replies may be stored there, with only a reference in the chat file. Trails with tool steps still load when you open the chat. Newly offloaded reasoning without any tool steps loads only for that reply when you expand **Thinking**, if it was collapsed. Unreferenced trails are eligible for cleanup after a day.
- `卷宗/` (Files): outputs and files you've saved.
- `附件/` (attachments): originals of chat attachments, each an original plus a `.json` metadata file of the same name.
- `技能/` (skills): the skills Yan recognizes (see [Skills](skills.md)).
- `游目/` (browser panel): the browser panel's own browser — dependencies, sign-ins and bookmarks, downloads, the bundled engine (see [Browser panel](stage.md)).
- `环境/` (environment): the Python and toolchains prepared for the model (see [Sandbox environment](env.md)).
- `检查点/` (checkpoints): the folder as it was before each reply first changed files (see [Agent · Checkpoints](work.md#checkpoints)).
- `配置.json` (settings): settings, model configuration (including API keys), memory and drafts.

All browsers share this one copy instead of each keeping its own. Two pages open at once, each editing, don't overwrite each other: before writing, Yan compares with the copy on disk, and if it changed elsewhere, merges three ways against the last synced copy — your changes win for what you changed, the other side's for what you didn't. A chat deleted elsewhere is deleted here too, never pushed back to life (deletion records last at least thirty days, and expired ones are cleared the next time deletion records are written; a stale copy saved after that brings the chat back). The browser's copy is only a cache, plus a holding area while the bridge is disconnected; once reconnected, it syncs with the storage folder. A copy saved on leaving the page is merged against the common base when available, rather than overwriting changes elsewhere just because you left later. An offline deletion is recorded with its time; on reconnection, the bridge keeps and reloads any newer version on disk. Original attachments aren't cleaned up while a deletion is unconfirmed or chat and attachment references haven't been read in full. Only one page holds a chat while it is answering; another page waits for the final version before taking over.

**Settings → General** has a single **Storage location**. Moving it copies everything to the new place (if Yan's data is already there, it is used as is without merging in chats from the old location; `环境/` isn't copied and is set up again in the new place), and the old place is left untouched. It won't move while any chat is answering (on any page, background subagents included); wait for the answer to finish — otherwise the old place would still be written while copying, and the moved copy would miss that part. It won't move while a background command is running either: that command's working folder is usually inside the storage location, so it would keep writing to the old place after the copy — and the old place is left there for you to delete, after which it would have nowhere to write. Moving is also blocked while the environment is being set up or cleared. The bridge explains what's still running; retry after it finishes.

Before moving, Yan saves any pending settings changes. If saving fails, the storage stays in its current place and Yan explains why. Scheduled tasks are then reloaded from the new place; pending settings writes and timer responses from the old place cannot carry over into it. If another open page reports that the storage location changed, refresh that page to use the new place.

If an attachment original can't be written to disk, it waits in the browser's IndexedDB and is pushed into `附件/` once reconnected. Nothing goes through any cloud.

## Backup

- Backup export and import: on export you can tick **Include attachments**. This is a data merge package, not a complete application snapshot. Import skips existing chats, models, groups and presets by ID, adds missing MCP servers by name, and merges non-conflicting drafts and memory. It does not overwrite general settings or specialized model configuration. Files, skills, checkpoints and browser-panel data are not included; backups never include API keys. A backup with attachments is large and read one attachment at a time, and its end is checked afterwards: one cut short while copying or downloading is reported as incomplete, only the readable part is restored, and no success message is shown. If some attachments can't be read on export, the toast names how many are missing.
- After import, Yan reports which chats, settings and original attachments were saved to the storage folder, which are stored temporarily in this browser, and which are only in the current page. Keep the page open if anything is only there. Unrestored attachments and incomplete backups are reported separately.

For a complete copy or recovery of Yan rather than a data merge, wait for replies, background commands, environment and checkpoint jobs to finish, quit Yan and its browser panel, then copy the entire storage folder (including offloaded trails, Files, attachments and settings). To restore, adopt that copy in Settings instead of mixing its files into your current folder. Set up the environment again if the machine or absolute path has changed. Such a copy includes secrets and browser sign-ins; keep it secure.
