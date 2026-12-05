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
        let addr = self.config.health_addr();
        let host_header = self.host_header();

        if is_healthy(&addr, &host_header, Duration::from_millis(200)) {
            return HealthReport {
                healthy: true,
                managed: self.is_managed(),
                dashboard_url: self.config.dashboard_url(),
                error: None,
            };
        }

        let node_bin = match resolve_node_binary() {
            Some(bin) => bin,
            None => {
                return HealthReport {
                    healthy: false,
                    managed: false,
                    dashboard_url: self.config.dashboard_url(),
                    error: Some(
                        "Node.js (>= 18) was not found in PATH or standard installation folders. Install Node.js (macOS: `brew install node`, Ubuntu: `sudo apt install nodejs`, Windows: `winget install OpenJS.NodeJS.LTS`) and retry."
                            .into(),
                    ),
                };
            }
        };

        let server_js = match self
            .config
            .resolve_server_entrypoint(self.resource_dir.as_deref())
        {
            Some(p) => p,
            None => {
                return HealthReport {
                    healthy: false,
                    managed: false,
                    dashboard_url: self.config.dashboard_url(),
                    error: Some(
                        "Could not locate a2a-panel server.js. Reinstall A2A Panel or set A2A_SERVER_JS."
                            .into(),
                    ),
                };
            }
        };

        if let Err(err) = crate::integrity::verify_staged_backend(&server_js) {
            return HealthReport {
                healthy: false,
                managed: false,
                dashboard_url: self.config.dashboard_url(),
                error: Some(err),
            };
        }

        {
            let mut guard = match self.state.lock() {
                Ok(g) => g,
                Err(_) => {
                    return HealthReport {
                        healthy: false,
                        managed: false,
                        dashboard_url: self.config.dashboard_url(),
                        error: Some("Internal server lock error".into()),
                    };
                }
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
            if std::env::var_os("A2A_HOME").is_none() {
                if let Some(home) = user_home_dir() {
                    let data_dir = default_data_dir_from_home(&home);
                    let _ = crate::audit::ensure_private_dir(&data_dir);
                    cmd.env("A2A_HOME", data_dir);
                }
            }

            match cmd.spawn() {
                Ok(child) => {
                    guard.child = Some(child);
                    guard.managed = true;
                    crate::audit::log_event("server_started", &self.config.base_url());
                }
                Err(err) => {
                    return HealthReport {
                        healthy: false,
                        managed: false,
                        dashboard_url: self.config.dashboard_url(),
                        error: Some(format!("Failed to start a2a-panel server: {err}")),
                    };
                }
            }
        }

        let healthy = wait_until_healthy(&addr, &host_header, Duration::from_secs(10));
        HealthReport {
            healthy,
            managed: self.is_managed(),
            dashboard_url: self.config.dashboard_url(),
            error: if healthy {
                None
            } else {
                Some(format!(
                    "a2a-panel server did not respond at {} within 10 seconds.",
                    self.config.base_url()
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
            let mut unhealthy_streak: u32 = 0;
            let mut backoff_exp: u32 = 0;

            while !mgr.watchdog_stop.load(Ordering::Relaxed) {
                mgr.sleep_interruptible(check_interval);
                if mgr.watchdog_stop.load(Ordering::Relaxed) {
                    break;
                }

                let (managed, child_exited) = mgr.inspect_managed_child();
                if !managed {
                    unhealthy_streak = 0;
                    backoff_exp = 0;
                    continue;
                }

                let healthy = !child_exited
                    && is_healthy(
                        &mgr.config.health_addr(),
                        &mgr.host_header(),
                        Duration::from_millis(500),
                    );

                if healthy {
                    unhealthy_streak = 0;
                    backoff_exp = 0;
                    continue;
                }

                unhealthy_streak = unhealthy_streak.saturating_add(1);
                if !child_exited && unhealthy_streak < 2 {
                    continue;
                }

                let delay = if check_interval < Duration::from_secs(1) {
                    Duration::from_millis(100)
                } else {
                    let secs = 2u64.saturating_pow(backoff_exp.min(4)).min(30);
                    Duration::from_secs(secs)
                };
                if backoff_exp > 0 {
                    mgr.sleep_interruptible(delay);
                    if mgr.watchdog_stop.load(Ordering::Relaxed) {
                        break;
                    }
                }

                crate::audit::log_event("server_watchdog_restart", &mgr.config.base_url());
                mgr.stop_child();
                let report = mgr.ensure_started();
                if report.healthy {
                    unhealthy_streak = 0;
                    backoff_exp = 0;
                } else {
                    backoff_exp = backoff_exp.saturating_add(1);
                }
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

    static E2E_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn spawns_real_backend_server_and_shuts_down_without_orphans() {
        let _lock = E2E_LOCK.lock().unwrap();
        // Reserve a free loopback port.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let server_js = manifest_dir.parent().unwrap().join("server.js");
        assert!(server_js.is_file(), "expected repo server.js to exist");

        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp_home = std::env::temp_dir().join(format!("a2a-rust-e2e-{nonce}"));
        std::fs::create_dir_all(&temp_home).unwrap();
        std::env::set_var("A2A_HOME", &temp_home);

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

        std::env::remove_var("A2A_HOME");
        let _ = std::fs::remove_dir_all(&temp_home);
    }

    #[test]
    fn watchdog_auto_restarts_killed_backend_server() {
        let _lock = E2E_LOCK.lock().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let server_js = manifest_dir.parent().unwrap().join("server.js");
        assert!(server_js.is_file());

        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp_home = std::env::temp_dir().join(format!("a2a-rust-watchdog-{nonce}"));
        std::fs::create_dir_all(&temp_home).unwrap();
        std::env::set_var("A2A_HOME", &temp_home);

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

        std::env::remove_var("A2A_HOME");
        let _ = std::fs::remove_dir_all(&temp_home);
    }
}
