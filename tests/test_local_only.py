"""같은 PC 브라우저의 다른 웹사이트가 서버에 몰래 쓰지 못하는지(2026-12-20 보안 점검, psd/api.py _local_only)."""
from fastapi.testclient import TestClient

from psd.api import _host_name, app

client = TestClient(app)
# 쓰기 API 중 몸통 없이 부를 수 있는 것: 거절되면 403, 통과하면 403이 아닌 응답(없는 번호라 404 등)
UNDO = "/api/upload-batches/999999/undo"


def test_host_name_parsing():
    assert _host_name("127.0.0.1:8000") == "127.0.0.1"
    assert _host_name("LOCALHOST:5173") == "localhost"
    assert _host_name("[::1]:8000") == "::1"
    assert _host_name("evil.example") == "evil.example"


def test_same_page_requests_pass():
    assert client.get("/api/today", headers={"host": "127.0.0.1:8000"}).status_code == 200
    r = client.post(UNDO, headers={"host": "127.0.0.1:8000", "origin": "http://127.0.0.1:8000", "sec-fetch-site": "same-origin"})
    assert r.status_code != 403


def test_vite_dev_proxy_passes():
    r = client.post(UNDO, headers={"host": "localhost:5173", "origin": "http://localhost:5173"})
    assert r.status_code != 403


def test_other_site_write_is_refused():
    for h in ({"origin": "https://evil.example"}, {"sec-fetch-site": "cross-site"}, {"origin": "null"},
              {"origin": "http://localhost:9999"}):
        r = client.post(UNDO, headers={"host": "127.0.0.1:8000", **h})
        assert r.status_code == 403, h
    # 파일 업로드(브라우저가 미리 묻지 않고 보내는 요청)도
    r = client.post("/api/replacement-records/sync", headers={"host": "127.0.0.1:8000", "origin": "https://evil.example"},
                    files={"file": ("a.xlsx", b"x")})
    assert r.status_code == 403


def test_other_site_can_still_not_read_but_read_is_not_blocked_by_origin():
    # 읽기는 Origin으로 막지 않는다(브라우저가 CORS로 다른 사이트에 응답을 주지 않음)
    assert client.get("/api/today", headers={"host": "127.0.0.1:8000", "origin": "https://evil.example"}).status_code == 200


def test_foreign_host_is_refused():
    # DNS 리바인딩: 남의 도메인이 이 서버를 가리켜도 Host가 그 도메인이라 거절
    assert client.get("/api/today", headers={"host": "evil.example:8000"}).status_code == 403
    assert client.get("/", headers={"host": "evil.example"}).status_code == 403
