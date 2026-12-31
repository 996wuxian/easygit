use std::{
    io::{self, Read},
    process::{Child, Command, Output, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Receiver, TryRecvError},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};

#[cfg(windows)]
struct ProcessJob(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl ProcessJob {
    fn new() -> io::Result<Self> {
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        // An unnamed job is private to this command. Closing its sole handle
        // terminates its descendants even if taskkill is unavailable/denied.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self(handle);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let success = unsafe {
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const std::ffi::c_void,
                std::mem::size_of_val(&limits) as u32,
            )
        };
        if success == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }

    fn assign(&self, child: &Child) -> io::Result<()> {
        use std::os::windows::io::AsRawHandle;
        let success = unsafe {
            windows_sys::Win32::System::JobObjects::AssignProcessToJobObject(
                self.0,
                child.as_raw_handle(),
            )
        };
        if success == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }
}

#[cfg(windows)]
impl Drop for ProcessJob {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

const DEFAULT_STDOUT_LIMIT: usize = 64 * 1024 * 1024;
const DEFAULT_STDERR_LIMIT: usize = 1024 * 1024;
const NETWORK_STDERR_LIMIT: usize = 4 * 1024 * 1024;
const RECENT_STDERR_TAIL_LIMIT: usize = 4096;
type ProgressCallback<'a> = &'a mut dyn FnMut(&[u8]);

#[derive(Clone, Copy)]
enum PipeLimit {
    Reject(usize),
    Prefix(usize),
}

fn read_pipe(
    pipe: impl Read + Send + 'static,
    limit: PipeLimit,
    activity: Option<(Instant, Arc<AtomicU64>)>,
) -> Receiver<io::Result<Vec<u8>>> {
    read_pipe_observed(pipe, limit, None, activity)
}

fn read_pipe_observed(
    mut pipe: impl Read + Send + 'static,
    limit: PipeLimit,
    progress: Option<mpsc::SyncSender<Vec<u8>>>,
    activity: Option<(Instant, Arc<AtomicU64>)>,
) -> Receiver<io::Result<Vec<u8>>> {
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = match limit {
            PipeLimit::Reject(limit) => (|| {
                let mut buffer = [0; 4096];
                loop {
                    let count = match pipe.read(&mut buffer) {
                        Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                        result => result?,
                    };
                    if count == 0 {
                        return Ok(bytes);
                    }
                    if let Some((started, clock)) = &activity {
                        let elapsed = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
                        clock.store(elapsed, Ordering::Relaxed);
                    }
                    if bytes.len().saturating_add(count) > limit {
                        return Err(io::Error::new(
                                io::ErrorKind::InvalidData,
                                format!("Git 输出超过允许的大小（{limit} 字节），已停止本次任务。操作可能已部分完成，请刷新仓库状态后再继续。"),
                            ));
                    }
                    bytes.extend_from_slice(&buffer[..count]);
                    if let Some(sender) = &progress {
                        let _ = sender.try_send(buffer[..count].to_vec());
                    }
                }
            })(),
            PipeLimit::Prefix(limit) => {
                // Preserve a prefix for callers that deliberately truncate,
                // but drain the rest so the child can exit and report errors.
                (&mut pipe)
                    .take(limit as u64)
                    .read_to_end(&mut bytes)
                    .and_then(|_| io::copy(&mut pipe, &mut io::sink()))
                    .map(|_| bytes)
            }
        };
        let _ = sender.send(result);
    });
    receiver
}

fn append_recent_tail(tail: &mut Vec<u8>, chunk: &[u8]) {
    if chunk.len() >= RECENT_STDERR_TAIL_LIMIT {
        tail.clear();
        tail.extend_from_slice(&chunk[chunk.len() - RECENT_STDERR_TAIL_LIMIT..]);
        return;
    }
    let overflow = tail
        .len()
        .saturating_add(chunk.len())
        .saturating_sub(RECENT_STDERR_TAIL_LIMIT);
    if overflow > 0 {
        tail.drain(..overflow);
    }
    tail.extend_from_slice(chunk);
}

fn last_status_line(bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(bytes);
    text.split(['\r', '\n'])
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(200).collect())
}

