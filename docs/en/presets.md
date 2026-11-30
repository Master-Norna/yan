# Presets

[← Docs](README.md) · [中文](../presets.md)

A preset bundles a way of working into one: a prompt, which tool groups to give (web, compute, images, commands and files, documents, asking the user, memory and past chats, subagents) and which MCP servers, which model, and the command permission level. Building a specialized agent on top of Yan — connecting a project's MCP and writing a dedicated prompt — is just adding a preset.

- Add, edit, copy and delete presets in **Settings → Presets**, one card each; changes save immediately. Each card says whether it's in use. Built-in tool groups and MCP servers are selected separately. Selecting everything in either list also includes later additions to that list.
- Choose one from the model menu next to the input box: chats with it selected follow that set, and the model button shows the preset's name; ordinary new chats use the most recently selected preset or the preset of the chat you last opened. For a chat started within a group, an assigned group preset takes priority unless you explicitly choose another preset or None. Choose **None** to use Yan without a preset.
- The preset's prompt goes first in the system prompt, followed by Yan's own sections. Only the chosen tool groups are given to the model; an MCP server that isn't chosen won't run even if the model calls it by name. Selecting a preset with a model or permission level switches to those settings. Switching back to **None** removes the preset without restoring the previous model or permission level. If you switch presets mid-answer, a step already handed out that no longer belongs to the new preset is not executed, and Steps marks it as dropped by the preset change.

Existing chats rebuild the prompt and tool/MCP lists for the next reply. Models and command permissions are applied when a preset is selected; existing chats keep their own settings. Selecting all includes future additions; a partial selection includes only the chosen items.
