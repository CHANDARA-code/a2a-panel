use std::env;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub const DEFAULT_HOST: &str = "127.0.0.1";
pub const DEFAULT_PORT: u16 = 5188;

/// Allowed loopback hostnames matching `src/server.js`.
pub fn is_loopback_host(host: &str) -> bool {
    matches!(host.trim(), "127.0.0.1" | "localhost" | "::1")
}

/// Validates that an external URL uses an explicit safe scheme, has no control characters,
/// and carries no embedded userinfo credentials (OWASP A03 / A10) before handing it to OS launchers.
pub fn is_safe_external_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return false;
    }
    let Ok(parsed) = tauri::Url::parse(trimmed) else {
        return false;
    };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    // Block cloud instance metadata endpoints even over HTTPS.
    if is_blocked_metadata_host(host) {
        return false;
    }
    match parsed.scheme() {
        "https" => true,
        "http" => matches!(host, "127.0.0.1" | "localhost" | "[::1]"),
        _ => false,
    }
}

/// Blocks cloud metadata endpoints (AWS/GCP/Azure/OpenStack IMDS) to prevent SSRF (OWASP A10).
pub fn is_blocked_metadata_host(host: &str) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "169.254.169.254"
            | "169.254.170.2"
            | "[fd00:ec2::254]"
            | "metadata.google.internal"
            | "metadata.goog"
    )
}

/// Resolves the user's home directory across macOS, Linux, and Windows.
pub fn user_home_dir() -> Option<PathBuf> {
    home_dir_from(&|key| env::var_os(key))
}

fn home_dir_from(var: &dyn Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    var("HOME")
        .or_else(|| var("USERPROFILE"))
        .map(PathBuf::from)
}