fn receive_pipe(receiver: &Receiver<io::Result<Vec<u8>>>) -> io::Result<Option<Vec<u8>>> {
    match receiver.try_recv() {
        Ok(result) => result.map(Some),
        Err(TryRecvError::Empty) => Ok(None),
        Err(TryRecvError::Disconnected) => Err(io::Error::other("无法读取 Git 输出。")),
    }
}

fn stop_process_tree(child: &mut Child) {
    // Do not target a PID after the child has already exited: it may be reused.
    // On Windows, callers drop the ProcessJob handle first so kernel teardown
    // starts immediately; wait briefly before falling back to taskkill.
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    #[cfg(windows)]
    {
        let job_wait = Instant::now() + Duration::from_millis(25);
        while Instant::now() < job_wait {
            thread::sleep(Duration::from_millis(2));
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
        }
    }
    // Terminate the tree before the root: Git may be waiting on SSH or a hook.
    // Only the PID returned by our own Command::spawn is ever targeted.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut killer = Command::new("taskkill");
        killer
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x08000000);
        if let Ok(mut killer) = killer.spawn() {
            let deadline = Instant::now() + Duration::from_secs(2);
            loop {
                if matches!(killer.try_wait(), Ok(Some(_))) {
                    break;
                }
                if Instant::now() >= deadline {
                    let _ = killer.kill();
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
        }
    }
    let _ = child.kill();
    let deadline = Instant::now() + Duration::from_secs(1);
    while !matches!(child.try_wait(), Ok(Some(_))) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
}

/// Drain both output pipes concurrently and enforce a deadline for process and
/// pipe completion. A descendant holding an inherited pipe cannot block the UI.
pub fn output_with_timeout(command: &mut Command, timeout: Duration) -> io::Result<Output> {
    output_with_limit(command, timeout, DEFAULT_STDOUT_LIMIT, DEFAULT_STDERR_LIMIT)
}

/// Bound both output streams independently while retaining the timeout and
/// process-tree cleanup used for all Git commands.
pub fn output_with_limit(
    command: &mut Command,
    timeout: Duration,
    stdout_limit: usize,
    stderr_limit: usize,
) -> io::Result<Output> {
    output_with_policy(
        command,
        timeout,
        None,
        PipeLimit::Reject(stdout_limit),
        stderr_limit,
        None,
        None,
    )
}

pub fn output_with_prefix(
    command: &mut Command,
    timeout: Duration,
    stdout_prefix: usize,
    stderr_limit: usize,
) -> io::Result<Output> {
    output_with_policy(
        command,
        timeout,
        None,
        PipeLimit::Prefix(stdout_prefix),
        stderr_limit,
        None,
        None,
    )
}

/// Cancellable read-only tasks retain the same output limits, deadline and
/// Windows job cleanup, without waiting for the normal process timeout.
pub fn output_with_cancellation(
    command: &mut Command,
    timeout: Duration,
    stdout_limit: usize,
    stderr_limit: usize,
    cancelled: &AtomicBool,
) -> io::Result<Output> {
    output_with_policy(
        command,
        timeout,
        None,
        PipeLimit::Reject(stdout_limit),
        stderr_limit,
        Some(cancelled),
        None,
    )
}

/// Stream bounded stderr progress while retaining cancellation and tree cleanup.
#[cfg(test)]
fn output_with_progress(
    command: &mut Command,
    timeout: Duration,
    cancelled: &AtomicBool,
    progress: &mut dyn FnMut(&[u8]),
) -> io::Result<Output> {
    output_with_policy(
        command,
        timeout,
        None,
        PipeLimit::Reject(DEFAULT_STDOUT_LIMIT),
        NETWORK_STDERR_LIMIT,
        Some(cancelled),
        Some(progress),
    )
}

