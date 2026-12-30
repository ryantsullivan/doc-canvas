//! A Word document that was exported, changed in Word, and comes back: what changed in it becomes
//! suggestions, and its comments become threads.

mod apply;
mod charts;
mod key;
mod notes;
mod plan;
mod read;
mod text;

pub use apply::{Done, apply};
pub use charts::stamp_charts;
pub use key::{hash, stamp};
pub use notes::reviews;
pub use plan::{Change, changes, know, place, said, track};
pub use read::{By, read};
