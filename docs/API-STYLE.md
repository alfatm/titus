# API style

## Summary

For whoever adds an operation to `api/*.graphql` or calls Titus over HTTP. The SDL in `api/` is the single source of
truth: it generates the Rust wire types and router, the TypeScript client and its zod schemas (`rpcgen.toml` names
the outputs; `graphql-rpcgen` is pinned in `mise.toml` and `rpcgen.toml`). Generated files are never edited by hand,
and `graphql-rpcgen check` fails on a generated file the SDL no longer states.

- Every operation is a `POST` with a JSON body at `/v1/api/<domain>/<resource>[/<verb>]`.
- A path's last segment is a verb from a closed dictionary or a resource word; a new word comes here first.
- A failure is one envelope, `{errors: [{code, message, meta, instance}]}`, with lower-case codes from one registry.
- Absence of `@auth` is public; a service that needs a member says `@auth(require: session)`.

## Paths

1. **Every route is versioned.** Every `@service` carries `@version(n: 1)` and mounts at `/v1/api/...`.
2. **Segment 2 is the audience domain**: `instance` today; `assets` and `pages` and their kinds arrive with the
   uploads and the page tree. A domain is not a service: several services may mount under one domain.
3. **Resources, not screens.** A segment names a resource, never a UI concept. The resource words so far: `page`,
   `tree`, `trash`, `search`, `recent`, `favorites` (a member's list), `info`, `session`, `whoami`, `members` (the
   workspace's member list), `asset` (an uploaded file), a page's slot `place` (its parent and the sibling it
   stands behind), a page's `favorite` (its mark in the caller's list), a page's `version`, a page's `blocks`
   (written at its end by `create`), a page's `copy` (made by `create`: the page with the pages under it), a
   page's `filled` (made by `create`: a page with its content), a page's `header` (its title and icon, written by
   `set`), a page's `backlinks` (the blocks of other pages that link to it), `blocks` at the domain's root (blocks
   of any pages, named by page and id: a read), a version's slot `name` (the name a member gives a version), a
   page's `comments` (its threads, a read) and `thread` (one of them, made by `create` with its first comment), a
   thread's `comment` (made by `create`: a reply) and `resolved` (whether it is settled, written by `set`), a
   comment's `body`, `inbox` (the caller's list of what they were told), a page's `block` (one of its blocks,
   named by page and id) and a block's `mention` (a member picked in its text, made by `create`), `read` (a
   thread's, a block's or the inbox's: whether the caller has read it, written by `set`), `templates` (the
   workspace's templates with the pages under them, a read), `template` (one of them, made by `create`: a copy of
   a page, or empty), a template's `page` (an ordinary page copied from it, made by `create`), and a page's
   `content` (a template's, written into a page that holds none by `create`).
4. **Compound words are kebab-case** (`page-tree`): one case on the wire, since the router is case-sensitive.
5. **A bare resource is a read; every write carries a verb** from the dictionary below.

## Verb dictionary

`create | get | list | update | set | delete | restore`

| Verb | Means |
|---|---|
| `update` | partial: absent fields keep their value |
| `set` | one slot replaced whole; a toggle is `set` with its boolean |
| `delete` | soft: lands in the trash, where any member can put it back — or, on a `comment`, out of everyone's sight, with nothing that puts it back |
| `restore` | out of the trash again, to the same place unless the body names another; a place that is itself in the trash gives way to the top level — or, on a page's `version`, its content back as it read at that version, as one new edit that removes nothing |

`create`, `get` and `list` need no table row. A verb for something Titus has no word for — a permission set, a
machine's status — enters here first, and only when some operation actually needs it.

## An operation's input

`POST` carries a JSON body either way, declared `Content-Type: application/json`, so `{}` is the body that always
works. An empty body, or one that does not parse into the operation's input type, is `invalid_body` at `422`; a
body sent with no `Content-Type`, or one that is not JSON, is refused at `415` before anything reads it.

## Authentication

| Case | SDL |
|---|---|
| Anyone reaches it | no `@auth` at all |
| A signed-in member reaches it | `@auth(require: session)` on the service |

A service states its rule once and its operations inherit it; an operation may restate it, and a restatement
replaces the rule whole. Titus has no API tokens and no permissions: no `@scopes` enum, no `@permissions` enum.

## Errors

- `api/errors.graphql` holds the one registry, `enum ErrorCode`, and `@throws(codes: ...)` may name only a value of
  it, so codes cannot be invented per operation. Codes are lower-case on the wire.
- `invalid_body` and `internal_error` belong to every operation — the layers around a handler answer them — and no
  operation declares them; the generator refuses a registry that lacks either.
- A failure is the envelope `{errors: [{code, message, meta, instance}]}`; a refusal of the input also carries
  `source` (the field or header it is about) and `type`. What reached the logic answers `200`, a refusal included;
  a transport status is for a request that never reached it.

## Adding an operation

1. Write it in the domain's SDL file: the field, its `@query` or `@mutation`, `@rpc(path:)`, `@throws(codes:)` —
   and `@auth(require: session)` if the service does not already state it.
2. `just generate`, and commit the regenerated artifacts with the SDL.
3. Implement the method on the service's trait in `backend/crates/svc`; the generated router mounts it as soon as
   the service is merged in `svc::router`.
