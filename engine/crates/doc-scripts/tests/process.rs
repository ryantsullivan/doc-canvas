//! Scripts in their processes. This program is also what runs them, so it has its own `main`.

use doc_scripts::{Failure, Launch, Script, Thrown, run_if_child};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const LONG: Duration = Duration::from_secs(20);

/// What `host.ts` does, in short.
const SERVE: &str = "
    const { ask, encode, decode, toBase64, fromBase64, random } = __host;
    const calls = {};
    globalThis.__call = async (name, args) => {
        try { return JSON.stringify({ result: (await calls[name](JSON.parse(args))) ?? null }); }
        catch ({ name, message, code }) { return JSON.stringify({ error: { name, message, code } }); }
    };
";

fn start(name: &str, code: &str) -> Script {
    let file = std::env::temp_dir().join(format!("doc-scripts-{}-{name}.js", std::process::id()));
    std::fs::write(&file, format!("{SERVE}{code}")).unwrap();
    let launch = Launch { memory: 1 << 30, ..Launch::new().unwrap() };
    launch.start(&file).unwrap()
}

fn nothing(_: &str, _: Value) -> Value {
    Value::Null
}

fn a_script_answers_many_calls_and_keeps_what_it_has() {
    let mut script = start("count", "let n = 0; calls.add = async (by) => (n += by.n);");
    for total in [2, 4, 6] {
        assert_eq!(script.call("add", json!({ "n": 2 }), LONG, nothing), Ok(json!(total)));
    }
}

fn a_script_asks_the_canvas() {
    let code =
        "calls.read = (path) => JSON.parse(ask('file', JSON.stringify(path))).toUpperCase();";
    let mut script = start("ask", code);
    let answer = |name: &str, args: Value| json!(format!("{name} {}", args.as_str().unwrap()));
    assert_eq!(script.call("read", json!("é \"a\"\n"), LONG, answer), Ok(json!("FILE É \"A\"\n")));
}

fn bytes_go_in_and_out() {
    let code = "
        calls.same = (text) => decode(encode(text));
        calls.base64 = (text) => toBase64(fromBase64(text));
        calls.random = () => random(12).length;
        calls.view = () => toBase64(encode('abcdef').subarray(1, 4));
        calls.broken = () => decode(new Uint8Array([0xef, 0xbb, 0xbf, 97, 0xff]));
    ";
    let mut script = start("bytes", code);
    let mut call = |name: &str, args: Value| script.call(name, args, LONG, nothing).unwrap();
    assert_eq!(call("same", json!("a é 😀")), "a é 😀");
    assert_eq!(call("base64", json!("AP+Q")), "AP+Q");
    assert_eq!(call("random", json!(null)), 12);
    assert_eq!(call("view", json!(null)), "YmNk");
    assert_eq!(call("broken", json!(null)), "a\u{fffd}");
}

fn what_a_script_throws_comes_back() {
    let code = "calls.fail = () => { throw Object.assign(new TypeError('No.'), { code: 'x' }); };
        calls.wait = () => new Promise(() => {});";
    let mut script = start("throw", code);
    let thrown = Thrown { name: "TypeError".into(), message: "No.".into(), code: Some("x".into()) };
    assert_eq!(script.call("fail", json!(null), LONG, nothing), Err(Failure::Threw(thrown)));
    let Err(Failure::Threw(error)) = script.call("wait", json!(null), LONG, nothing) else {
        panic!("a promise that never settles has a result");
    };
    assert!(error.message.contains("never comes"), "{}", error.message);
}

fn a_script_that_does_not_load_says_why() {
    let mut script = start("load", "nothing.here();");
    let Err(Failure::Stopped(why)) = script.call("x", json!(null), LONG, nothing) else {
        panic!("the script loaded");
    };
    assert!(why.contains("nothing is not defined"), "{why}");
}

fn a_loop_ends_at_the_limit_of_its_time() {
    let mut script = start("loop", "calls.loop = () => { for (;;); };");
    let (began, limit) = (Instant::now(), Duration::from_millis(500));
    let answer = script.call("loop", json!(null), limit, nothing);
    assert_eq!(answer, Err(Failure::TooLong(limit)));
    drop(script);
    assert!(began.elapsed() < Duration::from_secs(10));
}

fn too_much_memory_ends_only_the_script() {
    let mut script = start("memory", "calls.fill = () => { const a = []; for (;;) a.push([a]); };");
    let answer = script.call("fill", json!(null), LONG, nothing);
    assert!(matches!(answer, Err(Failure::Stopped(_))), "{answer:?}");
}

fn deep_recursion_ends_only_the_call() {
    let code =
        "const deep = (n) => deep(n + 1) + 1; calls.deep = () => deep(0); calls.fine = () => 1;";
    let mut script = start("deep", code);
    assert!(matches!(script.call("deep", json!(null), LONG, nothing), Err(Failure::Threw(_))));
    assert_eq!(script.call("fine", json!(null), LONG, nothing), Ok(json!(1)));
}

fn main() {
    run_if_child();
    let tests: [(&str, fn()); 8] = [
        ("many calls", a_script_answers_many_calls_and_keeps_what_it_has),
        ("asks", a_script_asks_the_canvas),
        ("bytes", bytes_go_in_and_out),
        ("throws", what_a_script_throws_comes_back),
        ("does not load", a_script_that_does_not_load_says_why),
        ("loop", a_loop_ends_at_the_limit_of_its_time),
        ("memory", too_much_memory_ends_only_the_script),
        ("recursion", deep_recursion_ends_only_the_call),
    ];
    for (name, test) in tests {
        test();
        println!("test {name} ... ok");
    }
}
