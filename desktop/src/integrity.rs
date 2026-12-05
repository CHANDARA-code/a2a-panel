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

/// Rejects absolute paths or `..` traversal components inside a manifest entry.
fn is_safe_relative_path(rel: &str) -> bool {
    if rel.is_empty() || rel.starts_with('/') || rel.contains('\\') {
        return false;
    }
    let path = Path::new(rel);
    path.components().all(|c| matches!(c, Component::Normal(_)))
}

/// Verifies every file listed in `manifest_path` against `expected_manifest_sha256`
/// and checks each file's on-disk SHA-256 digest before execution.
pub fn verify_bundle_dir(bundle_dir: &Path, expected_manifest_sha256: &str) -> Result<(), String> {
    if expected_manifest_sha256.is_empty() {
        return Ok(());
    }

    let manifest_path = bundle_dir.join("integrity.sha256.json");
    let raw = fs::read(&manifest_path).map_err(|_| {
        "Security error: bundled backend integrity manifest is missing. Reinstall A2A Panel."
            .to_string()
    })?;

    let actual_manifest_sha = sha256_hex(&raw);
    if actual_manifest_sha != expected_manifest_sha256 {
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
        let bytes = fs::read(&target).map_err(|_| {
            format!(
                "Security error: required bundled file '{rel}' is missing. Reinstall A2A Panel."
            )
        })?;
        let actual_hash = sha256_hex(&bytes);
        if actual_hash != *expected_hash {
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
    let Some(bundle_dir) = server_js.parent() else {
        return Ok(());
    };
    if !bundle_dir.join(".desktop-bundle").is_file() {
        return Ok(());
    }
    verify_bundle_dir(bundle_dir, EMBEDDED_MANIFEST_SHA256)
}

#[cfg(test)]
mod tests {
    use super::*;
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
}
