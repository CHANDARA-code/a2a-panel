pub mod audit;
pub mod config;
pub mod health;
pub mod integrity;
pub mod server;
#[cfg(test)]
mod test_support;

use config::{is_safe_external_url, DesktopConfig};
use server::{HealthReport, ServerManager};
use std::process::{Command, Stdio};
use tauri::ipc::Invoke;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
#[cfg(target_os = "macos")]
use tauri::WindowEvent;
use tauri::{
    App, AppHandle, Manager, RunEvent, Runtime, State, Url, WebviewWindow, WebviewWindowBuilder,
};

/// Verifies that the calling WebView window is currently loaded on our trusted
/// splash origin or local a2a-panel loopback origin (OWASP A01 defense-in-depth).
fn verify_ipc_caller<R: Runtime>(
    window: &WebviewWindow<R>,
    allowed_port: u16,
) -> Result<(), String> {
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
fn get_desktop_info<R: Runtime>(
    window: WebviewWindow<R>,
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
fn check_server_health<R: Runtime>(
    window: WebviewWindow<R>,
    manager: State<'_, ServerManager>,
) -> Result<HealthReport, String> {
    verify_ipc_caller(&window, manager.config().port)?;
    Ok(manager.check_health())
}

#[tauri::command]
fn restart_server<R: Runtime>(
    window: WebviewWindow<R>,
    manager: State<'_, ServerManager>,
) -> Result<HealthReport, String> {
    verify_ipc_caller(&window, manager.config().port)?;
    Ok(manager.restart())
}

#[tauri::command]
fn open_external_url<R: Runtime>(
    window: WebviewWindow<R>,
    manager: State<'_, ServerManager>,
    url: String,
) -> Result<(), String> {
    verify_ipc_caller(&window, manager.config().port)?;
    open_if_safe(&url, "blocked_external_url", launch_url)
}

fn open_if_safe(
    url: &str,
    blocked_event: &str,
    open: impl Fn(&str) -> Result<(), String>,
) -> Result<(), String> {
    if !is_safe_external_url(url) {
        audit::log_event(blocked_event, url);
        return Err("Only https:// or loopback http:// URLs can be opened".into());
    }
    open(url)
}

fn launch_url(url: &str) -> Result<(), String> {
    spawn_detached(url_command(url)).map_err(|e| format!("Failed to open URL: {e}"))
}

fn url_command(url: &str) -> Command {
    #[cfg(target_os = "macos")]
    let cmd = {
        let mut c = Command::new("open");
        c.arg(url);
        c
    };

    #[cfg(target_os = "linux")]
    let cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(url);
        c
    };

    #[cfg(target_os = "windows")]
    let cmd = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut c = Command::new("explorer");
        c.arg(url).creation_flags(CREATE_NO_WINDOW);
        c
    };

    cmd
}

fn spawn_detached(mut cmd: Command) -> std::io::Result<()> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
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

fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn open_dashboard<R: Runtime>(app: &AppHandle<R>, report: &HealthReport) {
    if !report.healthy {
        return;
    }
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(url) = report.dashboard_url.parse() {
            let _ = win.navigate(url);
        }
    }
}

fn allow_navigation(
    url: &Url,
    allowed_port: u16,
    open: impl Fn(&str) -> Result<(), String>,
) -> bool {
    if is_allowed_webview_url(url, allowed_port) {
        return true;
    }
    let _ = open_if_safe(url.as_str(), "blocked_navigation", open);
    false
}

fn create_main_window<R: Runtime>(
    app: &mut App<R>,
    config: &DesktopConfig,
) -> tauri::Result<ServerManager> {
    let resource_dir = app.path().resource_dir().ok();
    let manager = ServerManager::new(config.clone(), resource_dir);
    app.manage(manager.clone());

    let allowed_port = config.port;
    audit::log_event("app_started", &config.base_url());
    if let Some(win_cfg) = app.config().app.windows.first() {
        WebviewWindowBuilder::from_config(app, win_cfg)?
            .on_navigation(move |url| allow_navigation(url, allowed_port, launch_url))
            .on_new_window(|url, _features| {
                let _ = open_if_safe(url.as_str(), "blocked_external_url", launch_url);
                NewWindowResponse::Deny
            })
            .build()?;
    }
    Ok(manager)
}

