use serde::Serialize;
use std::collections::VecDeque;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::io::{AsyncBufReadExt, BufReader};

static LOGIN_PATH: OnceLock<Option<String>> = OnceLock::new();
// process groups of commands left running with background: true
static BACKGROUND: Mutex<Vec<i32>> = Mutex::new(Vec::new());

/// Stops every background command; called when the app exits so dev servers don't outlive it.
pub fn kill_background() {
    for pgid in BACKGROUND.lock().unwrap().drain(..) {
        unsafe {
            libc::killpg(pgid, libc::SIGTERM);
        }
    }
}

/// GUI apps launched from Finder get a minimal PATH; ask the user's login shell for the real one, once.
fn user_shell() -> String {
    std::env::var("SHELL")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/bin/zsh".to_string())
}

/// Each command is a fresh shell, so a project's `.nvmrc` is applied on every run (when nvm is installed).
pub fn with_project_node(root: &Path, command: &str) -> String {
    if root.join(".nvmrc").is_file() {
        format!("command -v nvm >/dev/null 2>&1 && nvm use >/dev/null 2>&1; {command}")
    } else {
        command.to_string()
    }
}

pub fn login_path() -> Option<String> {
    LOGIN_PATH.get_or_init(compute_login_path).clone()
}

fn compute_login_path() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let child = std::process::Command::new(&shell)
        .arg("-ilc")
        .arg(r#"printf "%s" "$PATH""#)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let pid = child.id();
    let done = Arc::new(AtomicBool::new(false));
    let done_clone = done.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        if !done_clone.load(Ordering::Relaxed) {
            unsafe {
                libc::kill(pid as i32, libc::SIGKILL);
            }
        }
    });
    let output = child.wait_with_output().ok()?;
    done.store(true, Ordering::Relaxed);
    let path = String::from_utf8(output.stdout).ok()?;
    let path = path.trim();
    if path.is_empty() {
        None
    } else {
        Some(path.to_string())
    }
}

#[derive(Serialize)]
pub struct CmdResult {
    pub code: Option<i32>,
    pub timed_out: bool,
    pub cancelled: bool,
    pub running: bool,
    pub pid: i32,
    pub tail: String,
}

fn push_tail(tail: &mut VecDeque<String>, dropped: &mut usize, line: String) {
    if tail.len() == 200 {
        tail.pop_front();
        *dropped += 1;
    }
    tail.push_back(line);
}

