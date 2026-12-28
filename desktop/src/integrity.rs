use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path};

const EMBEDDED_MANIFEST_SHA256: &str = env!("A2A_BUNDLE_MANIFEST_SHA256");

#[derive(Debug, serde::Deserialize)]
struct IntegrityManifest {
    algorithm: String,
    files: BTreeMap<String, String>,
}

/// Computes lowercase hex SHA-256 of a byte slice.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Constant-time byte-slice equality (OWASP A02) to avoid timing side-channels on digest checks.
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Rejects absolute paths or `..` traversal components inside a manifest entry.
fn is_safe_relative_path(rel: &str) -> bool {
    if rel.is_empty() || rel.starts_with('/') || rel.contains('\\') {
        return false;
    }
    let path = Path::new(rel);
    path.components().all(|c| matches!(c, Component::Normal(_)))
}

/// Verifies every file listed in `manifest_path` against `expected_manifest_sha256`,
/// rejects symlinks inside the bundle, and checks each file's on-disk SHA-256 digest
/// before execution (OWASP A08).
pub fn verify_bundle_dir(bundle_dir: &Path, expected_manifest_sha256: &str) -> Result<(), String> {
    if expected_manifest_sha256.is_empty() {
        return Ok(());
    }

    let manifest_path = bundle_dir.join("integrity.sha256.json");
    let manifest_meta = fs::symlink_metadata(&manifest_path).map_err(|_| {
        "Security error: bundled backend integrity manifest is missing. Reinstall A2A Panel."
            .to_string()
    })?;
    if manifest_meta.file_type().is_symlink() {
        return Err(
            "Security error: bundled backend integrity manifest must not be a symlink.".into(),
        );
    }

    let raw = fs::read(&manifest_path).map_err(|_| {
        "Security error: could not read bundled backend integrity manifest. Reinstall A2A Panel."
            .to_string()
    })?;

    let actual_manifest_sha = sha256_hex(&raw);
    if !ct_eq(
        actual_manifest_sha.as_bytes(),
        expected_manifest_sha256.as_bytes(),
    ) {
        return Err(
            "Security error: bundled backend integrity manifest was modified. Refusing to start. Reinstall A2A Panel from an official release."
                .into(),
        );
    }

    let manifest: IntegrityManifest = serde_json::from_slice(&raw)
        .map_err(|e| format!("Security error: invalid integrity manifest ({e})."))?;

    if manifest.algorithm != "sha256" {
        return Err(format!(
            "Security error: unsupported integrity algorithm '{}'.",
            manifest.algorithm
        ));
    }

    for (rel, expected_hash) in &manifest.files {
        if !is_safe_relative_path(rel) {
            return Err(format!(
                "Security error: unsafe path '{rel}' in integrity manifest."
            ));
        }
        let target = bundle_dir.join(rel);
        let meta = fs::symlink_metadata(&target).map_err(|_| {
            format!(
                "Security error: required bundled file '{rel}' is missing. Reinstall A2A Panel."
            )
        })?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(format!(
                "Security error: bundled file '{rel}' must be a regular file, not a symlink."
            ));
        }
        let bytes = fs::read(&target).map_err(|_| {
            format!(
                "Security error: required bundled file '{rel}' could not be read. Reinstall A2A Panel."
            )
        })?;
        let actual_hash = sha256_hex(&bytes);
        if !ct_eq(actual_hash.as_bytes(), expected_hash.as_bytes()) {
            return Err(format!(
                "Security error: integrity check failed for '{rel}'. Refusing to run modified code; reinstall A2A Panel."
            ));
        }
    }

    Ok(())
}

/// Verifies a bundled `server.js` directory when running as a packaged desktop app.
/// Development runs from a git checkout (without `.desktop-bundle`) skip this check.
pub fn verify_staged_backend(server_js: &Path) -> Result<(), String> {
    verify_marked_backend(server_js, EMBEDDED_MANIFEST_SHA256)
}

