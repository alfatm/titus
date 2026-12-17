//! The Titus API wire types. `generated` is graphql-rpcgen's output from the SDL in `api/`; nothing lives beside it.
//! The crate compiles no web framework: naming a wire type never drags axum in.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

pub mod generated;
