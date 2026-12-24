//! What only the Mac's shell needs. The rest of the shell is the same on both systems.

#[cfg(feature = "qa-driver")]
pub mod driver;
#[cfg(feature = "qa-driver")]
mod input;
pub mod menu;
pub mod notices;
pub mod quit;
pub mod reopen;
pub mod setup;
pub mod web_view;
