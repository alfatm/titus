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
