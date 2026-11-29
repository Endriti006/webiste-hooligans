import base64
import importlib.util
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Barrier

import pytest
from Crypto.Hash import SHA256
from Crypto.PublicKey import RSA
from Crypto.Signature import pkcs1_15
from fastapi.testclient import TestClient


LICENSE_KEY = "ABCDE-FGHIJ-KLMNO-PQRST"


def _xml_integer(value):
    size = (value.bit_length() + 7) // 8
    return base64.b64encode(value.to_bytes(size, "big")).decode("ascii")


@pytest.fixture
def license_service(tmp_path, monkeypatch):
    signing_key = RSA.generate(2048)
    fields = {
        "Modulus": signing_key.n,
        "Exponent": signing_key.e,
        "D": signing_key.d,
        "P": signing_key.p,
        "Q": signing_key.q,
    }
    private_key_xml = "<RSAKeyValue>" + "".join(
        f"<{name}>{_xml_integer(value)}</{name}>" for name, value in fields.items()
    ) + "</RSAKeyValue>"
    monkeypatch.setenv("LICENSE_DB_PATH", str(tmp_path / "test-licenses.db"))
    monkeypatch.setenv("PRIVATE_KEY_XML", private_key_xml)

    app_path = Path(__file__).resolve().parents[1] / "app.py"
    module_name = f"license_server_test_{uuid.uuid4().hex}"
    spec = importlib.util.spec_from_file_location(module_name, app_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with TestClient(module.app) as client:
        yield module, client, signing_key


def _add_license(module, key=LICENSE_KEY, *, hwid=None, status="active", expires=None, plan="paid"):
    now = datetime.now(timezone.utc)
    expires_at = expires or now + timedelta(days=2)
    with closing(module.db()) as conn:
        conn.execute(
            'INSERT INTO licenses ("key", hwid, status, expires_at, created_at, plan) VALUES (?,?,?,?,?,?)',
            (key, hwid, status, expires_at.isoformat(), now.isoformat(), plan),
        )
        conn.commit()


def _client_with_remote_ip(module, ip):
    app = module.app

    async def app_with_remote_ip(scope, receive, send):
        if scope["type"] == "http":
            scope = {**scope, "client": (ip, 5000)}
        await app(scope, receive, send)

    return TestClient(app_with_remote_ip)


def test_activation_binds_first_hwid_and_signs_nonce_and_payload(license_service):
    module, client, signing_key = license_service
    _add_license(module)
    request = {"key": LICENSE_KEY, "hwid": "PC-A", "nonce": "nonce-123"}

    activated = client.post("/api/activate", json=request)
    assert activated.status_code == 200
    body = activated.json()
    assert body["nonce"] == "nonce-123"
    payload = (
        f"{LICENSE_KEY}|PC-A|{body['expires_at']}|{body['issued_at']}|nonce-123"
    ).encode()
    pkcs1_15.new(signing_key.publickey()).verify(
        SHA256.new(payload), base64.b64decode(body["token"])
    )

    assert client.post("/api/check", json=request).status_code == 200
    refused = client.post("/api/activate", json={**request, "hwid": "PC-B"})
    assert refused.status_code == 403
    assert refused.json()["detail"] == "license in use on another computer"

    with closing(module.db()) as conn:
        row = conn.execute(
            'SELECT hwid, blocked_attempts, last_blocked_hwid, last_blocked_at '
            'FROM licenses WHERE "key" = ?',
            (LICENSE_KEY,),
        ).fetchone()
    assert row["hwid"] == "PC-A"
    assert row["blocked_attempts"] == 1
    assert row["last_blocked_hwid"] == "PC-B"
    assert row["last_blocked_at"]

def test_trial_device_cannot_activate_a_different_trial(license_service):
    module, client, signing_key = license_service
    second_key = "SECOND-TRIAL-TEST-KEY"
    expiry = datetime.now(timezone.utc) + timedelta(days=3)
    _add_license(module, expires=expiry, plan="trial")
    _add_license(module, key=second_key, expires=expiry, plan="trial")

    first = client.post("/api/activate", json={"key": LICENSE_KEY, "hwid": "pc-a", "nonce": "n"})
    assert first.status_code == 200
    body = first.json()
    assert datetime.fromisoformat(body["expires_at"]) == expiry.replace(microsecond=expiry.microsecond // 1000 * 1000)
    payload = f"{LICENSE_KEY}|PC-A|{body['expires_at']}|{body['issued_at']}|n".encode()
    pkcs1_15.new(signing_key.publickey()).verify(
        SHA256.new(payload), base64.b64decode(body["token"])
    )
    assert client.post("/api/check", json={"key": LICENSE_KEY, "hwid": "PC-A"}).status_code == 200
    refused = client.post("/api/activate", json={"key": second_key, "hwid": "PC-A"})
    assert refused.status_code == 403
    assert refused.json()["detail"] == (
        "A free trial has already been used on this device. Please upgrade to a paid plan."
    )
    assert client.post("/api/activate", json={"key": second_key, "hwid": "PC-B"}).status_code == 200
    with closing(module.db()) as conn:
        assert conn.execute("SELECT count(*) FROM trial_devices").fetchone()[0] == 2
        assert conn.execute("SELECT count(*) FROM request_log WHERE key IN (?, ?)", (LICENSE_KEY, second_key)).fetchone()[0] == 0

def test_concurrent_trial_claims_for_one_device_are_atomic(license_service):
    module, _, _ = license_service
    second_key = "SECOND-TRIAL-TEST-KEY"
    _add_license(module, plan="trial")
    _add_license(module, key=second_key, plan="trial")
    barrier = Barrier(2)

    def activate(key):
        with TestClient(module.app) as client:
            barrier.wait(timeout=10)
            return client.post("/api/activate", json={"key": key, "hwid": "PC-A"})

    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = list(executor.map(activate, (LICENSE_KEY, second_key)))
    assert sorted(response.status_code for response in responses) == [200, 403]
    denied = next(response for response in responses if response.status_code == 403)
    assert denied.json()["detail"] == (
        "A free trial has already been used on this device. Please upgrade to a paid plan."
    )
    with closing(module.db()) as conn:
        assert conn.execute("SELECT count(*) FROM trial_devices").fetchone()[0] == 1
        assert conn.execute("SELECT count(*) FROM licenses WHERE hwid = 'PC-A'").fetchone()[0] == 1

def test_trial_cannot_move_after_a_direct_binding_reset(license_service):
    module, client, _ = license_service
    _add_license(module, plan="trial")
    assert client.post("/api/activate", json={"key": LICENSE_KEY, "hwid": "PC-A"}).status_code == 200
    with closing(module.db()) as conn:
        conn.execute('UPDATE licenses SET hwid = NULL WHERE "key" = ?', (LICENSE_KEY,))
        conn.commit()
    refused = client.post("/api/activate", json={"key": LICENSE_KEY, "hwid": "PC-B"})
    assert refused.status_code == 403
    assert refused.json()["detail"] == "Device reset is only available on paid plans."


def test_admin_cli_rejects_trial_device_reset(license_service, monkeypatch):
    module, _, _ = license_service
    _add_license(module, hwid="PC-A", plan="trial")
    monkeypatch.setenv("LICENSE_DB_PATH", module.DB_PATH)
    spec = importlib.util.spec_from_file_location(
        f"license_admin_test_{uuid.uuid4().hex}", Path(__file__).resolve().parents[1] / "admin.py"
    )
    admin = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(admin)
    admin.init_db()
    with pytest.raises(SystemExit, match="Device reset is only available on paid plans."):
        admin.reset_hwid(LICENSE_KEY)
    with closing(module.db()) as conn:
        assert conn.execute('SELECT hwid FROM licenses WHERE "key" = ?', (LICENSE_KEY,)).fetchone()[0] == "PC-A"


def test_license_schema_includes_payment_and_activation_metadata(license_service):
    module, _, _ = license_service
    with closing(module.db()) as conn:
        columns = {
            row["name"]: row for row in conn.execute("PRAGMA table_info(licenses)")
        }

    for name in (
        "email",
        "payment_provider",
        "provider_event_id",
        "last_blocked_hwid",
        "last_blocked_at",
    ):
        assert columns[name]["type"] == "TEXT"
        assert columns[name]["notnull"] == 0
    assert columns["blocked_attempts"]["type"] == "INTEGER"
    assert columns["blocked_attempts"]["notnull"] == 1
    assert columns["blocked_attempts"]["dflt_value"] == "0"


def test_suspicious_status_requires_six_refusals_from_three_hardware_ids(license_service):
    module, client, _ = license_service
    _add_license(module, hwid="OWNER-PC")

    for hwid in ("OTHER-1", "OTHER-2", "OTHER-3", "OTHER-1", "OTHER-2", "OTHER-3"):
        response = client.post("/api/activate", json={"key": LICENSE_KEY, "hwid": hwid})
        assert response.status_code == 403

    with closing(module.db()) as conn:
        row = conn.execute(
            'SELECT status, blocked_attempts FROM licenses WHERE "key" = ?',
            (LICENSE_KEY,),
        ).fetchone()
    assert row["status"] == "suspicious"
    assert row["blocked_attempts"] == 6
    assert client.post(
        "/api/check", json={"key": LICENSE_KEY, "hwid": "OWNER-PC"}
    ).status_code == 200


@pytest.mark.parametrize(
    ("status", "expires_delta", "expected"),
    [
        ("revoked", timedelta(days=2), "revoked"),
        ("active", timedelta(days=-1), "expired"),
    ],
)
def test_revoked_and_expired_keys_are_refused(
    license_service, status, expires_delta, expected
):
    module, client, _ = license_service
    _add_license(
        module,
        hwid="PC-A",
        status=status,
        expires=datetime.now(timezone.utc) + expires_delta,
    )
    response = client.post("/api/check", json={"key": LICENSE_KEY, "hwid": "PC-A"})
    assert response.status_code == 403
    assert response.json()["detail"] == expected


def test_unknown_keys_are_generic_and_trigger_a_fifteen_minute_ip_lockout(license_service):
    _, client, _ = license_service

    for _ in range(5):
        response = client.post(
            "/api/activate", json={"key": "UNKNOWN-KEY", "hwid": "PC-A"}
        )
        assert response.status_code == 403
        assert response.json()["detail"] == "invalid"

    locked = client.post(
        "/api/activate", json={"key": LICENSE_KEY, "hwid": "PC-A"}
    )
    assert locked.status_code == 429
    assert locked.json()["detail"] == "invalid"


def test_existing_per_ip_rate_limit_still_applies(license_service):
    module, client, _ = license_service
    _add_license(module, hwid="PC-A")

    for _ in range(10):
        assert client.post(
            "/api/check", json={"key": LICENSE_KEY, "hwid": "PC-A"}
        ).status_code == 200
    limited = client.post(
        "/api/check", json={"key": LICENSE_KEY, "hwid": "PC-A"}
    )
    assert limited.status_code == 429


def test_per_minute_limit_uses_forwarded_ip_and_separates_clients(license_service):
    module, _, _ = license_service
    _add_license(module, hwid="PC-A")

    with TestClient(module.app) as proxy_client:
        client_a = {"x-license-client-ip": "198.51.100.10"}
        client_b = {"x-license-client-ip": "198.51.100.20"}
        request = {"key": LICENSE_KEY, "hwid": "PC-A"}

        for _ in range(10):
            assert proxy_client.post(
                "/api/check", json=request, headers=client_a
            ).status_code == 200

        limited = proxy_client.post("/api/check", json=request, headers=client_a)
        assert limited.status_code == 429
        assert limited.json()["detail"] == "too many requests"
        assert proxy_client.post(
            "/api/check", json=request, headers=client_b
        ).status_code == 200


def test_missing_forwarded_ip_falls_back_to_request_client_ip(license_service):
    module, _, _ = license_service
    _add_license(module, hwid="PC-A")
    request = {"key": LICENSE_KEY, "hwid": "PC-A"}

    client_a = _client_with_remote_ip(module, "198.51.100.10")
    client_b = _client_with_remote_ip(module, "198.51.100.20")
    with client_a, client_b:
        for _ in range(10):
            assert client_a.post("/api/check", json=request).status_code == 200

        limited = client_a.post("/api/check", json=request)
        assert limited.status_code == 429
        assert limited.json()["detail"] == "too many requests"
        assert client_b.post("/api/check", json=request).status_code == 200


def test_unknown_key_lockout_uses_forwarded_ip_and_separates_clients(license_service):
    module, _, _ = license_service
    _add_license(module, hwid="PC-A")
    request = {"key": LICENSE_KEY, "hwid": "PC-A"}

    with TestClient(module.app) as proxy_client:
        client_a = {"x-license-client-ip": "198.51.100.10"}
        client_b = {"x-license-client-ip": "198.51.100.20"}

        for _ in range(5):
            response = proxy_client.post(
                "/api/activate",
                json={"key": "UNKNOWN-KEY", "hwid": "PC-A"},
                headers=client_a,
            )
            assert response.status_code == 403
            assert response.json()["detail"] == "invalid"

        locked = proxy_client.post("/api/check", json=request, headers=client_a)
        assert locked.status_code == 429
        assert locked.json()["detail"] == "invalid"
        assert proxy_client.post(
            "/api/check", json=request, headers=client_b
        ).status_code == 200
