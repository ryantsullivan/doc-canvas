//! Runs JavaScript in a process of its own, for the parts of doc-canvas that are the same code in the
//! engine as in the page: diagrams, checks and exports (`packages/engine-scripts`).
//!
//! The JavaScript engine is written in Rust ([Boa]) and has no way to files or the network. A script
//! can only ask the canvas, which answers what it wants to. The process has a limit on its memory, and
//! each call one on its time. It is the same program, started again, which is why a canvas calls
//! [`run_if_child`] first in its `main`.
//!
//! [Boa]: https://boajs.dev

mod child;
mod system;

pub use child::run_if_child;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::thread;
use std::time::{Duration, Instant};
use system::Bounds;

/// How long a script can take to start on a busy machine.
const START: Duration = Duration::from_secs(30);

/// Why a call has no result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Failure {
    /// The script threw this.
    Threw(Thrown),
    TooLong(Duration),
    /// It did not start, or ended before it was done: it needed too much memory, for one.
    Stopped(String),
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Thrown {
    /// Of the class of the error.
    pub name: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Self::Threw(error) => f.write_str(&error.message),
            Self::TooLong(limit) => write!(f, "it took longer than {} s", limit.as_secs()),
            Self::Stopped(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for Failure {}

fn stopped(error: impl std::fmt::Display) -> Failure {
    Failure::Stopped(error.to_string())
}

/// What the canvas writes to the process, a line for each.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum ToChild {
    Call { name: String, args: Value },
    Answer(Value),
}

/// What the process writes.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum FromChild {
    /// The script is loaded.
    Ready,
    Ask {
        name: String,
        args: Value,
    },
    Result(Value),
    Error(Thrown),
}

/// How to start a script.
#[derive(Clone, Debug)]
pub struct Launch {
    /// The program, which calls [`run_if_child`]. This one, but in tests.
    pub program: PathBuf,
    /// In bytes: of addresses on Linux, of what is in use on Windows.
    pub memory: u64,
}

impl Launch {
    pub fn new() -> io::Result<Self> {
        Ok(Self { program: std::env::current_exe()?, memory: 2 << 30 })
    }

    /// Start a script, without waiting for it.
    pub fn start(&self, script: &Path) -> io::Result<Script> {
        let mut command = Command::new(&self.program);
        command
            .args([child::ARG, &self.memory.to_string()])
            .arg(script)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let (mut process, bounds) = Bounds::start(&mut command, self.memory)?;
        let input = process.stdin.take();
        let output = process.stdout.take();
        let (sender, lines) = channel();
        thread::spawn(move || {
            for line in BufReader::new(output?).lines() {
                let line = serde_json::from_str::<FromChild>(&line.ok()?).ok()?;
                sender.send(line).ok()?;
            }
            Some(())
        });
        Ok(Script { process, _bounds: bounds, input, lines, is_ready: false })
    }
}

/// A script that runs. It ends when this is dropped.
pub struct Script {
    process: Child,
    _bounds: Bounds,
    input: Option<ChildStdin>,
    lines: Receiver<FromChild>,
    is_ready: bool,
}

impl Drop for Script {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

impl Script {
    /// Call a function of the script. `answer` is for what the script asks meanwhile. After a failure
    /// other than [`Failure::Threw`], the script is of no more use.
    pub fn call(
        &mut self,
        name: &str,
        args: Value,
        limit: Duration,
        mut answer: impl FnMut(&str, Value) -> Value,
    ) -> Result<Value, Failure> {
        if !self.is_ready {
            match self.next(Instant::now() + START, START)? {
                FromChild::Ready => self.is_ready = true,
                FromChild::Error(error) => return Err(stopped(error.message)),
                _ => return Err(stopped("The script did not start.")),
            }
        }
        self.send(&ToChild::Call { name: name.into(), args })?;
        let until = Instant::now() + limit;
        loop {
            match self.next(until, limit)? {
                FromChild::Ask { name, args } => {
                    self.send(&ToChild::Answer(answer(&name, args)))?;
                }
                FromChild::Result(result) => return Ok(result),
                FromChild::Error(error) => return Err(Failure::Threw(error)),
                FromChild::Ready => return Err(stopped("The script started twice.")),
            }
        }
    }

    fn next(&mut self, until: Instant, limit: Duration) -> Result<FromChild, Failure> {
        let left = until.saturating_duration_since(Instant::now());
        self.lines.recv_timeout(left).map_err(|error| match error {
            RecvTimeoutError::Timeout => Failure::TooLong(limit),
            RecvTimeoutError::Disconnected => stopped("The script stopped before it was done."),
        })
    }

    fn send(&mut self, message: &ToChild) -> Result<(), Failure> {
        let mut line = serde_json::to_vec(message).map_err(stopped)?;
        line.push(b'\n');
        let Some(input) = &mut self.input else { return Err(stopped("The script has ended.")) };
        input.write_all(&line).and_then(|()| input.flush()).map_err(stopped)
    }
}
