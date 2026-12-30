//! The document as the editor stores it: ProseMirror JSON, the shape of `PMNode` in
//! `packages/core/src/markdown/types.ts`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Attributes, in the order they were written.
pub type Attrs = Map<String, Value>;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Mark {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attrs: Option<Attrs>,
}

impl Mark {
    pub fn new(kind: &str) -> Self {
        Self { kind: kind.into(), attrs: None }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Node {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attrs: Option<Attrs>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub content: Vec<Node>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub marks: Vec<Mark>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl Node {
    pub fn new(kind: &str) -> Self {
        Self { kind: kind.into(), ..Self::default() }
    }

    pub fn with_text(text: impl Into<String>) -> Self {
        Self { text: Some(text.into()), ..Self::new("text") }
    }

    pub fn attrs(mut self, attrs: Value) -> Self {
        if let Value::Object(map) = attrs {
            self.attrs = Some(map);
        }
        self
    }

    pub fn content(mut self, content: Vec<Node>) -> Self {
        self.content = content;
        self
    }

    pub fn marks(mut self, marks: &[Mark]) -> Self {
        self.marks = marks.to_vec();
        self
    }

    pub fn attr(&self, name: &str) -> Option<&Value> {
        self.attrs.as_ref()?.get(name).filter(|value| !value.is_null())
    }

    /// An attribute as the editor would write it into text; empty when it is not there.
    pub fn attr_text(&self, name: &str) -> String {
        self.attr(name).map(to_text).unwrap_or_default()
    }

    pub fn attr_true(&self, name: &str) -> bool {
        match self.attr(name) {
            Some(Value::Bool(value)) => *value,
            Some(Value::Number(value)) => value.as_f64() != Some(0.0),
            Some(Value::String(value)) => !value.is_empty(),
            Some(Value::Array(_) | Value::Object(_)) => true,
            Some(Value::Null) | None => false,
        }
    }
}

/// A value as text, the way JavaScript's `String` turns it into text.
pub fn to_text(value: &Value) -> String {
    match value {
        Value::String(value) => value.clone(),
        // A live document keeps whole numbers as floats.
        Value::Number(value) => match value.as_f64() {
            Some(float) if float.fract() == 0.0 && float.abs() < 1e15 => {
                format!("{}", float as i64)
            }
            _ => value.to_string(),
        },
        other => other.to_string(),
    }
}
