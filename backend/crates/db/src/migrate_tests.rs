//! Unit tests for [`crate::migrate`]: its server version gate and the reading of migration file names.

use crate::migrate::{Error, MIN_SERVER_VERSION_NUM, check_server_version, migration_files, version_of};
use erris::be;
use erris::prelude::*;

#[test]
fn postgres_18_and_newer_pass_the_version_gate_and_older_ones_are_refused() {
    assert_eq!(MIN_SERVER_VERSION_NUM, 180000, "the documented minimum is PostgreSQL 18");
    for passes in [180000, 180001, 180004, 190000] {
        assert!(check_server_version(passes).is_ok(), "{passes} must pass");
    }
    for refused in [170006, 179999, 160000, 0] {
        let err = check_server_version(refused).err();
        let refusal = err.as_ref().and_then(|err| err.unwrap_ref::<Error>());
        assert!(
            matches!(refusal, Some(Error::ServerTooOld { found, required })
                if *found == refused && *required == MIN_SERVER_VERSION_NUM),
            "{refused} must be refused as too old, got {err:?}"
        );
    }
}

#[test]
fn the_refusal_names_the_version_found_and_the_one_needed() {
    let message = Error::ServerTooOld { found: 170006, required: MIN_SERVER_VERSION_NUM }.to_string();
    assert!(message.contains("PostgreSQL 18"), "{message}");
    assert!(message.contains("17.6"), "{message}");
}

#[test]
fn version_of_reads_the_number_prefix_and_refuses_a_name_without_one() -> erris::Result<()> {
    let one = be::ok!(version_of("00001_init.sql"), "a zero-padded name parses")?;
    be::eq!(one, 1)?;
    let twelve = be::ok!(version_of("00012_page_tree.sql"), "the version is the numeric prefix alone")?;
    be::eq!(twelve, 12)?;
    let refused = be::err!(version_of("init.sql"), "a name with no numeric prefix is refused")?;
    be::sure!(
        matches!(refused.unwrap_ref::<Error>(), Some(Error::NotNumbered { file }) if file == "init.sql"),
        "the refusal names the file it could not read"
    )?;
    Ok(())
}

#[test]
fn migration_files_lists_only_sql_files_in_filename_order() -> erris::Result<()> {
    let dir = be::ok!(tempfile::tempdir(), "a scratch directory of migration names")?;
    for name in ["00003_rename.sql", "00010_page.sql", "00001_init.sql", "notes.txt"] {
        std::fs::write(dir.path().join(name), "")?;
    }
    let files = be::ok!(migration_files(dir.path()), "the listing of the scratch directory")?;
    be::eq!(&files, &vec!["00001_init.sql".to_string(), "00003_rename.sql".to_string(), "00010_page.sql".to_string()])?;
    // The versions read in that order ascend: the numbering `apply` runs in.
    let mut last = 0;
    for file in &files {
        let version = be::ok!(version_of(file), "every listed file is numbered")?;
        be::sure!(version > last, "filename order is version order")?;
        last = version;
    }
    Ok(())
}

#[test]
fn two_files_with_one_version_are_refused() -> erris::Result<()> {
    let dir = be::ok!(tempfile::tempdir(), "a scratch directory of migration names")?;
    for name in ["00001_init.sql", "00002_pages.sql", "00002_users.sql"] {
        std::fs::write(dir.path().join(name), "")?;
    }
    let refused = be::err!(migration_files(dir.path()), "one version in two files is no history")?;
    be::sure!(
        matches!(refused.unwrap_ref::<Error>(), Some(Error::DuplicateVersion { first, second, version: 2 })
            if first == "00002_pages.sql" && second == "00002_users.sql"),
        "the refusal names both files and the version"
    )?;
    Ok(())
}
