# Decisions: product

## D-001. The first version is pages and blocks, without databases (2026-12-17)

**Problem:** offidia holds far more than a first version can carry; its databases alone are its largest part.

**Decision:** Owner decision. The first version ports the interface: the page tree, the blocks listed in
[PRODUCT.md](../PRODUCT.md), history, trash and search. Databases come in a later wave; the AI chat, imports,
comments and templates are not planned.

**Why:** the product is to stay small, and the editor is what the team needs first. The cost: a page cannot hold a
table of records until the next wave.

## D-002. No permissions; the maintainer works from the command line (2026-12-17)

**Problem:** someone must be able to delete history and empty the trash, and nobody else should.

**Decision:** Owner decision. Every signed-in member reads and edits every page. A page records its original author
and every edit records its author. Members sign in through OIDC. The maintainer is whoever can run the command-line
tool against the database and the object store; the web app and its API hold no operation that deletes for good.

**Why:** a role system is the feature most likely to grow, and the team does not need one. Tying deletion to
operator access needs no role, no setting and no screen. The cost: deleting anything for good takes an operator.

**Rejected:** a list of maintainers in a setting, with delete buttons in the web app: a role system in small.

## D-003. English and Russian (2026-12-17)

**Problem:** offidia ships English, Korean, Chinese and Japanese; the team reads English and Russian.

**Decision:** Owner decision. The interface is translated into English and Russian from the first screen.

**Why:** adding a translation layer to finished screens costs more than starting with one.

## D-010. Sign-in: one OIDC provider, sessions in the database (2026-12-17)

**Problem:** members need to reach the workspace without Titus holding a second set of identities and passwords,
and every request must know who is asking.

**Decision:** Members sign in through the install's one configured OIDC provider. The account is keyed by the
pair of issuer and the provider's stable subject, and its name, email and avatar are refreshed at every
sign-in; there is no linking by e-mail, because no account exists before its first sign-in. Changing the
issuer makes everyone new accounts — merging or migrating identities is the operator's job, not the
software's — and no account can ever be taken over by a matching subject from another provider. Each
successful sign-in mints a random session kept in the database as a hash, never as the token itself, and the
browser holds the token in an HttpOnly, SameSite=Lax cookie (with the host-prefixed, `Secure` names under
https). Its lifetime is one configuration value, counted from the sign-in itself rather than from the last
activity: everyone signs in again once per period, even from a page they never closed. Both ends of the
sign-in answer a page rather than a redirect, because proxies and TLS-terminating CDNs drop cookies set on
redirects. Signing out deletes the row; a sign-out another site sends (the browser says so, or names another
origin than the install's public address) is refused, so a foreign page cannot sign a member out.

**Why:** a copy of the database then hands out no live session, and sign-out truly ends one. The cost: every
guarded request reads the session store, a person who stays two lifetimes too long between visits types
their password again, and the two pages are a flicker no redirect would have cost.

**Rejected:** a signed stateless cookie — nothing to delete makes sign-out and the end of a lost device
impossible; password accounts of Titus's own — the owner chose single sign-in (D-002); linking accounts by
e-mail — there is no account to link before the first sign-in, and a provider that lets people set their own
e-mail would hand accounts to whoever types one.

## D-012. The tree orders itself with fractional keys; the trash only hides (2026-12-17)

**Problem:** members must be able to create, reorder, nest and trash pages without two of them fighting over
the numbers that order a sibling row, and without anyone losing data to a click (D-002).

**Decision:** Siblings are ordered by opaque keys the server hands out: a new page takes a key that sorts
between its neighbours' keys, so inserting never renumbers the row, and the keys order byte by byte. The web
never sends or reads an order number: a create or move says which sibling to stand behind, and the server
answers the key. Every create, move, trash and restore waits on one lock over the whole tree, and the database
refuses to hold two siblings under one key: an order bug stops at the database instead of scrambling the
row. Every mutation returns the whole page, and the web refetches the tree. A page records its creator once,
at creation, read off the session; nothing ever changes that record, and no operation consults it to allow
anything (D-002). The web never deletes a page: the trash marks the one row — who sent it and when — and the
page and its whole subtree vanish from the tree until someone restores it; a trashed page keeps its place
among its siblings, and it still reads by its id and is listed by the trash. A restore returns the page to
the place it left unless that place is itself hidden in the trash — a hidden place gives way to the top
level, because a page nobody can find reads as a page lost. Only the maintainer's command-line tool removes
rows, and it starts from the trash list (D-002).

**Why:** whole-row order would renumber the siblings on every drop, and two members dropping pages side by
side would need one another's numbers; a key needs only the two neighbours. The one lock over the tree is
what makes a key safe to hand out: two inserts into one gap would otherwise draw the same key, and two
crossing moves would otherwise each see a tree that no longer exists when they land. Its cost: tree changes
in a workspace are serial — fine at one workspace's pace — keys between the same two neighbours grow a few
characters per insert (the scheme keeps them short for ordinary use), and the web refetches the tree after a
mutation instead of splicing the answer in. A restore into a hidden place would hand back an invisible page,
so a hidden place gives way to the top level, where the restored page stands in plain sight.

**Rejected:** integer positions with a shift query (`position + 1 WHERE position > n`) — two concurrent
inserts either swap the pages or refuse one, and every move would lock the sibling row; row locks or
serializable retries — a crossing pair of moves spans rows no single row lock covers, and retries would
make an ordinary drag fail on the timing of someone else's; marking the whole subtree on a trashing — one
mark per trashed page says who and when exactly once, and hiding children is a rule of the read, not a
rewrite of every row below; deleting outright on a trash — the trash must stay reversible by any member,
and a page removed by one click is the lost data this decision exists to prevent.
