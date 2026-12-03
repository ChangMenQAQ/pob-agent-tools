# SPDX-License-Identifier: GPL-3.0-or-later
"""Offline tests for minimum compatible PoB engine version checks (`status` and `import_code`/`load`)."""

from __future__ import annotations

import io
import json
import os
import queue
import threading
from pathlib import Path
from socketserver import TCPServer
from typing import Any

import pytest
from click.testing import CliRunner

import pob_cli.bridge_client as bc
from pob_cli import cli as cli_mod
from pob_cli import daemon, updater
from pob_cli.bridge_client import BridgeError, BridgeRejectedError, BridgeWorker
from pob_cli.cli import main
from pob_cli.cli_lifecycle import cmd_bootstrap, cmd_update
from pob_cli.daemon.slot_updates import build_status_payload
from pob_cli.importers import xml_to_share_code
from pob_cli.updater import (
    MIN_COMPATIBLE_POB_VERSION,
    STATE_DEGRADED_NETWORK,
    STATE_UP_TO_DATE,
    check_and_apply_updates,
    evaluate_pob_version_compat,
    format_min_compatible_hint,
    is_pob_version_below_min,
    parse_pob_version,
    read_local_pob_version,
)


def _write_manifest(engine_dir: Path, version: str) -> Path:
    poe1 = engine_dir / "PoE1"
    poe1.mkdir(parents=True, exist_ok=True)
    manifest = poe1 / "manifest.xml"
    manifest.write_text(
        "<?xml version='1.0' encoding='utf-8'?>\n"
        "<PoBVersion>\n"
        f'\t<Version number="{version}" platform="win32" branch="master" />\n'
        "</PoBVersion>\n",
        encoding="utf-8",
    )
    return manifest


def _make_minimal_engine(root: Path, version: str) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / "pob-zh.exe").write_bytes(b"MZ-fake")
    (root / "engine").mkdir(exist_ok=True)
    (root / "engine" / "lua51.dll").write_bytes(b"dll")
    (root / "bin").mkdir(exist_ok=True)
    (root / "bin" / "luajit").write_text("#!/bin/sh\n", encoding="utf-8")
    (root / "Data" / "bridge").mkdir(parents=True, exist_ok=True)
    (root / "Data" / "bridge" / "bridge.lua").write_text("-- bridge\n", encoding="utf-8")
    _write_manifest(root, version)
    return root


# ---------------------------------------------------------------------------
# 1. Pure offline semver comparison & local manifest reader
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("2.67.2", (2, 67, 2)),
        ("v2.67.2", (2, 67, 2)),
        (" 2.69.0 ", (2, 69, 0)),
        ("2.69", (2, 69, 0)),
        ("2.70.0-beta.1", (2, 70, 0)),
        ("2.69.0.1", (2, 69, 0)),
        ("", None),
        ("   ", None),
        (None, None),
        ("unknown", None),
        ("dev", None),
        ("dev-1", None),
        ("commit-12345", None),
        ("2.x.0", None),
        (123, None),
    ],
)
def test_parse_pob_version_handles_standard_and_malformed_inputs(raw: Any, expected: tuple[int, int, int] | None) -> None:
    assert parse_pob_version(raw) == expected


@pytest.mark.parametrize(
    ("ver", "expected_below"),
    [
        ("2.67.2", True),
        ("v2.67.2", True),
        ("2.68.1", True),
        ("2.68.99", True),
        ("2.67.2-beta", True),
        ("2.69.0", False),
        ("2.69", False),
        ("v2.69.0", False),
        ("2.69.0-rc1", False),
        ("2.70.0", False),
        ("2.100.0", False),
        ("3.0.0", False),
        (None, False),
        ("", False),
        ("unknown", False),
        ("dev-1", False),
        ("commit-12345", False),
    ],
)
def test_is_pob_version_below_min_offline(ver: str | None, expected_below: bool) -> None:
    assert MIN_COMPATIBLE_POB_VERSION == "2.69.0"
    assert is_pob_version_below_min(ver) is expected_below


