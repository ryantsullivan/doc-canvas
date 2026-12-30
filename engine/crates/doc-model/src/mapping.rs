//! Where positions go when a document changes. It follows `map.js` of `prosemirror-transform`.

/// The parts that one step replaced: where each starts, its old size and its new size.
#[derive(Clone, Debug, Default)]
pub(crate) struct StepMap {
    pub ranges: Vec<(usize, usize, usize)>,
    pub is_inverted: bool,
}

impl StepMap {
    fn map(&self, at: usize, stays_before: bool) -> usize {
        // Offsets can go down in between, so they are signed.
        let mut moved: isize = 0;
        for (start, old, new) in &self.ranges {
            let (old, new) = if self.is_inverted { (*new, *old) } else { (*old, *new) };
            let start = if self.is_inverted { start.saturating_add_signed(-moved) } else { *start };
            if start > at {
                break;
            }
            let end = start + old;
            if at <= end {
                let is_before = if old == 0 {
                    stays_before
                } else if at == start {
                    true
                } else if at == end {
                    false
                } else {
                    stays_before
                };
                let size = if is_before { 0 } else { new };
                return start.saturating_add_signed(moved) + size;
            }
            moved += new as isize - old as isize;
        }
        at.saturating_add_signed(moved)
    }
}

/// Where positions go through a series of steps.
#[derive(Clone, Debug, Default)]
pub struct Mapping(pub(crate) Vec<StepMap>);

impl Mapping {
    /// How many steps there are.
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Where a position goes. One where something is inserted ends up after that.
    pub fn after(&self, at: usize) -> usize {
        self.after_since(0, at)
    }

    /// Where a position goes. One where something is inserted ends up before that.
    pub fn before(&self, at: usize) -> usize {
        self.before_since(0, at)
    }

    /// Like `after`, for the steps from `first` on.
    pub fn after_since(&self, first: usize, at: usize) -> usize {
        self.map(first, at, false)
    }

    pub fn before_since(&self, first: usize, at: usize) -> usize {
        self.map(first, at, true)
    }

    fn map(&self, first: usize, at: usize, stays_before: bool) -> usize {
        self.0.iter().skip(first).fold(at, |at, map| map.map(at, stays_before))
    }

    /// From the new document to the old one.
    pub fn inverted(&self) -> Self {
        let inverted = self
            .0
            .iter()
            .rev()
            .map(|map| StepMap { ranges: map.ranges.clone(), is_inverted: !map.is_inverted });
        Self(inverted.collect())
    }
}