fn handle_menu_event<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    open: impl Fn(&str) -> Result<(), String>,
) {
    match id {
        "show" => show_main_window(app),
        "browser" => {
            let mgr = app.state::<ServerManager>();
            let _ = open(&mgr.config().dashboard_url());
        }
        "restart" => {
            let mgr = app.state::<ServerManager>().inner().clone();
            let handle = app.clone();
            std::thread::spawn(move || open_dashboard(&handle, &mgr.restart()));
        }
        "quit" => {
            app.state::<ServerManager>().shutdown();
            app.exit(0);
        }
        _ => {}
    }
}

fn is_primary_click(event: &TrayIconEvent) -> bool {
    matches!(
        event,
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        }
    )
}

fn create_tray<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
    // Build native system tray menu (menu bar on macOS, AppIndicator on Ubuntu, tray on Windows).
    let show_item = MenuItem::with_id(app, "show", "Show A2A Panel", true, None::<&str>)?;
    let browser_item = MenuItem::with_id(app, "browser", "Open in Browser", true, None::<&str>)?;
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
        .on_menu_event(|app, event| handle_menu_event(app, event.id.as_ref(), launch_url))
        .on_tray_icon_event(|tray, event| {
            if is_primary_click(&event) {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        tray_builder = tray_builder.icon(icon.clone());
    }
    let _ = tray_builder.build(app);
    Ok(())
}

fn start_backend<R: Runtime>(app: &AppHandle<R>, manager: &ServerManager) {
    let report = manager.ensure_started();
    if report.managed {
        manager.start_watchdog();
    }
    open_dashboard(app, &report);
}

fn handle_run_event<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    if let RunEvent::Exit = event {
        if let Some(mgr) = app.try_state::<ServerManager>() {
            mgr.shutdown();
        }
    }
    #[cfg(target_os = "macos")]
    if let RunEvent::Reopen {
        has_visible_windows: false,
        ..
    } = event
    {
        show_main_window(app);
    }
}

fn invoke_handler<R: Runtime>() -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        get_desktop_info,
        check_server_health,
        restart_server,
        open_external_url
    ]
}

fn app_context<R: Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