def test_read_local_pob_version_offline_and_corrupt_tolerance(tmp_path: Path) -> None:
    assert read_local_pob_version(None) is None
    assert read_local_pob_version(tmp_path / "missing") is None

    eng = tmp_path / "eng"
    _write_manifest(eng, "2.67.2")
    assert read_local_pob_version(eng) == "2.67.2"
    assert read_local_pob_version(eng / "PoE1") == "2.67.2"

    # Corrupt XML returns None safely without crashing
    (eng / "PoE1" / "manifest.xml").write_text("<PoBVersion><Broken", encoding="utf-8")
    assert read_local_pob_version(eng) is None


def test_min_compatible_hint_references_only_verified_cli_flags() -> None:
    hint = format_min_compatible_hint("2.67.2")
    assert hint is not None
    assert "2.67.2" in hint
    assert MIN_COMPATIBLE_POB_VERSION in hint
    assert "pob update --proxy" in hint
    assert "pob update --mirror" in hint
    assert "pob bootstrap --from-dir" in hint

    update_opts = {opt for p in cmd_update.params for opt in (*p.opts, *p.secondary_opts)}
    bootstrap_opts = {opt for p in cmd_bootstrap.params for opt in (*p.opts, *p.secondary_opts)}
    assert "--proxy" in update_opts
    assert "--mirror" in update_opts
    assert "--from-dir" in bootstrap_opts

    assert format_min_compatible_hint("2.69.0") is None
    assert format_min_compatible_hint("2.70.0") is None
    assert format_min_compatible_hint("dev-custom") is None


