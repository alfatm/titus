-- Users: the workspace members, one row per OIDC subject. The auth lane writes the first rows;
-- nothing here references a page yet, because pages arrive with a later migration.
CREATE TABLE users (
    id uuid PRIMARY KEY,
    oidc_subject text NOT NULL UNIQUE,
    name text NOT NULL,
    email text,
    picture_url text,
    created_at timestamptz NOT NULL DEFAULT now()
);
