//! The session-guarded members list over the real router and PostgreSQL.

use crate::pages_db_tests::{call, code_of, data_of, state_on};
use erris::be;
use erris::prelude::*;
use oidc::Profile;
use serde_json::json;
use testkit::Database;

const LIST: &str = "/v1/api/members/list";

/// Mutation this catches: omitting members, sorting case-sensitively, or dropping their stored fields.
#[tokio::test]
#[ignore = "database"]
async fn members_walk_the_wire_in_name_order() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let mut ids = Vec::new();
    for name in ["bob", "Alice", "carol"] {
        let profile = Profile {
            subject: name.to_string(),
            email: Some(format!("{name}@example.test")),
            email_verified: None,
            name: Some(name.to_string()),
            picture: Some(format!("https://example.test/{name}.png")),
        };
        ids.push(auth::sign_in::sign_in(pool, "https://issuer.test", &profile).await?);
    }
    let first = be::some!(ids.first().copied(), "the first member signed in")?;
    let alice = be::some!(ids.get(1).copied(), "Alice signed in")?;
    let carol = be::some!(ids.get(2).copied(), "carol signed in")?;
    let token = auth::session::issue(pool, first, 1).await?;
    let state = state_on(pool)?;
    let (status, answer) = call(&state, LIST, Some(token.as_str()), json!({})).await?;
    be::eq!(status, axum::http::StatusCode::OK, "the list answers")?;
    let data = data_of(&answer)?;
    be::eq!(
        data,
        json!([
            {
                "id": alice.0.to_string(), "name": "Alice", "email": "Alice@example.test",
                "picture_url": "https://example.test/Alice.png"
            },
            {
                "id": first.0.to_string(), "name": "bob", "email": "bob@example.test",
                "picture_url": "https://example.test/bob.png"
            },
            {
                "id": carol.0.to_string(), "name": "carol", "email": "carol@example.test",
                "picture_url": "https://example.test/carol.png"
            }
        ]),
        "the stored profiles answer in folded-name order"
    )?;
    Ok(())
}

/// Members whose names fold to one are listed by id: three of them stored with the largest id first.
///
/// Mutation this catches: the id tie-break dropped (equal names answered in the order the rows were stored, or as the
/// plan reads them).
#[tokio::test]
#[ignore = "database"]
async fn members_whose_names_fold_equally_are_listed_by_id() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ids = [3_u128, 2, 1].map(|n| uuid::Uuid::from_u128(0xd0 + n));
    for (id, name) in ids.iter().zip(["dee", "DEE", "Dee"]) {
        sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
            .bind(id)
            .bind("https://issuer.test")
            .bind(id.to_string())
            .bind(name)
            .execute(pool)
            .await?;
    }
    let caller = be::some!(ids.first().copied(), "a member to ask")?;
    let token = auth::session::issue(pool, model::id::UserId(caller), 1).await?;
    let state = state_on(pool)?;
    let (_, answer) = call(&state, LIST, Some(token.as_str()), json!({})).await?;
    let data = data_of(&answer)?;
    let listed: Vec<&str> = data
        .as_array()
        .map(|rows| rows.iter().filter_map(|row| row.get("name").and_then(serde_json::Value::as_str)).collect())
        .unwrap_or_default();
    be::eq!(listed, vec!["Dee", "DEE", "dee"], "equal folded names by id, the smallest first")?;
    Ok(())
}

/// Mutation this catches: mounting the list without its session guard.
#[tokio::test]
#[ignore = "database"]
async fn members_refuse_a_browser_without_a_session() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let state = state_on(database.pool())?;
    let (status, envelope) = call(&state, LIST, None, json!({})).await?;
    be::eq!(status, axum::http::StatusCode::UNAUTHORIZED, "the anonymous browser is refused")?;
    be::eq!(code_of(&envelope)?.as_str(), "unauthorized", "the guard names its refusal")?;
    Ok(())
}
