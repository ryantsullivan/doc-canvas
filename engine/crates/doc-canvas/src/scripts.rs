//! The JavaScript that the canvas runs: `packages/engine-scripts`, built into a folder of the plugin.

use doc_scripts::{Failure, Launch, Script};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// How long a script stays when nobody needs it.
const REST: Duration = Duration::from_secs(120);

/// A script that is kept, so that the next call does not wait for it to start.
#[derive(Clone, Copy, Debug)]
pub enum Kept {
    Diagrams,
    /// The layout of a chart can take seconds, so it holds up no other diagram.
    Charts,
    Exports,
}

pub struct Scripts {
    folder: Option<PathBuf>,
    kept: [Mutex<Option<Running>>; 3],
    /// How many modules can still be drawn at once.
    free: Mutex<usize>,
    freed: Condvar,
}

struct Running {
    script: Script,
    used: Instant,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

impl Scripts {
    pub fn new(folder: Option<PathBuf>) -> Self {
        let cores = std::thread::available_parallelism().map_or(1, usize::from);
        Self {
            folder,
            kept: Default::default(),
            free: Mutex::new(cores.saturating_sub(1).clamp(1, 4)),
            freed: Condvar::new(),
        }
    }

    fn start(&self, name: &str) -> Result<Script, Failure> {
        let missing = || Failure::Stopped("this install has no scripts for that".into());
        let file = self.folder.as_deref().ok_or_else(missing)?.join(name);
        let start = |file: &Path| Launch::new()?.start(file);
        start(&file).map_err(|error| Failure::Stopped(error.to_string()))
    }

    /// Call a function of a script, and wait for it. `answer` is for what the script asks meanwhile.
    pub fn call(
        &self,
        kept: Kept,
        name: &str,
        args: Value,
        limit: Duration,
        answer: impl FnMut(&str, Value) -> Value,
    ) -> Result<Value, Failure> {
        let mut place = lock(&self.kept[kept as usize]);
        let mut running = match place.take() {
            Some(running) => running,
            None => {
                let file = if matches!(kept, Kept::Exports) { "export.js" } else { "diagram.js" };
                Running { script: self.start(file)?, used: Instant::now() }
            }
        };
        let result = running.script.call(name, args, limit, answer);
        if matches!(result, Ok(_) | Err(Failure::Threw(_))) {
            running.used = Instant::now();
            *place = Some(running);
        }
        result
    }

    /// Run the module of a diagram, in a process that is for nothing else.
    pub fn draw(&self, args: Value, limit: Duration) -> Result<Value, Failure> {
        let mut free = lock(&self.free);
        while *free == 0 {
            free = self.freed.wait(free).unwrap_or_else(|error| error.into_inner());
        }
        *free -= 1;
        drop(free);
        let nothing = |_: &str, _: Value| Value::Null;
        let result =
            self.start("draw.js").and_then(|mut script| script.call("draw", args, limit, nothing));
        *lock(&self.free) += 1;
        self.freed.notify_one();
        result
    }

    /// End the scripts that nobody has needed for a while.
    pub fn rest(&self) {
        for place in &self.kept {
            // One that is locked is in use.
            if let Ok(mut place) = place.try_lock()
                && place.as_ref().is_some_and(|running| running.used.elapsed() > REST)
            {
                *place = None;
            }
        }
    }
}
