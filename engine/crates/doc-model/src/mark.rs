//! Marks on text: bold, links, suggestions, comments.

use crate::attrs::Attrs;
use crate::schema::MarkType;
use crate::{Error, Result};
use serde_json::{Map, Value};

#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    kind: &'static MarkType,
    attrs: Attrs,
}

impl Mark {
    pub fn new(name: &str, attrs: Option<&Map<String, Value>>) -> Result<Self> {
        let kind = crate::schema::schema().mark(name);
        let kind = kind.ok_or_else(|| Error::new(format!("There is no mark {name}.")))?;
        Ok(Self { kind, attrs: Attrs::fill(&kind.defaults, attrs) })
    }

    pub fn name(&self) -> &'static str {
        &self.kind.name
    }

    pub fn attrs(&self) -> &Attrs {
        &self.attrs
    }

    pub fn kind(&self) -> &'static MarkType {
        self.kind
    }

    /// The marks of `set` and this one, without those that cannot be with it.
    pub fn add_to(&self, set: &[Mark]) -> Vec<Mark> {
        if set.contains(self) {
            return set.to_vec();
        }
        let mut result = Vec::with_capacity(set.len() + 1);
        let mut is_placed = false;
        for other in set {
            if self.kind.excludes(other.kind) {
                continue;
            }
            if other.kind.excludes(self.kind) {
                return set.to_vec();
            }
            if !is_placed && other.kind.rank > self.kind.rank {
                result.push(self.clone());
                is_placed = true;
            }
            result.push(other.clone());
        }
        if !is_placed {
            result.push(self.clone());
        }
        result
    }

    /// Marks in the order in which they are kept.
    pub(crate) fn sort(marks: &mut [Mark]) {
        marks.sort_by_key(|mark| mark.kind.rank);
    }
}