fn verify_marked_backend(server_js: &Path, expected_manifest_sha256: &str) -> Result<(), String> {
    let Some(bundle_dir) = server_js.parent() else {
        return Ok(());
    };
    if !bundle_dir.join(".desktop-bundle").is_file() {
        return Ok(());
    }
    let res = verify_bundle_dir(bundle_dir, expected_manifest_sha256);
    match &res {
        Ok(()) => crate::audit::log_event("integrity_verified", "bundled backend SHA-256 verified"),
        Err(err) => crate::audit::log_event("integrity_failed", err),
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{audit_log, isolated_home, unique, TempDir};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_bundle(label: &str) -> std::path::PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("a2a-integrity-{label}-{nonce}"));
        fs::create_dir_all(dir.join("src")).unwrap();
        dir
    }

    fn write_valid_bundle(dir: &Path) -> String {
        fs::write(dir.join(".desktop-bundle"), "desktop-bundle\n").unwrap();
        let server_bytes = b"console.log('ok');\n";
        let src_bytes = b"module.exports = {};\n";
        fs::write(dir.join("server.js"), server_bytes).unwrap();
        fs::write(dir.join("src/app.js"), src_bytes).unwrap();

        let manifest = serde_json::json!({
            "algorithm": "sha256",
            "files": {
                "server.js": sha256_hex(server_bytes),
                "src/app.js": sha256_hex(src_bytes)
            }
        });
        let raw = serde_json::to_vec_pretty(&manifest).unwrap();
        let manifest_sha = sha256_hex(&raw);
        fs::write(dir.join("integrity.sha256.json"), &raw).unwrap();
        manifest_sha
    }

    #[test]
    fn ct_eq_compares_bytes_accurately() {
        assert!(ct_eq(b"abcdef", b"abcdef"));
        assert!(!ct_eq(b"abcdef", b"abcdeg"));
        assert!(!ct_eq(b"short", b"longer"));
    }

    #[test]
    fn valid_bundle_passes_sha256_verification() {
        let dir = make_temp_bundle("valid");
        let manifest_sha = write_valid_bundle(&dir);
        assert!(verify_bundle_dir(&dir, &manifest_sha).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn modified_js_file_is_blocked() {
        let dir = make_temp_bundle("tampered-file");
        let manifest_sha = write_valid_bundle(&dir);
        fs::write(dir.join("server.js"), b"console.log('malicious');\n").unwrap();
        let err = verify_bundle_dir(&dir, &manifest_sha).unwrap_err();
        assert!(err.contains("integrity check failed for 'server.js'"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn modified_manifest_is_blocked() {
        let dir = make_temp_bundle("tampered-manifest");
        let manifest_sha = write_valid_bundle(&dir);
        fs::write(
            dir.join("integrity.sha256.json"),
            b"{\"algorithm\":\"sha256\",\"files\":{}}",
        )
        .unwrap();
        let err = verify_bundle_dir(&dir, &manifest_sha).unwrap_err();
        assert!(err.contains("manifest was modified"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_file_is_blocked() {
        let dir = make_temp_bundle("missing-file");
        let manifest_sha = write_valid_bundle(&dir);
        fs::remove_file(dir.join("src/app.js")).unwrap();
        let err = verify_bundle_dir(&dir, &manifest_sha).unwrap_err();
        assert!(err.contains("missing"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_traversal_in_manifest_is_blocked() {
        let dir = make_temp_bundle("traversal");
        let manifest = serde_json::json!({
            "algorithm": "sha256",
            "files": {
                "../evil.js": "0000"
            }
        });
        let raw = serde_json::to_vec(&manifest).unwrap();
        let manifest_sha = sha256_hex(&raw);
        fs::write(dir.join("integrity.sha256.json"), &raw).unwrap();
        let err = verify_bundle_dir(&dir, &manifest_sha).unwrap_err();
        assert!(err.contains("unsafe path"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_bundle_file_is_blocked() {
        let dir = make_temp_bundle("symlink");
        let manifest_sha = write_valid_bundle(&dir);
        let outside = dir.join("outside.js");
        fs::write(&outside, b"console.log('ok');\n").unwrap();
        fs::remove_file(dir.join("server.js")).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("server.js")).unwrap();
        let err = verify_bundle_dir(&dir, &manifest_sha).unwrap_err();
        assert!(err.contains("not a symlink"));
        let _ = fs::remove_dir_all(&dir);
    }

    fn write_manifest(dir: &Path, manifest: serde_json::Value) -> String {
        let raw = serde_json::to_vec(&manifest).unwrap();
        fs::write(dir.join("integrity.sha256.json"), &raw).unwrap();
        sha256_hex(&raw)
    }

    #[test]
    fn relative_paths_are_limited_to_plain_names() {
        for good in ["server.js", "src/app.js"] {
            assert!(is_safe_relative_path(good), "{good}");
        }
        for bad in ["", "/etc/passwd", "a\\b", "../up.js", "src/../../up.js"] {
            assert!(!is_safe_relative_path(bad), "{bad}");
        }
    }

    #[test]
    fn a_build_without_an_embedded_digest_skips_the_check() {
        let dir = TempDir::new("integrity-empty");
        assert_eq!(verify_bundle_dir(&dir.0, ""), Ok(()));
        assert!(verify_bundle_dir(&dir.0, "abc")
            .unwrap_err()
            .contains("manifest is missing"));
    }

    #[test]
    fn a_manifest_that_is_not_a_readable_file_is_blocked() {
        let dir = TempDir::new("integrity-folder");
        fs::create_dir(dir.0.join("integrity.sha256.json")).unwrap();
        assert!(verify_bundle_dir(&dir.0, "abc")
            .unwrap_err()
            .contains("could not read"));
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_manifest_is_blocked() {
        let dir = TempDir::new("integrity-link");
        let target = dir.file("real.json", "{}");
        std::os::unix::fs::symlink(target, dir.0.join("integrity.sha256.json")).unwrap();
        assert!(verify_bundle_dir(&dir.0, &sha256_hex(b"{}"))
            .unwrap_err()
            .contains("must not be a symlink"));
    }

    #[test]
    fn invalid_or_unsupported_manifests_are_blocked() {
        let dir = TempDir::new("integrity-format");
        dir.file("integrity.sha256.json", "not json");
        assert!(verify_bundle_dir(&dir.0, &sha256_hex(b"not json"))
            .unwrap_err()
            .contains("invalid integrity manifest"));

        let sha = write_manifest(
            &dir.0,
            serde_json::json!({ "algorithm": "md5", "files": {} }),
        );
        assert!(verify_bundle_dir(&dir.0, &sha)
            .unwrap_err()
            .contains("unsupported integrity algorithm 'md5'"));
    }

    #[test]
    fn a_folder_in_place_of_a_bundled_file_is_blocked() {
        let dir = TempDir::new("integrity-type");
        fs::create_dir(dir.0.join("server.js")).unwrap();
        let sha = write_manifest(
            &dir.0,
            serde_json::json!({ "algorithm": "sha256", "files": { "server.js": "00" } }),
        );
        assert!(verify_bundle_dir(&dir.0, &sha)
            .unwrap_err()
            .contains("must be a regular file"));
    }

    #[test]
    fn only_marked_bundles_are_verified_and_the_result_is_logged() {
        isolated_home();
        let dir = TempDir::new("integrity-marked");
        let sha = write_valid_bundle(&{
            fs::create_dir_all(dir.0.join("src")).unwrap();
            dir.0.clone()
        });
        let server_js = dir.0.join("server.js");
        assert_eq!(verify_marked_backend(&server_js, &sha), Ok(()));
        assert!(audit_log().contains("integrity_verified"));

        let name = unique("changed");
        let sha = write_manifest(
            &dir.0,
            serde_json::json!({ "algorithm": "sha256", "files": { name.as_str(): "00" } }),
        );
        assert!(verify_marked_backend(&server_js, &sha).is_err());
        assert!(audit_log()
            .lines()
            .any(|line| line.contains("integrity_failed") && line.contains(&name)));

        fs::remove_file(dir.0.join(".desktop-bundle")).unwrap();
        assert_eq!(verify_marked_backend(&server_js, &sha), Ok(()));
        assert_eq!(verify_staged_backend(Path::new("/")), Ok(()));
    }
}
