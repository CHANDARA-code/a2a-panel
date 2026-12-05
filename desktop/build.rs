use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;

fn main() {
    let manifest_path = Path::new("resources/backend/integrity.sha256.json");
    println!("cargo:rerun-if-changed=resources/backend/integrity.sha256.json");

    let manifest_sha = fs::read(manifest_path)
        .ok()
        .map(|bytes| {
            let digest = Sha256::digest(&bytes);
            digest
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        })
        .unwrap_or_default();

    println!("cargo:rustc-env=A2A_BUNDLE_MANIFEST_SHA256={manifest_sha}");
    tauri_build::build()
}
