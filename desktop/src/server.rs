use crate::config::{resolve_node_binary, DesktopConfig};
use crate::health::{is_healthy, wait_until_healthy};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Debug, Default)]
struct InnerState {
    child: Option<Child>,
    managed: bool,
}

#[derive(Debug, Clone)]
pub struct ServerManager {
    config: DesktopConfig,
    resource_dir: Option<PathBuf>,
    state: Arc<Mutex<InnerState>>,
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
            Duration::from_millis(250),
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

        if is_healthy(&addr, &host_header, Duration::from_millis(250)) {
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
                        "Node.js (>= 18) was not found in PATH or standard Homebrew/system folders. Install Node.js (e.g. `brew install node` or `sudo apt install nodejs`) and retry."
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

            // Clean up any exited previous child before spawning a new one.
            if let Some(ref mut prev) = guard.child {
                let _ = prev.try_wait();
            }

            let mut cmd = Command::new(&node_bin);
            cmd.arg(&server_js)
                .env("A2A_HOST", &self.config.host)
                .env("A2A_PORT", self.config.port.to_string())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());

            // Ensure a2a-panel stores data in ~/.a2a-panel when launched from a bundled app.
            if std::env::var_os("A2A_HOME").is_none() {
                if let Some(home) = std::env::var_os("HOME") {
                    let current = PathBuf::from(&home).join(".a2a-panel");
                    let legacy = PathBuf::from(&home).join(".agy-bridge");
                    let data_dir = if !current.exists() && legacy.exists() {
                        legacy
                    } else {
                        current
                    };
                    cmd.env("A2A_HOME", data_dir);
                }
            }

            match cmd.spawn() {
                Ok(child) => {
                    guard.child = Some(child);
                    guard.managed = true;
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

    pub fn restart(&self) -> HealthReport {
        self.shutdown();
        self.ensure_started()
    }

    /// Gracefully stops the spawned Node backend when the desktop app exits.
    /// Does not touch an external server that was already running before app launch.
    pub fn shutdown(&self) {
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
        assert_eq!(report.dashboard_url, format!("http://127.0.0.1:{port}/dashboard"));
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
}
