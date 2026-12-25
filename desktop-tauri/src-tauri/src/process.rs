//! Managed child processes with whole-tree teardown.
//!
//! The Node backend spawns helpers of its own (netlist-export, ngspice,
//! vyges-lvs) and the optional ML sidecar spawns Python workers. Killing only
//! the direct child leaks those grandchildren, so every managed child is put
//! in a Job Object (Windows, kill-on-job-close) or its own process group
//! (Unix, SIGTERM then SIGKILL). Dropping a `ManagedChild` always tears the
//! tree down, joins the pipe readers and the exit monitor, and closes the job.

use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use crate::logging::log;

#[cfg(unix)]
use std::time::Instant;

#[cfg(unix)]
use std::os::unix::process::CommandExt;

#[cfg(windows)]
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
#[cfg(windows)]
use windows_sys::Win32::System::JobObjects::{
  AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
  SetInformationJobObject, TerminateJobObject,
};
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{
  OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
};

#[cfg(windows)]
struct JobHandle(HANDLE);

// The handle is only used with kernel APIs that accept it across threads and
// closing it is serialized by drop.
#[cfg(windows)]
unsafe impl Send for JobHandle {}
#[cfg(windows)]
unsafe impl Sync for JobHandle {}

#[cfg(windows)]
impl Drop for JobHandle {
  fn drop(&mut self) {
    unsafe {
      CloseHandle(self.0);
    }
  }
}

#[cfg(windows)]
fn assign_to_job(child: &Child) -> Result<JobHandle, String> {
  unsafe {
    let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
    if job.is_null() {
      return Err(format!(
        "CreateJobObjectW failed: {}",
        std::io::Error::last_os_error()
      ));
    }
    let job = JobHandle(job);

    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let ok = SetInformationJobObject(
      job.0,
      JobObjectExtendedLimitInformation,
      &limits as *const _ as *const core::ffi::c_void,
      std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
    );
    if ok == 0 {
      return Err(format!(
        "SetInformationJobObject failed: {}",
        std::io::Error::last_os_error()
      ));
    }

    // Open our own child with exactly the rights assignment needs.
    let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, child.id());
    if process.is_null() {
      return Err(format!(
        "OpenProcess failed: {}",
        std::io::Error::last_os_error()
      ));
    }
    let assigned = AssignProcessToJobObject(job.0, process);
    let assign_error = std::io::Error::last_os_error();
    CloseHandle(process);
    if assigned == 0 {
      return Err(format!(
        "AssignProcessToJobObject failed: {assign_error}"
      ));
    }
    Ok(job)
  }
}

fn spawn_reader<R: Read + Send + 'static>(label: &'static str, mut pipe: R) -> Option<JoinHandle<()>> {
  thread::Builder::new()
    .name(format!("{label}-reader"))
    .spawn(move || {
      let mut buf = [0u8; 8192];
      loop {
        match pipe.read(&mut buf) {
          Ok(0) => break,
          Ok(n) => {
            let text = String::from_utf8_lossy(&buf[..n]);
            let trimmed = text.trim_end();
            if !trimmed.is_empty() {
              for line in trimmed.lines() {
                log(&format!("{label} {line}"));
              }
            }
          }
          Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
          Err(_) => break,
        }
      }
    })
    .ok()
}

fn child_has_exited(slot: &Arc<Mutex<Option<Child>>>) -> bool {
  let mut guard = match slot.lock() {
    Ok(g) => g,
    Err(poisoned) => poisoned.into_inner(),
  };
  match guard.as_mut() {
    Some(child) => match child.try_wait() {
      Ok(Some(_)) => {
        *guard = None;
        true
      }
      Ok(None) => false,
      Err(_) => false,
    },
    None => true,
  }
}

pub struct ManagedChild {
  name: &'static str,
  pid: u32,
  child: Arc<Mutex<Option<Child>>>,
  stop: Arc<AtomicBool>,
  exited: Arc<AtomicBool>,
  #[cfg(windows)]
  job: Arc<JobHandle>,
  #[cfg(unix)]
  pgid: i32,
  monitor: Option<JoinHandle<()>>,
  readers: Vec<JoinHandle<()>>,
}

