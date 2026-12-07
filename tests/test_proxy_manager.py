#!/usr/bin/env python3
"""
Kiểm thử toàn diện cho Phase 2 (`python/proxy_manager/`):
1. parse_proxy_string & format_proxy_url (HTTP/SOCKS5 có và không auth)
2. StaticProxyProvider gắn 1:1 theo UID
3. Pre-flight Health Check: proxy sống (GeoIP + latency), lỗi 407 auth, proxy chết (Fail-Closed), require_proxy=True
4. RotatingProxyProvider: TMProxy / Tinsoft / WWProxy / Custom webhook + hàng đợi xoay IP & cooldown theo key
"""

from __future__ import annotations

import asyncio
import http.server
import json
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from browser_engine.base import ProxyConfig
from proxy_manager import (
    ProxyUnavailableError,
    RotatingProxyProvider,
    StaticProxyProvider,
    check_proxy_health,
    ensure_proxy_alive,
    format_proxy_url,
    parse_proxy_string,
)


class _MockProxyAndApiHandler(http.server.BaseHTTPRequestHandler):
    rotate_timestamps: list[float] = []
    rotate_counter: int = 0

    def _send_json(self, code: int, payload: dict) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        # 1. Giả lập HTTP proxy cho endpoint GeoIP
        if self.path.startswith("http://mock-geo.test/ok"):
            self._send_json(
                200,
                {
                    "status": "success",
                    "query": "103.21.58.12",
                    "countryCode": "VN",
                    "timezone": "Asia/Ho_Chi_Minh",
                },
            )
            return

        if self.path.startswith("http://mock-geo.test/auth"):
            if self.headers.get("Proxy-Authorization") != "Basic dXNlcjpwYXNz":
                self.send_response(407)
                self.send_header("Proxy-Authenticate", 'Basic realm="MockProxy"')
                self.end_headers()
                return
            self._send_json(
                200,
                {"ip": "45.77.10.99", "country_code": "SG", "timezone": {"id": "Asia/Singapore"}},
            )
            return

        # 2. Giả lập API xoay IP (Tinsoft / WWProxy / Custom)
        if self.path.startswith("/api/tinsoft"):
            _MockProxyAndApiHandler.rotate_counter += 1
            _MockProxyAndApiHandler.rotate_timestamps.append(time.monotonic())
            self._send_json(
                200,
                {
                    "success": True,
                    "proxy": f"10.0.0.{_MockProxyAndApiHandler.rotate_counter}:8080",
                    "next_change": 0,
                },
            )
            return

        if self.path.startswith("/api/wwproxy"):
            self._send_json(
                200,
                {
                    "status": "OK",
                    "data": {"proxy": "10.0.1.5:9090", "next_request": 0},
                },
            )
            return

        if self.path.startswith("/api/custom"):
            self._send_json(
                200,
                {"result": {"endpoint": "socks5://u1:p1@10.0.2.8:1080"}},
            )
            return

        self._send_json(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.path.startswith("/api/tmproxy"):
            self._send_json(
                200,
                {
                    "code": 0,
                    "data": {
                        "https": "10.0.3.4:3128",
                        "username": "tmuser",
                        "password": "tmpass",
                        "next_request": 0,
                    },
                },
            )
            return
        self._send_json(404, {"error": "not found"})

    def log_message(self, format: str, *args) -> None:
        return


def _start_mock_server() -> tuple[http.server.ThreadingHTTPServer, int]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockProxyAndApiHandler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, port


def test_parse_and_format() -> None:
    p1 = parse_proxy_string("1.2.3.4:8080:user1:p@ss#1")
    assert p1.server == "http://1.2.3.4:8080" and p1.username == "user1" and p1.password == "p@ss#1"
    url1 = format_proxy_url(p1)
    assert url1 == "http://user1:p%40ss%231@1.2.3.4:8080", f"URL encode sai: {url1}"

    p2 = parse_proxy_string("socks5://myuser:mypwd@9.8.7.6:1080")
    assert p2.server == "socks5://9.8.7.6:1080" and p2.username == "myuser"
    assert format_proxy_url(p2) == "socks5://myuser:mypwd@9.8.7.6:1080"
    print("[PASS] parse_proxy_string & format_proxy_url (HTTP + SOCKS5 + URL-encode auth)")


async def test_static_and_health_and_rotating() -> None:
    server, port = _start_mock_server()
    proxy_url = f"http://127.0.0.1:{port}"
    try:
        # 1. StaticProxyProvider
        static_prov = StaticProxyProvider({"10001": f"127.0.0.1:{port}"})
        got_static = await static_prov.acquire("10001")
        assert got_static.server == proxy_url
        try:
            await static_prov.acquire("99999")
            raise AssertionError("UID chưa gắn proxy phải ném ProxyUnavailableError")
        except ProxyUnavailableError:
            pass
        print("[PASS] StaticProxyProvider gắn 1:1 theo UID & fail-closed khi thiếu UID")

        # 2. Pre-flight Health Check: proxy sống
        health_ok = await check_proxy_health(
            ProxyConfig(server=proxy_url),
            timeout_sec=5.0,
            endpoints=["http://mock-geo.test/ok"],
            uid="10001",
        )
        assert health_ok.ok and health_ok.exit_ip == "103.21.58.12"
        assert health_ok.country_code == "VN" and health_ok.timezone == "Asia/Ho_Chi_Minh"
        assert health_ok.latency_ms is not None and health_ok.latency_ms >= 0
        print(f"[PASS] Pre-flight OK: IP={health_ok.exit_ip} TZ={health_ok.timezone} ({health_ok.latency_ms:.1f}ms)")

        # 3. Pre-flight Health Check: sai auth (407) -> fail-closed
        health_407 = await check_proxy_health(
            ProxyConfig(server=proxy_url, username="wrong", password="bad"),
            timeout_sec=5.0,
            endpoints=["http://mock-geo.test/auth"],
            uid="10002",
        )
        assert not health_407.ok and "407" in (health_407.error or "")

        # Đúng auth -> OK
        health_auth_ok = await check_proxy_health(
            ProxyConfig(server=proxy_url, username="user", password="pass"),
            timeout_sec=5.0,
            endpoints=["http://mock-geo.test/auth"],
            uid="10002",
        )
        assert health_auth_ok.ok and health_auth_ok.exit_ip == "45.77.10.99" and health_auth_ok.country_code == "SG"
        print("[PASS] Pre-flight phân biệt đúng HTTP 407 sai auth vs auth hợp lệ")

        # 4. Pre-flight Fail-Closed: proxy chết & require_proxy=True
        try:
            await ensure_proxy_alive(
                ProxyConfig(server="http://127.0.0.1:1"),
                require_proxy=True,
                timeout_sec=2.0,
                endpoints=["http://mock-geo.test/ok"],
                uid="10003",
            )
            raise AssertionError("Proxy chết phải bị chặn bởi ProxyUnavailableError")
        except ProxyUnavailableError:
            pass

        try:
            await ensure_proxy_alive(None, require_proxy=True, uid="10004")
            raise AssertionError("require_proxy=True mà không có proxy phải bị chặn")
        except ProxyUnavailableError:
            pass
        print("[PASS] Fail-Closed chặn mở trình duyệt khi proxy chết hoặc thiếu proxy")

        # 5. RotatingProxyProvider: TMProxy, WWProxy, Custom Webhook
        RotatingProxyProvider.reset_key_states()
        tm = RotatingProxyProvider("tmproxy", api_key="k1", webhook_url=f"{proxy_url}/api/tmproxy", cooldown_sec=0)
        tm_cfg = await tm.acquire("10005")
        assert tm_cfg.server == "http://10.0.3.4:3128" and tm_cfg.username == "tmuser"

        ww = RotatingProxyProvider("wwproxy", api_key="k2", webhook_url=f"{proxy_url}/api/wwproxy", cooldown_sec=0)
        ww_cfg = await ww.acquire("10006")
        assert ww_cfg.server == "http://10.0.1.5:9090"

        custom = RotatingProxyProvider(
            "custom",
            webhook_url=f"{proxy_url}/api/custom",
            proxy_field="result.endpoint",
            cooldown_sec=0,
        )
        c_cfg = await custom.acquire("10007")
        assert c_cfg.server == "socks5://10.0.2.8:1080" and c_cfg.username == "u1"
        print("[PASS] RotatingProxyProvider (TMProxy, WWProxy, Custom Webhook)")

        # 6. Hàng đợi xoay IP + cooldown khi 2 luồng dùng chung 1 key
        _MockProxyAndApiHandler.rotate_timestamps.clear()
        _MockProxyAndApiHandler.rotate_counter = 0
        shared = RotatingProxyProvider(
            "tinsoft",
            api_key="shared-key-01",
            webhook_url=f"{proxy_url}/api/tinsoft",
            cooldown_sec=0.6,
        )
        r1, r2 = await asyncio.gather(shared.acquire("uidA"), shared.acquire("uidB"))
        assert r1.server != r2.server, "2 lần xoay phải nhận 2 proxy khác nhau"
        delta = _MockProxyAndApiHandler.rotate_timestamps[1] - _MockProxyAndApiHandler.rotate_timestamps[0]
        assert delta >= 0.55, f"Hàng đợi cooldown theo key chưa giãn cách đúng: {delta:.2f}s"
        print(f"[PASS] Hàng đợi xoay IP theo key & cooldown hoạt động chính xác (delta={delta:.2f}s)")

        print("\n=== TẤT CẢ BÀI TEST PHASE 2 (PROXY MANAGER) ĐỀU PASS ===")
    finally:
        server.shutdown()


def main() -> None:
    test_parse_and_format()
    asyncio.run(test_static_and_health_and_rotating())


if __name__ == "__main__":
    main()
