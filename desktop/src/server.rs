use crate::config::{
    default_data_dir_from_home, resolve_node_binary, user_home_dir, DesktopConfig,
};
use crate::health::{is_healthy, wait_until_healthy};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Builds a PATH string that keeps the existing PATH and ensures GUI-launched
/// apps (macOS Finder/Dock, Ubuntu .desktop, Windows Start Menu) still locate
/// node, claude, codex, agy, and git.
pub fn build_enriched_path(node_bin: &Path) -> OsString {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if !p.as_os_str().is_empty() && !dirs.iter().any(|d| d == &p) {
            dirs.push(p);
        }
    };

    if let Some(parent) = node_bin.parent() {
        push_unique(parent.to_path_buf());
    }
    if let Some(current) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&current) {
            push_unique(p);
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Some(home) = user_home_dir() {
            push_unique(home.join(".local").join("bin"));
        }
        push_unique(PathBuf::from("/opt/homebrew/bin"));
        push_unique(PathBuf::from("/usr/local/bin"));
        push_unique(PathBuf::from("/usr/bin"));
        push_unique(PathBuf::from("/bin"));
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
            push_unique(appdata.join("npm"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            push_unique(local.join("agy").join("bin"));
        }
        if let Some(home) = user_home_dir() {
            push_unique(home.join(".local").join("bin"));
        }
    }

    std::env::join_paths(dirs).unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

fn default_server_home(explicit: Option<OsString>, home: Option<PathBuf>) -> Option<PathBuf> {
    if explicit.is_some() {
        return None;
    }
    home.map(|home| default_data_dir_from_home(&home))
}

/// Environment variables stripped before spawning Node.js (OWASP A05/A03)
/// to block dynamic-linker or V8/Node preload injection into the bundled daemon.
pub const STRIPPED_INJECTION_ENV: &[&str] = &[
    "NODE_OPTIONS",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "DYLD_INSERT_LIBRARIES",
    "DYLD_LIBRARY_PATH",
    "DYLD_FRAMEWORK_PATH",
];

const NODE_NOT_FOUND: &str = "Node.js (>= 18) was not found in PATH or standard installation folders. Install Node.js (macOS: `brew install node`, Ubuntu: `sudo apt install nodejs`, Windows: `winget install OpenJS.NodeJS.LTS`) and retry.";
const SERVER_JS_NOT_FOUND: &str =
    "Could not locate a2a-panel server.js. Reinstall A2A Panel or set A2A_SERVER_JS.";

#[derive(Debug, Default, PartialEq, Eq)]
struct WatchdogPolicy {
    unhealthy_streak: u32,
    backoff_exp: u32,
}

impl WatchdogPolicy {
    fn should_restart(&mut self, managed: bool, child_exited: bool, healthy: bool) -> bool {
        if !managed || healthy {
            *self = Self::default();
            return false;
        }
        self.unhealthy_streak = self.unhealthy_streak.saturating_add(1);
        child_exited || self.unhealthy_streak >= 2
    }

    fn restart_delay(&self, check_interval: Duration) -> Option<Duration> {
        if self.backoff_exp == 0 {
            return None;
        }
        if check_interval < Duration::from_secs(1) {
            return Some(Duration::from_millis(100));
        }
        let secs = 2u64.saturating_pow(self.backoff_exp.min(4)).min(30);
        Some(Duration::from_secs(secs))
    }

    fn record_restart(&mut self, healthy: bool) {
        if healthy {
            *self = Self::default();
        } else {
            self.backoff_exp = self.backoff_exp.saturating_add(1);
        }
    }
}

#[derive(Debug, Default)]
struct InnerState {
    child: Option<Child>,
    managed: bool,
    last_restart: Option<std::time::Instant>,
}

#[derive(Debug, Clone)]
pub struct ServerManager {
    config: DesktopConfig,
    resource_dir: Option<PathBuf>,
    state: Arc<Mutex<InnerState>>,
    watchdog_stop: Arc<AtomicBool>,
    watchdog_started: Arc<AtomicBool>,
    start_timeout: Duration,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    pub healthy: bool,
    pub managed: bool,
    pub dashboard_url: String,
    pub error: Option<String>,
}

impl ServerManager {
    pub fn new(config: DesktopConfig, resource_dir: Option<PathBuf>) -> Self {
        Self {
            config,
            resource_dir,
            state: Arc::new(Mutex::new(InnerState::default())),
            watchdog_stop: Arc::new(AtomicBool::new(false)),
            watchdog_started: Arc::new(AtomicBool::new(false)),
            start_timeout: Duration::from_secs(10),
        }
    }

    pub fn config(&self) -> &DesktopConfig {
        &self.config
    }

    pub fn is_managed(&self) -> bool {
        self.state.lock().map(|g| g.managed).unwrap_or(false)
    }

    pub fn host_header(&self) -> String {
        format!("{}:{}", self.config.socket_host(), self.config.port)
    }

    pub fn check_health(&self) -> HealthReport {
        let healthy = is_healthy(
            &self.config.health_addr(),
            &self.host_header(),
            Duration::from_millis(200),
        );
        HealthReport {
            healthy,
            managed: self.is_managed(),
            dashboard_url: self.config.dashboard_url(),
            error: None,
        }
    }

    /// Attaches to an already-running `a2a-panel` daemon, or spawns one managed by this desktop app.
    pub fn ensure_started(&self) -> HealthReport {
        let current = self.check_health();
        if current.healthy {
            return current;
        }

        self.launch(
            resolve_node_binary(),
            self.config
                .resolve_server_entrypoint(self.resource_dir.as_deref()),
        )
    }

    fn failure(&self, error: impl Into<String>) -> HealthReport {
        HealthReport {
            healthy: false,
            managed: false,
            dashboard_url: self.config.dashboard_url(),
            error: Some(error.into()),
        }
    }

    fn launch(&self, node_bin: Option<PathBuf>, server_js: Option<PathBuf>) -> HealthReport {
        let Some(node_bin) = node_bin else {
            return self.failure(NODE_NOT_FOUND);
        };
        let Some(server_js) = server_js else {
            return self.failure(SERVER_JS_NOT_FOUND);
        };
        if let Err(err) = crate::integrity::verify_staged_backend(&server_js) {
            return self.failure(err);
        }

        {
            let Ok(mut guard) = self.state.lock() else {
                return self.failure("Internal server lock error");
            };

            if let Some(ref mut prev) = guard.child {
                let _ = prev.try_wait();
            }

            let mut cmd = Command::new(&node_bin);
            for var in STRIPPED_INJECTION_ENV {
                cmd.env_remove(var);
            }
            cmd.arg(&server_js)
                .env("A2A_HOST", &self.config.host)
                .env("A2A_PORT", self.config.port.to_string())
                .env("PATH", build_enriched_path(&node_bin))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());

            // Prevent a console window flash when spawning node.exe from the Windows GUI app.
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }

            // Ensure a2a-panel stores data in ~/.a2a-panel (owner-only 0700 on Unix).
            if let Some(data_dir) =
                default_server_home(std::env::var_os("A2A_HOME"), user_home_dir())
            {
                let _ = crate::audit::ensure_private_dir(&data_dir);
                cmd.env("A2A_HOME", data_dir);
            }

            match cmd.spawn() {
                Ok(child) => {
                    guard.child = Some(child);
                    guard.managed = true;
                    crate::audit::log_event("server_started", &self.config.base_url());
                }
                Err(err) => {
                    return self.failure(format!("Failed to start a2a-panel server: {err}"));
                }
            }
        }

        let healthy = wait_until_healthy(
            &self.config.health_addr(),
            &self.host_header(),
            self.start_timeout,
        );
        HealthReport {
            healthy,
            managed: self.is_managed(),
            dashboard_url: self.config.dashboard_url(),
            error: if healthy {
                None
            } else {
                Some(format!(
                    "a2a-panel server did not respond at {} within {} seconds.",
                    self.config.base_url(),
                    self.start_timeout.as_secs()
                ))
            },
        }
    }

    /// Starts a lightweight 24/7 background watchdog that monitors the managed
    /// Node backend and automatically restarts it with exponential backoff if it
    /// crashes or becomes unresponsive after system sleep/wake.
    pub fn start_watchdog(&self) {
        self.start_watchdog_with_interval(Duration::from_secs(15));
    }

    pub fn start_watchdog_with_interval(&self, check_interval: Duration) {
        if self
            .watchdog_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        let mgr = self.clone();
        std::thread::spawn(move || {
            let mut policy = WatchdogPolicy::default();

            while !mgr.watchdog_stop.load(Ordering::Relaxed) {
                mgr.sleep_interruptible(check_interval);
                if mgr.watchdog_stop.load(Ordering::Relaxed) {
                    break;
                }

                let (managed, child_exited) = mgr.inspect_managed_child();
                let healthy = managed
                    && !child_exited
                    && is_healthy(
                        &mgr.config.health_addr(),
                        &mgr.host_header(),
                        Duration::from_millis(500),
                    );
                if !policy.should_restart(managed, child_exited, healthy) {
                    continue;
                }

                if let Some(delay) = policy.restart_delay(check_interval) {
                    mgr.sleep_interruptible(delay);
                    if mgr.watchdog_stop.load(Ordering::Relaxed) {
                        break;
                    }
                }

                crate::audit::log_event("server_watchdog_restart", &mgr.config.base_url());
                mgr.stop_child();
                policy.record_restart(mgr.ensure_started().healthy);
            }
        });
    }

    fn sleep_interruptible(&self, total: Duration) {
        let step = Duration::from_millis(100);
        let mut elapsed = Duration::ZERO;
        while elapsed < total && !self.watchdog_stop.load(Ordering::Relaxed) {
            let chunk = (total - elapsed).min(step);
            std::thread::sleep(chunk);
            elapsed += chunk;
        }
    }

    fn inspect_managed_child(&self) -> (bool, bool) {
        let mut guard = match self.state.lock() {
            Ok(g) => g,
            Err(_) => return (false, false),
        };
        if !guard.managed {
            return (false, false);
        }
        let exited = match guard.child.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(Some(_))),
            None => true,
        };
        (true, exited)
    }

    /// Restarts the managed server with a 2-second cooldown (OWASP A04)
    /// to prevent runaway IPC restart loops.
    pub fn restart(&self) -> HealthReport {
        const COOLDOWN: Duration = Duration::from_secs(2);
        if let Ok(mut guard) = self.state.lock() {
            if let Some(last) = guard.last_restart {
                if last.elapsed() < COOLDOWN {
                    return HealthReport {
                        healthy: false,
                        managed: guard.managed,
                        dashboard_url: self.config.dashboard_url(),
                        error: Some(
                            "Please wait a moment before restarting the local server again.".into(),
                        ),
                    };
                }
            }
            guard.last_restart = Some(std::time::Instant::now());
        }
        crate::audit::log_event("server_restarted", &self.config.base_url());
        self.stop_child();
        self.ensure_started()
    }

    /// Gracefully stops the spawned Node backend and watchdog when the desktop app exits.
    /// Does not touch an external server that was already running before app launch.
    pub fn shutdown(&self) {
        self.watchdog_stop.store(true, Ordering::SeqCst);
        self.stop_child();
    }

    fn stop_child(&self) {
        let child = {
            let mut guard = match self.state.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            if !guard.managed {
                return;
            }
            guard.managed = false;
            guard.child.take()
        };

        if let Some(mut child) = child {
            #[cfg(unix)]
            {
                let pid = child.id();
                let _ = Command::new("kill")
                    .args(["-TERM", &pid.to_string()])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                for _ in 0..20 {
                    if let Ok(Some(_)) = child.try_wait() {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
            }

            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                let pid = child.id();
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }

            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{
        backend_lock, config_for, free_port, isolated_home, repo_server_js, wait_for, FakeServer,
        TempDir,
    };
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn attaches_to_existing_healthy_server_without_taking_ownership() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req = [0u8; 512];
                let _ = stream.read(&mut req);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");
            }
        });

        let mgr = ServerManager::new(
            DesktopConfig {
                host: "127.0.0.1".into(),
                port,
                server_js_override: None,
            },
            None,
        );
        let report = mgr.ensure_started();
        assert!(report.healthy);
        assert!(!report.managed);
        assert_eq!(
            report.dashboard_url,
            format!("http://127.0.0.1:{port}/dashboard")
        );
        handle.join().unwrap();
    }

    #[test]
    fn shutdown_is_safe_when_unmanaged() {
        let mgr = ServerManager::new(
            DesktopConfig {
                host: "127.0.0.1".into(),
                port: 5188,
                server_js_override: None,
            },
            None,
        );
        mgr.shutdown();
        assert!(!mgr.is_managed());
    }

    #[test]
    fn build_enriched_path_includes_node_parent_directory() {
        let fake_node = PathBuf::from("/custom/node/bin/node");
        let enriched = build_enriched_path(&fake_node);
        let parts: Vec<PathBuf> = std::env::split_paths(&enriched).collect();
        assert_eq!(parts.first(), Some(&PathBuf::from("/custom/node/bin")));
    }

    #[test]
    fn spawns_real_backend_server_and_shuts_down_without_orphans() {
        let _lock = backend_lock();
        // Reserve a free loopback port.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let server_js = manifest_dir.parent().unwrap().join("server.js");
        assert!(server_js.is_file(), "expected repo server.js to exist");

        let mgr = ServerManager::new(
            DesktopConfig {
                host: "127.0.0.1".into(),
                port,
                server_js_override: Some(server_js),
            },
            None,
        );

        let report = mgr.ensure_started();
        assert!(
            report.healthy,
            "real Node server failed to start: {:?}",
            report.error
        );
        assert!(report.managed);
        assert!(mgr.check_health().healthy);

        mgr.shutdown();
        assert!(!mgr.is_managed());
        assert!(
            !is_healthy(
                &mgr.config().health_addr(),
                &mgr.host_header(),
                Duration::from_millis(250)
            ),
            "managed Node server must be stopped cleanly after shutdown"
        );
    }

    #[test]
    fn watchdog_auto_restarts_killed_backend_server() {
        let _lock = backend_lock();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let server_js = manifest_dir.parent().unwrap().join("server.js");
        assert!(server_js.is_file());

        let mgr = ServerManager::new(
            DesktopConfig {
                host: "127.0.0.1".into(),
                port,
                server_js_override: Some(server_js),
            },
            None,
        );

        let report = mgr.ensure_started();
        assert!(report.healthy, "initial start failed: {:?}", report.error);
        mgr.start_watchdog_with_interval(Duration::from_millis(200));

        // Simulate an unexpected crash of the managed Node child process.
        {
            let mut guard = mgr.state.lock().unwrap();
            if let Some(ref mut child) = guard.child {
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        let recovered = wait_until_healthy(
            &mgr.config().health_addr(),
            &mgr.host_header(),
            Duration::from_secs(10),
        );
        assert!(recovered, "watchdog did not auto-restart killed backend");

        mgr.shutdown();
        assert!(!is_healthy(
            &mgr.config().health_addr(),
            &mgr.host_header(),
            Duration::from_millis(250)
        ));
    }

    fn wait_for_exit(mgr: &ServerManager) {
        wait_for("the child process to exit", || {
            mgr.inspect_managed_child().1
        });
    }

    fn poisoned_manager() -> ServerManager {
        let mgr = ServerManager::new(config_for(free_port(), None), None);
        let state = mgr.state.clone();
        let _ = thread::spawn(move || {
            let _guard = state.lock().unwrap();
            panic!("poison the state lock on purpose");
        })
        .join();
        assert!(mgr.state.is_poisoned());
        mgr
    }

    #[test]
    fn launch_reports_a_missing_node_binary() {
        let mgr = ServerManager::new(config_for(5999, None), None);
        let report = mgr.launch(None, Some(repo_server_js()));
        assert!(!report.healthy);
        assert!(!report.managed);
        assert_eq!(report.dashboard_url, "http://127.0.0.1:5999/dashboard");
        assert!(report.error.unwrap().contains("Install Node.js"));
    }

    #[test]
    fn launch_reports_a_missing_server_entrypoint() {
        let mgr = ServerManager::new(config_for(free_port(), None), None);
        let report = mgr.launch(Some("node".into()), None);
        assert!(!report.healthy);
        assert!(report.error.unwrap().contains("set A2A_SERVER_JS"));
    }

    #[test]
    fn launch_reports_a_node_binary_that_cannot_run() {
        isolated_home();
        let dir = TempDir::new("no-node");
        let mgr = ServerManager::new(config_for(free_port(), None), None);
        let report = mgr.launch(Some(dir.0.join("node")), Some(repo_server_js()));
        assert!(!report.healthy);
        assert!(!mgr.is_managed());
        assert!(report
            .error
            .unwrap()
            .starts_with("Failed to start a2a-panel server:"));
    }

    #[test]
    fn launch_refuses_a_bundle_without_its_integrity_manifest() {
        isolated_home();
        let dir = TempDir::new("tampered-launch");
        dir.file(".desktop-bundle", "desktop-bundle");
        let server_js = dir.file("server.js", "process.exit(0)");
        let mgr = ServerManager::new(config_for(free_port(), None), None);
        if env!("A2A_BUNDLE_MANIFEST_SHA256").is_empty() {
            return;
        }
        let report = mgr.launch(resolve_node_binary(), Some(server_js));
        assert!(!mgr.is_managed());
        assert!(report.error.unwrap().contains("manifest is missing"));
    }

    #[test]
    fn a_server_that_never_answers_is_reported_and_then_stopped() {
        let _lock = backend_lock();
        let dir = TempDir::new("silent-server");
        let server_js = dir.file("server.js", "setInterval(() => {}, 1000)");
        let silent = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = silent.local_addr().unwrap().port();
        let mut mgr = ServerManager::new(config_for(port, Some(server_js)), None);
        mgr.start_timeout = Duration::from_secs(1);

        let report = mgr.ensure_started();
        assert!(!report.healthy);
        assert!(report.managed);
        assert_eq!(
            report.error.unwrap(),
            format!(
                "a2a-panel server did not respond at http://127.0.0.1:{port} within 1 seconds."
            )
        );
        assert_eq!(mgr.inspect_managed_child(), (true, false));

        mgr.shutdown();
        assert_eq!(mgr.inspect_managed_child(), (false, false));
    }

    #[test]
    fn a_crashed_child_is_noticed_and_replaced_by_the_next_launch() {
        let _lock = backend_lock();
        let dir = TempDir::new("crashing-server");
        let crash_js = dir.file("server.js", "process.exit(3)");
        let mut mgr = ServerManager::new(config_for(free_port(), None), None);
        mgr.start_timeout = Duration::from_millis(100);

        let node = resolve_node_binary();
        assert!(!mgr.launch(node.clone(), Some(crash_js)).healthy);
        wait_for_exit(&mgr);
        assert_eq!(mgr.inspect_managed_child(), (true, true));

        mgr.start_timeout = Duration::from_secs(20);
        let report = mgr.launch(node, Some(repo_server_js()));
        assert!(report.healthy, "{:?}", report.error);
        assert_eq!(mgr.inspect_managed_child(), (true, false));
        mgr.shutdown();
    }

    #[test]
    fn a_managed_state_without_a_child_counts_as_exited() {
        let mgr = ServerManager::new(config_for(free_port(), None), None);
        assert_eq!(mgr.inspect_managed_child(), (false, false));
        mgr.state.lock().unwrap().managed = true;
        assert_eq!(mgr.inspect_managed_child(), (true, true));
        mgr.stop_child();
        assert!(!mgr.is_managed());
    }

    #[cfg(unix)]
    #[test]
    fn a_child_that_ignores_sigterm_is_killed() {
        use std::io::BufRead;
        let mut child = Command::new("sh")
            .args([
                "-c",
                "trap '' TERM; echo ready; i=0; while [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id().to_string();
        let mut line = String::new();
        std::io::BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        assert_eq!(line, "ready\n");

        let mgr = ServerManager::new(config_for(free_port(), None), None);
        {
            let mut guard = mgr.state.lock().unwrap();
            guard.child = Some(child);
            guard.managed = true;
        }
        mgr.stop_child();
        let alive = Command::new("kill")
            .args(["-0", &pid])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success();
        assert!(!alive, "the child must be gone after the forced kill");
    }

    #[test]
    fn restart_asks_to_wait_during_the_cooldown() {
        isolated_home();
        let server = FakeServer::healthy();
        let mgr = ServerManager::new(config_for(server.port, None), None);
        assert!(mgr.restart().healthy);
        let second = mgr.restart();
        assert!(!second.healthy);
        assert!(second.error.unwrap().contains("Please wait a moment"));
    }

    #[test]
    fn a_poisoned_state_lock_is_reported_instead_of_panicking() {
        let mgr = poisoned_manager();
        let report = mgr.launch(Some("node".into()), Some(repo_server_js()));
        assert_eq!(report.error.unwrap(), "Internal server lock error");
        assert!(!mgr.is_managed());
        assert_eq!(mgr.inspect_managed_child(), (false, false));
        mgr.shutdown();
    }

    #[test]
    fn watchdog_policy_waits_for_a_second_failed_probe() {
        let mut policy = WatchdogPolicy::default();
        assert!(!policy.should_restart(true, false, false));
        assert!(policy.should_restart(true, false, false));
        assert!(!policy.should_restart(true, false, true));
        assert_eq!(policy, WatchdogPolicy::default());
        assert!(!policy.should_restart(true, false, false));
    }

    #[test]
    fn watchdog_policy_restarts_at_once_after_an_exit_but_never_when_unmanaged() {
        let mut policy = WatchdogPolicy::default();
        assert!(policy.should_restart(true, true, false));
        assert!(!policy.should_restart(false, true, false));
        assert_eq!(policy, WatchdogPolicy::default());
    }

    #[test]
    fn watchdog_policy_backs_off_up_to_sixteen_seconds() {
        let interval = Duration::from_secs(15);
        let mut policy = WatchdogPolicy::default();
        assert_eq!(policy.restart_delay(interval), None);
        let mut seconds = Vec::new();
        for _ in 0..6 {
            policy.record_restart(false);
            seconds.push(policy.restart_delay(interval).unwrap().as_secs());
        }
        assert_eq!(seconds, [2, 4, 8, 16, 16, 16]);
        assert_eq!(
            policy.restart_delay(Duration::from_millis(200)),
            Some(Duration::from_millis(100))
        );
        policy.record_restart(true);
        assert_eq!(policy.restart_delay(interval), None);
    }

    #[test]
    fn watchdog_starts_once_and_stops_on_shutdown() {
        let mgr = ServerManager::new(config_for(free_port(), None), None);
        mgr.start_watchdog();
        assert!(mgr.watchdog_started.load(Ordering::SeqCst));
        mgr.start_watchdog();
        let watched = Arc::downgrade(&mgr.state);
        mgr.shutdown();
        drop(mgr);
        wait_for("the watchdog thread to end", || watched.strong_count() == 0);
    }

    #[test]
    fn watchdog_leaves_an_unmanaged_manager_alone() {
        let mgr = ServerManager::new(config_for(free_port(), None), None);
        mgr.start_watchdog_with_interval(Duration::from_millis(5));
        thread::sleep(Duration::from_millis(60));
        assert!(!mgr.is_managed());
        assert!(mgr.state.lock().unwrap().child.is_none());
        mgr.shutdown();
    }

    #[test]
    fn server_data_folder_defaults_to_the_home_folder_only_when_unset() {
        let home = PathBuf::from("/people/someone");
        assert_eq!(
            default_server_home(None, Some(home.clone())),
            Some(home.join(".a2a-panel"))
        );
        assert_eq!(default_server_home(Some("/data".into()), Some(home)), None);
        assert_eq!(default_server_home(None, None), None);
    }
}
