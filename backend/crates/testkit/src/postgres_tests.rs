//! Unit tests for the same-server guard of [`crate::postgres`]: which pair of URLs it takes for one server,
//! with the URLs passed in and the environment untouched.

use crate::postgres::same_server;
use erris::be;
use erris::prelude::*;

#[test]
fn the_guard_refuses_one_server_named_twice_and_accepts_two() -> erris::Result<()> {
    be::sure!(
        same_server(
            "postgres://titus:titus_test_password@127.0.0.1:5433/postgres",
            "postgres://titus:titus_dev_password@127.0.0.1:5433/titus"
        ),
        "one host and one port name one server, whatever credentials or database stand in them"
    )?;
    be::sure!(
        same_server("postgres://titus@localhost:5433/postgres", "postgres://titus@localhost:5433/postgres"),
        "equal URLs name one server"
    )?;
    be::sure!(
        !same_server("postgres://titus@127.0.0.1:5434/postgres", "postgres://titus@127.0.0.1:5433/titus"),
        "the test port beside the development port is a second server"
    )?;
    be::sure!(
        !same_server("postgres://titus@tests.example:5433/postgres", "postgres://titus@db.example:5433/titus"),
        "one port on two hosts is two servers"
    )?;
    be::sure!(
        !same_server("not a url", "postgres://titus@127.0.0.1:5433/titus"),
        "a URL that does not parse names no server, so nothing is refused on it"
    )?;
    Ok(())
}
