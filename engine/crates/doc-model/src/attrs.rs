//! The attributes of nodes and marks.

use serde_json::{Map, Number, Value};
use std::sync::Arc;

/// Attributes, in the order of the schema.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Attrs(Arc<Map<String, Value>>);

impl Attrs {
    pub(crate) fn from_map(map: Map<String, Value>) -> Self {
        Self(Arc::new(map))
    }

    /// The attributes in `given` that `defaults` has, and the default of the others.
    pub(crate) fn fill(defaults: &Attrs, given: Option<&Map<String, Value>>) -> Self {
        let Some(given) = given.filter(|given| !given.is_empty()) else {
            return defaults.clone();
        };
        let filled = defaults.0.iter().map(|(name, default)| {
            (name.clone(), given.get(name).map_or_else(|| default.clone(), tidy))
        });
        Self::from_map(filled.collect())
    }

    pub fn map(&self) -> &Map<String, Value> {
        &self.0
    }

    pub fn has(&self, name: &str) -> bool {
        self.0.contains_key(name)
    }

    /// An attribute that is there and is not null.
    pub fn get(&self, name: &str) -> Option<&Value> {
        self.0.get(name).filter(|value| !value.is_null())
    }

    pub fn text(&self, name: &str) -> &str {
        self.get(name).and_then(Value::as_str).unwrap_or("")
    }

    /// The same attributes, but for one. A name that the schema does not have here is left out.
    pub fn with(&self, name: &str, value: Value) -> Self {
        let mut map = Map::clone(&self.0);
        if let Some(old) = map.get_mut(name) {
            *old = value;
        }
        Self::from_map(map)
    }
}

/// Live documents keep every number as a float: write whole ones as such, so that equal numbers are
/// equal.
pub fn tidy(value: &Value) -> Value {
    match value {
        Value::Number(number) => Value::Number(tidy_number(number)),
        Value::Array(values) => values.iter().map(tidy).collect(),
        Value::Object(map) => map
            .iter()
            .map(|(name, value)| (name.clone(), tidy(value)))
            .collect::<Map<_, _>>()
            .into(),
        _ => value.clone(),
    }
}

/// The largest whole number that a float holds exactly.
const MAX_WHOLE: f64 = 9_007_199_254_740_991.0;

fn tidy_number(number: &Number) -> Number {
    match number.as_f64() {
        Some(float) if number.is_f64() && float.fract() == 0.0 && float.abs() <= MAX_WHOLE => {
            Number::from(float as i64)
        }
        _ => number.clone(),
    }
}