impl ManagedChild {
  /// Spawn `command` with piped stdout/stderr, a null stdin, an exit monitor
  /// and process-tree containment. The command's own stdio settings are
  /// replaced.
  pub fn spawn(name: &'static str, mut command: Command) -> Result<Self, String> {
    command
      .stdin(Stdio::null())
      .stdout(Stdio::piped())
      .stderr(Stdio::piped());
    #[cfg(unix)]
    {
      command.process_group(0);
    }

    let mut child = command
      .spawn()
      .map_err(|error| format!("failed to spawn {name}: {error}"))?;
    let pid = child.id();

    #[cfg(windows)]
    let job = match assign_to_job(&child) {
      Ok(job) => Arc::new(job),
      Err(error) => {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("failed to contain {name} in a job object: {error}"));
      }
    };

    let mut readers = Vec::new();
    if let Some(stdout) = child.stdout.take() {
      let label: &'static str = match name {
        "backend" => "[backend]",
        "sidecar" => "[sidecar]",
        _ => "[child]",
      };
      if let Some(handle) = spawn_reader(label, stdout) {
        readers.push(handle);
      }
    }
    if let Some(stderr) = child.stderr.take() {
      let label: &'static str = match name {
        "backend" => "[backend:err]",
        "sidecar" => "[sidecar:err]",
        _ => "[child:err]",
      };
      if let Some(handle) = spawn_reader(label, stderr) {
        readers.push(handle);
      }
    }

    let slot = Arc::new(Mutex::new(Some(child)));
    let stop = Arc::new(AtomicBool::new(false));
    let exited = Arc::new(AtomicBool::new(false));

    let monitor = {
      let slot = slot.clone();
      let stop = stop.clone();
      let exited = exited.clone();
      thread::Builder::new()
        .name(format!("{name}-monitor"))
        .spawn(move || loop {
          if stop.load(Ordering::SeqCst) {
            break;
          }
          let done = {
            let mut guard = match slot.lock() {
              Ok(g) => g,
              Err(poisoned) => poisoned.into_inner(),
            };
            match guard.as_mut() {
              Some(child) => match child.try_wait() {
                Ok(Some(status)) => {
                  exited.store(true, Ordering::SeqCst);
                  *guard = None;
                  log(&format!("{name} exited ({status})"));
                  true
                }
                Ok(None) => false,
                Err(_) => false,
              },
              None => true,
            }
          };
          if done {
            break;
          }
          thread::sleep(Duration::from_millis(200));
        })
        .ok()
    };

    Ok(Self {
      name,
      pid,
      child: slot,
      stop,
      exited,
      #[cfg(windows)]
      job,
      #[cfg(unix)]
      pgid: pid as i32,
      monitor,
      readers,
    })
  }

  pub fn pid(&self) -> u32 {
    self.pid
  }

  pub fn has_exited(&self) -> bool {
    self.exited.load(Ordering::SeqCst) || child_has_exited(&self.child)
  }
}

impl Drop for ManagedChild {
  fn drop(&mut self) {
    self.stop.store(true, Ordering::SeqCst);
    let taken = {
      let mut guard = match self.child.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
      };
      guard.take()
    };

    #[cfg(windows)]
    {
      unsafe {
        TerminateJobObject(self.job.0, 1);
      }
      if let Some(mut child) = taken {
        let _ = child.wait();
      }
    }

    #[cfg(unix)]
    {
      if let Some(mut child) = taken {
        unsafe {
          libc::kill(-self.pgid, libc::SIGTERM);
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut exited = false;
        while Instant::now() < deadline {
          match child.try_wait() {
            Ok(Some(_)) => {
              exited = true;
              break;
            }
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(_) => break,
          }
        }
        if !exited {
          unsafe {
            libc::kill(-self.pgid, libc::SIGKILL);
          }
          let _ = child.kill();
          let _ = child.wait();
        }
      }
    }

    if let Some(handle) = self.monitor.take() {
      let _ = handle.join();
    }
    for handle in self.readers.drain(..) {
      let _ = handle.join();
    }
    log(&format!("{} stopped (pid {})", self.name, self.pid));
  }
}