pub async fn run(
    root: &Path,
    command: &str,
    timeout_s: u64,
    cancel: Arc<AtomicBool>,
    on_line: impl Fn(String) + Send + 'static,
    detach_after_s: Option<u64>,
) -> Result<CmdResult, String> {
    let timeout = std::time::Duration::from_secs(timeout_s.clamp(1, 600));
    let detach_after = detach_after_s.map(std::time::Duration::from_secs);

    // The user's shell loaded like their terminal (-i reads ~/.zshrc) so nvm/pyenv/rbenv shell functions exist
    let mut cmd = tokio::process::Command::new(user_shell());
    cmd.arg("-ilc")
        .arg(with_project_node(root, command))
        .env("POWERLEVEL9K_INSTANT_PROMPT", "off")
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    if let Some(path) = login_path() {
        cmd.env("PATH", path);
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let pid = child.id().ok_or("failed to get pid")? as i32;

    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    // split on bytes, not lines(): a non-UTF-8 byte would end lines() and stop draining the pipe until the child blocks
    let mut stdout_lines = BufReader::new(stdout).split(b'\n');
    let mut stderr_lines = BufReader::new(stderr).split(b'\n');
    let mut stdout_done = false;
    let mut stderr_done = false;

    let mut tail: VecDeque<String> = VecDeque::new();
    let mut dropped: usize = 0;
    let start = std::time::Instant::now();
    let mut timed_out = false;
    let mut cancelled = false;
    let mut running = false;

    // an interval keeps ticking under steady output; a fresh sleep per loop never fired while lines kept arriving
    let mut tick = tokio::time::interval(std::time::Duration::from_millis(200));
    loop {
        if stdout_done && stderr_done {
            break;
        }
        tokio::select! {
            line = stdout_lines.next_segment(), if !stdout_done => {
                match line {
                    Ok(Some(seg)) => {
                        let l = String::from_utf8_lossy(&seg).trim_end_matches('\r').to_string();
                        on_line(l.clone());
                        push_tail(&mut tail, &mut dropped, l);
                    }
                    _ => stdout_done = true,
                }
            }
            line = stderr_lines.next_segment(), if !stderr_done => {
                match line {
                    Ok(Some(seg)) => {
                        let l = String::from_utf8_lossy(&seg).trim_end_matches('\r').to_string();
                        on_line(l.clone());
                        push_tail(&mut tail, &mut dropped, l);
                    }
                    _ => stderr_done = true,
                }
            }
            _ = tick.tick() => {
                if cancel.load(Ordering::Relaxed) {
                    cancelled = true;
                    break;
                }
                if start.elapsed() >= timeout {
                    timed_out = true;
                    break;
                }
                if detach_after.is_some_and(|d| start.elapsed() >= d) {
                    running = true;
                    break;
                }
            }
        }
    }

    let mut tail_text = tail.into_iter().collect::<Vec<_>>().join("\n");
    if dropped > 0 {
        tail_text = format!("… ({} earlier lines)\n{}", dropped, tail_text);
    }

    if running {
        BACKGROUND.lock().unwrap().push(pid);
        // keep draining so a full pipe never blocks the server; its later output is dropped
        tokio::spawn(async move {
            while !(stdout_done && stderr_done) {
                tokio::select! {
                    l = stdout_lines.next_segment(), if !stdout_done => {
                        if !matches!(l, Ok(Some(_))) { stdout_done = true; }
                    }
                    l = stderr_lines.next_segment(), if !stderr_done => {
                        if !matches!(l, Ok(Some(_))) { stderr_done = true; }
                    }
                }
            }
            let _ = child.wait().await;
            BACKGROUND.lock().unwrap().retain(|&p| p != pid);
        });
        return Ok(CmdResult {
            code: None,
            timed_out,
            cancelled,
            running,
            pid,
            tail: tail_text,
        });
    }

    if timed_out || cancelled {
        unsafe {
            libc::killpg(pid, libc::SIGKILL);
        }
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;

    Ok(CmdResult {
        code: status.code(),
        timed_out,
        cancelled,
        running,
        pid,
        tail: tail_text,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nvmrc_prefixes_nvm_use() {
        let dir = std::env::temp_dir().join(format!("nexus-nvmrc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(with_project_node(&dir, "npm test"), "npm test");
        std::fs::write(dir.join(".nvmrc"), "22.20").unwrap();
        assert!(with_project_node(&dir, "npm test").ends_with("; npm test"));
        assert!(with_project_node(&dir, "npm test").contains("nvm use"));
    }

    #[tokio::test]
    async fn steady_output_still_times_out() {
        let root = std::env::temp_dir();
        let started = std::time::Instant::now();
        let r = run(&root, "yes", 1, Arc::new(AtomicBool::new(false)), |_| {}, None)
            .await
            .unwrap();
        assert!(r.timed_out);
        assert!(started.elapsed() < std::time::Duration::from_secs(4));
    }

    #[tokio::test]
    async fn non_utf8_output_keeps_draining() {
        let root = std::env::temp_dir();
        let r = run(
            &root,
            "printf '\\377\\n'; seq 1 100000",
            30,
            Arc::new(AtomicBool::new(false)),
            |_| {},
            None,
        )
        .await
        .unwrap();
        assert_eq!(r.code, Some(0));
        assert!(r.tail.ends_with("100000"));
    }

    fn temp_root() -> std::path::PathBuf {
        std::env::temp_dir()
    }

    #[tokio::test]
    async fn echo_succeeds() {
        let cancel = Arc::new(AtomicBool::new(false));
        let result = run(&temp_root(), "echo hi", 5, cancel, |_| {}, None)
            .await
            .unwrap();
        assert_eq!(result.code, Some(0));
        assert_eq!(result.tail, "hi");
        assert!(!result.timed_out);
        assert!(!result.cancelled);
    }

    #[tokio::test]
    async fn timeout_kills_long_command() {
        let cancel = Arc::new(AtomicBool::new(false));
        let started = std::time::Instant::now();
        let result = run(&temp_root(), "sleep 5", 1, cancel, |_| {}, None)
            .await
            .unwrap();
        assert!(result.timed_out);
        assert!(started.elapsed() < std::time::Duration::from_secs(4));
    }

    #[tokio::test]
    async fn keeps_last_200_lines_with_prefix() {
        let cancel = Arc::new(AtomicBool::new(false));
        let result = run(
            &temp_root(),
            "for i in $(seq 1 300); do echo line$i; done",
            5,
            cancel,
            |_| {},
            None,
        )
        .await
        .unwrap();
        assert_eq!(result.tail.lines().count(), 201); // 200 lines + the dropped-count prefix
        assert!(result.tail.starts_with("… (100 earlier lines)"));
        assert!(result.tail.ends_with("line300"));
    }

    #[tokio::test]
    async fn background_returns_early_and_keeps_running() {
        let started = std::time::Instant::now();
        // 3 s, not 1: a login shell under parallel test load can take over a second to print anything
        let r = run(&temp_root(), "echo up; sleep 30", 120, Arc::new(AtomicBool::new(false)), |_| {}, Some(3))
            .await
            .unwrap();
        assert!(r.running && !r.timed_out);
        assert_eq!(r.tail, "up");
        assert!(started.elapsed() < std::time::Duration::from_secs(6));
        assert_eq!(unsafe { libc::killpg(r.pid, 0) }, 0); // still alive
        kill_background();
    }

    #[tokio::test]
    async fn cancel_stops_long_command() {
        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_clone = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            cancel_clone.store(true, Ordering::Relaxed);
        });
        let started = std::time::Instant::now();
        let result = run(&temp_root(), "sleep 5", 120, cancel, |_| {}, None)
            .await
            .unwrap();
        assert!(result.cancelled);
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
    }
}