pub fn run() {
    let config = DesktopConfig::from_env();

    let app = tauri::Builder::default()
        .setup(move |app| {
            let manager = create_main_window(app, &config)?;
            create_tray(app)?;

            // Start or attach to the local a2a-panel server without blocking the UI thread,
            // then run the 24/7 watchdog so the desktop app auto-recovers if the backend exits.
            let handle = app.handle().clone();
            std::thread::spawn(move || start_backend(&handle, &manager));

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
        .invoke_handler(invoke_handler())
        .build(app_context())
        .expect("error while building A2A Panel desktop application");

    app.run(|app_handle, event| handle_run_event(app_handle, &event));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{audit_log, isolated_home, unique};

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

    type Opened = std::cell::RefCell<Vec<String>>;

    fn record(opened: &Opened) -> impl Fn(&str) -> Result<(), String> + '_ {
        move |url| {
            opened.borrow_mut().push(url.to_string());
            Ok(())
        }
    }

    #[test]
    fn only_safe_urls_reach_the_browser() {
        isolated_home();
        let opened = Opened::default();
        assert_eq!(
            open_if_safe("https://example.com/docs", "blocked", record(&opened)),
            Ok(())
        );
        let unsafe_url = format!("file:///{}", unique("secret"));
        let blocked = open_if_safe(&unsafe_url, "blocked_external_url", record(&opened));
        assert!(blocked.unwrap_err().starts_with("Only https://"));
        assert_eq!(*opened.borrow(), ["https://example.com/docs"]);
        assert!(audit_log()
            .lines()
            .any(|line| line.contains("blocked_external_url") && line.contains(&unsafe_url)));
        assert_eq!(
            open_if_safe("https://example.com", "blocked", |_| Err(
                "no browser".into()
            )),
            Err("no browser".to_string())
        );
    }

    #[test]
    fn foreign_pages_open_in_the_browser_instead_of_the_window() {
        isolated_home();
        let opened = Opened::default();
        let visit = |url: &str| allow_navigation(&Url::parse(url).unwrap(), 5188, record(&opened));
        assert!(visit("http://127.0.0.1:5188/dashboard"));
        assert!(opened.borrow().is_empty());
        assert!(!visit("https://github.com/login"));
        assert!(!visit("javascript:alert(1)"));
        assert_eq!(*opened.borrow(), ["https://github.com/login"]);
    }

    #[test]
    fn urls_are_passed_to_the_system_opener_as_one_argument() {
        let cmd = url_command("https://example.com/?a=1&b=2");
        let expected = if cfg!(target_os = "macos") {
            "open"
        } else if cfg!(target_os = "windows") {
            "explorer"
        } else {
            "xdg-open"
        };
        assert_eq!(cmd.get_program(), expected);
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, ["https://example.com/?a=1&b=2"]);
    }

    #[test]
    fn a_missing_system_opener_is_an_error() {
        assert!(spawn_detached(Command::new("a2a-panel-no-such-opener")).is_err());
    }

    #[test]
    fn only_a_released_left_click_opens_the_window() {
        let click = |button, button_state| TrayIconEvent::Click {
            id: "tray".into(),
            position: tauri::PhysicalPosition::new(0.0, 0.0),
            rect: tauri::Rect {
                position: tauri::PhysicalPosition::new(0, 0).into(),
                size: tauri::PhysicalSize::new(0, 0).into(),
            },
            button,
            button_state,
        };
        assert!(is_primary_click(&click(
            MouseButton::Left,
            MouseButtonState::Up
        )));
        assert!(!is_primary_click(&click(
            MouseButton::Left,
            MouseButtonState::Down
        )));
        assert!(!is_primary_click(&click(
            MouseButton::Right,
            MouseButtonState::Up
        )));
    }
}

