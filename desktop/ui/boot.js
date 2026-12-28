const statusEl = document.getElementById("status");
const errorEl = document.getElementById("error");
const retryBtn = document.getElementById("retry");

async function boot() {
  if (!statusEl || !errorEl || !retryBtn) return;
  errorEl.style.display = "none";
  retryBtn.style.display = "none";
  statusEl.textContent = "Checking local A2A server…";
  const invoke = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
  if (!invoke) return;
  try {
    const info = await invoke("check_server_health");
    if (info && info.healthy && info.dashboardUrl) {
      statusEl.textContent = "Opening dashboard…";
      window.location.replace(info.dashboardUrl);
      return;
    }
    const restarted = await invoke("restart_server");
    if (restarted && restarted.healthy && restarted.dashboardUrl) {
      window.location.replace(restarted.dashboardUrl);
      return;
    }
    throw new Error((restarted && restarted.error) || "A2A server did not become healthy.");
  } catch (err) {
    statusEl.textContent = "Unable to connect to the local A2A server.";
    errorEl.textContent = String(err && err.message ? err.message : err);
    errorEl.style.display = "block";
    retryBtn.style.display = "inline-block";
  }
}

if (retryBtn) {
  retryBtn.addEventListener("click", boot);
}
boot();
