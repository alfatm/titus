# Product

## What Titus is

A workspace of pages one team writes together. One install is one workspace. It stays small: a feature enters only
when the team misses it, and a feature that offidia has is not thereby a feature Titus needs.

## Principles

Where two of them disagree, the earlier one wins.

| Principle | Means |
|---|---|
| Never lose an edit | an edit is acknowledged only once it is stored; on doubt the server refuses instead of dropping or overwriting; nothing is deleted automatically |
| The editor behaves as offidia's | typing, shortcuts, menus, block handling and the look are offidia's; a departure needs a reason |
| Everyone edits everything | no permissions, no roles in the web app; a page records who made it and every edit records who made it |
| Simple before complete | one server process, one workspace, no feature flags, no compatibility code before the first install |

## Who does what

| Who | Reaches Titus through | May |
|---|---|---|
| A member | the web app, signed in through the organisation's OIDC provider | read and edit every page, move pages to the trash and back, restore any version |
| The maintainer | the command line, with access to the database and the object store | delete history and empty the trash; nothing in the web app deletes for good |

## The first version

| Holds | Leaves out, for a later wave |
|---|---|
| a page tree: create, rename, move, duplicate, trash, restore | databases and their views: a table, a board, a list, a calendar, a gallery and a timeline are built; charts, forms and feeds are to come (D-052, D-053, D-054, D-063) |
| blocks: text, headings, lists, to-dos, toggles, quotes, callouts, code, dividers, tables, images, files, videos, audio, PDFs, bookmarks, embeds of other sites' pages, a table of contents, a breadcrumb, equations, inside text and as blocks, Mermaid diagrams, dates inside text; blocks side by side in two to five columns, made from the slash or by dragging a block, a file or a page beside another, their widths dragged (D-049) | synced blocks, buttons |
| links between pages; comments on pages and their blocks | |
| page templates: a page saved as one, or a built-in, used to make a page or to fill a blank one; templates stand outside the tree (D-050) | |
| live co-editing with the others' cursors | the AI chat |
| history of every page: who changed what and when, compare, restore | imports from Word, Evernote and the Notion API |
| search over titles and text | |
| export of a page, with its sub-pages and files if asked, to Markdown, HTML or PDF (print), from the page or from the tree | |
| import of Markdown, HTML, CSV, Notion's exports and Obsidian's vaults, read in the browser, each import under one page (D-051) | |
| the sidebar: Favorites (each member's own), Recent (each member's own), the Library; a page always open for editing (D-015) | |
| an Inbox in the sidebar: replies in one's threads, mentions in comments and in pages (D-036), reminders set on a date in the text, told on time, and those still to come (D-045) | |
| *Tasks* in the sidebar: every to-do of the workspace in one list, whose it is and by when, ticked from there (D-046) | |
| a page's look: its font, small text, full width and cover, and a lock against accidental edits (D-039) | |
| a page's tags: pills under its title, picked from the workspace's or made, and the search narrowed by them (D-047) | |
| English and Russian | the other languages of offidia |

Not carried over from offidia at all, because the server replaces them: saving into the HTML file, WebDAV, Dropbox
and Google Drive saving, the self-update and the mobile wrapper.

## Where things are kept

| What | Where | Why there |
|---|---|---|
| members, the page tree, comments and each member's Inbox, the index of history, the newest edits of each page | PostgreSQL | small, transactional, queried |
| page content, sealed history, images and files | S3 | large, immutable once written |
