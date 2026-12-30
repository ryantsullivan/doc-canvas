//! How a script's process is held to its memory and ends with the canvas, which differs between Linux and
//! Windows. On Linux the process sees to it itself, on Windows the canvas does.

use std::io;
#[cfg(unix)]
use std::process::{Child, Command};

#[cfg(unix)]
pub(crate) use linux::{end_with_canvas, limit_memory};

#[cfg(windows)]
pub(crate) use windows::Bounds;

/// Nothing, since the process sets its own bounds.
#[cfg(unix)]
pub(crate) struct Bounds;

#[cfg(unix)]
impl Bounds {
    pub fn start(process: &mut Command, _memory: u64) -> io::Result<(Child, Self)> {
        Ok((process.spawn()?, Self))
    }
}

#[cfg(windows)]
pub(crate) fn end_with_canvas() {}

#[cfg(windows)]
#[allow(clippy::unnecessary_wraps)]
pub(crate) fn limit_memory(_memory: Option<u64>) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
mod linux {
    use rustix::process::{Resource, Rlimit, getppid, setrlimit};
    use std::time::Duration;

    const ROUND: Duration = Duration::from_secs(1);

    /// End when the canvas goes away, also in the middle of a call. The kernel can do that only for
    /// the thread that started this one, which can end long before.
    pub fn end_with_canvas() {
        let canvas = getppid();
        std::thread::spawn(move || {
            while getppid() == canvas {
                std::thread::sleep(ROUND);
            }
            std::process::exit(1);
        });
    }

    /// In bytes, of addresses.
    pub fn limit_memory(memory: Option<u64>) -> std::io::Result<()> {
        Ok(setrlimit(Resource::As, Rlimit { current: memory, maximum: memory })?)
    }
}

#[cfg(windows)]
mod windows {
    use std::io;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOB_OBJECT_LIMIT_PROCESS_MEMORY, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    /// A job, which Windows ends with all in it once its last handle is closed. That is this one, so it
    /// happens however the canvas ends.
    pub struct Bounds {
        _job: OwnedHandle,
    }

    impl Bounds {
        pub fn start(process: &mut Command, memory: u64) -> io::Result<(Child, Self)> {
            let job = job(memory)?;
            // Without a window of its own, which would show for a moment.
            let mut child = process.creation_flags(CREATE_NO_WINDOW).spawn()?;
            // SAFETY: both handles are open.
            if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } == 0
            {
                let error = io::Error::last_os_error();
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
            Ok((child, Self { _job: job }))
        }
    }

    fn job(memory: u64) -> io::Result<OwnedHandle> {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        limits.ProcessMemoryLimit = usize::try_from(memory).unwrap_or(usize::MAX);
        // SAFETY: a job needs neither a name nor rights of its own, and a handle that is not null is
        // ours to close. `limits` has the size that is given with it.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = OwnedHandle::from_raw_handle(job);
            let is_set = SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            );
            if is_set == 0 { Err(io::Error::last_os_error()) } else { Ok(job) }
        }
    }
}
