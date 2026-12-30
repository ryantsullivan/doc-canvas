//! How deep things may be in each other. Reading, changing and dropping a tree go as deep as the tree
//! does, and a program that runs out of stack ends at once, whatever else it was doing.

use std::cell::Cell;
use std::fmt;

const MAX: usize = 100;

/// The file has blocks or marks too deep in each other to be read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TooDeep;

impl fmt::Display for TooDeep {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "This file has lists, quotes or other parts more than {MAX} levels deep.")
    }
}

impl std::error::Error for TooDeep {}

/// How deep the reader is.
#[derive(Default)]
pub struct Nesting {
    level: Cell<usize>,
    is_too_deep: Cell<bool>,
}

impl Nesting {
    /// Whether something can be `depth` deep. When not, what is read so far is of no use.
    pub fn allows(&self, depth: usize) -> bool {
        if depth > MAX {
            self.is_too_deep.set(true);
        }
        depth <= MAX
    }

    /// Act one level deeper, if that is allowed.
    pub fn deeper<T: Default>(&self, act: impl FnOnce() -> T) -> T {
        let level = self.level.get();
        if !self.allows(level + 1) {
            return T::default();
        }
        self.level.set(level + 1);
        let result = act();
        self.level.set(level);
        result
    }

    pub fn check(&self) -> Result<(), TooDeep> {
        if self.is_too_deep.get() { Err(TooDeep) } else { Ok(()) }
    }
}
