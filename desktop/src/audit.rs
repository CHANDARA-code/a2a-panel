use crate::config::{default_data_dir_from_home, user_home_dir};
use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_AUDIT_BYTES: u64 = 512 * 1024;

fn audit_log_path(data_dir: Option<OsString>, home: Option<PathBuf>) -> Option<PathBuf> {
    data_dir
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|home| default_data_dir_from_home(&home)))
        .map(|dir| dir.join("security-audit.jsonl"))
}

/// Ensures a directory exists with owner-only `0700` permissions on Unix.
pub fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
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
    if let Some(path) = audit_log_path(std::env::var_os("A2A_HOME"), user_home_dir()) {
        write_event(&path, event, detail);
    }
}

fn write_event(path: &Path, event: &str, detail: &str) {
    let Some(parent) = path.parent() else {
        return;
    };
    if ensure_private_dir(parent).is_err() {
        return;
    }

    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > MAX_AUDIT_BYTES {
            let rotated = parent.join("security-audit.prev.jsonl");
            let _ = fs::rename(path, rotated);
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
    if let Ok(mut file) = opts.open(path) {
        let _ = writeln!(file, "{entry}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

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

    #[test]
    fn audit_log_path_prefers_the_configured_data_folder() {
        let home = PathBuf::from("/people/someone");
        let in_home = Some(home.join(".a2a-panel").join("security-audit.jsonl"));
        assert_eq!(
            audit_log_path(Some("/data".into()), Some(home.clone())),
            Some(PathBuf::from("/data").join("security-audit.jsonl"))
        );
        assert_eq!(audit_log_path(Some("".into()), Some(home.clone())), in_home);
        assert_eq!(audit_log_path(None, Some(home)), in_home);
        assert_eq!(audit_log_path(None, None), None);
    }

    #[test]
    fn events_are_written_without_control_characters_and_cut_short() {
        let dir = TempDir::new("audit-write");
        let path = dir.0.join("logs").join("security-audit.jsonl");
        write_event(&path, "first", "line one\nline two\u{7}");
        write_event(&path, "second", &"x".repeat(500));

        let text = fs::read_to_string(&path).unwrap();
        let entries: Vec<serde_json::Value> = text
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["event"], "first");
        assert_eq!(entries[0]["detail"], "line oneline two");
        assert_eq!(entries[1]["detail"].as_str().unwrap().len(), 240);
    }

    #[test]
    fn a_large_audit_log_is_rotated() {
        let dir = TempDir::new("audit-rotate");
        let old = "o".repeat(MAX_AUDIT_BYTES as usize + 1);
        let path = dir.file("security-audit.jsonl", &old);
        write_event(&path, "after_rotation", "detail");
        let rotated = fs::read_to_string(dir.0.join("security-audit.prev.jsonl")).unwrap();
        assert_eq!(rotated, old);
        let current = fs::read_to_string(&path).unwrap();
        assert_eq!(current.lines().count(), 1);
        assert!(current.contains("after_rotation"));
    }

    #[test]
    fn an_unusable_audit_folder_is_ignored() {
        let dir = TempDir::new("audit-blocked");
        let file = dir.file("not-a-folder", "keep me");
        write_event(&file.join("sub").join("audit.jsonl"), "event", "detail");
        write_event(Path::new(""), "event", "detail");
        assert_eq!(fs::read_to_string(&file).unwrap(), "keep me");
    }
}
