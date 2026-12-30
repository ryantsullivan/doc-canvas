//! The process that a script runs in.

use crate::{FromChild, Thrown, ToChild, system};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use boa_engine::builtins::promise::PromiseState;
use boa_engine::native_function::NativeFunctionPointer;
use boa_engine::object::ObjectInitializer;
use boa_engine::object::builtins::{AlignedVec, JsArrayBuffer, JsPromise, JsUint8Array};
use boa_engine::property::Attribute;
use boa_engine::{
    Context, JsArgs, JsError, JsNativeError, JsResult, JsString, JsValue, NativeFunction, Source,
    js_string,
};
use serde_json::Value;
use std::io::{BufRead, Write};
use std::path::PathBuf;

pub(crate) const ARG: &str = "--run-script";

/// The JavaScript engine calls itself for callbacks, and React nests them deeply.
const STACK: usize = 256 << 20;
/// Bytes that a script can ask for at once.
const MAX_RANDOM: usize = 1024;

/// Run a script and exit, if this process was started to do that. Call it first in `main`, before
/// starting threads or reading arguments.
pub fn run_if_child() {
    let mut args = std::env::args_os().skip(1);
    if args.next().is_none_or(|arg| arg != ARG) {
        return;
    }
    let memory = args.next().and_then(|text| text.to_str()?.parse().ok());
    let script = args.next().map(PathBuf::from).unwrap_or_default();
    system::end_with_canvas();
    let run = move || {
        if let Err(error) = run(memory, script) {
            let error = Thrown { message: error.to_string(), ..Thrown::default() };
            let _ = write(&FromChild::Error(error));
        }
    };
    let thread = std::thread::Builder::new().stack_size(STACK).spawn(run);
    let is_done = thread.is_ok_and(|thread| thread.join().is_ok());
    std::process::exit(i32::from(!is_done));
}

type Outcome<T> = Result<T, Box<dyn std::error::Error>>;

fn run(memory: Option<u64>, script: PathBuf) -> Outcome<()> {
    let code = std::fs::read(script)
        .map_err(|_| "a part of the plugin is missing. Install the plugin again")?;
    system::limit_memory(memory)?;

    let mut context = Context::default();
    let limits = context.runtime_limits_mut();
    limits.set_recursion_limit(2_000);
    limits.set_stack_size_limit(1 << 20);
    add_host(&mut context)?;
    context.eval(Source::from_bytes(&code)).map_err(|error| error.to_string())?;
    context.run_jobs().map_err(|error| error.to_string())?;
    write(&FromChild::Ready)?;
    while let Some(message) = read()? {
        let ToChild::Call { name, args } = message else { break };
        let answer = call(&name, &args, &mut context).unwrap_or_else(|error| {
            // Such as a limit, which the script itself cannot catch.
            let message = error.to_string();
            FromChild::Error(Thrown { name: "Error".into(), message, code: None })
        });
        write(&answer)?;
    }
    Ok(())
}

fn read() -> Outcome<Option<ToChild>> {
    let mut line = String::new();
    std::io::stdin().lock().read_line(&mut line)?;
    if line.is_empty() { Ok(None) } else { Ok(Some(serde_json::from_str(&line)?)) }
}

fn write(message: &FromChild) -> Outcome<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    let mut output = std::io::stdout().lock();
    output.write_all(&line)?;
    Ok(output.flush()?)
}

/// `__call` of `host.ts` takes the arguments as JSON, and promises `{ result }` or `{ error }`.
fn call(name: &str, args: &Value, context: &mut Context) -> JsResult<FromChild> {
    let function = context.global_object().get(js_string!("__call"), context)?;
    let Some(function) = function.as_callable() else { return fail("The script has no calls.") };
    let args = [string(name), string(&args.to_string())];
    let promise = function.call(&JsValue::undefined(), &args, context)?;
    let Some(promise) = promise.as_object() else { return fail("The script gave no answer.") };
    let promise = JsPromise::from_object(promise.clone())?;
    context.run_jobs()?;
    let answer = match promise.state() {
        PromiseState::Fulfilled(answer) => answer.to_string(context)?.to_std_string_lossy(),
        PromiseState::Rejected(error) => return Err(JsError::from_opaque(error)),
        PromiseState::Pending => return fail("The script waits for something that never comes."),
    };
    let mut answer: Value = serde_json::from_str(&answer).map_err(to_js)?;
    if answer.get("error").is_some() {
        return Ok(FromChild::Error(
            serde_json::from_value(answer["error"].take()).map_err(to_js)?,
        ));
    }
    Ok(FromChild::Result(answer["result"].take()))
}

