pub mod audit;
pub mod config;
pub mod health;
pub mod integrity;
pub mod server;

use config::{is_safe_external_url, DesktopConfig};
use server::{HealthReport, ServerManager};
use std::process::{Command, Stdio};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
#[cfg(target_os = "macos")]
use tauri::WindowEvent;
use tauri::{Manager, RunEvent, State, Url, WebviewWindow, WebviewWindowBuilder};

/// Verifies that the calling WebView window is currently loaded on our trusted
/// splash origin or local a2a-panel loopback origin (OWASP A01 defense-in-depth).
fn verify_ipc_caller(window: &WebviewWindow, allowed_port: u16) -> Result<(), String> {
    let current = window
        .url()
        .map_err(|_| "Could not verify caller window origin".to_string())?;
    if !is_allowed_webview_url(&current, allowed_port) {
        audit::log_event("blocked_ipc_origin", current.as_str());
        return Err("IPC command denied for untrusted window origin".into());
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInfo {
    pub platform: &'static str,
    pub arch: &'static str,
    pub version: &'static str,
    pub server_port: u16,
    pub managed_server: bool,
}

#[tauri::command]
fn get_desktop_info(
    window: WebviewWindow,
    manager: State<'_, ServerManager>,
) -> Result<DesktopInfo, String> {
    verify_ipc_caller(&window, manager.config().port)?;
    Ok(DesktopInfo {
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        version: env!("CARGO_PKG_VERSION"),
        server_port: manager.config().port,
        managed_server: manager.is_managed(),
    })
}

#[tauri::command]
fn check_server_health(
    window: WebviewWindow,
    manager: State<'_, ServerManager>,
) -> Result<HealthReport, String> {
    verify_ipc_caller(&window, manager.config().port)?;
    Ok(manager.check_health())
}

#[tauri::command]
fn restart_server(
    window: WebviewWindow,
    manager: State<'_, ServerManager>,
) -> Result<HealthReport, String> {
    verify_ipc_caller(&window, manager.config().port)?;
    Ok(manager.restart())
}

#[tauri::command]
fn open_external_url(
    window: WebviewWindow,
    manager: State<'_, ServerManager>,
    url: String,
) -> Result<(), String> {
    verify_ipc_caller(&window, manager.config().port)?;
    if !is_safe_external_url(&url) {
        audit::log_event("blocked_external_url", &url);
        return Err("Only https:// or loopback http:// URLs can be opened".into());
    }
    launch_url(&url)
}

fn launch_url(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        c.arg(url);
        c
    };

    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(url);
        c
    };

    #[cfg(target_os = "windows")]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut c = Command::new("explorer");
        c.arg(url).creation_flags(CREATE_NO_WINDOW);
        c
    };

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to open URL: {e}"))
}

/// Returns true only for the embedded Tauri splash origin and the local a2a-panel loopback server.
/// Every other URL (OAuth login, docs, 9Router dashboard, etc.) is opened in the user's real browser.
pub fn is_allowed_webview_url(url: &Url, allowed_port: u16) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => {
            let host = url.host_str().unwrap_or("");
            if host == "tauri.localhost" {
                return true;
            }
            url.scheme() == "http"
                && matches!(host, "127.0.0.1" | "localhost" | "[::1]")
                && url.port_or_known_default() == Some(allowed_port)
        }
        _ => false,
    }
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn run() {
    let config = DesktopConfig::from_env();

    let app = tauri::Builder::default()
        .setup(move |app| {
            let resource_dir = app.path().resource_dir().ok();
            let manager = ServerManager::new(config.clone(), resource_dir);
            app.manage(manager.clone());

            let allowed_port = config.port;
            audit::log_event("app_started", &config.base_url());
            if let Some(win_cfg) = app.config().app.windows.first() {
                WebviewWindowBuilder::from_config(app, win_cfg)?
                    .on_navigation(move |url| {
                        if is_allowed_webview_url(url, allowed_port) {
                            return true;
                        }
                        if is_safe_external_url(url.as_str()) {
                            let _ = launch_url(url.as_str());
                        } else {
                            audit::log_event("blocked_navigation", url.as_str());
                        }
                        false
                    })
                    .on_new_window(|url, _features| {
                        if is_safe_external_url(url.as_str()) {
                            let _ = launch_url(url.as_str());
                        } else {
                            audit::log_event("blocked_external_url", url.as_str());
                        }
                        NewWindowResponse::Deny
                    })
                    .build()?;
            }

            // Build native system tray menu (menu bar on macOS, AppIndicator on Ubuntu, tray on Windows).
            let show_item = MenuItem::with_id(app, "show", "Show A2A Panel", true, None::<&str>)?;
            let browser_item =
                MenuItem::with_id(app, "browser", "Open in Browser", true, None::<&str>)?;
            let restart_item =
                MenuItem::with_id(app, "restart", "Restart Local Server", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit A2A Panel", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&show_item, &browser_item, &restart_item, &sep, &quit_item],
            )?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("A2A Panel")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "browser" => {
                        let mgr = app.state::<ServerManager>();
                        let _ = launch_url(&mgr.config().dashboard_url());
                    }
                    "restart" => {
                        let mgr = app.state::<ServerManager>().inner().clone();
                        let handle = app.clone();
                        std::thread::spawn(move || {
                            let report = mgr.restart();
                            if report.healthy {
                                if let Some(win) = handle.get_webview_window("main") {
                                    if let Ok(url) = report.dashboard_url.parse() {
                                        let _ = win.navigate(url);
                                    }
                                }
                            }
                        });
                    }
                    "quit" => {
                        app.state::<ServerManager>().shutdown();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app);

            // Start or attach to the local a2a-panel server without blocking the UI thread,
            // then run the 24/7 watchdog so the desktop app auto-recovers if the backend exits.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let report = manager.ensure_started();
                if report.managed {
                    manager.start_watchdog();
                }
                if report.healthy {
                    if let Some(win) = handle.get_webview_window("main") {
                        if let Ok(url) = report.dashboard_url.parse() {
                            let _ = win.navigate(url);
                        }
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            // Respect macOS convention: closing the main window hides to tray rather than quitting.
            #[cfg(target_os = "macos")]
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_info,
            check_server_health,
            restart_server,
            open_external_url
        ])
        .build(tauri::generate_context!())
        .expect("error while building A2A Panel desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(mgr) = app_handle.try_state::<ServerManager>() {
                mgr.shutdown();
            }
        }
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen {
            has_visible_windows,
            ..
        } = event
        {
            if !has_visible_windows {
                show_main_window(app_handle);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_guard_allows_only_splash_and_local_dashboard() {
        let local = Url::parse("http://127.0.0.1:5188/dashboard").unwrap();
        let tauri_splash = Url::parse("tauri://localhost/index.html").unwrap();
        let win_splash = Url::parse("http://tauri.localhost/index.html").unwrap();
        let other_port = Url::parse("http://localhost:20128/").unwrap();
        let external = Url::parse("https://github.com/CHANDARA-code/a2a-panel").unwrap();

        assert!(is_allowed_webview_url(&local, 5188));
        assert!(is_allowed_webview_url(&tauri_splash, 5188));
        assert!(is_allowed_webview_url(&win_splash, 5188));
        assert!(!is_allowed_webview_url(&other_port, 5188));
        assert!(!is_allowed_webview_url(&external, 5188));
    }
}