/// Stream stderr progress for remote Git commands, enforcing both an overall
/// wall-clock deadline and a silent/idle deadline that resets on output.
pub fn output_with_network_progress(
    command: &mut Command,
    total_timeout: Duration,
    idle_timeout: Duration,
    cancelled: Option<&AtomicBool>,
    progress: Option<ProgressCallback<'_>>,
) -> io::Result<Output> {
    output_with_policy(
        command,
        total_timeout,
        Some(idle_timeout),
        PipeLimit::Reject(DEFAULT_STDOUT_LIMIT),
        NETWORK_STDERR_LIMIT,
        cancelled,
        progress,
    )
}

fn output_with_policy(
    command: &mut Command,
    timeout: Duration,
    idle_timeout: Option<Duration>,
    stdout_limit: PipeLimit,
    stderr_limit: usize,
    cancelled: Option<&AtomicBool>,
    mut progress: Option<ProgressCallback<'_>>,
) -> io::Result<Output> {
    if cancelled.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
        return Err(io::Error::new(io::ErrorKind::Interrupted, "搜索已取消。"));
    }
    #[cfg(windows)]
    let mut process_job = Some(ProcessJob::new()?);
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn()?;
    #[cfg(windows)]
    if let Err(error) = process_job.as_ref().unwrap().assign(&child) {
        drop(process_job.take());
        stop_process_tree(&mut child);
        return Err(error);
    }
    let started = Instant::now();
    let activity = idle_timeout.map(|_| Arc::new(AtomicU64::new(0)));
    let stdout_receiver = read_pipe(
        child.stdout.take().expect("stdout is piped"),
        stdout_limit,
        activity.as_ref().map(|clock| (started, clock.clone())),
    );
    let (progress_sender, progress_receiver) = mpsc::sync_channel(32);
    let observe_stderr = progress.is_some() || idle_timeout.is_some();
    let stderr_receiver = read_pipe_observed(
        child.stderr.take().expect("stderr is piped"),
        PipeLimit::Reject(stderr_limit),
        observe_stderr.then_some(progress_sender),
        activity.as_ref().map(|clock| (started, clock.clone())),
    );
    let deadline = started + timeout;
    let mut recent_stderr = Vec::new();
    let mut status = None;
    let mut stdout = None;
    let mut stderr = None;
    let mut poll_ms = 1u64;
    loop {
        for bytes in progress_receiver.try_iter() {
            if idle_timeout.is_some() {
                append_recent_tail(&mut recent_stderr, &bytes);
            }
            if let Some(callback) = progress.as_mut() {
                callback(&bytes);
            }
        }
        if cancelled.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
            #[cfg(windows)]
            drop(process_job.take());
            stop_process_tree(&mut child);
            return Err(io::Error::new(io::ErrorKind::Interrupted, "搜索已取消。"));
        }
        let poll = (|| -> io::Result<()> {
            if status.is_none() {
                status = child.try_wait()?;
            }
            if stdout.is_none() {
                stdout = receive_pipe(&stdout_receiver)?;
            }
            if stderr.is_none() {
                stderr = receive_pipe(&stderr_receiver)?;
            }
            Ok(())
        })();
        if let Err(error) = poll {
            #[cfg(windows)]
            drop(process_job.take());
            stop_process_tree(&mut child);
            return Err(error);
        }
        if let (Some(status), Some(stdout), Some(stderr)) =
            (status, stdout.as_mut(), stderr.as_mut())
        {
            return Ok(Output {
                status,
                stdout: std::mem::take(stdout),
                stderr: std::mem::take(stderr),
            });
        }
        let now = Instant::now();
        if now >= deadline {
            for bytes in progress_receiver.try_iter() {
                if idle_timeout.is_some() {
                    append_recent_tail(&mut recent_stderr, &bytes);
                }
            }
            #[cfg(windows)]
            drop(process_job.take());
            stop_process_tree(&mut child);
            let base = "Git 操作超时，已停止本次任务。操作可能已部分完成，请刷新仓库状态后再继续。";
            let message = match last_status_line(&recent_stderr) {
                Some(line) if idle_timeout.is_some() => format!("{base}\n最后状态：{line}"),
                _ => base.to_owned(),
            };
            return Err(io::Error::new(io::ErrorKind::TimedOut, message));
        }
        if let (Some(idle), Some(clock)) = (idle_timeout, &activity) {
            let last_ms = clock.load(Ordering::Relaxed) as u128;
            let elapsed_ms = now.duration_since(started).as_millis();
            if elapsed_ms.saturating_sub(last_ms) >= idle.as_millis() {
                for bytes in progress_receiver.try_iter() {
                    append_recent_tail(&mut recent_stderr, &bytes);
                }
                #[cfg(windows)]
                drop(process_job.take());
                stop_process_tree(&mut child);
                let base = "Git 远程操作长时间无响应，已停止本次任务。操作可能已部分完成，请刷新仓库状态后再继续。";
                let message = match last_status_line(&recent_stderr) {
                    Some(line) => format!("{base}\n最后状态：{line}"),
                    None => base.to_owned(),
                };
                return Err(io::Error::new(io::ErrorKind::TimedOut, message));
            }
        }
        thread::sleep(Duration::from_millis(poll_ms));
        poll_ms = (poll_ms * 2).min(10);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    // Allow both Windows test processes to start under parallel CI load.
    // A surviving leaf must write its marker after the timeout, not before it.
    #[cfg(windows)]
    const TREE_TIMEOUT: Duration = Duration::from_secs(3);
    #[cfg(windows)]
    const LEAF_DELAY: Duration = Duration::from_secs(TREE_TIMEOUT.as_secs() + 1);

    #[test]
    fn fixture() {
        match std::env::var("ESAYGIT_PROCESS_TEST").as_deref() {
            Ok("sleep") => thread::sleep(Duration::from_secs(20)),
            Ok("pipes") => {
                io::stdout().write_all(&vec![b'x'; 256 * 1024]).unwrap();
                io::stderr().write_all(&vec![b'y'; 256 * 1024]).unwrap();
            }
            Ok("progress") => {
                io::stderr()
                    .write_all(b"Receiving objects: 42% (42/100)\r")
                    .unwrap();
                io::stderr().flush().unwrap();
                thread::sleep(Duration::from_secs(20));
            }
            Ok("steady-progress") => {
                for step in 1..=6 {
                    let line = format!("Writing objects: {}% ({step}/6)\r", step * 16);
                    io::stderr().write_all(line.as_bytes()).unwrap();
                    io::stderr().flush().unwrap();
                    thread::sleep(Duration::from_millis(70));
                }
            }
            Ok("stdout-overflow") => {
                io::stdout().write_all(&vec![b'x'; 256 * 1024]).ok();
                thread::sleep(Duration::from_secs(20));
            }
            Ok("stderr-overflow") => {
                io::stderr().write_all(&vec![b'y'; 256 * 1024]).ok();
                thread::sleep(Duration::from_secs(20));
            }
            #[cfg(windows)]
            Ok("tree") => {
                let mut child = fixture_command("leaf").spawn().unwrap();
                child.wait().unwrap();
            }
            #[cfg(windows)]
            Ok("leaf") => {
                let marker = std::env::var("ESAYGIT_PROCESS_MARKER").unwrap();
                std::fs::write(format!("{marker}.started"), "started").unwrap();
                thread::sleep(LEAF_DELAY);
                std::fs::write(marker, "still running").unwrap();
                thread::sleep(Duration::from_secs(20));
            }
            _ => {}
        }
    }

    fn fixture_command(mode: &str) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args(["--exact", "process::tests::fixture", "--nocapture"])
            .env("ESAYGIT_PROCESS_TEST", mode)
            .stdin(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        command
    }

    #[test]
    fn sleeping_child_times_out_without_waiting_for_its_natural_exit() {
        let started = Instant::now();
        let error = output_with_timeout(&mut fixture_command("sleep"), Duration::from_millis(100))
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert!(error.to_string().contains("刷新仓库状态"));
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn large_stdout_and_stderr_are_drained_without_pipe_deadlock() {
        let result =
            output_with_timeout(&mut fixture_command("pipes"), Duration::from_secs(5)).unwrap();
        assert!(result.status.success());
        assert!(result.stdout.len() >= 256 * 1024);
        assert!(result.stderr.len() >= 256 * 1024);
    }

    #[test]
    fn pipe_limit_accepts_exact_size_and_rejects_one_extra_byte() {
        for (length, succeeds) in [(1024, true), (1025, false)] {
            let receiver = read_pipe(
                io::Cursor::new(vec![b'x'; length]),
                PipeLimit::Reject(1024),
                None,
            );
            let result = receiver.recv().unwrap();
            assert_eq!(result.is_ok(), succeeds);
            if !succeeds {
                assert_eq!(result.unwrap_err().kind(), io::ErrorKind::InvalidData);
            }
        }
    }

    #[test]
    fn prefix_mode_drains_large_output_and_preserves_process_status() {
        let result = output_with_prefix(
            &mut fixture_command("pipes"),
            Duration::from_secs(5),
            1024,
            512 * 1024,
        )
        .unwrap();
        assert!(result.status.success());
        assert_eq!(result.stdout.len(), 1024);
        assert!(result.stderr.len() >= 256 * 1024);
    }

    #[test]
    fn oversized_stdout_and_stderr_stop_the_child_promptly() {
        for mode in ["stdout-overflow", "stderr-overflow"] {
            let started = Instant::now();
            let error = output_with_limit(
                &mut fixture_command(mode),
                Duration::from_secs(10),
                32 * 1024,
                32 * 1024,
            )
            .unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::InvalidData, "{mode}");
            assert!(error.to_string().contains("超过允许的大小"));
            assert!(started.elapsed() < Duration::from_secs(5), "{mode}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn timeout_stops_descendants_of_the_owned_child() {
        let directory = tempfile::tempdir().unwrap();
        let marker = directory.path().join("leaf-was-not-stopped");
        let mut command = fixture_command("tree");
        command.env("ESAYGIT_PROCESS_MARKER", &marker);
        let error = output_with_timeout(&mut command, TREE_TIMEOUT).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert!(std::path::Path::new(&format!("{}.started", marker.display())).exists());
        thread::sleep(LEAF_DELAY + Duration::from_millis(200));
        assert!(
            !marker.exists(),
            "the descendant must not survive the timeout"
        );
    }

    #[test]
    fn cancellation_stops_a_running_child_without_waiting_for_its_timeout() {
        let cancelled = std::sync::Arc::new(AtomicBool::new(false));
        let worker_flag = cancelled.clone();
        let started = Instant::now();
        let worker = thread::spawn(move || {
            output_with_cancellation(
                &mut fixture_command("sleep"),
                Duration::from_secs(20),
                1024,
                1024,
                &worker_flag,
            )
        });
        thread::sleep(Duration::from_millis(80));
        cancelled.store(true, Ordering::Relaxed);
        let error = worker.join().unwrap().unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::Interrupted);
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn progress_is_delivered_before_exit_and_can_cancel_the_process() {
        let cancelled = AtomicBool::new(false);
        let started = Instant::now();
        let mut seen = Vec::new();
        let error = output_with_progress(
            &mut fixture_command("progress"),
            Duration::from_secs(5),
            &cancelled,
            &mut |bytes| {
                seen.extend_from_slice(bytes);
                cancelled.store(true, Ordering::Relaxed);
            },
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::Interrupted);
        assert!(String::from_utf8_lossy(&seen).contains("42%"));
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn network_progress_resets_idle_timeout_while_output_continues() {
        let mut seen = Vec::new();
        let output = output_with_network_progress(
            &mut fixture_command("steady-progress"),
            Duration::from_secs(5),
            Duration::from_millis(250),
            None,
            Some(&mut |bytes| seen.extend_from_slice(bytes)),
        )
        .unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&seen).contains("Writing objects: 96%"));
    }

    #[test]
    fn network_idle_timeout_stops_silent_child_and_preserves_last_status() {
        let started = Instant::now();
        let error = output_with_network_progress(
            &mut fixture_command("progress"),
            Duration::from_secs(10),
            Duration::from_millis(220),
            None,
            None,
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert!(error.to_string().contains("长时间无响应"));
        assert!(error
            .to_string()
            .contains("Receiving objects: 42% (42/100)"));
        assert!(started.elapsed() < Duration::from_secs(4));
    }
}