#[cfg(all(test, not(target_os = "windows")))]
mod app_tests {
    use super::*;
    use crate::test_support::{
        audit_log, backend_lock, config_for, free_port, isolated_home, repo_server_js, unique,
        wait_for, FakeServer,
    };
    use serde_json::{json, Value};
    use tauri::test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY};

    fn test_app(config: &DesktopConfig) -> (App<MockRuntime>, ServerManager) {
        isolated_home();
        let mut app = mock_builder()
            .invoke_handler(invoke_handler())
            .build(app_context())
            .unwrap();
        let manager = create_main_window(&mut app, config).unwrap();
        (app, manager)
    }

    fn main_window(app: &App<MockRuntime>) -> WebviewWindow<MockRuntime> {
        app.get_webview_window("main").unwrap()
    }

    fn call(window: &WebviewWindow<MockRuntime>, cmd: &str, args: Value) -> Result<Value, Value> {
        get_ipc_response(
            window,
            tauri::webview::InvokeRequest {
                cmd: cmd.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: args.into(),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize().unwrap())
    }

    #[test]
    fn the_configured_main_window_opens_on_the_splash_page() {
        let port = free_port();
        let (app, manager) = test_app(&config_for(port, None));
        assert_eq!(main_window(&app).url().unwrap().scheme(), "tauri");
        assert_eq!(app.state::<ServerManager>().config().port, port);
        assert!(!manager.is_managed());
        assert!(audit_log().contains(&format!("http://127.0.0.1:{port}")));
        show_main_window(app.handle());
    }

    #[test]
    fn commands_answer_the_app_window() {
        let server = FakeServer::healthy();
        let (app, _manager) = test_app(&config_for(server.port, None));
        let window = main_window(&app);

        let info = call(&window, "get_desktop_info", json!({})).unwrap();
        assert_eq!(info["serverPort"], server.port);
        assert_eq!(info["managedServer"], false);
        assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));

        let health = call(&window, "check_server_health", json!({})).unwrap();
        assert_eq!(health["healthy"], true);

        let restarted = call(&window, "restart_server", json!({})).unwrap();
        assert_eq!(restarted["healthy"], true);
        let again = call(&window, "restart_server", json!({})).unwrap();
        assert!(again["error"].as_str().unwrap().contains("Please wait"));

        let refused = call(
            &window,
            "open_external_url",
            json!({ "url": "file:///etc/hosts" }),
        );
        assert!(refused
            .unwrap_err()
            .as_str()
            .unwrap()
            .starts_with("Only https://"));
    }

    #[test]
    fn commands_are_refused_when_the_window_shows_a_foreign_page() {
        let server = FakeServer::healthy();
        let (app, _manager) = test_app(&config_for(server.port, None));
        let window = main_window(&app);
        let page = format!("https://example.com/{}", unique("page"));
        window.navigate(page.parse().unwrap()).unwrap();

        for (cmd, args) in [
            ("get_desktop_info", json!({})),
            ("check_server_health", json!({})),
            ("restart_server", json!({})),
            ("open_external_url", json!({ "url": "https://example.com" })),
        ] {
            assert_eq!(
                call(&window, cmd, args).unwrap_err(),
                "IPC command denied for untrusted window origin",
                "{cmd}"
            );
        }
        assert!(audit_log()
            .lines()
            .any(|line| line.contains("blocked_ipc_origin") && line.contains(&page)));
    }

    #[test]
    fn the_window_moves_to_the_dashboard_only_when_the_server_is_healthy() {
        let server = FakeServer::healthy();
        let (app, manager) = test_app(&config_for(server.port, None));
        let window = main_window(&app);
        let mut report = manager.check_health();
        report.healthy = false;
        open_dashboard(app.handle(), &report);
        assert_eq!(window.url().unwrap().scheme(), "tauri");

        start_backend(app.handle(), &manager);
        assert!(!manager.is_managed());
        assert_eq!(
            window.url().unwrap().as_str(),
            manager.config().dashboard_url()
        );
    }

    #[test]
    fn tray_menu_entries_open_the_browser_and_restart_the_server() {
        let server = FakeServer::healthy();
        let (app, manager) = test_app(&config_for(server.port, None));
        let window = main_window(&app);
        let dashboard = manager.config().dashboard_url();
        let opened = std::cell::RefCell::new(Vec::new());
        let choose = |id: &str| {
            handle_menu_event(app.handle(), id, |url| {
                opened.borrow_mut().push(url.to_string());
                Ok(())
            })
        };

        choose("show");
        choose("unknown");
        assert!(opened.borrow().is_empty());
        choose("browser");
        assert_eq!(opened.borrow().as_slice(), std::slice::from_ref(&dashboard));
        choose("restart");
        wait_for("the window to show the dashboard", || {
            window.url().unwrap().as_str() == dashboard
        });
    }

    #[test]
    fn leaving_the_app_stops_the_server_it_started() {
        let _lock = backend_lock();
        let (app, manager) = test_app(&config_for(free_port(), Some(repo_server_js())));
        start_backend(app.handle(), &manager);
        assert!(manager.is_managed());
        assert!(manager.check_health().healthy);

        handle_run_event(app.handle(), &RunEvent::Ready);
        assert!(manager.is_managed());
        handle_run_event(app.handle(), &RunEvent::Exit);
        assert!(!manager.is_managed());
        assert!(!manager.check_health().healthy);
    }
}
