# Porting offidia: the backlog

What of offidia (github.com/cr545l/offidia, commit `dc03ad6`, MIT) Titus still lacks, and the order it is ported in.
A working list, not a decision register: a lane that lands ticks its rows here, and the scope itself is settled in
[PRODUCT.md](../../docs/PRODUCT.md) and D-001, D-015.

| File | Holds |
|---|---|
| [features.md](features.md) | the editor's block types and menus and the whole app shell, feature by feature, with Titus's status |
| [behaviour.md](behaviour.md) | the editor's behaviour key by key, and the reactions to hover, press, focus and selection on every surface |
| [catalogue.md](catalogue.md) | everything else (databases, media, comments, templates, page look, export, import, AI, sync), with what is not applicable to a server app and why |

The three were read off offidia's code and checked against Titus `main` on 2026-12-18; offidia line numbers are worth a
spot-check before copying.

## Order of the lanes

Each lane is 30–40 minutes of work. Menus, popovers, toasts, tooltips and the command palette come from `@ui-sdk/svelte`
and are dressed in offidia's look and motion, not written anew.

**A. The editor is usable**

1. Menu kit: the UI SDK menu, popover, toast and tooltip in offidia's look and motion.
2. Slash menu: every item for the block types Titus has, filtering, colours.
3. The block gutter `+` and `⋮⋮`, the block menu, block colours shown.
4. Block selection: Esc, shift-click, the rubber band, the keys on a selection.
5. Block drag and drop: the drop line, nesting by horizontal distance, several blocks at once.
6. Format toolbar, links (Ctrl+K), text and background colour.
7. Inline markdown and text assists (`**x**`, `` `x` ``, `~~x~~`, `->`), `:emoji:`.
8. Copy and paste of several blocks: Markdown, HTML, the editor's own blocks.
9. The empty page, a click below the last block, and the partial behaviours listed in behaviour.md.

**B. The app shell**

10. The page row `⋯` menu and the breadcrumbs.
11. Dragging pages in the tree.
12. The trash with restore.
13. The icon and emoji picker.
14. Page mentions (`[[`, `@`) and the sub-page block.
15. The page `⋯` menu, the theme menu, the shortcut help, export to Markdown.
16. The sidebar's sections: Favorites (each member's own, on the server), Recent (this browser's), the Library.

**C. Needs the server**

17. Search: the index, then the Ctrl+P dialog.
18. History: versions, the page at a point, restore; then the version list, compare and restore.
19. The member list.
20. Uploads, then the image and file blocks.
21. Simple tables.
22. Code tools: language, highlighting, copy, wrap.

**D. After the first version (D-001)**

Comments, templates, page look, dates with reminders and the inbox, synced blocks, buttons, columns, Mermaid,
equations, databases. Databases start with a design question: where a row's properties live when every page is a
document of its own.
