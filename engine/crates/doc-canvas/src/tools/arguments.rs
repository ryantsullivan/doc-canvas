//! Checks the arguments of a call against the schema of its tool, so that a mistake is told and not
//! guessed about.

use serde_json::Value;

/// Checks a value against the parts of JSON Schema that the tools use. The mistake is in words.
/// `name` is where the value is; nothing for the arguments themselves.
pub fn check(schema: &Value, value: &Value, name: &str) -> Result<(), String> {
    let is = |what: &str| Err(format!("{name} {what}"));
    if let Some(options) = schema["anyOf"].as_array() {
        let mut problems = options.iter().map(|option| check(option, value, name));
        let first = problems.next().unwrap_or(Ok(()));
        return if problems.any(|problem| problem.is_ok()) { Ok(()) } else { first };
    }
    let has_type = match schema["type"].as_str() {
        Some("object") => value.is_object(),
        Some("array") => value.is_array(),
        Some("string") => value.is_string(),
        Some("boolean") => value.is_boolean(),
        Some("integer") => value.as_f64().is_some_and(|number| number.fract() == 0.0),
        _ => true,
    };
    if !has_type {
        let kind = schema["type"].as_str().unwrap_or_default();
        let article = if kind.starts_with(['a', 'i', 'o']) { "an" } else { "a" };
        let name = if name.is_empty() { "the arguments" } else { name };
        return Err(format!("{name} must be {article} {kind}"));
    }
    if let Some(options) = schema["enum"].as_array()
        && !options.contains(value)
    {
        let options: Vec<_> = options.iter().map(Value::to_string).collect();
        return is(&format!("must be one of {}", options.join(", ")));
    }
    let limit = |name: &str| schema[name].as_f64();
    if let Some(number) = value.as_f64() {
        if limit("minimum").is_some_and(|least| number < least) {
            return is(&format!("must be at least {}", schema["minimum"]));
        }
        if limit("maximum").is_some_and(|most| number > most) {
            return is(&format!("must be at most {}", schema["maximum"]));
        }
    }
    if let Some(text) = value.as_str() {
        let length = doc_model::text::units(text) as f64;
        if limit("minLength").is_some_and(|least| length < least) {
            return is("must not be empty");
        }
        if limit("maxLength").is_some_and(|most| length > most) {
            return is(&format!("must be at most {} characters", schema["maxLength"]));
        }
    }
    if let Some(values) = value.as_array() {
        if limit("minItems").is_some_and(|least| (values.len() as f64) < least) {
            return is("must not be empty");
        }
        for (index, value) in values.iter().enumerate() {
            check(&schema["items"], value, &format!("{name}[{index}]"))?;
        }
    }
    if let Some(values) = value.as_object() {
        let needed = schema["required"].as_array().into_iter().flatten().filter_map(Value::as_str);
        if let Some(missing) = needed.into_iter().find(|name| !values.contains_key(*name)) {
            return Err(format!("{missing} is missing"));
        }
        for (name, value) in values {
            check(&schema["properties"][name], value, name)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::check;
    use serde_json::json;

    #[test]
    fn a_mistake_is_told_in_words() {
        let schema = json!({
            "type": "object",
            "properties": {
                "path": { "type": "string", "minLength": 1, "maxLength": 5 },
                "mode": { "type": "string", "enum": ["suggest", "direct"] },
                "level": { "type": "integer", "minimum": 1, "maximum": 6 },
                "ids": { "anyOf": [
                    { "type": "string" },
                    { "type": "array", "items": { "type": "string" }, "minItems": 1 },
                ] },
            },
            "required": ["path"],
        });
        for (args, expected) in [
            (json!({ "path": "a.md", "ids": ["b1"], "level": 6, "more": 1 }), None),
            (json!({ "path": "a.md", "ids": "b1" }), None),
            (json!([]), Some("the arguments must be an object")),
            (json!({}), Some("path is missing")),
            (json!({ "path": "" }), Some("path must not be empty")),
            (json!({ "path": "abc.md" }), Some("path must be at most 5 characters")),
            (json!({ "path": 1 }), Some("path must be a string")),
            (
                json!({ "path": "a", "mode": "x" }),
                Some("mode must be one of \"suggest\", \"direct\""),
            ),
            (json!({ "path": "a", "level": 0 }), Some("level must be at least 1")),
            (json!({ "path": "a", "level": 1.5 }), Some("level must be an integer")),
            (json!({ "path": "a", "ids": [] }), Some("ids must be a string")),
        ] {
            assert_eq!(check(&schema, &args, "").err().as_deref(), expected, "{args}");
        }
    }
}
