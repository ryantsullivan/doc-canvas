//! The values in a shared document, which are those of JSON.

use serde_json::{Map, Value};
use std::sync::Arc;
use yrs::Any;

pub fn from_json(value: &Value) -> Any {
    match value {
        Value::Null => Any::Null,
        Value::Bool(value) => Any::Bool(*value),
        Value::Number(number) => Any::from(number.as_f64().unwrap_or_default()),
        Value::String(text) => Any::String(text.as_str().into()),
        Value::Array(values) => Any::Array(values.iter().map(from_json).collect()),
        Value::Object(map) => from_map(map),
    }
}

pub fn from_map(map: &Map<String, Value>) -> Any {
    let entries = map.iter().map(|(name, value)| (name.clone(), from_json(value)));
    Any::Map(Arc::new(entries.collect()))
}

/// `None` for what JSON does not have.
pub fn to_json(any: &Any) -> Option<Value> {
    Some(match any {
        Any::Undefined | Any::Buffer(_) => return None,
        Any::Null => Value::Null,
        Any::Bool(value) => (*value).into(),
        Any::Number(number) => doc_model::tidy(&number.as_f64().into()),
        Any::String(text) => text.as_ref().into(),
        // As in JSON, a hole in a list is a null.
        Any::Array(values) => {
            values.iter().map(|value| to_json(value).unwrap_or_default()).collect()
        }
        Any::Map(map) => {
            // The names have no order here: give them one, so that the same value always reads the
            // same.
            let mut entries: Vec<_> = map
                .iter()
                .filter_map(|(name, value)| Some((name.clone(), to_json(value)?)))
                .collect();
            entries.sort_by(|(a, _), (b, _)| a.cmp(b));
            Value::Object(entries.into_iter().collect())
        }
    })
}

/// A value with the names of its objects in the order that another value has them in, and those that it
/// does not have after them. In a shared document they have no order.
pub fn in_order_of(like: &Value, value: &Value) -> Value {
    match (like, value) {
        (Value::Object(like), Value::Object(map)) => {
            let known = like.iter().filter_map(|(name, like)| Some((name, like, map.get(name)?)));
            let known = known.map(|(name, like, value)| (name.clone(), in_order_of(like, value)));
            let others = map.iter().filter(|(name, _)| !like.contains_key(*name));
            let others = others.map(|(name, value)| (name.clone(), value.clone()));
            Value::Object(known.chain(others).collect())
        }
        (Value::Array(like), Value::Array(values)) => {
            let like = like.iter().chain(std::iter::repeat(&Value::Null));
            values.iter().zip(like).map(|(value, like)| in_order_of(like, value)).collect()
        }
        _ => value.clone(),
    }
}

/// The bytes that `lib0` in JavaScript writes for a value, with the names of objects in their order.
pub fn encode(value: &Value, out: &mut Vec<u8>) {
    match value {
        Value::Null => out.push(126),
        Value::Bool(value) => out.push(if *value { 120 } else { 121 }),
        Value::Number(number) => encode_number(number.as_f64().unwrap_or_default(), out),
        Value::String(text) => {
            out.push(119);
            encode_text(text, out);
        }
        Value::Array(values) => {
            out.push(117);
            encode_size(values.len(), out);
            values.iter().for_each(|value| encode(value, out));
        }
        Value::Object(map) => {
            out.push(118);
            encode_size(map.len(), out);
            for (name, value) in map {
                encode_text(name, out);
                encode(value, out);
            }
        }
    }
}

fn encode_text(text: &str, out: &mut Vec<u8>) {
    encode_size(text.len(), out);
    out.extend(text.as_bytes());
}

fn encode_size(mut size: usize, out: &mut Vec<u8>) {
    while size > 0x7f {
        out.push(size as u8 | 0x80);
        size >>= 7;
    }
    out.push(size as u8);
}

/// The largest whole number that is written as one.
const MAX_WHOLE: f64 = 0x7fff_ffff as f64;

fn encode_number(number: f64, out: &mut Vec<u8>) {
    if number.fract() == 0.0 && number.abs() <= MAX_WHOLE {
        out.push(125);
        let mut rest = number.abs() as u32;
        let sign = if number.is_sign_negative() { 0x40 } else { 0 };
        let more = if rest > 0x3f { 0x80 } else { 0 };
        out.push(more | sign | (rest as u8 & 0x3f));
        rest >>= 6;
        while rest > 0 {
            let more = if rest > 0x7f { 0x80 } else { 0 };
            out.push(more | (rest as u8 & 0x7f));
            rest >>= 7;
        }
    } else if f64::from(number as f32) == number {
        out.push(124);
        out.extend((number as f32).to_be_bytes());
    } else {
        out.push(123);
        out.extend(number.to_be_bytes());
    }
}