/// Picks `~/.a2a-panel` (preserving legacy `~/.agy-bridge` if already present).
pub fn default_data_dir_from_home(home: &Path) -> PathBuf {
    let current = home.join(".a2a-panel");
    let legacy = home.join(".agy-bridge");
    if !current.exists() && legacy.exists() {
        legacy
    } else {
        current
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopConfig {
    pub host: String,
    pub port: u16,
    pub server_js_override: Option<PathBuf>,
}

impl DesktopConfig {
    pub fn from_env() -> Self {
        Self::from_vars(&|key| env::var_os(key))
    }

    fn from_vars(var: &dyn Fn(&str) -> Option<OsString>) -> Self {
        let text = |key: &str| var(key).and_then(|v| v.into_string().ok());
        let raw_host = text("A2A_HOST").unwrap_or_else(|| DEFAULT_HOST.to_string());
        let host = if is_loopback_host(&raw_host) {
            raw_host.trim().to_string()
        } else {
            DEFAULT_HOST.to_string()
        };

        let port = text("A2A_PORT")
            .and_then(|v| v.trim().parse::<u16>().ok())
            .filter(|&p| p > 0)
            .unwrap_or(DEFAULT_PORT);

        let server_js_override = text("A2A_SERVER_JS")
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);

        Self {
            host,
            port,
            server_js_override,
        }
    }

    pub fn socket_host(&self) -> &str {
        if self.host == "::1" {
            "[::1]"
        } else {
            &self.host
        }
    }

    pub fn base_url(&self) -> String {
        format!("http://{}:{}", self.socket_host(), self.port)
    }

    pub fn dashboard_url(&self) -> String {
        format!("{}/dashboard", self.base_url())
    }

    pub fn health_addr(&self) -> String {
        let connect_host = if self.host == "localhost" {
            "127.0.0.1"
        } else {
            self.socket_host()
        };
        format!("{}:{}", connect_host, self.port)
    }

    /// Locates the `server.js` entrypoint for `a2a-panel` by checking:
    /// 1. Explicit `A2A_SERVER_JS` override
    /// 2. Bundled Tauri resource directory (`backend/server.js`)
    /// 3. Development repository root (`../server.js` or `./server.js`)
    /// 4. Common global npm / Homebrew / Windows installation locations
    pub fn resolve_server_entrypoint(&self, resource_dir: Option<&Path>) -> Option<PathBuf> {
        if let Some(ref custom) = self.server_js_override {
            if custom.is_file() {
                return Some(custom.clone());
            }
        }

        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(dir) = resource_dir {
            candidates.push(dir.join("backend").join("server.js"));
            candidates.push(dir.join("server.js"));
        }

        if let Ok(cwd) = env::current_dir() {
            candidates.push(cwd.join("server.js"));
            if let Some(parent) = cwd.parent() {
                candidates.push(parent.join("server.js"));
            }
        }

        if let Ok(exe) = env::current_exe() {
            for ancestor in exe.ancestors().take(6) {
                candidates.push(ancestor.join("server.js"));
            }
        }

        // Common Homebrew & global npm paths on macOS and Ubuntu.
        candidates.push(PathBuf::from(
            "/opt/homebrew/lib/node_modules/a2a-panel/server.js",
        ));
        candidates.push(PathBuf::from(
            "/usr/local/lib/node_modules/a2a-panel/server.js",
        ));
        candidates.push(PathBuf::from("/usr/lib/node_modules/a2a-panel/server.js"));

        // Common global npm paths on Windows.
        candidates.extend(windows_npm_entrypoint(env::var_os("APPDATA")));

        candidates.into_iter().find(|path| path.is_file())
    }
}

fn windows_npm_entrypoint(appdata: Option<OsString>) -> Option<PathBuf> {
    appdata.map(|dir| {
        PathBuf::from(dir)
            .join("npm")
            .join("node_modules")
            .join("a2a-panel")
            .join("server.js")
    })
}

/// Locates a usable `node` executable even when launched from GUI launchers (Finder, Start Menu)
/// where shell PATH adjustments may not be present.
pub fn resolve_node_binary() -> Option<PathBuf> {
    find_node_binary(&|key| env::var_os(key), &system_node_paths())
}

fn system_node_paths() -> Vec<PathBuf> {
    #[cfg(target_os = "windows")]
    let paths = [
        r"C:\Program Files\nodejs\node.exe",
        r"C:\ProgramData\chocolatey\bin\node.exe",
    ];
    #[cfg(not(target_os = "windows"))]
    let paths = [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
    ];
    paths.iter().map(PathBuf::from).collect()
}

fn find_node_binary(
    var: &dyn Fn(&str) -> Option<OsString>,
    system_paths: &[PathBuf],
) -> Option<PathBuf> {
    if let Some(explicit) = var("A2A_NODE_BIN").and_then(|v| v.into_string().ok()) {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return Some(p);
        }
    }

    if let Some(path_var) = var("PATH") {
        for dir in env::split_paths(&path_var) {
            let candidate = dir.join(node_filename());
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let mut fallbacks: Vec<PathBuf> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        if let Some(pf) = var("ProgramFiles").map(PathBuf::from) {
            fallbacks.push(pf.join("nodejs").join("node.exe"));
        }
        if let Some(pf86) = var("ProgramFiles(x86)").map(PathBuf::from) {
            fallbacks.push(pf86.join("nodejs").join("node.exe"));
        }
        fallbacks.extend_from_slice(system_paths);
        if let Some(local) = var("LOCALAPPDATA").map(PathBuf::from) {
            fallbacks.push(local.join("Volta").join("bin").join("node.exe"));
        }
        if let Some(home) = home_dir_from(var) {
            fallbacks.push(home.join("scoop").join("shims").join("node.exe"));
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        fallbacks.extend_from_slice(system_paths);

        if let Some(home) = home_dir_from(var) {
            fallbacks.push(home.join(".volta/bin/node"));
            fallbacks.push(home.join(".asdf/shims/node"));
            fallbacks.push(home.join(".local/share/mise/shims/node"));
            // Check newest nvm version directory if present.
            let nvm_versions = home.join(".nvm/versions/node");
            if let Ok(entries) = std::fs::read_dir(nvm_versions) {
                let mut dirs: Vec<PathBuf> = entries
                    .filter_map(Result::ok)
                    .map(|e| e.path())
                    .filter(|p| p.is_dir())
                    .collect();
                dirs.sort();
                dirs.reverse();
                for d in dirs {
                    fallbacks.push(d.join("bin").join("node"));
                }
            }
        }
    }

    fallbacks.into_iter().find(|p| p.is_file())
}

fn node_filename() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "node.exe"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "node"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{config_for, TempDir};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn loopback_host_validation_rejects_public_interfaces() {
        assert!(is_loopback_host("127.0.0.1"));
        assert!(is_loopback_host("localhost"));
        assert!(is_loopback_host("::1"));
        assert!(!is_loopback_host("0.0.0.0"));
        assert!(!is_loopback_host("192.168.1.10"));
        assert!(!is_loopback_host("example.com"));
    }

    #[test]
    fn safe_external_url_allows_https_and_loopback_only() {
        assert!(is_safe_external_url(
            "https://github.com/Alishahryar1/free-claude-code"
        ));
        assert!(is_safe_external_url("http://localhost:20128"));
        assert!(is_safe_external_url("http://127.0.0.1:8082/v1/models"));
        assert!(!is_safe_external_url("http://example.com"));
        assert!(!is_safe_external_url("file:///etc/passwd"));
        assert!(!is_safe_external_url("javascript:alert(1)"));
        assert!(!is_safe_external_url("https://example.com/has space"));
        assert!(!is_safe_external_url("https://user:pass@github.com"));
        assert!(!is_safe_external_url(
            "https://169.254.169.254/latest/meta-data"
        ));
        assert!(!is_safe_external_url(
            "https://metadata.google.internal/computeMetadata"
        ));
        assert!(!is_safe_external_url("https://github.com/\x07bell"));
    }

    #[test]
    fn desktop_config_builds_expected_urls() {
        let cfg = DesktopConfig {
            host: "127.0.0.1".into(),
            port: 5188,
            server_js_override: None,
        };
        assert_eq!(cfg.base_url(), "http://127.0.0.1:5188");
        assert_eq!(cfg.dashboard_url(), "http://127.0.0.1:5188/dashboard");
        assert_eq!(cfg.health_addr(), "127.0.0.1:5188");

        let ipv6 = DesktopConfig {
            host: "::1".into(),
            port: 6000,
            server_js_override: None,
        };
        assert_eq!(ipv6.dashboard_url(), "http://[::1]:6000/dashboard");
        assert_eq!(ipv6.health_addr(), "[::1]:6000");
    }

    #[test]
    fn default_data_dir_prefers_current_and_keeps_legacy_when_present() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = env::temp_dir().join(format!("a2a-desktop-home-test-{nonce}"));
        fs::create_dir_all(&temp).unwrap();

        assert_eq!(default_data_dir_from_home(&temp), temp.join(".a2a-panel"));

        fs::create_dir_all(temp.join(".agy-bridge")).unwrap();
        assert_eq!(default_data_dir_from_home(&temp), temp.join(".agy-bridge"));

        fs::create_dir_all(temp.join(".a2a-panel")).unwrap();
        assert_eq!(default_data_dir_from_home(&temp), temp.join(".a2a-panel"));

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn resolve_server_entrypoint_prefers_bundled_resource() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = env::temp_dir().join(format!("a2a-desktop-cfg-test-{nonce}"));
        let backend = temp.join("backend");
        fs::create_dir_all(&backend).unwrap();
        let bundled_server = backend.join("server.js");
        fs::write(&bundled_server, "// test").unwrap();

        let cfg = DesktopConfig {
            host: DEFAULT_HOST.into(),
            port: DEFAULT_PORT,
            server_js_override: None,
        };
        let found = cfg.resolve_server_entrypoint(Some(&temp));
        assert_eq!(found, Some(bundled_server));

        let _ = fs::remove_dir_all(&temp);
    }

    fn vars(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> {
        let pairs: Vec<(String, OsString)> = pairs
            .iter()
            .map(|(key, value)| (key.to_string(), OsString::from(value)))
            .collect();
        move |key| {
            pairs
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value.clone())
        }
    }

    #[test]
    fn safe_external_url_rejects_text_that_is_not_a_web_address() {
        assert!(!is_safe_external_url("not-a-url"));
        assert!(!is_safe_external_url(""));
        assert!(!is_safe_external_url("mailto:someone@example.com"));
        assert!(!is_safe_external_url("ftp://example.com/file"));
        assert!(!is_safe_external_url(&format!(
            "https://example.com/{}",
            "a".repeat(2048)
        )));
    }

    #[test]
    fn home_folder_falls_back_to_the_windows_variable() {
        assert_eq!(
            home_dir_from(&vars(&[("HOME", "/h"), ("USERPROFILE", "/u")])),
            Some(PathBuf::from("/h"))
        );
        assert_eq!(
            home_dir_from(&vars(&[("USERPROFILE", "/u")])),
            Some(PathBuf::from("/u"))
        );
        assert_eq!(home_dir_from(&vars(&[])), None);
    }

    #[test]
    fn config_uses_defaults_without_variables() {
        assert_eq!(
            DesktopConfig::from_vars(&vars(&[])),
            DesktopConfig {
                host: DEFAULT_HOST.into(),
                port: DEFAULT_PORT,
                server_js_override: None,
            }
        );
    }

    #[test]
    fn config_reads_and_trims_variables() {
        let cfg = DesktopConfig::from_vars(&vars(&[
            ("A2A_HOST", " localhost "),
            ("A2A_PORT", " 6001 "),
            ("A2A_SERVER_JS", " /srv/server.js "),
        ]));
        assert_eq!(cfg.host, "localhost");
        assert_eq!(cfg.health_addr(), "127.0.0.1:6001");
        assert_eq!(
            cfg.server_js_override,
            Some(PathBuf::from("/srv/server.js"))
        );
    }

    #[test]
    fn config_ignores_public_hosts_and_invalid_ports() {
        for port in ["0", "70000", "abc", ""] {
            let cfg = DesktopConfig::from_vars(&vars(&[
                ("A2A_HOST", "0.0.0.0"),
                ("A2A_PORT", port),
                ("A2A_SERVER_JS", "  "),
            ]));
            assert_eq!(cfg.host, DEFAULT_HOST);
            assert_eq!(cfg.port, DEFAULT_PORT, "port {port:?}");
            assert_eq!(cfg.server_js_override, None);
        }
    }

    #[test]
    fn from_env_keeps_the_server_on_a_loopback_host() {
        assert!(is_loopback_host(&DesktopConfig::from_env().host));
    }

    #[test]
    fn server_entrypoint_override_wins_only_when_the_file_exists() {
        let dir = TempDir::new("entrypoint");
        let bundled = dir.file("backend/server.js", "");
        let custom = dir.file("custom.js", "");
        let with_override = |path: PathBuf| {
            config_for(DEFAULT_PORT, Some(path)).resolve_server_entrypoint(Some(&dir.0))
        };
        assert_eq!(with_override(custom.clone()), Some(custom));
        assert_eq!(with_override(dir.0.join("gone.js")), Some(bundled));
    }

    #[test]
    fn windows_npm_installs_are_looked_up_in_the_roaming_folder() {
        assert_eq!(
            windows_npm_entrypoint(Some("/roaming".into())),
            Some(PathBuf::from(
                "/roaming/npm/node_modules/a2a-panel/server.js"
            ))
        );
        assert_eq!(windows_npm_entrypoint(None), None);
    }

    #[test]
    fn explicit_node_binary_wins_over_path() {
        let dir = TempDir::new("node-explicit");
        let explicit = dir.file("custom/node", "");
        let on_path = dir.file(&format!("bin/{}", node_filename()), "");
        let bin = on_path.parent().unwrap().to_str().unwrap().to_string();
        let explicit_text = explicit.to_str().unwrap().to_string();
        assert_eq!(
            find_node_binary(
                &vars(&[("A2A_NODE_BIN", &explicit_text), ("PATH", &bin)]),
                &[]
            ),
            Some(explicit)
        );
        assert_eq!(
            find_node_binary(
                &vars(&[("A2A_NODE_BIN", "/gone/node"), ("PATH", &bin)]),
                &[]
            ),
            Some(on_path)
        );
    }

    #[test]
    fn node_falls_back_to_system_folders_when_path_has_none() {
        let dir = TempDir::new("node-system");
        let system = dir.file("system/node", "");
        let empty = dir.0.to_str().unwrap().to_string();
        assert_eq!(
            find_node_binary(&vars(&[("PATH", &empty)]), std::slice::from_ref(&system)),
            Some(system)
        );
        assert_eq!(find_node_binary(&vars(&[("PATH", &empty)]), &[]), None);
        assert!(!system_node_paths().is_empty());
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn node_falls_back_to_version_managers_in_the_home_folder() {
        let dir = TempDir::new("node-managers");
        let home = dir.0.to_str().unwrap().to_string();
        let find = || find_node_binary(&vars(&[("HOME", &home)]), &[]);
        assert_eq!(find(), None);
        dir.file(".nvm/versions/node/v20.1.0/bin/node", "");
        let newest = dir.file(".nvm/versions/node/v22.3.0/bin/node", "");
        assert_eq!(find(), Some(newest));
        let volta = dir.file(".volta/bin/node", "");
        assert_eq!(find(), Some(volta));
    }
}
