use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

/// Performs a lightweight, zero-dependency HTTP/1.1 GET /health check against a resolved loopback socket.
pub fn is_healthy_sock(sock_addr: &SocketAddr, host_header: &str, timeout: Duration) -> bool {
    let mut stream = match TcpStream::connect_timeout(sock_addr, timeout) {
        Ok(s) => s,
        Err(_) => return false,
    };

    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));

    let req = format!(
        "GET /health HTTP/1.1\r\nHost: {host_header}\r\nConnection: close\r\nUser-Agent: a2a-panel-desktop\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }

    let mut buf = [0u8; 256];
    let n = match stream.read(&mut buf) {
        Ok(n) if n > 0 => n,
        _ => return false,
    };

    parse_health_status(&buf[..n])
}

/// Performs a lightweight, zero-dependency HTTP/1.1 GET /health check against the local server.
pub fn is_healthy(addr: &str, host_header: &str, timeout: Duration) -> bool {
    let sock_addr: SocketAddr = match addr.to_socket_addrs().ok().and_then(|mut it| it.next()) {
        Some(a) => a,
        None => return false,
    };
    is_healthy_sock(&sock_addr, host_header, timeout)
}

/// Returns true if the HTTP response begins with a 200 status line.
pub fn parse_health_status(response_prefix: &[u8]) -> bool {
    let text = String::from_utf8_lossy(response_prefix);
    let first_line = text.lines().next().unwrap_or("");
    first_line.starts_with("HTTP/1.1 200") || first_line.starts_with("HTTP/1.0 200")
}

/// Polls `/health` until the server responds 200 OK or `max_wait` elapses.
/// Resolves `addr` once up-front to avoid repeated DNS lookups on every poll tick.
pub fn wait_until_healthy(addr: &str, host_header: &str, max_wait: Duration) -> bool {
    let sock_addr: SocketAddr = match addr.to_socket_addrs().ok().and_then(|mut it| it.next()) {
        Some(a) => a,
        None => return false,
    };
    let deadline = Instant::now() + max_wait;
    let probe_timeout = Duration::from_millis(200);
    while Instant::now() < deadline {
        if is_healthy_sock(&sock_addr, host_header, probe_timeout) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    is_healthy_sock(&sock_addr, host_header, probe_timeout)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::FakeServer;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn parses_http_status_lines_accurately() {
        assert!(parse_health_status(
            b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{}"
        ));
        assert!(parse_health_status(b"HTTP/1.0 200 OK\r\n\r\n"));
        assert!(!parse_health_status(
            b"HTTP/1.1 503 Service Unavailable\r\n\r\n"
        ));
        assert!(!parse_health_status(b"HTTP/1.1 403 Forbidden\r\n\r\n"));
        assert!(!parse_health_status(b""));
    }

    #[test]
    fn health_probe_succeeds_against_loopback_listener() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req = [0u8; 512];
                let _ = stream.read(&mut req);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 15\r\n\r\n{\"status\":\"ok\"}",
                );
            }
        });

        let addr = format!("127.0.0.1:{port}");
        assert!(is_healthy(&addr, &addr, Duration::from_secs(1)));
        handle.join().unwrap();
    }

    #[test]
    fn health_probe_returns_false_when_port_is_closed() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let addr = format!("127.0.0.1:{port}");
        assert!(!is_healthy(&addr, &addr, Duration::from_millis(150)));
    }

    #[test]
    fn a_server_that_answers_nothing_is_unhealthy() {
        let server = FakeServer::answering(b"");
        let addr = format!("127.0.0.1:{}", server.port);
        assert!(!is_healthy(&addr, &addr, Duration::from_secs(1)));
    }

    #[test]
    fn an_address_without_a_port_is_unhealthy() {
        let wait = Duration::from_millis(50);
        assert!(!is_healthy("no-port", "no-port", wait));
        assert!(!wait_until_healthy("no-port", "no-port", wait));
    }

    #[test]
    fn waiting_gives_up_when_the_server_keeps_failing() {
        let server = FakeServer::answering(b"HTTP/1.1 503 Service Unavailable\r\n\r\n");
        let addr = format!("127.0.0.1:{}", server.port);
        let started = Instant::now();
        assert!(!wait_until_healthy(
            &addr,
            &addr,
            Duration::from_millis(120)
        ));
        assert!(started.elapsed() >= Duration::from_millis(120));
    }
}