fn string(text: &str) -> JsValue {
    JsString::from(text).into()
}

fn to_js(error: impl std::fmt::Display) -> JsError {
    JsNativeError::error().with_message(error.to_string()).into()
}

fn fail<T>(message: &'static str) -> JsResult<T> {
    Err(JsNativeError::error().with_message(message).into())
}

/* ---- what `host.ts` uses ---- */

fn add_host(context: &mut Context) -> Outcome<()> {
    let functions: [(JsString, usize, NativeFunctionPointer); 6] = [
        (js_string!("ask"), 2, ask),
        (js_string!("encode"), 1, encode),
        (js_string!("decode"), 1, decode),
        (js_string!("toBase64"), 1, to_base64),
        (js_string!("fromBase64"), 1, from_base64),
        (js_string!("random"), 1, random),
    ];
    let mut host = ObjectInitializer::new(context);
    for (name, length, function) in functions {
        host.function(NativeFunction::from_fn_ptr(function), name, length);
    }
    let host = host.build();
    // `draw.ts` takes it away before it runs a module.
    context
        .register_global_property(js_string!("__host"), host, Attribute::CONFIGURABLE)
        .map_err(|error| error.to_string().into())
}

fn text(args: &[JsValue], index: usize, context: &mut Context) -> JsResult<String> {
    Ok(args.get_or_undefined(index).to_string(context)?.to_std_string_lossy())
}

fn bytes(args: &[JsValue], context: &mut Context) -> JsResult<Vec<u8>> {
    let Some(array) = args.get_or_undefined(0).as_object() else { return fail("Not bytes.") };
    JsUint8Array::from_object(array.clone())?.to_vec(context)
}

fn array(bytes: &[u8], context: &mut Context) -> JsResult<JsValue> {
    let buffer = JsArrayBuffer::from_byte_block(AlignedVec::from_slice(0, bytes), context)?;
    Ok(JsUint8Array::from_array_buffer(buffer, context)?.into())
}

fn ask(_: &JsValue, args: &[JsValue], context: &mut Context) -> JsResult<JsValue> {
    let name = text(args, 0, context)?;
    let args = serde_json::from_str(&text(args, 1, context)?).map_err(to_js)?;
    write(&FromChild::Ask { name, args }).map_err(to_js)?;
    match read().map_err(to_js)? {
        Some(ToChild::Answer(answer)) => Ok(string(&answer.to_string())),
        _ => fail("The canvas gave no answer."),
    }
}

fn encode(_: &JsValue, args: &[JsValue], context: &mut Context) -> JsResult<JsValue> {
    array(text(args, 0, context)?.as_bytes(), context)
}

/// Leaves out a byte order mark, as a browser does.
fn decode(_: &JsValue, args: &[JsValue], context: &mut Context) -> JsResult<JsValue> {
    let bytes = bytes(args, context)?;
    let text = String::from_utf8_lossy(&bytes);
    Ok(string(text.strip_prefix('\u{feff}').unwrap_or(&text)))
}

fn to_base64(_: &JsValue, args: &[JsValue], context: &mut Context) -> JsResult<JsValue> {
    Ok(string(&BASE64.encode(bytes(args, context)?)))
}

fn from_base64(_: &JsValue, args: &[JsValue], context: &mut Context) -> JsResult<JsValue> {
    array(&BASE64.decode(text(args, 0, context)?).map_err(to_js)?, context)
}

fn random(_: &JsValue, args: &[JsValue], context: &mut Context) -> JsResult<JsValue> {
    let length = args.get_or_undefined(0).to_u32(context)? as usize;
    let bytes: Vec<u8> = (0..length.min(MAX_RANDOM)).map(|_| rand::random()).collect();
    array(&bytes, context)
}
