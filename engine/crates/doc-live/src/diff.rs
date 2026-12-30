//! Where two lists differ.

use std::ops::Range;

/// A part of the old list that a part of the new one takes the place of.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hunk {
    pub old: Range<usize>,
    pub new: Range<usize>,
}

/// Of two equally good ways to match lists, the one that goes on in this list first.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Prefer {
    Old,
    New,
}

/// How many items are the same at the start and, after those, at the end.
pub fn same_ends<T: PartialEq>(old: &[T], new: &[T]) -> (usize, usize) {
    let start = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let ends = old[start..].iter().rev().zip(new[start..].iter().rev());
    (start, ends.take_while(|(a, b)| a == b).count())
}

/// The longest common subsequence, as pairs of indexes.
pub fn matches<T: PartialEq>(old: &[T], new: &[T], prefer: Prefer) -> Vec<(usize, usize)> {
    let start = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let mut pairs: Vec<_> = (0..start).map(|index| (index, index)).collect();
    let (a, b) = (&old[start..], &new[start..]);
    let width = b.len() + 1;
    // The size of the best match of what is from here on in both.
    let mut best = vec![0u32; (a.len() + 1) * width];
    for x in (0..a.len()).rev() {
        for y in (0..b.len()).rev() {
            let at = x * width + y;
            best[at] = if a[x] == b[y] {
                best[at + width + 1] + 1
            } else {
                best[at + width].max(best[at + 1])
            };
        }
    }
    let (mut x, mut y) = (0, 0);
    while x < a.len() && y < b.len() {
        let at = x * width + y;
        let (after_old, after_new) = (best[at + width], best[at + 1]);
        if a[x] == b[y] {
            pairs.push((start + x, start + y));
            x += 1;
            y += 1;
        } else if after_old > after_new || (after_old == after_new && prefer == Prefer::Old) {
            x += 1;
        } else {
            y += 1;
        }
    }
    pairs
}

/// Like `matches`, but what is the same at the end is matched first.
pub fn matches_from_ends<T: PartialEq>(
    old: &[T],
    new: &[T],
    prefer: Prefer,
) -> Vec<(usize, usize)> {
    let (_, end) = same_ends(old, new);
    let (old_end, new_end) = (old.len() - end, new.len() - end);
    let mut pairs = matches(&old[..old_end], &new[..new_end], prefer);
    pairs.extend((0..end).map(|index| (old_end + index, new_end + index)));
    pairs
}

/// The parts between matches, for lists of these sizes.
pub fn hunks(pairs: &[(usize, usize)], old: usize, new: usize) -> Vec<Hunk> {
    let mut hunks = Vec::new();
    let (mut a, mut b) = (0, 0);
    for (x, y) in pairs.iter().copied().chain([(old, new)]) {
        if x > a || y > b {
            hunks.push(Hunk { old: a..x, new: b..y });
        }
        (a, b) = (x + 1, y + 1);
    }
    hunks
}
