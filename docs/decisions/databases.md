# Decisions: databases

Settled before the code; the owner left these choices to the lead, who took them by offidia's behaviour, the
principles of [PRODUCT.md](../PRODUCT.md) and what Notion does; any may be proposed against freely.

The first wave is built: the database's page with its table, board and list, the bar over them, filters and sorts of one's own,
rows made, opened beside the database or as a page, duplicated, dragged and trashed, Ctrl+Z, *New database* from the
sidebar, a row's properties under its title on its own page, a view exported as CSV, and a CSV's rows imported into a
database. The second wave is built too (D-053, D-055 to D-062): a database also shows inside another page, as a block made
or linked from the slash menu, and as a gallery of cards that preview each row's page; a row can start from one of its
database's templates, and a rollup shows what a row's related rows come to. The third wave is being built, at the
owner's word of 2026-12-26: a database shows as a timeline (D-063) and as a chart of its rows' figures (D-066), rows
stand as a tree of sub-items (D-064) and wait for one another (D-065), and automations set a row's properties when it is
added or changed (D-069). A form asks a database's questions and makes a row of each set of answers (D-067); a feed
shows the rows as posts, each with its page's text (D-068), and a database lays out its rows' pages (D-070). A
button runs a routine over a row at one press (D-071).

## D-052. A database is a page, its rows are pages, and a row's values live in the row's document (2026-12-25)

**Problem:** a table of records needs typed values, filters and a board, which a simple table (D-031) has not. In
offidia the whole notebook is one document in the browser, so where a row's values live is no question there. In Titus
every page is a document of its own on the server (D-008), and a database is drawn from the values of all its rows at
once.

**Decision:** the values are fields of the row's own document. The server copies them into PostgreSQL in the
transaction that stores the edit, as it does a page's title and icon (D-014, D-021), and a database opens from those
copies in one request.

| What | The contract |
|---|---|
| A database | a page whose document holds its properties and views; it stands in the tree, or is shown as a block inside another page, whose sub-page it then is |
| A row | a page right under the database: a body, comments, history, search, links, the trash, as any page has |
| In the tree | the database, never its rows nor the pages under them; the breadcrumbs of a row name its database |
| Rows' own order | the pages' order among their siblings (D-012); it shows where no sort does |
| A cell edited in a view | one edit of the row's page by the member, stored before it is acknowledged, in the page's history; shown at once to the one who made it, to the others once stored |
| Two members change one cell at once | the last stored value stands, whole; the other stays in the row's history |
| A cell whose edit is refused or cannot be sent | keeps what was typed, marked, until it is sent again or given up |
| Ctrl+Z in a view | takes back this member's own cell changes made in this tab, each only while the cell still holds what they wrote (D-006) |
| Ctrl+Z on a row's page | takes back this member's own values written there with their text, one step a value, in the order made; never a value another member wrote, nor one a view wrote |
| A property's type changed | no row is written: a value the new type cannot read shows as empty and is kept, so changing back brings it back; typing over it replaces it |
| A property or an option deleted | leaves the database, with *Undo*; the values stay in the rows, unseen |
| A page moved under a database | becomes its row; a row moved out becomes an ordinary page and keeps its values, shown again if it returns |
| The database in the trash | its rows go out of sight and come back with it (D-012) |
| Restoring a version | of a row: its values with its text; of the database: its properties and views, never the rows' values |
| Reading a version | of a row: its values under its title, read with the database as it stands; of the database: its properties and views as two lists, never its rows (D-073) |
| Duplicate, a template made from it | the rows with it, within a copy's limits (D-030): past 200 pages, refused whole |
| The lock (D-039) | on the database: its properties and shared views; on a row: its values and its text |
| Search | finds a row by its title, its body and the text of its values, a deleted property's among them: the row still holds them |
| A date value | a wall clock's words, as a date in text (D-044); no reminder |
| A person value | tells nobody: the Inbox tells what D-036 lists |
| A status | is no task: *Tasks* are the to-dos of the text (D-046) |
| Limit | 10 000 rows a database, those in the trash not counted; one more is refused and said |

Filters, sorts, grouping and calculations are worked out in the browser over the rows it was sent, as in offidia.

**Why:**
- The document stays the only truth, as for the title: history, restore, copy and move carry the values with nothing
  to keep in step, and the copy in PostgreSQL never shows what the journal does not hold.
- A row that is a page gets its body, comments, links and trash from what is already built.
- On a row's page a value is part of the row's document as its text is, so the page's one Ctrl+Z covers both and keeps
  the order they were made in; a second undo for the values would need a key of its own or take a value back from under
  the text unseen. A value written in a view reaches the row's document from the server, as a peer's edit does, and is
  that view's to take back.
- Deleting or retyping a property touches one document, not ten thousand, and loses nothing.
- Filtering in the browser answers at once and needs no query language on the server. It is also what sets the limit.
- The cost: an edit of 200 rows at once is 200 edits of 200 pages; every new row waits for the tree's one lock; a
  database of thousands of rows is sent whole when opened; values of a deleted property stay in the documents for
  good; a database of more than 200 rows cannot be duplicated until a copy's limits are raised.

**Rejected:**
- Every value in the database page's document, as AFFiNE has it: live merging of cells for free, but the document
  grows with every edit and is loaded whole, and a row's history, search, comments and trash would be built anew.
- Values in PostgreSQL alone: the quickest reads, but no history, and restoring a version would not bring them back; a
  second truth beside the document.
- Filters worked out by the server: no limit of rows, but a request for each change of a filter and a second
  implementation of every operator, for sizes a team's database rarely reaches.
- Values converted when a property changes its type, as offidia does: a write into every row, and what does not
  convert is lost.

## D-053. The first wave of databases is a table, a board and a list over plain properties (2026-12-25)

**Problem:** offidia's databases are its largest part, some 9 000 lines. Carried over whole, they would be long in
coming, and the storage of D-052 would be tried only after relations and formulas stood on it.

**Decision:** three waves, the later two taken up when the team misses them. The second was taken up on 2026-12-26 at the
owner's word, formulas with it; the third on the same day, at the owner's word again, the timeline first.

| | First | Second | Third |
|---|---|---|---|
| Properties | title, text, number, checkbox, select, multi-select, status, date and date range, person, URL, e-mail, phone, created and last edited: when and by whom | files, relation, rollup, ID, formula | button (built, D-071), a number as money (built) |
| Views | table, board, list | calendar, gallery, a database shown on another page with views of its own | timeline (built, D-063), chart (built, D-066), form (built, D-067), feed (built, D-068) |
| Working with rows | filters with and/or groups, sorts, grouping (D-072), calculations, a search box; adding, duplicating, trashing and dragging rows; a row opened in a side panel or as a page, its properties above its text | row templates, cell ranges with copy and paste, many rows edited at once | sub-items (built, D-064), dependencies (built, D-065), automations (built, D-069), a customised row layout (built, D-070) |
| CSV | export; import as rows, or as a new database | merging by a key column | |

A new database starts as in offidia: the title and three empty rows for a table or a list, and a *Status* property for
a board. A CSV follows the rules of an import (D-051): what does not fit is named, never dropped unsaid.

**Why:** with the first wave a team can already keep its tasks, contacts or plans, and what the later waves need
(D-052, the views, the filters) is by then in use. The cost: until the second wave two databases cannot be joined, and
the import turns Notion's relations into text.

**Rejected:** relations in the first wave (paired writes into another database's rows are the hardest part to get
right, and the rest is useful without them); a table alone (a board by status is what most teams open a database for).

Where the database's page differs from offidia, as a member meets it:

| What | Titus | Why |
|---|---|---|
| Making one | *New database* in the ⋯ of *Pages* and of a page in the tree; in the text, the slash menu's *Database*: *Table*, *Board*, *List*, *Calendar*, *Gallery*, *Timeline*, *Chart*, *Form* and *Feed* make one under the page and show it where it was typed, its name to type; *Linked view of a database* shows a standing one | a database is made where it is wanted, as in offidia |
| A new database's first shape | the same from the sidebar and the slash menu: a table, a list, a gallery or a feed with three empty rows, a board or a chart with a *Status* and no row, a form with no row; a table writes no view, the table shown while none stands being it | one database made two ways should not differ |
| The page while the server has not said whether it is a database | the title alone, nothing under it to type into; a failed read says so and is tried again | blocks typed and then swapped for a view would be lost |
| Width | always full; the ⋯ offers neither *Full width* nor *Small text* | a table needs the width, and its cells their size |
| The ⋯ | counts the rows; no *Copy as Markdown* | the rows are pages of their own, not text of this one |
| Ctrl+Z in the view | this member's own cell, property and view changes (D-006); in the title, the title's | one undo for both would take back a cell from the title, unseen |
| A property, an option or a view deleted | a toast with *Undo* that brings back exactly that | Ctrl+Z may already have moved past it |
| A row opened | in a panel beside the database (`/p/<database>?row=<row>`), with *Open as page* in its bar and the row's menu; with Ctrl or a middle press, in a new tab; as a page where the window is under 760 wide | the table stays in sight while a row is read or filled |
| The panel and Back | opening a row from a closed panel is a step of the history, going from row to row in it is not, so Back closes the panel | Back walking every row looked at would take a dozen presses to leave the database |
| A version in the history | a row's shows its properties under its title, read with today's database, what it changed marked as blocks are; the database's shows its properties and views, not its rows (D-073) | offidia's history has no rows of its own to show |
| The panel's shape | one side panel, the same for every view; no centred window and no choice per view | one way to open a row is learnt once; offidia's other two wait until someone misses them |
| Previous and next row | Ctrl+Shift+K and Ctrl+Shift+J, taken only while the key is the panel's | offidia's keys; outside the panel they stay the browser's (its console in Chrome, in Firefox) |
| Leaving a row in the panel | an edit not yet stored is waited for up to two seconds, then the question is asked; one navigation asks one question for both views | a step between rows should not ask while the save is merely on its way |
| A row made under a filter it does not meet | shows until the focus leaves it | it would vanish as it is made |
| The row being edited | stays where it stood though a sort would move it, until the focus leaves it | rows jumping under the caret lose the place |
| The view shown | the one last opened in this browser, unless the address names one (`?v=`) | a link to a view opens that view |
| A cell refused or not sent | keeps what was typed, marked in words, with *Try again*; leaving the page or the session ending asks first | nothing typed is lost (D-052) |
| A number that is none, a text past its limit | its field stays open on it, saying why; another view, the settings or a lock wait for it, and leaving the page asks first | nothing typed is lost |
| The session over | no cell and no row goes to the server until the same member is back | whoever signs in next in this browser would be named as its author |
| *Export as CSV* in the view's menu, in the trash too | the rows as this member sees them now: their search, own filter and sorts, a group's order (a row in several groups once, where it first shows); the view's shown columns in its order; the file named `<database> – <view>.csv` | the file is what was on the screen; it is made in the browser, so what is typed and not yet stored is in it |
| *Import CSV…* beside it, never in the trash | a dialog says before anything is made: the file; a line a column, with its first filled cell and where it goes (the title, a property, a new property of the type guessed, or left out), matched by name and changed by hand; two columns on one property refused, said at both; the way: every line a new row, or the rows bearing a line's key updated and the rest added; how many rows are added and updated, how many lines change nothing, which properties are made and of what type, how many options; what does not fit, a line a reason and column; *Import* or *Cancel*. While the rows are still read it waits, matching nothing | a file of rows lands in a shared database; offidia imports at once and has its one undo to take it back |
| The key of a merge | a column on the title, a text, URL, e-mail, phone, number, date, select, status or ID; texts alike trimmed and case aside, numbers and dates by their value as the import reads them, options by name; rows in the trash are not matched, rows hidden by a filter or the search are, the dialog counting them | a key compares as a member reads it, not as it was typed |
| A line whose key matches nothing sure | an empty or unreadable key: the line is added; an ID that reads as no row's number, or that no row has: left out and named; a key two rows bear: its lines left out and named; offidia takes the first row, and adds a line whose ID names nothing | which row was meant is not guessed, and a row's number cannot be chosen |
| A row updated by a line | two lines of one key are one row, the later line's filled cells over the earlier's; an empty cell, or one that does not read, leaves what the row holds; the key's cell is not written over the row it matched; a multi-select, people and a relation are replaced, not added to | an import fills, it never clears unsaid |
| The rows of an import taken back | not in one step: each row added goes to the trash on its own; the cells updated, titles among them, and the new properties and options are one step of Ctrl+Z | the rows are pages made on the server (D-052), which no undo of the view's takes back; the dialog says so before *Import* |
| A locked database | its rows still come and are updated; a column that would be a new property and a cell naming a new option are named among what does not fit | the lock holds the properties, not the rows (D-039) |
| Rows past 10 000 with those the database holds | named by their count and not made | the server would refuse their whole call |
| A calendar's month | this member's own, kept for the view while the page stands, opening on today's; never stored | one member turning the month would turn it under the team |
| A calendar's crowded day | five lines, then *+N more*, which opens its week whole; a range is one bar a week, above the single days | offidia draws every event, so one busy day stretches its whole week off the screen |
| A gallery's picture that does not load | the card shows the page's text in its place, or an empty box; offidia shows a broken picture | a link elsewhere may stop answering, and the card still says something of its page |
| A gallery from the keyboard | one Tab stop, the arrows walking the cards as they are laid out, across and down; Enter opens; Alt+arrows move a card a place; offidia's cards take no keys | a card is reached as a row of a list is |
| A gallery's empty view | *No rows yet* or *No rows match*, with *+ New* after it; offidia shows *+ New* alone while editing | the same words as every other view |
| A range of cells copied | tab-separated text and an HTML table, a cell holding a tab or a line break quoted as spreadsheets quote it; offidia turns them into spaces | what is copied comes back whole, here or in a spreadsheet |
| A range pasted | every cell read before one is written; what cannot be read, a computed column and columns past the last named in one message, the rest written; offidia writes each cell as it converts, one that does not (a word in a number, a day that does not exist) written empty, unsaid | nothing is lost silently, nothing half read is written |
| A paste longer than the table | the rows past the last made after it, in one creation, with the filter's and the group's values; offidia stops at the last row | a spreadsheet's rows land whole |
| A paste of one value, or of a table that fits a whole number of times | fills the range, or repeats the table over it, as spreadsheets do | |
| Delete or a cut over a range | the title and computed cells are left, said when nothing else was there | a row's title is its page's name: a range swept by Delete should not leave a column of *Untitled* |
| A paste's Ctrl+Z | the cells and the options it made, one step; the rows it made past the last are not taken back, each goes to the trash on its own | the rows are pages made on the server, as an import's are |
| Rows ticked | in a table, a list and a gallery: a checkbox before the row (at a card's corner), shown on hover, on the focused row and while any is ticked, Shift with a press for the run between, the header's for all shown, Shift+Space from the keys; Escape clears; this tab's own, kept while the view stands; a board, a calendar, a timeline and a chart tick nothing | offidia ticks rows of every view, the board's and the calendar's too |
| A ticked row the filter, the search or a folded parent hides | stays ticked and is counted apart (*Selected: 5, not shown: 2*); every act touches only the rows shown, its button saying how many | offidia acts on every row ticked, seen or not: a filter changed under the ticks would trash rows nobody sees |
| A range and ticks | never at once: a tick drops the range of cells, a range of more than one cell clears the ticks | the bar acting on rows while cells stand marked would leave it unclear what Delete or a paste touches |
| The bar over ticked rows | *Select all shown*, *Set a property* (its editor as a cell's; a checkbox ticked or not), *Duplicate*, *Copy links*, *Move to trash*, ✕; reached by Tab, ← → between its buttons; in the trash *Copy links* alone | offidia's bar has no *Copy links*: a row is a page here, and a list of their links is what is sent on |
| A property set for many rows | one step of Ctrl+Z over all of them; the value as the editor gives it, the same for each row (a multi-select's options replaced, not added) | one press, one step; adding to each row's own options would need an editor that shows several values at once |
| Ticked rows duplicated or trashed | each row its own call, at most six at once; a copy stands right after its original; the trash says how many with *Undo*, which brings all of them back | no call acts on many pages at once (D-052); the page holds as unsaved until every row is answered |
| An act on many rows refused | one message with how many and each reason, *Try again* for those alone; a call with no answer is sent again by itself and waited for | a toast a row would bury the rest; offidia, with one document, is never refused |
| A relation made | *Relation* among the types asks which database (every one of the tree, found by title or path, this one first as *This database*), names the property after it, and offers *Show on the other database* with its name there; the relation is made first, its other side once that database is read; refused or locked there, the relation stands alone and a toast says so | the other side is another database's document, which can refuse; the relation is this one's own |
| A relation's menu | the database it names, as a link; *Show on the other database* on or off, off deleting the other side there with *Undo*; an other side says whose it is; its type and its database are not changed; offidia changes the database and empties the rows | rows naming rows of another database would read as nothing, and their values would be lost |
| A relation's cell | its rows' icons and titles as links: a press opens the row beside the page, Ctrl or a middle press in a new tab; on a row's page the link goes to that row's page; a quiet mark while the related database is read; in words when it cannot be: in the trash, cannot be read now, deleted, or, for an other side, the relation it shows deleted | a cell that shows nothing would read as a relation to nothing |
| A select's and a status's picker | opens on the option chosen, and Enter keeps it; Backspace, its × or a press on it takes it off | the picker opens with a press on the cell: Enter after it must not empty the value |
| The relation picker | the rows chosen with ×; a field finding by title (an untitled row by the untitled word); the first 100 found with how many more; *Create «title»*, a row made there and chosen at once; while the related rows are read nothing can be taken off; each press starts from the value as it stands then | ten thousand rows are found by typing; a row another member added while the picker stood is not undone by the next press |
| 500 rows a relation | rows in the trash count: the picker stops at 500 less them and says how many are in the trash; a row past it is refused and said; an other side has no limit of its own, and a row of the other database already naming 500 is named and left | a related row in the trash is kept, never cut off, so it relates again once restored |
| A change of an other side refused | marked at its cell, in a view and on a row's page alike, naming the row that refused, with *Try again* and *Give up* | it was written into another database's row; nothing else would say it did not land |
| A paste or a CSV into a relation | titles: the whole cell first, then its parts at commas, case aside; a title two rows bear finds none; a title no row bears is named and nothing is made | a row is a page: a typo must not make one |
| A filter on a relation | *has* or *has not* a row picked from the picker's list; a row made in a view filtered by *has* starts naming that row, unless the property is an other side | as a multi-select's; an other side holds nothing to start with |
| A formula's editor | in the property's menu, opened at once on a new formula: the text in the reader's names, under it the fault in words (a press selects where it stands) or the result's type and the first row's result; property chips; functions found by typing, grouped, each with its signature and a sentence; completion of names while typing; offidia shows the fault and a help list, with no completion, and stores the text whatever it holds | a formula is read by every member's browser: a text that does not check is better kept from them than stored and shown broken |
| *ID*, a row's number | every row has one from the moment it comes to stand in the database, given by the server; the property only shows it, at once when added; a row just made shows none until the server answers (D-058) | offidia numbers the rows when the property is added and keeps the next number in it: a write into every row, and two browsers drawing one number |
| An *ID*'s prefix | up to 20 characters of any kind, no blank at its ends; offidia keeps 12 letters, digits and `_` | a team's own words, `ЗАДАЧА` or `Q4.OPS`, are kept as typed |
| An *ID*'s calculations | the counts, the smallest and the largest; offidia offers every number's | a sum or an average of names means nothing |
| An *ID* in a filter | typed as shown (`TASK-12`) or as a number (`12`), the prefix aside | a member types what they see; a filter outlives a prefix renamed |
| A row's files | pictures as thumbnails of the line's height (larger on a row's page), any other file as its mark and name, cut or wrapped as pills; a thumbnail that does not load shows its name; offidia shows a picture that fails as a broken one | a link elsewhere may stop answering, and a name still says what it was |
| A press on a file | a picture opens the app's viewer over the value's pictures, ← and → between them; another upload downloads under its name; a link opens a new tab; offidia opens every file in a new tab | a picture is looked at, a file is kept |
| The files editor | the files in order with ×, a name changed in place, moved by its grip or by Alt+↑ and Alt+↓; *Upload files* takes many at once; *Add as link* names a link by its path or its host; each press starts from the value as it stands then; offidia replaces the whole list at each change | what another member added while the editor stood stays |
| Files dropped or pasted | on a cell, on the row's property on its page, on the open editor, pasted into one selected cell: uploaded and added; dropped anywhere else on the view, nothing, and the tab stays; offidia takes drops on its editor alone | a file is put where it is looked at; a drop beside a cell must not open the file in place of the page |
| An upload under way | its cell and the editor show a turning mark with *Cancel*; a refusal says why, with *Try again*; at most two run at once, the page's blocks' and the rows' in one line; leaving the page asks first until each is settled | offidia holds its files in the page's one file and has nothing to wait for |
| An upload that ends late | added to the value as it stands then, one step of Ctrl+Z; dropped and said when its row went to the trash or its property was deleted or retyped; added though its editor closed | a file is the member's work: it lands where it was put unless that place is gone |
| 100 files a value | a drop or an upload past it is refused and said | a row's value is read by every view in every browser (D-052) |
| Text pasted into files | `http(s)` addresses, each a link named by its path; anything else is unreadable and said | an address is the only text that names a file |
| Files in a filter, a sort, a calculation | *contains* and *does not contain* over the names, empty or not; sorted by the first name; the counts; never grouped by | a name is what a member reads in the cell |
| A rollup made | *Rollup* among the types opens its menu at once on offidia's *Relation*, *Property* and *Calculate*; with no relation in the database a sentence says to make one first; the calculations offered are those the property's type means something for, with *Percent done* over a status or a checkbox; changing the relation keeps the property when it stands there; offidia offers every calculation over any property and always falls back to the title | a member picks among what works, and a new relation does not undo a choice that still fits |
| A rollup's result | a column of its result's type: a count, a figure or a share a number (a share in percent), a day a date, options as a multi-select's pills in the related colours, each once, people as people, files as files, anything else a text joined by `, `; offidia shows every *Show original* as a text, options alone as pills | a rollup filters, sorts, groups and exports as the values it shows |
| What a rollup reads further | a rollup, a relation (an other side too) and a formula of the related database, the databases they need read only for it, at most three away; past that, or round in a ring, a fault in the header and the cells; offidia reads them all through its one document | each database is a document read on its own, and a ring must end in words (D-061) |
| A rollup over nothing that fits | its relation or property deleted or retyped, or a calculation its property's type no longer takes: a quiet mark with the sentence, and *Undo* brings it back; over no related row a count is 0 and a share, a sum, a mean or a day is none; offidia shows an empty cell, and 0 for a sum of related rows holding no number | an empty cell would read as nothing related |
| A row template | a page template that names its database, outside the rows (D-060); offidia keeps it as a marked row among them | no reader of rows has to skip it |
| A template moved to the trash | from its ⋯, with *Undo*, restored from the trash; offidia deletes it and the pages under it for good | a template is a page, and a page is trashed, never deleted at a press |
| A row made from a template | shown at once, the view's values over the template's; refused when the template is gone meanwhile, with *Try again* and *Empty row* | it is a copy made on the server, which can refuse it; offidia, with one document, cannot be refused |
| *Save as template* | in a row's ⋯ and its page's: a copy of the row with the pages under it becomes a template of its database; offidia's row saves only as a page template | a row's values mean nothing outside its database |
| Sub-items turned on | over a relation to itself that carries the role of parent, made or chosen in the view's settings (D-064); offidia keeps the setting beside the properties | the role travels with the relation, and one place says whether they are on |
| A sub-item whose parent the filter hides | its parents drawn dimmed above it, not counted, ticked or exported; offidia shows it at the top level, out of its place | a sub-item read without its parent loses what it is part of |
| Open and folded sub-items | each member's own, kept in the browser per view, folded at first; offidia keeps them in the document for everyone | one member opening a branch should not open it under the team |
| A chart from the keyboard | one Tab stop for the plot, ← → ↑ ↓, Home and End walking the marks (D-066); offidia makes every mark a Tab stop | a hundred bars would stand a hundred presses between the bar above and the page |
| A chart's figures as a table | *Show as table* in the view's bar, in place of the plot, the member's own and never kept; offidia has none | a screen reader reads a table, and a member copies the numbers from one |
| A row opened from a chart's mark | the panel's previous and next walk the rows of that mark; offidia's panel walks the view's rows | the rows walked are those just chosen |
| A chart over a related database still being read | waits, as a rollup waits; offidia reads every database at once | a relation's rows counted under *No …* for a moment would be a wrong figure |
| A parent's sub-items on a board's or a gallery's card | `↳ 2/5` with a bar of the share done; offidia shows the count alone | the share done is what a parent's card is read for |
| Dependencies turned on | over a relation to itself that carries the role `blocked_by`, with how rows move kept on it, made or chosen in the view's settings (D-065); offidia keeps them as a database setting beside the properties | the role and its settings travel with the relation, as the sub-items' do |
| Rows moved along | in the browser of the member who moved a row, in the same Ctrl+Z step, said by how many; never on undo, from a row's page or for a peer's edit; offidia moves them in its one document | the server knows no plan, and a member's act is undone whole |
| An automation over a property deleted, retyped or worked out, or an option deleted | kept, its fault said in words in the list, acting again once mended; offidia drops it, or the part that no longer fits, as the document is read | a property's deletion is taken back by *Undo* (D-052); an automation dropped with it would not come back |
| What an automation sets and is set off by | it also sets people (a member, or *Whoever acted*) and is set off by the title; offidia sets neither | a task given to whoever moved it is the most asked-for automation |
| Who runs an automation | the browser of the member who acted, in the same step; a row changed by another member's browser without automations, or by a restored version, is not followed; offidia has one browser | D-069: no server runs them |
| A form's mode | *Edit form* or *Fill in*, each member's own in a tab, *Fill in* first once the form was saved with its questions; offidia opens every form on *Build* | a form already made is mostly filled in, and one member building should not change another's screen |
| A form's questions | kept one by one under the property each asks (D-067); offidia keeps them as one list | two members wording two questions at once both stand |
| A form submitted | the answers stay until the server took the row, refused they stand as typed with *Try again*; offidia adds the row at once | the server can refuse the row; offidia, with one document, cannot be refused |
| Files asked by a form | held by the page and uploaded into the row once it stands; offidia keeps them in its file | an upload names its row (D-059) |
| A feed's page text | read for the cards near the window, at most three at once, the old one shown while a row edited since is read again; offidia draws every card's blocks from its one document | each row's page is a document of its own (D-052) |
| A link inside a feed's text | followed on a press, the only thing inside that takes the focus; offidia's text is inert | a post's link is what it is read for |
| A feed's cards moved | by their grip, or ↑ and ↓ on it, within their group, where no sort stands; offidia moves them by dragging the card | a press on a card opens it, and its text is selected by nobody |
| A row's page laid out | each property's place, order and hiding kept on its own entry, the sections beside them (D-070); offidia keeps one value for the whole layout | two members arranging at once keep both |
| *Layout* | a dialog, the properties dragged by their grip or moved by ↑ and ↓ across the pinned, the first group and the sections; one Ctrl+Z a change; a section deleted with *Undo*; offidia moves them by a select of the section and buttons up and down, and deletes a section at once | a move from the keyboard is one key, and a section's deletion is taken back like a property's |
| Folded sections, and the side folded away | each member's own, kept in this browser per database; offidia keeps folded sections for the session alone | a member opening a section should not open it under the team, nor lose it on the next visit |
| *Hide* in a property's menu on a row's page | hides it on every row's page; offidia's menu there offers no such entry | hiding a property is wanted where it is seen |
| A button with a step at fault, or a database it needs not read | the press does nothing at all and says which step and why; offidia skips the steps that find nothing and runs the rest | a press half done leaves rows no one meant (D-071) |
| A press over many rows | past 50 it asks with the number, past 500 it is refused; offidia runs it whatever the count | one press must not rewrite a database unawares |
| Rows a press added | said with *Undo*, which sends them to the trash; offidia says how many | a row is a page made on the server, which no Ctrl+Z takes back |
| A press that changes values, and who may press | anyone who may edit the rows, a locked database too; offidia only in its edit mode, a locked page refused | the lock holds the properties, not the rows (D-039) |
| A button's press on a card or a row | presses, never opens the row; Enter and Space on its cell in a table press it | a press that also opened the row would hide what it did |
| How the groups are made | each setting its own key on the view, every hidden group one more (D-072); offidia keeps them in one value | two members changing two settings keep both |
| A week's first day in a group | the member's calendar's; offidia always Sunday | a week reads as the member's calendar shows it |
| A row moved into a range of numbers or a first letter | refused, said at the group; offidia writes the range's start, and leaves a letter unsaid | which number or text was meant is not guessed |
| Grouped by a relation whose database is not read | the view waits, or says it cannot be read; offidia reads every database at once | a group of *No …* standing for a moment would move rows under the pointer |
| A number as money | eleven currencies beside plain, with separators and percent: ruble, dollar, euro, pound, yen, yuan, won, tenge, lira, rupee and franc, stored by their ISO codes and offered under a heading of their own; an amount written as the reader's language writes it, with the narrow sign, two decimals where it has any and none where it is whole, never any for the yen and the won; in cells, calculations, a chart, a rollup and a formula alike; offidia has the won and the dollar, each written one way | a team counts in its own money, and reads an amount as its own language writes one |
| Money typed, pasted or imported | a currency's sign or code before the number or after it is left out; a column of a CSV or a Notion export whose every filled cell bears one sign becomes a number in that currency, `¥` alone the yen's; mixed signs make a plain number; a CSV writes the bare number; offidia leaves out `₩` and `$` alone | an amount pasted from a bank or a spreadsheet reads whole, and the file a spreadsheet reads holds numbers |

## D-054. A filter is the member's own until saved for everyone (2026-12-25)

**Problem:** offidia has one user, so a filter is simply part of the view. In Titus everyone opens the same view
(D-002): one member narrowing a board to their own rows would narrow it for the whole team, in the middle of their
work.

**Decision:** filters and sorts act for the member who set them until they press *Save for everyone*; everything else
of a view is shared at once.

| What | Whose |
|---|---|
| Views, their names, order and kind; which properties show, their order and width; grouping; calculations | everyone's, at once |
| A filter or a sort changed | the member's own, kept by this browser for that view; the view says it differs, beside *Save for everyone* and *Reset* |
| *Save for everyone* | replaces the view's filters and sorts with the member's, one edit in the database's history |
| *Reset* | back to the view's own |
| The view's filters saved by someone else meanwhile | the member keeps theirs until *Reset* |
| A locked database | filters and sorts of one's own still work; *Save for everyone* does not |
| The search box | the member's own, never kept |

**Why:** filtering is how one reads, and reading must not move the page under the others; a shared view such as *Open
tasks* is still one press away. Notion does the same. The cost: two members may see different rows in one view, which
the mark beside it tells each about their own; and a filter not saved does not follow the member to another browser.

**Rejected:** every change shared at once (members would undo each other's filters); filters never shared (no view a
team agrees on); own grouping and columns too (a board is its grouping, and two members talking of "the third column"
have to see the same one).

## D-055. A relation is held on one side, its other side is read backwards (2026-12-26)

**Problem:** *Projects* and *Tasks* have to be joined, and seen from both: a task names its project, a project shows its
tasks. offidia writes a two-way relation into both rows. In Titus the two rows are two documents, each with its own
edits, history, lock and trash (D-052): two writes can be half refused, a restored version of one brings back what the
other no longer says, and nothing tells which of them is right.

**Decision:** the rows of one database hold the relation; the property that shows it in the other database holds nothing
and is worked out from them.

| What | The contract |
|---|---|
| A relation | a property that names a database, itself included; its value is a list of that database's rows, at most 500 |
| Its other side | a property of the named database that points back at the relation; made and removed by *Show on the other database*; as many rows as name it |
| Changed from the other side | the rows that hold the relation are written, one edit each, by this member, in their history; a locked one refuses, and that cell says so |
| A related row in the trash, or moved out | not shown, and kept in the value: it shows again when it is back |
| The relation deleted | its other side says there is nothing to read; *Undo* brings both back as they were |
| The other side deleted | the relation stands, one-way |
| A copy of the database, or of a row | names the same related rows; a relation to itself, or between two databases copied together, names the copies; a row copied alone stays related to all it was, itself included |
| Restoring a version of a row | brings back what that row held; the other side follows of itself |
| Names, the picker, filters, sorts and rollups over a relation | worked out in the browser from the related database's rows, read whole as that database is |

**Why:** one place holds the fact, so the two sides cannot disagree, whatever is refused, restored, copied or trashed.
The cost: opening a database reads each database it is related to, up to 10 000 rows each; the history of a project
does not show tasks coming and going, the tasks' own does; adding five tasks to a project is five edits; two members
who within the same second give one task to two projects write one cell, and as in any cell the last stands, the other
stays in the task's history (D-052).

**Rejected:**
- Both rows written, as offidia and Notion have it: needs a transaction over documents of any number of open pages, and
  every restore, copy and lock has to know of the pair.
- A table of pairs in PostgreSQL alone: no history and no restore, a second truth beside the documents (D-052).

## D-056. A database shown in another page keeps every view in the database's document (2026-12-26)

**Problem:** a database shown inside a page (D-052) is read there as a team reads it on its own page, but often with a
view of its own: *Tasks* on a project's page as a board of this project's tasks, while the database's page keeps its
table. offidia keeps a linked block's views in the block. In Titus the block and the database are two documents (D-008),
each with its own undo, history and lock (D-039).

**Decision:** the block names the database and, when it has views of its own, a place among them; the views themselves
stay in the database's document.

| What | The contract |
|---|---|
| The block | `type: "database"`, `page`: the database, which stands under the page as a sub-page does; with `set`, a key of 12 characters drawn with it, it shows the views kept under that key; without, the database's own |
| The database's page and a block without `set` | show the views that carry no `set`; a block's views never show there |
| Limits | 50 views a place (the database's own, or one block's), 500 in all; the last view of a place is not deleted |
| A block copied, duplicated or moved to another page | shows the same views as the first, not copies |
| A block removed | its views stay unseen in the database; *Undo* brings the block back with them |
| A view of a block changed | one edit of the database, in its history, under its lock; a locked database changes no view of any block |
| A filter or a sort of one's own (D-054) | as on the database's page, kept by view |
| The database restored to a version | brings back every place's views as they stood |
| A linked view made from the slash menu | a block with a fresh `set` over the database picked; nothing is written into the database until one of its views is first changed, and until then the place shows a table of its own | a look at a database leaves no trace in its history |
| Undo after a database is made or linked from the slash menu | takes the block away, one step with the typed `/…` given back; a database made stays in the tree (D-022), and Redo brings the block back over it | a page made on the server is no step of the text's undo |
| The block's ⋯ | *Open as page* and *Copy link to database* beside every block's rows; *Duplicate* gives the same database and the same place; *Turn into* offers nothing, and no text turns into a database block | a view turned into text would be lost from the page, and a text has nothing a database is made of |

**Why:** one document, one undo and one lock hold everything of a view, wherever it is shown; a view's settings have no
second home in the block's page to fall out of step with the database's properties, and a property deleted or renamed
reaches every block at once. The cost: a copied block shows the same views as its original instead of copies, so a change
of one shows in both; the views of a removed block stay in the database's document, unseen, for good.

**Rejected:**
- The views in the block, as offidia keeps them: a copy of a block carries its views, but every view then lives in two
  documents' histories, a property deleted in the database leaves views pointing at nothing in pages nobody opens, and
  a view's change and the database's lock no longer agree.
- A block always showing the database's own views: simplest, but a page could not show its own slice of a shared
  database without changing the database's page under the team.

## D-057. A formula is worked out in each reader's browser and stored nowhere (2026-12-26)

**Problem:** a team wants columns made from the others: a price with its tax, the days left to a due date, a word for
a status. offidia works formulas out in its one browser over its one document, takes a column's type from the first
row that holds something, keeps names in the text and rewrites them on a rename, and lets `replace` and `test` take
regular expressions. In Titus many members read one database at once, its rows are documents of their own (D-052),
and a formula one member writes runs in every reader's browser.

**Decision:** a formula is a text kept in its property. Each reader's browser works it out over the rows it was sent,
as it does filters (D-052), and puts the result among the row's values, so filters, sorts, groups, search in the view
and a CSV read it as any value. No result is stored.

| What | The contract |
|---|---|
| Stored | the formula's text, each property in it as `prop("#<id>")` |
| Typed and shown | `prop("Name")` or a bare name; a name that two live properties bear, or that begins with `#`, is shown by its id; a typed name that no property bears, or that two bear, is refused |
| A property renamed | changes no formula |
| The language | offidia's: numbers; texts in `"…"`, `'…'`, `“…”` or `«…»`; `true`, `false`; `+ - * / % ^`; `== != < > <= >=`; `&& \|\| !` and `and or not`; `a ? b : c`; `x.f(y)` as `f(x, y)`; functions' names in any case; a bare name that is a function's is the function |
| Limits | a formula 5 000 characters and 100 deep; a text it makes 20 000 characters, a list 1 000 items, cut as they are made |
| Types | number, text, check, date, list, and the empty value `""`, which joins any type; known from the formula alone, never from the rows; two branches of different types make a text |
| Strict | arithmetic takes numbers, and a fault names `toNumber` for a text, `dateAdd` for a date; `and`, `or`, `not`, `if` take a check; a comparison takes two of one type |
| A property read | title, text, URL, e-mail, phone, select, status: a text; number: a number; checkbox: a check; multi-select, person, relation, created by, edited by: a list of names; date: a date; created and edited: a date with its time in the reader's zone; a formula: its own type |
| An empty value | 0 in arithmetic; a comparison with an empty side is false; two empties are equal, an empty and 0 are not |
| Dates | wall clocks, worked out on their own fields; `now()` and `today()` are the reader's; a month added to the 31st lands on the month's last day; a year past 2199 or before 1900 is empty; `day` is 1 (Monday) to 7 |
| Texts | `replace`, `replaceAll` and `contains` take plain text; no `test`; lengths and slices count characters; ordered as the reader's language orders them |
| Formulas naming formulas | worked out in the order they lean on one another; each on a ring, and each leaning on one, shows *cycle*; one leaning on a broken formula shows *broken*, naming it |
| The result in a row | under the formula's id: a number, a text, a ticked check, a date, a list as its names joined by `, `; false and empty are no value; what a row holds there itself is never read |
| Not in the language | regular expressions, a moment's milliseconds (`timestamp`, `fromTimestamp`), a row's id |
| The column | bears its result's type: it filters, sorts, groups, calculates, takes a number's format and exports as a column of that type; a faulty or blank formula is a text; nothing is typed, pasted, cleared, filled or imported into it, and a row made under a filter or in a group of it starts with nothing there |
| A setting that no longer fits | a condition, a calculation, a group or a calendar's date over a formula whose result's type has changed is left out of what acts and kept in the view: it acts again once the formula gives that type again; a board falls back to its first status or select meanwhile |
| A fault in a column | a quiet mark in its header and in each cell, its sentence as the mark's title and accessible name |
| A related database still being read | a formula reading its relation shows empty until it is read, never a fault |
| The clock | a formula reading `now()` is worked out again each minute, one reading `today()` when the day turns, and only while the tab is seen; with neither, no timer |
| A draft refused | a text that does not read, names no live property or does not check stays in the editor with its fault, and the formula stored before keeps working; the menu does not close on it; a right text is stored on leaving the field and on Ctrl+Enter |
| A locked database | its formulas are shown with their results, read only |

**Why:**
- A result stored would be a second truth to keep in step: every row rewritten whenever a value, a formula or a related
  row changes, and stale the day after for anything that reads `today()`.
- Ids in the text: a rename writes nothing, and a formula never slides to another property of the same name.
- A type known without rows: a column's operators, calculations and format stay put as rows come, go or are filtered,
  and a mistake is said while it is typed, not met in some row later.
- Plain texts: one pattern that backtracks without end, run over 10 000 rows in every reader's browser, hangs the tab of
  everyone who opens the database.
- Wall clocks: a date value is one (D-044); arithmetic through the reader's zone would move an hour across a summer time
  and give two members two answers.
- The cost: every reader works every formula out on every opening (about 80 ms for 10 000 rows and 20 formulas on a
  laptop of 2026); the server's search does not find a row by a formula's result; `now()` answers each reader's own
  clock; formulas offidia and Notion take (`"3" * 2`, `if(1, …)`) are refused until written with `toNumber` or a
  comparison; the stored text is unreadable without its properties' names.

**Rejected:**
- Worked out on the server and kept beside the values: one answer for everyone and found by search, but a write into
  every row of a database at each change, the whole language written a second time in Rust, and results stale whenever
  a related database or the day moves on.
- JavaScript run in a sandbox: the whole language for nothing, but a member's code running in every reader's tab, where
  no sandbox stops a loop, and a way out of it would act as the reader.
- Types taken from the rows, as offidia does: a column's type moves with its rows, and a filter or a calculation set on
  it breaks when the first row with a value changes.
- Names kept in the text and rewritten on a rename, as offidia does: a rename writes into every formula, a rename while
  another member edits a formula is lost, and two properties of one name are mixed.

## D-058. A row's number is given once by the server, whether a property shows it or not (2026-12-26)

**Problem:** a team names its tasks `TASK-12` and its tickets `BUG-7`: a number for each row that stays put, which a
sort, a filter or a link can use. offidia writes a number into each row's values when the *ID* property is added and
keeps the next one in the property. In Titus each row is a document of its own (D-052): adding the property would
write into up to 10 000 documents, and two members making rows at the same moment in two browsers would draw one
number twice.

**Decision:** every row has a number from the moment it comes to stand in its database, given by the server, whether a
property shows it or not. It is the row's own fact, as who made it is (D-052); the *ID* property only shows it.

| What | The contract |
|---|---|
| A row comes to stand in a database, any way there is (made, imported, moved in, copied, from a template) | takes the next number: 1, 2, 3… in the order the rows came, in the transaction that places it |
| Trashed, restored | keeps it |
| Moved out and back | has the number it had there; another database gives its own |
| Purged | its number is never given again |
| The database copied | the copies are numbered anew from 1, in the rows' own order |
| The property | type *ID* (`row_number`), with a prefix of at most 20 characters and no blank at its ends: shows `TASK-12`, or `12` with none; any number of such properties, all showing the one number |
| Written | never: computed, as *Created* is |
| Sorts, filters | by the number, with a number's operators; a value typed as `TASK-12` or `12` is read as 12 |
| Calculations | the counts, the smallest and the largest; never grouped by |
| Search in the view, a CSV | read what is shown: `TASK-12` |
| A formula | reads a number |
| A row just made and not yet answered by the server | shows no number, never a guess |

**Why:**
- The server places every row under the tree's one lock (D-052), so a number drawn there is drawn once, whoever makes
  rows at the same moment; nothing in a row's document has to be written, merged or kept in step.
- Adding, deleting or retyping the property writes nothing: the numbers are already there, as the rows' makers are.
- A number kept by the row through the trash and a move out and back is a name a team can say aloud and find again.
- The cost: every row of every database gets a number, though most databases never show one; the numbers have gaps
  where rows were purged, and a row moved to another database and back shows its old number, not the next; a database
  copied numbers its copies anew, so `TASK-12` of the copy is not the original's `TASK-12`.

**Rejected:**
- A value in each row's document, as offidia keeps it: a write into every row when the property is added, two browsers
  drawing one number, and a number that a restored version or a paste could change.
- The row's place in the order as its number: free, but it moves whenever a row is dragged, trashed or sorted, which a
  name must never do.

## D-059. A row's files are named in its values (2026-12-26)

**Problem:** a team keeps a contract's scan, a product's photos or a meeting's slides with the row they belong to, and
reads them in the table at a glance. offidia stores each file's bytes inside the value, in its one HTML file. In Titus
a row's values live in its document (D-052), read by every view in every browser, and files are uploaded once as
assets (D-025).

**Decision:** a property of type *Files* holds a list of references: uploads by their asset, and links to files
elsewhere by their address. The bytes stay where uploads stay; the value names them.

| What | The contract |
|---|---|
| The value | `{ "files": [ { "src", "name", "type"?, "size"? } ] }`, 1 to 100 files in order; the same `src` may stand twice; none is no value |
| `src` | an upload's `asset:` and 64 lower-case hex digits, or an `http://` or `https://` address of at most 2 000 characters with no blank; never `data:`, `file:` or a relative path |
| `name` | 1 to 200 characters on one line, never blank; control characters become a space, as a title's |
| `type`, `size` | an upload's only: the media type the server answered, at most 100 characters, and its size in whole bytes from 0 |
| What the server checks | the shape alone; whether an upload stands or is this workspace's is not checked |
| Search, a CSV, a copied range | the names after `, `, a link by its address |
| Pasting text | `http(s)` addresses, each a link named by its path or its host; anything else is unreadable |
| The index | an upload a value names is a link of the row's page, as a file block's is; it goes with the value |
| A formula | reads the list of names |
| *Export…* with *Include pictures and files* | the uploads in the row's folder, its properties pointing at them; without it, at the workspace's address, as a file block's |
| Ctrl+Z | one upload, one step; the uploaded bytes stay |

**Why:**
- A reference is a few dozen bytes in a document every view reads; the bytes themselves would make each row's document
  as heavy as its files.
- An upload is the one D-025 already has: its size limit, its types served inline or as a download, its export, its
  place in the index. A link is the same list's other kind, so a file kept elsewhere needs no copy.
- The cost: a file taken off a row stays stored for good, as a block's does, since another row, a version or a copy
  may still name it; an address elsewhere can stop answering, and the cell then shows its name alone.

**Rejected:**
- Each file a block of the row's page: the table would read every row's text to draw a cell, and a file there is
  not a value a filter or a sort can read.
- Files in a table of their own on the server: a second store beside the document to keep in step through undo,
  versions, copies and offline edits (D-052 keeps all of a row in its document for this).

## D-060. A row template is a page template that names its database (2026-12-26)

**Problem:** a team makes the same kind of row again and again (a bug with its steps to reproduce, a meeting with its
agenda) and wants each to start with its values and its text filled in. offidia keeps a database's templates as
marked rows among its rows, in its one document. In Titus every row is a page of its own (D-052), and a page template
already is a page outside the tree (D-050).

**Decision:** a row template is a page template that names the database it is for. It is no row: it stands at no
parent, has no number, and is in no view, no search, no export of the rows and no calculation. Everything a page has
(the editor, co-editing, history, comments, the trash) it has.

| What | The contract |
|---|---|
| Its values | in its own document, under the database's property ids, as a row's; its page shows the properties under its title, edited the same way, save the other side of a relation (D-055) and the *ID*, which a template does not hold |
| The list | ▾ beside the bar's *New*: each template with its icon, its title and *Default*, a ⋯ of its own; *Empty row*; *New template*; with none, a sentence saying what a template is. Read again each time it opens |
| The default | one of them or none, everyone's, kept in the database's document; one that names no standing template of this database is none; set and cleared from a template's ⋯, one step of the view's Ctrl+Z |
| From the default | *New*, a table's *+ New*, a board's, a list's, a gallery's and a calendar's *+*, without asking |
| Not from the default | a paste (its rows past the last too), a CSV, a duplicate, the rows a new database starts with, *Create «title»* in a relation's picker, a row made through the API's `createRows` |
| Made | *New template*: empty, opened beside the database, its title to type. *Save as template* in a row's ⋯ and its page's ⋯: a copy of the row with the pages under it, titled as the row; the toast's *Edit* opens it |
| Used | the row has the template's icon, text, pages under it and values; **not** its title: the row starts untitled. The values the view gives (a filter's, a group's, a calendar's day) stand over the template's. The row shows at once, as an empty one does |
| Used, on the server | one transaction: the copy of the template with the pages under it (D-030's limits, links re-pointed, unlocked), placed as a row with its number (D-058), the view's values and the empty title in its first edit, made by the caller; a caller-drawn id, so a call sent again makes one row |
| Its template gone meanwhile | the row's line says so, with *Try again* and *Empty row*; the row is made empty only when asked |
| A relation in a template | the row is related to the same rows |
| A template's ⋯ | *Edit* (opened beside the database), *Duplicate*, *Set as default* or *Not the default*, *Move to trash* with *Undo* |
| A template's page | above its title: *A template of «database»…*, the name a link; the breadcrumbs lead through the database; no ☆, no *Save as template*, no blank-page hint |
| An empty row's page | the blank-page hint (D-050) offers this database's templates, not the page templates; a pick fills the text and the values the row has not; with none, no hint |
| The trash | a template restored comes back a template of its database; the trash says *Template* |
| The database trashed, purged, copied | its templates are not listed while it is in the trash; purged with it; copied with it, counted in the copy's limits, the default naming the copy's own |
| Moved under a page | an ordinary page there; under its own database, a row |
| *Page templates* (D-050) | its dialog, the blank page's hint on a page that is no row, and its list leave row templates out |
| The database's lock (D-039) | no template made, no default changed; using one works, as adding a row does |
| Export | a database's export, and a page's with its sub-pages, leaves them out: they stand under no page |

**Why:**
- A page template already is everything a row template needs: an editor for the text, live co-editing, history,
  comments, the trash, and a copy (D-030) that makes the row whole or not at all.
- `template_of` names the database instead of the template standing under it, so no reader of a database's rows
  (views, counts, calculations, numbers, the CSV, relations, the export) has to know of templates; they are not there.
- The default is the team's, kept beside the views in the database's document, so a member's change reaches everyone
  at once and Ctrl+Z takes it back as it takes back a view's change.
- A row made from a template shows at once and waits for the server as any new row does, so a template costs no wait
  before typing; its title is left empty because a template's title is its name, not the row's.
- The cost: a template is found only through the list, its page and the trash; the list is not told when another
  member makes, renames or trashes a template, and shows it at its next opening; a row from a template is a copy on the
  server, slower to land than an empty row; a template saved from a row does not follow the row.

**Rejected:**
- offidia's marked row among the rows: every reader of rows would have to skip it, and one that forgot would count,
  number, export or relate a template as a row.
- The values and the blocks kept in the database's document: a second editor and a second history for what a page
  already is, and a database's document, read by every view in every browser, growing with each template.
- A template as a child page of the database: it would stand among the rows wherever rows are read by their parent.

## D-061. A rollup is worked out in each reader's browser from the related rows it has read (2026-12-26, amended 2026-12-27)

**Problem:** a project's row should say what its tasks come to: how many, how many done, the sum of their hours, the
latest due date, their people. offidia works a rollup out over its one document, any property of any related row at
hand. In Titus the related rows are another database's documents (D-052), read beside the database only for its
relations (D-055), and a result one member's browser stored would be stale the moment a task changed in another's.

**Decision:** a rollup names a relation of its database, a property of the related database and what to work out; each
reader's browser works it out over the related rows it has already read for the relation, as it works a formula out
(D-057), and stores nothing.

| What | The contract |
|---|---|
| The property | type `rollup`; `relation`: a relation of this database, an other side (D-055) included; `of`: a property of the related database, or its title; `calc`. Any may be missing or name nothing: the column then says what to choose, or what is gone |
| What it works out | *Show original* (none stored, or one unknown: this), *Show unique values*, every calculation of a column, and *Percent done* (a status in its *done* group, a ticked checkbox); each offered only for a type it means something for, as a column's calculations are |
| The result | a count, a share, a sum, a mean, a median, the smallest, the largest, a spread or the days between: a number, a share in percent; the earliest or latest day: a date; *Show* over options: those options as a multi-select's, each once, in the related names and colours; over people: people; over files: files; over a relation: the related rows' rows, each once, as a relation's cell shows them; over anything else: a text joined by `, `, cut at a text's limit |
| Nothing related | a count is 0; a share, a sum, a mean, a day is no value |
| Counted over | the related rows this member sees: those in the trash or moved out are not |
| Over a formula, a rollup or a relation of the related database | every one offered, an other side included; worked out there first, in that database's own order (relations, rollups, formulas), only what the property read needs |
| The databases further away | those such a property needs are read as the related one is, only while a rollup here reads them, at most three databases away from this one; past that a fault says so in words |
| A ring | a rollup that comes back to itself through any databases, and one leaning on such a ring: a fault in its header and cells, never a hang; over a relation of its database to itself, the rollup is not offered itself |
| The column | bears its result's type, marked computed: filters, sorts, groups, calculations, a calendar, a CSV, a number's format and formulas read it as a column of that type; nothing is typed, pasted, imported or written into it |
| In *Export…* | worked out at the export's moment over the databases the export reads once each, as far as the app reads them; a fault an empty cell (D-037) |
| A setting that no longer fits | as a formula's (D-057): left out of what acts, kept in the view |
| Order | relations, then rollups, then formulas: a formula may read a rollup; a rollup reads the related rows as they stand in their database |
| The related database being read, or one further away | empty, no fault, and a formula reading the rollup waits with it; one that cannot be read: its fault |
| Its relation or property deleted or retyped | a quiet mark in the header and the cells with the sentence; *Undo* brings it back |
| A locked database | shown, its choices read only |
| Made | in the browser, from the menu; neither the server's new database nor an import makes one |
| A copy | nothing to re-point: a copy keeps the ids of the properties a rollup names, and a relation to a database copied with it names the copy (D-055) |

**Why:**
- The related rows are in the reader's browser already for the relation's cells and filters (D-055): working a rollup
  out there reads nothing more from the server.
- A result stored would be a second truth to keep in step: every project's row rewritten each time a task's hours
  change, by whoever changed them, in a document they may not be allowed to write.
- A typed column: a share is filtered as a number, options are grouped as pills, people are found by name; a text of
  everything would filter and sort as letters.
- One pass over a database reads each related row's value once, through an index by id, and a cell typed works out its
  one row: about 80 ms for 10 000 rows each with three related rows of another 10 000, and two rollups, on a laptop of
  2026, and under a millisecond for a cell typed. A rollup of a rollup works the database between out once a pass,
  only for what it reads: about 45 ms for 10 000 rows each with three related rows of another 10 000, each with three
  of a third 10 000.
- What a rollup reads further is worked out by the same order the related database's own page uses, so a value there
  reads the same in both places; reading only what a rollup needs keeps a database's opening from reading every
  database its neighbours name.
- Three databases away is as far as a team's chains go (a client's projects' tasks' hours); each one more is one more
  database read whole on opening, and a ring through several databases is caught by name, not by running out.
- The cost: a rollup is only as fresh as what this browser has read of the related database, and shows nothing until it
  is read; the server's search does not find a row by a rollup; every reader works every rollup out on every opening;
  a database three away is read whole for one rollup, up to 10 000 rows each.

**Rejected:**
- Worked out by the server and stored beside the values: one answer for everyone and found by search, but a write into
  every row naming a task each time the task changes, and every restore, copy and lock of either side made to know of
  it (the cost D-055 refused for relations).
- No rollup of a rollup, as at first: a team's chains of databases (a client's projects' tasks) could not be summed up,
  and a formula reading relations there was a fault.
- No limit of distance: one opening could read a whole workspace through a chain of relations, and only a ring's
  detection would stop it.

## D-062. A gallery's card previews its row's page, read by the server for the cards drawn (2026-12-26)

**Problem:** products, places, designs and people are read by their picture: a team wants its rows as cards, each with
a picture or a few lines of its page. offidia draws a card from the row's blocks, which it holds in its one document.
In Titus each row's page is a document of its own (D-052), and a view is drawn from the copies of the rows' values
alone: no browser holds the rows' pages.

**Decision:** a view of kind *Gallery* lays its rows as cards. What a card previews of its page is read by the server
from the row's document when the card is drawn; nothing of it is kept in the rows.

| What | The contract |
|---|---|
| The kind | *Gallery*, among a view's layouts, the slash menu's *Database* rows, and a new database's shapes, which starts as a list: three empty rows |
| The preview, in the view's settings | *Page cover and content* (the default): the page's own; a files property, or a rollup showing files (D-061): its first picture, a link's or an upload's; *None*: cards without a preview. A property deleted or no longer files reads as the default |
| The card size | *Small*, *Medium* (the default), *Large*: offidia's sizes; as many cards a line as fit, one when two do not |
| The page's own preview | its cover as its page shows it, its position kept; else its first picture block's picture; else its first four texts as small text, at most 300 characters; else an empty box |
| A picture | an upload or an `http(s)` address; a picture pasted into a page as `data:` is no preview |
| A picture that does not load | the page's text in its place, or the empty box; never a broken picture |
| The card | the title with its icon, then the properties shown that hold something, as a board's card; the files property used as the preview is not repeated |
| What a card does | opens, ticks, has its ⋯, and is grouped, folded, dragged and refused as a list's row; *+ New* is the last card of each group, or of all |
| Many rows | only the lines of cards near the window are drawn, and only their previews are read, at most 100 a request |
| A preview read | shown at once as the empty box, never waited for; read again once its row's last edit moves, the old one shown meanwhile; a failed read shows the box and is tried again with the next cards drawn |
| A page changed in this tab | its cover, or its blocks, changed in the side panel or on its page: its card's preview is read again once the server has stored the change, at most one request a change stored, never polled; a title changed alone reads none |
| A locked database, one in the trash, a phone | as the other views |

**Why:**
- A page's cover, pictures and text live in its document only (D-008), and a card needs just a few of them: reading them
  for the cards drawn costs a few documents a scroll, never ten thousand.
- The document stays the only truth (D-052): a preview read when asked never falls out of step with the page.
- A member who changes a cover looks at the card next: waiting for search to read the edit and for the rows to be read
  again showed the old cover just then. The change's `Stored` is the moment the server can answer it, and the one
  request it costs is the member's own.
- The cost: each request of 100 previews replays 100 histories (about 0.1 s on the test database, more once a history
  is sealed into the object store); the same previews are read again in every tab that opens the gallery. What still
  shows late: another member's change, and one made in another tab of the same member, which follow the row's last
  edit as search reads it and reach a view with its rows; any change of the blocks asks again, though most change no
  preview.

**Rejected:**
- Each row's document opened in the browser: a socket and a whole history a card, and a gallery of a thousand rows
  would open a thousand pages to show twenty.
- A preview column in PostgreSQL beside the copy of the values: every edit of every page would write it, for the few
  databases shown as galleries, and it is a second truth beside the document (D-052).

## D-063. A timeline draws each row as a bar over a scale of time, the scale each member's own (2026-12-26)

**Problem:** plans, releases and campaigns are read by when they start and how long they last. A calendar shows a
month at a time and a range as a bar a week; a team planning a quarter wants every row on one line, side by side, and
to move or stretch it by hand. offidia has such a view, its timeline.

**Decision:** a view of kind *Timeline* draws each row on a line of its own, as a bar from its date to its end, beside
a table at the left.

| What | The contract |
|---|---|
| The kind | *Timeline*, among a view's layouts, the slash menu's *Database* rows, and a new database's shapes, which starts as a calendar does |
| In the view's settings | *Timeline by*: a date property, as a calendar's; *End date*: another date property, or none; *Scale*: day, week, month (the default), quarter, year; *Table on the left*, on by default, and in the property list a mark for each property with a column there; the title always has one |
| A row's days | from its date to the date's own end, else to the end property's day, else that day alone; an end before the start reads as the start alone; times never move a bar's edges |
| The scale over the view | offidia's five, with its pixels a day; the buttons there change what this member sees, kept in this browser for the view; *Scale* in the settings is what everyone sees who chose none |
| The span drawn | every row's days and today, with the scale's room on both sides, within offidia's cap; ‹ › move by most of the width and lengthen the span; *Today* centres it. The place looked at stays through a redraw, a change of scale (its middle stays) and a peer's edit |
| A bar | its icon and title, written right of it when it does not fit; its group's colour; its tooltip the title and the days |
| A bar moved | its middle dragged moves it, an edge stretches it, the days said on it; Escape, or letting go where it was, writes nothing; Alt+← → moves it a day, Alt+Shift+← → its end. Written as offidia writes it: times kept, a range kept a range, a single day stretched a range, or its end in the end property when there is one; both cells one step of Ctrl+Z |
| A worked-out date | a formula's, a rollup's, the times of making and editing, or an end read from one: the bar stands still, dashed, and says why |
| A row without a date | its line is empty, and a press there sets that day; such rows are counted under the view |
| *+ New* | under the rows or each group: at the left, a row on today; in the track, on the day under the pointer, a ghost showing where |
| Rows | grouped, folded, filtered, sorted and searched as a list's; nothing is ticked, nor dragged up or down; nested as a table is (D-064) |
| Many rows | lines of one height, only those near the window drawn; the scale's labels only near the window too |
| A locked database, one in the trash, a phone, print | as a calendar; on a phone the table at the left is the title alone, narrow |
| Dependencies | arrows from a bar's end to what waits for it, a dot at a bar's end to link, a press on an arrow to unlink; *Show arrows* in the settings (D-065) |

**Why:**
- The scale is each member's own: one member zooming out to see the year would zoom the whole team's view under
  them, as a calendar's month would turn (D-053). The settings still hold a scale, so a view made for a quarter opens
  at its quarter for whoever has not chosen.
- The columns at the left are chosen apart from the properties a view shows: a timeline's room is for the time, and a
  table of every shown property would leave none; a board's or a list's choice of shown properties keeps its meaning
  when the view changes kind. offidia does the same.
- A bar moved writes what offidia writes, so a range and its times survive a drag, and a date and its end move
  together as one undo.
- The cost: the place looked at and the scale chosen are kept per tab and per browser, so a member on another machine
  starts again from the view's scale and today; a timeline holding years by day draws a wide track, and only its labels
  near the window are drawn.

**Rejected:**
- The scale stored in the view alone, as offidia's buttons store it: one member's zoom is another's surprise.
- The view's shown properties as the table's columns: a table of every property pushes the bars off the screen.
- Bars that move between rows to change a group: a press would both move the time and the group, and the group is
  changed from the row's panel as everywhere else.

## D-064. Sub-items are a relation of a database to itself that carries the role of parent (2026-12-26)

**Problem:** a task is broken into smaller ones, and a team wants to see and move them as a tree in their table: a
row's sub-items under it, folded or open, how many are done. Notion and offidia both keep this; Titus had relations to
oneself already (D-055), but nothing read one of them as a tree.

**Decision:** sub-items are turned on in a view's settings, over a relation of the database to itself, which then takes
the role of parent: its value names a row's parent, its other side lists the sub-items.

| What | The contract |
|---|---|
| Turned on | *Sub-items* in the view's settings: a new pair, *Parent item* and *Sub-items*, hidden in every view; or over a relation to itself that stands; one step of Ctrl+Z |
| Turned off | the properties kept, the role gone; or the pair deleted, as deleting a property is, with *Undo* |
| The role | acts while the property stands, is a relation, holds its value and names its own database; two such: the first in order; a relation that waits for rows (D-065) never takes it, and one relation never holds both roles |
| A row's parent | the first row its value names that stands and is not itself; written, one row or none; in a loop the row with the least id has none |
| Never a row's parent | the row itself and what stands under it: refused by the picker, a drop and a paste, on its other side too; a row chosen there as a sub-item moves, its old parent let go |
| A parent trashed or moved out | its sub-items stand at the top level; their value is kept |
| How a view shows them | *Nested* (the default), *Parent items only* (counts, calculations, CSV, the panel's next and previous too), *Flat* |
| Nested | in a table, a list and a timeline: indented, a toggle, siblings in the view's order; folded at first, open or folded for each member, kept in the browser per view; *Expand all* and *Collapse all*; words in the search box open everything |
| A sub-item whose parent the filter hides | its parents drawn dimmed above it, saying why; they are not counted, ticked, copied, calculated or exported; a grouped view brings in no parent, a sub-item whose parent is in another group stands at its group's top |
| Counts and calculations | over every row the filter keeps, folded ones included |
| A board, a gallery, a calendar | every row; a card says `↳ 2/5` with a bar of the share done: done by the first status's *Done* group, else the first checkbox; with neither, the count alone |
| *+ New sub-item* | under an open parent's sub-items and in a row's menu: made after the last sibling with the filter's values and the default template, the parent opened, its title to type |
| Dragged | onto a row's middle: under it, which opens; near its edge: beside it at its level, placed when no sort stands; below the last row: the top level; never onto itself or what stands under it; grouped, the group's value written too; place and parent one step |
| Keys on a title | Alt+→ and Alt+← open and fold; Alt+Shift+→ moves the row under the row above at its level, Alt+Shift+← out to its parent's level, after its parent; arrows walk what is drawn |
| In a timeline | the title at its depth in the table at the left, or, without that table, the toggle in the track's corner; *+ New sub-item* makes a row on today, or on the day pressed in its track; a dimmed parent's bar is drawn and never moved by hand; Alt+← → on the track still move the bar; rows are not dragged into one another, and no arrow of a dependency (D-065) runs to a row folded away |
| Ticks | only what is drawn; a parent ticked is one row; *Move to trash* on a parent leaves its sub-items at the top level and says how many |
| A row duplicated | keeps its parent |
| A row's page | its parents as a path, its sub-items with `3/5 done (60%)`, each a link marked done or not, *+ Add sub-item*, which opens the new row in the side panel when this one stands there, else as its page; from the rows read for its relations, nothing read twice |
| *Progress* | a rollup over *Sub-items* of the share done; a checkbox *Done* made when nothing says done; offered while the other side stands and no such rollup exists |
| A locked database | parents change; the role, the pair and how a view shows them do not |

**Why:**
- One side held (D-055): the parent is one value in the child's own document, so moving a row writes one row, and the
  sub-items are read backwards, never kept twice.
- The role on the property, not a kind of its own: a relation a team already keeps can become the tree, and turning it
  off loses no value.
- Folding is each member's own, as folded groups are: one member opening a branch does not open it under the team.
- The cost: the tree is worked out in every reader's browser at each change of the rows, about a millisecond for ten
  thousand; a parent hidden by the filter is drawn though it does not match, which a reader has to learn; keys and drag
  have one more meaning in a table and a list.

**Rejected:**
- A list of children kept in the parent: every move would write two rows, and a row in two lists would need repair.
- The tree of pages (D-052): rows are already pages under their database; nesting their pages would move them out of it.
- offidia's setting kept beside the properties: a role on the relation travels with it through a copy and a CSV of the
  database, and one place says whether sub-items are on.

## D-065. A row waits for others over a relation to itself that carries the role `blocked_by` (2026-12-26)

**Problem:** a plan's steps wait for one another: the launch waits for the review, the review for the draft. A team
wants to see what waits for what, which rows are blocked now, and the later steps to move when an earlier one slips,
without moving each by hand. offidia keeps such dependencies, drawn as arrows on its timeline; Titus had relations to
oneself (D-055) and the role of parent (D-064), but nothing read a relation as an order in time.

**Decision:** dependencies are turned on in a view's settings, over a relation of the database to itself which then
takes the role `blocked_by`: its value names the rows a row waits for, its other side the rows waiting for it. How rows
move is kept on the same relation.

| What | The contract |
|---|---|
| Turned on | *Dependencies* in the view's settings: a new pair, *Blocked by* and *Blocking*, hidden in every view; or over a relation to itself that stands and carries no role; one step of Ctrl+Z |
| Turned off | the properties kept, the role and its settings gone; or the pair deleted, as deleting a property is, with *Undo* |
| The role | as the parent's (D-064): the first of two in order acts; one relation never holds both roles |
| Settings, on the relation | *When dates change*: move a row only when it would overlap (the default), keep the gap, or never; *Skip weekends*; *Dates that move*: a date property, or automatic |
| Automatic dates | the date of the first timeline among the database's own views, with its end date; else the first date property; a worked-out date moves nothing |
| A loop | never made: the pickers of both sides do not offer a row that would close one; a paste or the dot that would is refused in words; one that already stands harms nothing, every walk ends |
| Blocked | a row not done that names a row standing and not done; done as D-064 says; with nothing that says done, no row is blocked. A mark beside the title in every layout, its tooltip naming the rows; on a row's page a *Blocked by* line with links |
| When rows move | when this member, in a view, changes rows' days (a bar, a cell, a paste, *Set a property*, Delete) or links rows: in the same Ctrl+Z step, a message saying how many |
| When they do not | on undo or redo; for a row made, copied or imported; from a row's own page; for a peer's edit |
| How they move | as offidia's cascade: under *overlap* a row starting before what it waits for ends starts the day after; under *gap* it moves by as many days, never overlapping; in link order; rows the act wrote stay as written; a new link moves only the row newly linked and what waits for it; with *Skip weekends* a row never starts on a Saturday or Sunday and keeps its working days; times kept; rows the filter hides move too, a row in the trash does not |
| Many rows | a chain of 500 rows is one step; a refusal is said as any act on many rows is (D-053) |
| On a timeline | an arrow from a bar's end to the start of what waits for it, bent as offidia bends it; red, dashed and said when the follower starts before its predecessor ends; drawn to the window's edge when one end is outside; it follows a dragged bar, the followers moving once it is let go; drawn by the view's own days though another date moves. *Show arrows* in the settings, on by default |
| Linked by hand | a dot at a bar's right end, on hover and focus, dragged onto another row's line, which is marked; Escape cancels. A press on an arrow unlinks, with *Undo*. From the keyboard, *Blocked by…* in a row's menu opens the relation's picker, in every layout |
| A locked database | links and dates change; the role and its settings do not |

**Why:**
- The settings live on the relation, as the role does: they travel with it, and one place says whether dependencies
  are on and how they behave. offidia keeps them beside the properties as a setting of the database.
- The browser that acted moves the rows: the server knows nothing of a plan, and the act and what follows from it are
  one step of that member's Ctrl+Z, said once.
- The cost: a chain is one edit per row it moves, each its own write (D-052); a date changed on a row's own page moves
  nothing, since a page has no view to read the plan from.

**Rejected:**
- The server moving the rows: two members' acts would race it, and it would write rows under nobody's hand, with no
  undo of anyone's to take them back.

## D-066. A chart counts or adds up the rows a view passes by one property, drawn by Titus itself (2026-12-26)

**Problem:** a team reads its database by its figures as much as by its rows: how many tasks stand in each status, the
hours each area takes, how the work done grows by week. A board counts its columns, but compares nothing at a glance;
offidia has a chart view for it.

**Decision:** a view of kind *Chart* draws the rows its filter and the search pass, counted or worked out by one
property, as vertical bars (the default), horizontal bars, a line or a donut.

| What | The contract |
|---|---|
| The kind | *Chart*, among a view's layouts, the slash menu's *Database* rows, and a new database's shapes, which starts as a board does, with a *Status* and no row |
| Its settings | in the view's settings, offidia's: the kind; the property counted by (the first status, else the first with options, else the first but the title), a date by day, week, month (the default) or year, a status by its group or its options; *Count* or a number property worked out as sum (the default), average, min or max; a second property splitting each bar, none on a donut; the order: the property's own, by figure or by name, each way; *Omit empty values*; the palette (option colours where they have any, the chart's eight, or shades of one colour); the height; the legend, the values and the grid, each shown by default |
| Stored | each setting its own key in the view's `chart`, absent for its default, so two members changing two settings keep both; a setting that does not read, or names a property gone, reads as its default |
| Added up | a row with several options, people or related rows stands in each; a row without a value in *No …*, last; a row without the number in nothing but a count; a formula or a rollup as what it reads as; a stacked count or sum is the sum of its parts, an average, min or max the figure of its rows |
| Many series or slices | past eight, the smallest fold into *Other*, grey; too many categories for the width, bars scroll sideways, none dropped |
| A mark | hover or focus says the category, the series, the figure and a stack's total; a press, Enter or Space lists its rows, each opening as rows open everywhere, the panel's previous and next walking that list |
| From the keyboard | the plot one Tab stop, ← → ↑ ↓, Home and End walking the marks, each named for a screen reader |
| *Show as table* | in the view's bar, the figures as a table in place of the plot; the member's own, never kept |
| Nothing to draw | no row, no property to count by, no row holding a value: said in words, with what to set; a related database still read is waited for, as a rollup waits |
| Sorts, grouping, columns, ticks | not shown for a chart, and what is stored stays for the view's other kinds; *+ New* in the bar makes a row and opens it |
| A locked database, one in the trash, print, a page's block | as other views; a phone narrows the plot and keeps the figures |
| CSV | the view's export goes on writing its rows |

**Why:**
- A chart of our own, in SVG: four shapes and offidia's rules are a few hundred lines worked out apart from the drawing,
  in the theme's colours light and dark, and reachable from the keyboard as every other view is.
- One Tab stop with arrows rather than offidia's stop a mark: a chart of a hundred bars would stand a hundred presses
  between the bar above and the page.
- The figures as a table: what a screen reader reads, and what a member copies.
- The cost: the figures are worked out in each reader's browser at each change of the rows, about five milliseconds for
  ten thousand rows of two properties; a chart's look is offidia's four shapes, no more.

**Rejected:**
- A charting library: its size, for four shapes, and its own colours, keys and words to bend to ours.
- The settings stored as one value: two members changing two settings at once would lose one.
- Categories past a limit dropped: a chart that leaves rows out unsaid misreads the figures.

## D-069. An automation is run by the browser of the member who acted, in the same step as the act (2026-12-26)

**Problem:** a team wants a row to fill itself in: a task closed gets its day of closing, a bug moved to *Review* is
ticked for testing, a new row starts as *Not started* and assigned to whoever made it. offidia has such automations,
run in its one browser over its one document. In Titus each row is a document of its own written by many browsers
(D-052), and nothing on the server reads a row's values to act on them.

**Decision:** an automation says *when a row is added, or a property of it changes (to a value), set these of its
properties*. It is kept in the database's document and run by the browser of the member whose act sets it off, as part
of that act.

| What | The contract |
|---|---|
| Stored | the database's document, root map `automations`, an entry each, ordered and deleted as views are: its name, *off*, what sets it off, and a map of sets by property, so two members setting two properties of one automation keep both. At most 50, 20 sets each |
| Set off by | a row added (*+ New*, *New sub-item*, a template, the form), or a change of one property, the title too, to any value or, for a status, a select or a checkbox, to one value it was not before |
| What it sets | a select, a status, a multi-select (several options), a checkbox, a date (a day, or *Today*), a person (members, or *Whoever acted*), a text, a number, a URL, an e-mail, a phone, or empties it; never the title, a relation, files or a worked-out property |
| Whose acts | this member's: a cell, a paste, *Set a property*, a card or a row dragged into a group, a date dragged, a value on the row's own page, a row made. Never a CSV, an import, a copy, another member's edit, undo or redo, what another automation wrote, nor the rows a paste lays past the last |
| One step | the act and what the automations write are one step of Ctrl+Z; a new row is made with their values, over the filter's, the template's and the form's; on a row's page they are written in the same transaction as the value |
| Several | in their order, a later one's write of a property standing; none sees what another wrote |
| At fault | a property gone, retyped or worked out, or an option gone: the automation stays, says why in words, and does nothing until mended |
| A locked database | automations go on acting; none is made or changed |
| A copy of the database | carries them, and they act on the copy's properties and options, whose ids it keeps |

**Why:**
- The member's browser already holds the row, its values and the database when it acts; the automation's writes go
  with the act, so one Ctrl+Z takes both back and nothing on the server has to read, decide and write a second time.
- Faults are kept rather than dropped, as views keep what they point at (D-052): deleting a property and pressing
  *Undo* brings its automations back acting.
- An automation sets nothing off: a ring of two automations would otherwise run without end, in several browsers at once.
- The cost: an automation acts only where a browser of this version acts. A row changed by a peer whose browser has
  none, by an import, or by a restored version is not followed; a member's change made offline is followed when it is
  made, with that member's day as *Today*.

**Rejected:**
- A server that runs automations after each stored edit: every edit of every row read again on the server, a second
  writer of the row's document beside its member, a write named after nobody, and an undo that cannot take it back.
- Automations kept as one value: two members changing two parts of one automation at once would lose one's.

## D-067. A form asks a database's questions and makes a row of each set of answers (2026-12-26)

**Problem:** a team gathers requests, bug reports or sign-ups into a database, and the one filling them in should not
need to know its columns: a few questions in order, some required, and a row made of the answers. Notion and offidia
both keep a form as a view of the database.

**Decision:** a view of kind *Form* asks questions, each a property of the database, and each submission makes a row.
What it asks is stored in the view; the answers are the member's own until submitted.

| What | The contract |
|---|---|
| The kind | *Form*, among a view's layouts, the slash menu's *Database* rows and a new database's shapes, which starts with no row |
| What is stored | the form's title and description, and its questions in order, each kept on its own under the property it asks: its own words (empty: the property's name), a note, *Required* |
| No question stored | every property a member may fill, in the properties' order, the title required; the first change writes them all |
| What may be asked | the title and every property a member writes; never a formula, a rollup, a time, a maker, the ID or the other side of a relation |
| A property gone, retyped to one nobody fills, or worked out | not asked; its question stays stored and is asked again once the property is back |
| The modes | *Edit form* and *Fill in*, each member's own in a tab; *Fill in* first once the form was saved with its questions; a locked database, or a member who may not edit it, *Fill in* alone |
| *Edit form* | the title, the description, the questions dragged or moved by ↑ and ↓ on the grip, *Required*, taken off (the property stays); *+ Add question*: a property not asked, or a new one with its menu opened; a press on a property's name opens its menu; each change one step of Ctrl+Z |
| *Fill in* | a field a property's kind: lines, a text, options as buttons, a checkbox, the pickers of a cell for people, dates and related rows, files dropped or picked |
| Checked at *Submit* | a required answer missing, a required checkbox unticked, a number or a text that does not read: said at its question, the first focused, nothing sent |
| *Submit* | one row with the answers, through the same path as *New*; the default template fills what is left unanswered; a filter's values are not written; the automations of a row added run, and what they set stands over an answer (D-069) |
| Submitted | *Fill in again* and *Open the row*; the answers stay on the screen until the server took the row; refused, they stand as typed with the reason and *Try again*, which sends that same row, never a second |
| The draft | each member's own, kept by the browser for the form until submitted or cleared; files are not in it, and a reload that dropped some says how many |
| Files | held by the page until the row stands, then uploaded into its cell as a drop is (D-059) |
| Full screen | a dialog over the page; Escape closes it, the draft kept |
| The bar | *N responses*, the database's rows; no filter, sort, search, columns, groups or ticks |
| *Required* | asks only this form; a row made another way is not checked by it |
| A public form | not built: a form is filled in by members, in the workspace |

**Why:**
- A form is a view (D-053): its questions travel with the database, a copy and an export, and need no table of their own.
- Each question on its own, as a view's columns are: two members wording two questions at once both stand. The cost:
  two members making the first change of a form's default questions at the same time conflict, as two first column
  widths do, and one change is lost.
- The answers a draft until submitted, never a half-made row: an abandoned form leaves nothing in the database, and a
  row is counted as a response only once it stands.
- The row made through the path of *New*: a refusal, a retry and the default template behave as everywhere else, and a
  retry sends the same row id, so a row the server made after all is never made twice.
- The cost: a draft lives in one browser only; a file must be picked again after a reload.

**Rejected:**
- Questions kept as one list in the view: a member moving a question and another wording one would overwrite each other.
- A row made at the first answer and filled as the member types: the database would collect half-filled rows, and every
  view would show them.
- A public form for people outside the workspace: it needs a door without an account, its own limits and its own abuse
  defences; members only until a team asks for it.

## D-068. A feed shows the rows as posts, each with its page's text read only (2026-12-26)

**Problem:** a team's news, a changelog, meeting notes or a blog live as rows whose pages hold the text. A table or a
gallery shows their titles and a few lines; the team wants to read them one after another without opening each.
offidia keeps a feed view that draws each row's blocks under its title.

**Decision:** a view of kind *Feed* lays its rows one under another as cards: the title with its icon, the properties
shown that hold something, then the page's text drawn read only, read for the cards near the window.

| What | The contract |
|---|---|
| The kind | *Feed*, among a view's layouts, the slash menu's *Database* rows and a new database's shapes, which starts as a list: three empty rows |
| A card | the icon and title, each shown property holding something with its name, then the page's text, cut at 420px with a fade when it holds more |
| *Show page content* | in the view's settings, on by default; off, the cards show no text and no page is read |
| The text | the page's newest stored edit, as the history and the trash read a page, drawn by the same read-only editor without its cover, icon, title or tags: no socket, no room |
| What is drawn of it | the first 60 blocks; a database, an embed or a video inside stands as a line with its name; a page with no text draws nothing |
| When it is read | while its card is within 600px of the window, at most three pages at once; kept by the row's last edit, read again once that moves, the old text shown meanwhile |
| A text not read yet | its place keeps the height it last took, or a short one; the cards above the reader do not move what is being read |
| A text that cannot be read | said on the card, with *Try again* |
| Inside the text | only links take the focus, and a press follows them; the blocks' ids are not the page's, so the page around a feed shown in a block finds none of them in its search, its comments or its selection |
| A press elsewhere on a card, Enter | opens its row; the ⋯, the menu key or Shift+F10 opens its menu |
| Grouped, folded, filters, sorts, search, *+ New*, ticks | as a gallery's |
| Moved | by the grip, or ↑ and ↓ on it, within its group, where no sort stands |
| Printed | the texts drawn whole, not cut |
| A locked database, one in the trash | as the other views |

**Why:**
- Each row's page is a document of its own (D-052): reading only the cards near the window costs a few reads a scroll,
  never a whole database's pages.
- The text drawn by the editor that draws a version: a post looks as its page does, and no second renderer of blocks
  has to follow every block type.
- The newest stored edit, not the live room: a feed of fifty posts opens no socket, and a text being typed shows once it
  is stored.
- The cost: each card read replays its page's history, as a version's preview does; a text edited shows only once its
  row's last edit moves; a long feed keeps every text read while the view stands.

**Rejected:**
- Each card joining its page's room: a socket and a whole history a card, for text nobody edits there.
- The text kept beside the row's values for the feed: a second truth beside the document (D-052), written at every edit
  of every page for the few databases shown as feeds.
- Every card's text read at once: a feed of a thousand rows would read a thousand pages to show five.

## D-070. A database lays out its rows' pages, each property keeping its own place (2026-12-26)

**Problem:** a row with thirty properties buries its text under them, and the few a team reads first (the status, who
owns it, the date) stand among the rest. offidia lets a database lay out its rows' pages: some pinned under the title,
the others in groups that fold, some hidden, at the side of a wide page. It keeps that as one value of its one
document.

**Decision:** the layout is the database's, for every row and every template of it, and is kept where two members
arranging at once cannot lose each other's: a property's place on the property itself.

| What | The contract |
|---|---|
| Stored | on each property's entry its group (pinned, a section, or none for the first group), its order there, and whether it hides when empty or always; the sections in a root map of their own, at most 30; four switches beside the default row template: the pinned's names, the properties' icons, at the side, full width. What is malformed or names what is gone reads as the default |
| Pinned | at most 15, in a line under the title, their names above their values unless switched off |
| Hidden | *N more properties* at the group's foot opens them, for this member while the page stands |
| Sections | in the order wanted: moved by a grip or by ↑ and ↓ among the sections, their properties with them, one step of undo, the section's own order key alone written, so a section another member adds meanwhile stands; folded by a press on their name, each member's own, kept in this browser; one deleted lets its properties stand in the first group, and its *Undo* brings them back to it |
| At the side | on a page 1000 px wide or more, the groups at the text's right, folded away by a button that comes back under the title; narrower, in the panel beside a view, in print, or where the page's right is taken, under the title |
| Full width | every row's page of the database; a page's own setting still widens it |
| Changed | *Layout* beside *Add a property* on a row's page and in the database's settings; each change at once, one step of the database's undo; *Hide on rows' pages* in a property's menu there too |
| A locked database | shows its layout, and offers no change |

**Why:**
- The place on the property itself: moving one property writes that property alone, so two members moving two keep
  both, and a property deleted and brought back by *Undo* comes back where it stood.
- An order of its own per group, apart from the database's order of properties: arranging a row's page does not move a
  table's columns, and the reverse.
- What is not stored reads as the property's place in the database's order, so a database never laid out shows its
  rows as before, and nothing is written until a member arranges it.
- Folding is a reader's own, as folded groups and sub-items are (D-064).
- The cost: a property's entry carries three more keys every reader of properties passes over; the first move in a
  group that holds no order writes an order for the members of that group; a database laid out is read by every row's
  page as the database's document is already, no read more.

**Rejected:**
- A layout kept as one value, as offidia keeps it: two members arranging at once would lose one's.
- A layout a row: each row arranged apart is what a page's own blocks are for, and a database's rows are read alike.

## D-071. A button is pressed in the browser of the member who presses it, read whole before anything is written (2026-12-26)

**Problem:** a team wants one press to do a routine: close a task and stamp the day, log a call in another database
linked back to the contact, ask *Sure?* before archiving a project's rows, open a form's link. offidia's button property
runs its steps in its one browser over its one document. In Titus rows are documents of their own, other databases are
read only when something names them, and the server reads no row's values to act on them (D-052, D-069).

**Decision:** a button is a property that holds no value. Its steps are kept on the property and run by the browser of
the member who presses it, which reads everything the steps need first and refuses the press whole when it cannot.

| What | The contract |
|---|---|
| Stored | on the property in the database's document: a label (blank: the property's name), a colour, and a map of steps, ordered and deleted as views are, each step's sets a map by property, so two members editing two sets keep both. At most 20 steps, 20 sets each |
| Steps | *Edit properties*, *Add a row* (here or in another database), *Open a page or link* (the pressed row, a row made, a page chosen by the app's page picker, an `http(s)` or `mailto` address with `{{Property}}` filled in, in a new tab), *Ask first* (a question, its two answers), *Set the icon* |
| Whose rows | the pressed row, the row an earlier step made, the rows of one of its relations, the rows of a database passing a filter: edited in the button's editor by the view's own filter editor, with how many rows pass now, and not offered for a database that cannot be read |
| What a step sets | what an automation sets (D-069), and: a list added to, taken from or turned over; a number moved by +n or −n; a checkbox flipped; *Now*; the pressed row or a made row in a relation; a copy of another property of the same kind; a formula's result over the pressed row; a text with `{{Property}}` filled in, stored by id; the title too. Never files, a worked-out property or an other side |
| A press | refused whole, with the step and why in words, when a step is at fault or a database it needs cannot be read; past 50 rows changed it asks with the number, past 500 it is refused |
| After a question | the rest is worked out again from the rows as they stand once it is answered: what a colleague wrote meanwhile is read, not overwritten. A fault found then stops the press, says which step, and what was written before the question stays |
| Writes | the values between two questions are one step of Ctrl+Z; at most six calls at once, a refusal said once with *Try again*; rows added said with *Undo*, which trashes them; *Ask first* refused leaves the rest undone; automations and dependencies follow in the pressed row's database only |
| On a row's page | in the panel beside a view too: the row's values, its title among them, go into its document, one step of the page's Ctrl+Z with what the automations write after them; the other rows are written as the other side of a relation is from there, said with *Undo*. The databases the steps read are read when it is pressed, never as the page opens, and kept while the page stands |
| While it runs | the button is off and says so, while what it needs is read too; off on the trash's version, on a template and on a locked row, saying why |
| Never | sorted, filtered, grouped, calculated, exported to CSV, pasted into, read by a formula or a rollup; its type is not changed, nor another changed to it |
| Where | in every view, on cards and lines too, pressed by a press or by Enter and Space; a press never opens the row; its tooltip lists the steps. On a row's page never hidden as empty: it holds no value, and is not empty |
| A locked database | pressed as ever; its steps not changed |
| A copy of the database | its steps name the copy's own properties, options and this database; the databases they add to or read, the page they open, the rows a set writes and the related row a filter names are the copy's where those were copied too, as a relation's values are; what was not copied stays named |

**Why:**
- The presser's browser already holds the row, the database and what it relates to; reading the other databases the
  steps name before writing anything makes a press all or nothing, as a member expects of one press.
- Faults are kept and said rather than steps skipped: a property deleted and brought back by *Undo* brings its button
  back whole (D-052), and a button that quietly does half its work is worse than one that says it does nothing.
- One Ctrl+Z per part between questions: each question is a point the member may stop at, so what came before it stands
  on its own.
- The cost: a press acts only where a browser of this version presses. An icon set is not taken back by Ctrl+Z (a row's
  icon is its page's header, written by its own call). Rows of another database read by a filter are seen without
  their formulas' results, and so are the rows of its own database on a row's page.
- Worked out again after each question: the press reads the rows twice, but a question that stood a while never writes
  what was true before it.

**Rejected:**
- Steps run by the server: every row a press touches read again on the server, a second writer of rows beside their
  member, and an undo that cannot take its writes back.
- A press half done (offidia's: skip what finds nothing, run the rest): the member cannot tell from the outcome which
  steps acted.

## D-072. A view groups by any plain value, each setting its own, groups hidden one by one, in two levels (2026-12-27)

**Problem:** the first wave grouped by options, a checkbox, people and a date by month alone, so a team could not see
its tasks by week, its deals by size or its contacts by first letter, nor leave a group out of a board. offidia offers
all of it and keeps the settings in one value of its one document.

**Decision:** a view groups by any property but the title, files, an ID and a button, with offidia's settings.

| What | The contract |
|---|---|
| Stored | on the view, each setting under a key of its own beside the property; every hidden group a key of its own. Malformed, or no longer fitting the property, reads as the default; a view storing none groups as before |
| A date, a moment | by day, week (from the member's calendar's first day), month (the default), year, or *Relative*: last 30 days, last 7 days, yesterday, today, tomorrow, next 7 days, next 30 days, the months beyond; *today* is the view's clock |
| A number | by value, or by ranges of 1, 10, 100, 1,000 or 10,000, named in its format |
| A text, a link, an e-mail, a phone | by value, or by its first character as a reader sees one, upper case in the page's language |
| A status | by option, or by its group: to do, doing, done |
| A relation, either side | a group each related row, named by its title as it reads now; while the related database is read, or cannot be, the view says so in place of its groups |
| A formula, a rollup | by its result's type, with the same settings |
| The groups' order | the default (options' order, days forward, numbers and names up), ascending or descending; no value first |
| Hidden one by one | in the view's settings the first 60 groups with their counts and a tick each, and how many are hidden; a hidden group's rows are not shown. A change of what the groups are by drops what was hidden |
| A row moved into a group | a date keeps its time, its day of the month (cut to the month's length), in a week its weekday, a range its length; *Relative* takes offidia's day for the group; a number and a text by value, never into a range or a first letter, which refuse and say so; a status by its group takes the group's first option; a relation loses one row and gains the other. The other side of a relation and worked-out values refuse, as before |
| *+ New* in a group | starts with the group's value: a range's start, nothing for a first letter |
| Where | a board, a table, a list, a gallery, a timeline, a feed; a chart keeps its own settings |

**Groups within groups:** a view's groups may be grouped again by a second property, with the same settings.

| What | The contract |
|---|---|
| Stored | the second property and its settings under keys of their own beside the first's; the first's property is refused for it; the first level taken away, or changed to the second's property, takes the second with it in the same step |
| Where | a table, a list, a gallery: a second head under the first, folded on its own, with its own count, *+ New* starting with both values. A board: lanes across the columns, the columns' heads once at the top and kept in sight as the board scrolls, a lane's head folding it. A timeline, a feed, a chart, a calendar, a form: not offered; what is stored stays |
| The groups | in a table, a list and a gallery each group is grouped by its own rows, an option none of them holds standing empty unless *Hide empty*; a board's columns hold the same lanes in one order, and with *Hide empty* lose only the lanes no card holds |
| A row dragged or moved by the keys | takes the value of each level whose group changes, as one step of undo; a move either level refuses is refused whole and says why, as for one level. Dropped on a first-level head, it keeps its second-level group |
| Sub-items | nested within a group within as within a group |
| Large | windowed as one level: ten thousand rows in two levels draw only the lines near the window |
| CSV export | the rows in the order they show, each once |

**Why:**
- A setting a key: two members changing the unit and the order at once keep both; a group hidden is a key, so two
  members hiding two groups keep both, and a hidden group never stands in a list another member rewrites.
- One reading of a row's groups, shared by every layout and the chart, so a card lands in the group it was dropped
  into and a new row shows where it was made.
- A move never guesses: a range or a first letter names many values, and refusing in words loses nothing.
- The cost: a view carries a key a hidden group, which a change of what the groups are by deletes in its step; a
  relation's groups wait for its database to be read; a text grouped by value makes a group of every distinct text.
- The same lanes in every column keep a board straight; a table grouped so would repeat under each group every week or
  text that stands only in another.
- A board in lanes scrolls inside itself both ways, so its columns' heads stay in sight; the cost is a board no taller
  than the screen.

**Rejected:**
- The settings as one value, as offidia keeps them: two members' changes would take each other's away.
- A third level of grouping: two already show a quarter by its weeks or a team by its owners; a third would draw
  heads deeper than the rows they hold.

## D-073. A version of a row reads its values with the database as it stands; a database shown in a page exports its view (2026-12-27)

**Problem:** a change of a row's cells is a version of its page (D-052), but the history panel drew only the page's
text, so such a version showed no change at all. A version of a database showed its title and nothing of the
properties and views it changed. And a database shown in another page (D-056) went out of *Export…* (D-037) as a link
under its title, so a page built around a table of tasks exported without the tasks.

**Decision:** a version shows what it holds of a database's shape through today's database; an export writes the
block's first view as a table.

| What | The contract |
|---|---|
| A version of a row | under its title the properties it held then, read only, drawn as a row's page draws them, with today's properties, names, options and layout; nothing written, no room joined for it |
| A property deleted since | its value is not shown; one line counts such values |
| An option deleted since | read as a cell reads it now |
| Worked-out values | formulas, rollups, the ID, a page's facts, the other side of a relation: not shown, since they would be of today |
| *Show changes* | a value differing from the version before is marked as a changed block is, the old value struck beside the new; one set or cleared marked as added or removed; a list (options, people, relations, files) by what came and went; they count in the panel's number of changes |
| A version of a database | its properties (name, type, options) and its views (name, kind) as two lists, what was added, removed, renamed or retyped marked; a change of a view's own settings says *settings changed*; a property added is no change of the views; its rows are not shown, a line says each has its own history |
| The database not read (no right, offline) | the version shows its text, and one line in the properties' place with *Try again* |
| Restore | as before (D-052) |

A database shown in a page, in an export:

| What | The contract |
|---|---|
| What goes out | the title as a link, as before, and under it the table of the block's first view: its shown columns in their order, its saved filter and sorts (nobody's own, D-054), its groups as its CSV orders them, each row once; a row's title leads to its page when the export holds it, else to its address |
| At most | 1,000 rows, then a line *N more rows* leading to the database |
| Kinds of view | each as a table; a form: the link alone; a place with no view standing: its table of every property, as the block shows it |
| Where | Markdown, HTML, the archive, the PDF; a database the export holds already is read once |
| Read | with the member's rights, four reads at a time as the export's other reads; one that cannot be read is named among what the export could not read, and nothing downloads (D-037); one deleted for good leaves its link alone |
| Worked-out values | as the database's own table in an export writes them (D-037), and its filter, sorts and groups read them |
| Its CSV | beside it only when the database itself is in the export, as before |
| Read back by the import | the link as a link to the page, the table as a plain table: never a second database |
| The history, the trash, a template's preview | keep the link: today's rows under an old text would mislead |

**Why:**
- Today's database is already what a row's page reads its values with, and the values keep their own kind (D-052),
  so a value written under a property's old type still reads as that property reads it now.
- One read more per version opened, the database's newest stored edit, read as an export reads a page (D-037),
  beside the version's own two.
- Worked-out values come from other rows and other databases as they stand; shown beside an old value they would pass
  for what the row held then.
- The cost: a property renamed or retyped since shows the old value under the new name and type; a value of a property
  deleted since is only counted; a database in the trash still reads through its history, as the trash view reads a
  page; the titles of a relation's rows are read as they stand.
- The block's first view, not the database's whole table: it is what the page showed its reader, and the database's
  own export, when it is in the archive, still holds every row and its CSV.
- A database that cannot be read fails the export as a page would (D-037): a link where a table stood looks complete.
- The cost: each database shown in a page and not in the export is two reads more (its document, its rows); a view's
  sub-items mode and a member's own filter are not applied.

**Rejected:**
- The database as it was then, read from its own version of that moment: two histories to line up for each step
  through the panel, and a row's version would show properties a member can no longer find.
- A value-by-value list in place of the row's properties: a second way of drawing values, which would drift from the
  row's page.
- Every row of the database under the block: a view's filter is what the page's author chose to show.
- The link left where the database cannot be read, with a note in the dialog: the file would pass for whole once
  saved.