def test_offline_check_and_apply_updates_reports_min_compat_fields(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rt = tmp_path / "rt"
    eng_old = _make_minimal_engine(rt / "engine", "2.67.2")
    monkeypatch.setenv("POB_RUNTIME_DIR", str(rt))

    st_old = check_and_apply_updates(engine_dir=eng_old, runtime_dir=rt, offline=True)
    assert st_old["state"] == STATE_UP_TO_DATE
    assert st_old["localPobVersion"] == "2.67.2"
    assert st_old["minCompatiblePobVersion"] == MIN_COMPATIBLE_POB_VERSION
    assert st_old["belowMinCompatible"] is True
    assert st_old["userHint"] and "2.67.2" in st_old["userHint"] and "2.69.0" in st_old["userHint"]

    _write_manifest(eng_old, "2.69.0")
    st_ok = check_and_apply_updates(engine_dir=eng_old, runtime_dir=rt, offline=True)
    assert st_ok["localPobVersion"] == "2.69.0"
    assert st_ok["minCompatiblePobVersion"] == MIN_COMPATIBLE_POB_VERSION
    assert st_ok["belowMinCompatible"] is False
    assert st_ok["userHint"] is None


# ---------------------------------------------------------------------------
# 2. `pob status` (build_status_payload + CLI text & JSON output)
# ---------------------------------------------------------------------------


class _DummyLock:
    def __enter__(self) -> None:
        return None

    def __exit__(self, *_a: object) -> None:
        return None


def _fake_status_manager(pob_dir: Path, update_status: dict[str, Any]) -> Any:
    class _Mgr:
        def __init__(self) -> None:
            self._lock = _DummyLock()
            self._workers: dict[str, Any] = {}
            self.pob_dir = pob_dir
            self.runtime_dir = pob_dir.parent
            self.update_status = dict(update_status)
            self.started_at = 0.0
            self.last_active_ts = 0.0

        def _reader_barrier(self) -> _DummyLock:
            return _DummyLock()

        def _slot_status_entry(self, _name: str, _w: Any) -> dict[str, Any]:
            return {"alive": True, "buildInfo": {"className": "Witch", "level": 90}, "hasLoadedBuild": True}

        def _attach_warning_if_degraded(self, res: dict[str, Any]) -> dict[str, Any]:
            warn = updater.get_update_warning(self.update_status)
            if warn:
                res["updateWarning"] = warn
            return res

    return _Mgr()


def test_build_status_payload_detects_below_min_purely_offline(tmp_path: Path) -> None:
    eng = _make_minimal_engine(tmp_path / "engine", "2.67.2")
    # Even when update_status has no localPobVersion and is offline/up_to_date, manifest.xml drives detection
    mgr = _fake_status_manager(eng, {"state": STATE_UP_TO_DATE, "offline": True})
    payload = build_status_payload(mgr)

    assert payload["minCompatiblePobVersion"] == MIN_COMPATIBLE_POB_VERSION
    assert payload["belowMinCompatible"] is True
    assert payload["updateStatus"]["localPobVersion"] == "2.67.2"
    assert payload["updateStatus"]["minCompatiblePobVersion"] == MIN_COMPATIBLE_POB_VERSION
    assert payload["updateStatus"]["belowMinCompatible"] is True
    assert "2.67.2" in payload["updateStatus"]["userHint"]
    assert "2.69.0" in payload["updateStatus"]["userHint"]
    assert "pob update --proxy" in payload["updateStatus"]["userHint"]
    assert "pob bootstrap --from-dir" in payload["updateStatus"]["userHint"]
    assert payload["updateWarning"] == payload["updateStatus"]["userHint"]


def test_build_status_payload_degraded_network_and_compatible_versions(tmp_path: Path) -> None:
    # 1. Degraded network + 2.67.2 includes below-min notice without duplicating MIN_COMPATIBLE_POB_VERSION block
    eng_old = _make_minimal_engine(tmp_path / "eng_old", "2.67.2")
    hint_net = updater._build_user_hint(STATE_DEGRADED_NETWORK, "2.67.2", "ConnectTimeout")
    assert hint_net is not None and "2.67.2" in hint_net and "2.69.0" in hint_net
    mgr_deg = _fake_status_manager(
        eng_old,
        {"state": STATE_DEGRADED_NETWORK, "localPobVersion": "2.67.2", "userHint": hint_net},
    )
    res_deg = build_status_payload(mgr_deg)
    assert res_deg["belowMinCompatible"] is True
    assert res_deg["updateStatus"]["belowMinCompatible"] is True
    assert res_deg["updateWarning"].count("最低兼容要求") == 1

    # 2. Compatible 2.69.0 -> no warning, belowMinCompatible is False
    eng_ok = _make_minimal_engine(tmp_path / "eng_ok", "2.69.0")
    mgr_ok = _fake_status_manager(eng_ok, {"state": STATE_UP_TO_DATE, "offline": True})
    res_ok = build_status_payload(mgr_ok)
    assert res_ok["belowMinCompatible"] is False
    assert res_ok["minCompatiblePobVersion"] == MIN_COMPATIBLE_POB_VERSION
    assert res_ok["updateStatus"]["belowMinCompatible"] is False
    assert "updateWarning" not in res_ok

    # 3. Non-standard version string in manifest.xml -> no false positive
    eng_dev = _make_minimal_engine(tmp_path / "eng_dev", "dev-snapshot")
    mgr_dev = _fake_status_manager(eng_dev, {"state": STATE_UP_TO_DATE, "offline": True})
    res_dev = build_status_payload(mgr_dev)
    assert res_dev["belowMinCompatible"] is False
    assert "updateWarning" not in res_dev


def test_cli_status_text_and_json_render_min_compat_status(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    eng_old = _make_minimal_engine(tmp_path / "eng_old", "2.67.2")
    payload_old = build_status_payload(_fake_status_manager(eng_old, {"state": STATE_UP_TO_DATE, "offline": True}))

    monkeypatch.setattr(cli_mod, "_daemon_call", lambda action, params=None, **_kw: dict(payload_old))
    res_json = CliRunner().invoke(main, ["status", "--json"])
    assert res_json.exit_code == 0, res_json.output
    data = json.loads(res_json.output)
    assert data["minCompatiblePobVersion"] == MIN_COMPATIBLE_POB_VERSION
    assert data["belowMinCompatible"] is True
    assert data["updateStatus"]["belowMinCompatible"] is True
    assert "pob update --proxy" in data["updateStatus"]["userHint"]
    assert "pob bootstrap --from-dir" in data["updateStatus"]["userHint"]

    res_txt = CliRunner().invoke(main, ["status"])
    assert res_txt.exit_code == 0, res_txt.output
    assert "> [WARN]" in res_txt.output
    assert "2.67.2" in res_txt.output
    assert f"below min `{MIN_COMPATIBLE_POB_VERSION}`" in res_txt.output
    assert "pob update --proxy" in res_txt.output
    assert "pob update --mirror" in res_txt.output
    assert "pob bootstrap --from-dir" in res_txt.output

    # Compatible 2.70.0 -> clean output without warning banner or below-min marker
    eng_ok = _make_minimal_engine(tmp_path / "eng_ok", "2.70.0")
    payload_ok = build_status_payload(_fake_status_manager(eng_ok, {"state": STATE_UP_TO_DATE, "offline": True}))
    monkeypatch.setattr(cli_mod, "_daemon_call", lambda action, params=None, **_kw: dict(payload_ok))

    res_ok_json = CliRunner().invoke(main, ["status", "--json"])
    assert res_ok_json.exit_code == 0, res_ok_json.output
    data_ok = json.loads(res_ok_json.output)
    assert data_ok["belowMinCompatible"] is False
    assert "updateWarning" not in data_ok

    res_ok_txt = CliRunner().invoke(main, ["status"])
    assert res_ok_txt.exit_code == 0, res_ok_txt.output
    assert "below min" not in res_ok_txt.output
    assert "最低兼容要求" not in res_ok_txt.output


# ---------------------------------------------------------------------------
# 3. `import_code` and `pob load` failure error body embeds offline diagnosis
# ---------------------------------------------------------------------------


class _FakeBridgeProc:
    def __init__(self, pob_version: str, import_error: dict[str, Any]) -> None:
        self.pob_version = pob_version
        self.import_error = import_error
        self.stderr = io.StringIO("")
        self.stdin = self
        self._alive = True
        self._q: queue.Queue[str | None] = queue.Queue()
        self._q.put(json.dumps({"event": "gate_result", "data": {"ok": True}}) + "\n")
        self._q.put(json.dumps({"event": "hello", "data": {"pobVersion": pob_version, "buildLoaded": True}}) + "\n")
        self.stdout = iter(self._q.get, None)

    def write(self, data: str) -> int:
        for line in data.splitlines():
            if not line.strip():
                continue
            req = json.loads(line)
            method = req["method"]
            if method == "import_code":
                self._q.put(json.dumps({"id": req["id"], "error": self.import_error}) + "\n")
                continue
            result = {"caps": {}, "pobVersion": self.pob_version} if method == "version" else {}
            self._q.put(json.dumps({"id": req["id"], "ok": True, "result": result}) + "\n")
        return len(data)

    def flush(self) -> None:
        pass

    def poll(self) -> int | None:
        return None if self._alive else 0

    def kill(self) -> None:
        if self._alive:
            self._alive = False
            self._q.put(None)

    def wait(self, timeout: float | None = None) -> int:
        return 0


def _make_fake_bridge_worker(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    version: str,
    import_error: dict[str, Any],
) -> BridgeWorker:
    eng = _make_minimal_engine(tmp_path / f"eng_{version.replace('.', '_')}", version)
    monkeypatch.setattr(bc, "build_engine_command", lambda _root: (["fake"], {}))
    monkeypatch.setattr(bc.subprocess, "Popen", lambda *_a, **_kw: _FakeBridgeProc(version, import_error))
    monkeypatch.setattr(bc, "validate_import_xml_guardrail", lambda _code: None)
    monkeypatch.setattr(bc, "stage_tree_versions_hint", lambda _code, _dir: None)
    monkeypatch.setattr(bc, "check_tree_version_mismatch", lambda *_a: None)
    return BridgeWorker(slot_name="main", pob_dir=eng, runtime_dir=tmp_path / f"rt_{version.replace('.', '_')}")


def test_bridge_import_code_failure_embeds_min_compat_hint_only_when_below_min(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    err_obj = {"code": "lua_error", "message": "no build is loaded"}

    # 1. Local 2.67.2 -> single call and batch call BOTH embed offline min-compat diagnosis in error body
    w_old = _make_fake_bridge_worker(tmp_path, monkeypatch, "2.67.2", err_obj)
    try:
        w_old.start(restore_code="")
        with pytest.raises(BridgeRejectedError) as exc_single:
            w_old.call("import_code", {"code": "VALID_330_CODE", "mode": "replace"})
        msg_single = str(exc_single.value)
        assert "RPC 'import_code' failed: no build is loaded" in msg_single
        assert "当前本地 PoB 2.67.2 低于本版 CLI 最低兼容要求 2.69.0" in msg_single
        assert "pob update --proxy" in msg_single
        assert "pob update --mirror" in msg_single
        assert "pob bootstrap --from-dir" in msg_single

        with pytest.raises(BridgeRejectedError) as exc_batch:
            w_old.call_batch([("import_code", {"code": "VALID_330_CODE", "mode": "replace"})])
        assert "当前本地 PoB 2.67.2 低于本版 CLI 最低兼容要求 2.69.0" in str(exc_batch.value)

        batch_no_raise = w_old.call_batch(
            [("import_code", {"code": "VALID_330_CODE", "mode": "replace"})], raise_on_error=False
        )
        assert batch_no_raise[0]["ok"] is False
        assert "当前本地 PoB 2.67.2 低于本版 CLI 最低兼容要求 2.69.0" in batch_no_raise[0]["error"]
    finally:
        w_old.stop()

    # 2. Local 2.69.0 -> NO false positive hint appended
    w_ok = _make_fake_bridge_worker(tmp_path, monkeypatch, "2.69.0", err_obj)
    try:
        w_ok.start(restore_code="")
        with pytest.raises(BridgeRejectedError) as exc_ok:
            w_ok.call("import_code", {"code": "VALID_330_CODE", "mode": "replace"})
        msg_ok = str(exc_ok.value)
        assert "RPC 'import_code' failed: no build is loaded" in msg_ok
        assert "最低兼容要求" not in msg_ok
        assert "pob bootstrap --from-dir" not in msg_ok
    finally:
        w_ok.stop()


@pytest.mark.parametrize(("version", "expect_hint"), [("2.67.2", True), ("2.69.0", False), ("2.70.0", False)])
def test_pob_load_offline_failure_error_body_includes_min_compat_only_when_below_min(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    version: str,
    expect_hint: bool,
) -> None:
    eng = _make_minimal_engine(tmp_path / "engine", version)
    rt = tmp_path / "rt"
    rt.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("POB_OFFLINE", "1")
    monkeypatch.setenv("POB_RUNTIME_DIR", str(rt))

    class _FailingImportWorker:
        def __init__(self) -> None:
            self.lock = threading.RLock()
            self.last_good_code = None
            self.slot_name = "main"
            self.pob_version = version

        def ensure_alive(self) -> None:
            return None

        def is_alive(self) -> bool:
            return True

        def call(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
            if method == "import_code":
                raise BridgeError("RPC 'import_code' failed: no build is loaded")
            raise AssertionError(f"Unexpected call {method}")

    manager = daemon.DaemonManager(
        pob_dir=eng,
        token="test-token",
        runtime_dir=rt,
        offline=True,
        skip_update_check=True,
    )
    manager._workers["main"] = _FailingImportWorker()  # type: ignore[assignment]

    server = TCPServer(("127.0.0.1", 0), daemon.make_handler(manager))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        port = server.server_address[1]
        monkeypatch.setattr(
            daemon,
            "read_daemon_state",
            lambda *a, **k: {"pid": os.getpid(), "port": port, "token": "test-token"},
        )
        monkeypatch.setattr(updater, "load_update_state", lambda *a, **k: {"state": STATE_UP_TO_DATE, "offline": True})

        code = xml_to_share_code('<PathOfBuilding><Build level="90" className="Witch"/></PathOfBuilding>')
        res = CliRunner().invoke(main, ["load", code])
        assert res.exit_code != 0
        # Even after stripping any "[pob 告警" lines, the main Error body itself carries the diagnosis
        non_alert_lines = "\n".join(line for line in res.output.splitlines() if "告警" not in line)
        assert "no build is loaded" in non_alert_lines
        if expect_hint:
            assert f"当前本地 PoB {version} 低于本版 CLI 最低兼容要求 {MIN_COMPATIBLE_POB_VERSION}" in non_alert_lines
            assert "pob update --proxy" in non_alert_lines
            assert "pob update --mirror" in non_alert_lines
            assert "pob bootstrap --from-dir" in non_alert_lines
        else:
            assert "最低兼容要求" not in non_alert_lines
            assert "pob bootstrap --from-dir" not in non_alert_lines
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_evaluate_pob_version_compat_contract() -> None:
    old = evaluate_pob_version_compat("2.67.2")
    assert old["minCompatiblePobVersion"] == MIN_COMPATIBLE_POB_VERSION
    assert old["belowMinCompatible"] is True
    assert old["minCompatibleHint"] and "2.67.2" in old["minCompatibleHint"]

    ok = evaluate_pob_version_compat("2.69.0")
    assert ok == {
        "minCompatiblePobVersion": MIN_COMPATIBLE_POB_VERSION,
        "belowMinCompatible": False,
        "minCompatibleHint": None,
    }


def test_pob_load_degraded_network_on_2672_includes_single_min_compat_diagnosis(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    eng = _make_minimal_engine(tmp_path / "engine", "2.67.2")
    rt = tmp_path / "rt"
    rt.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("POB_RUNTIME_DIR", str(rt))

    class _FailingImportWorker:
        def __init__(self) -> None:
            self.lock = threading.RLock()
            self.last_good_code = None
            self.slot_name = "main"
            self.pob_version = "2.67.2"

        def ensure_alive(self) -> None:
            return None

        def is_alive(self) -> bool:
            return True

        def call(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
            if method == "import_code":
                raise BridgeError("RPC 'import_code' failed: no build is loaded")
            raise AssertionError(f"Unexpected call {method}")

    degraded_hint = updater._build_user_hint(STATE_DEGRADED_NETWORK, "2.67.2", "ConnectTimeout")
    manager = daemon.DaemonManager(
        pob_dir=eng,
        token="test-token",
        runtime_dir=rt,
        offline=False,
        skip_update_check=True,
    )
    manager.update_status = {
        "state": STATE_DEGRADED_NETWORK,
        "localPobVersion": "2.67.2",
        "networkError": "ConnectTimeout",
        "userHint": degraded_hint,
    }
    manager._workers["main"] = _FailingImportWorker()  # type: ignore[assignment]

    server = TCPServer(("127.0.0.1", 0), daemon.make_handler(manager))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        port = server.server_address[1]
        monkeypatch.setattr(
            daemon,
            "read_daemon_state",
            lambda *a, **k: {"pid": os.getpid(), "port": port, "token": "test-token"},
        )
        monkeypatch.setattr(updater, "load_update_state", lambda *a, **k: dict(manager.update_status))

        code = xml_to_share_code('<PathOfBuilding><Build level="90" className="Witch"/></PathOfBuilding>')
        res = CliRunner().invoke(main, ["load", code])
        assert res.exit_code != 0
        non_alert_lines = "\n".join(line for line in res.output.splitlines() if "告警" not in line)
        assert "no build is loaded" in non_alert_lines
        assert f"当前本地 PoB 2.67.2 低于本版 CLI 最低兼容要求 {MIN_COMPATIBLE_POB_VERSION}" in non_alert_lines
        assert non_alert_lines.count("最低兼容要求") == 1
        assert "pob update --proxy" in non_alert_lines
        assert "pob update --mirror" in non_alert_lines
        assert "pob bootstrap --from-dir" in non_alert_lines
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
