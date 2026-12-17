-- Users: the workspace members, one row per OIDC (issuer, subject) pair. The auth lane writes the first
-- rows; nothing here references a page yet, because pages arrive with a later migration. The pair is the
-- key, not the subject alone: the same subject from another issuer is another person, and no account can
-- ever be taken over by a matching subject.
CREATE TABLE users (
    id uuid PRIMARY KEY,
    oidc_issuer text NOT NULL,
    oidc_subject text NOT NULL,
    name text NOT NULL,
    email text,
    picture_url text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (oidc_issuer, oidc_subject)
);
