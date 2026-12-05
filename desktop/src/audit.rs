use crate::config::{default_data_dir_from_home, user_home_dir};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_AUDIT_BYTES: u64 = 512 * 1024;

fn audit_log_path() -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os("A2A_HOME") {
        let p = PathBuf::from(custom);
        if !p.as_os_str().is_empty() {
            return Some(p.join("security-audit.jsonl"));
        }
    }
    user_home_dir().map(|home| default_data_dir_from_home(&home).join("security-audit.jsonl"))
}

/// Ensures a directory exists with owner-only `0700` permissions on Unix.
pub fn ensure_private_dir(dir: &std::path::Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        if !dir.exists() {
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(dir)?;
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(dir)
    }
}

/// Records a secret-free security audit event (OWASP A09) in `<A2A_HOME>/security-audit.jsonl`.
/// Rotates when exceeding 512 KB and enforces `0600` file permissions on Unix.
pub fn log_event(event: &str, detail: &str) {
    let Some(path) = audit_log_path() else {
        return;
    };
    let Some(parent) = path.parent() else {
        return;
    };
    if ensure_private_dir(parent).is_err() {
        return;
    }

    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() > MAX_AUDIT_BYTES {
            let rotated = parent.join("security-audit.prev.jsonl");
            let _ = fs::rename(&path, rotated);
        }
    }

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let safe_detail: String = detail
        .chars()
        .filter(|c| !c.is_control())
        .take(240)
        .collect();
    let entry = serde_json::json!({
        "ts": ts,
        "event": event,
        "detail": safe_detail,
    });

    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    if let Ok(mut file) = opts.open(&path) {
        let _ = writeln!(file, "{entry}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ensure_private_dir_creates_owner_only_directory() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("a2a-private-dir-{nonce}"));
        ensure_private_dir(&dir).unwrap();
        assert!(dir.is_dir());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700);
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
