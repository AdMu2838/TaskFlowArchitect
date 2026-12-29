import asyncio
import json
import secrets
import signal
from unittest.mock import AsyncMock, patch
import jwt
from fastapi.testclient import TestClient
from redis.exceptions import ConnectionError, ResponseError

from app.config import Settings
from app.main import create_app
from app.store import AnalyticsStore
from app.exporters import CsvReportExporter
from app.worker import RedisStreamConsumer


TEST_SECRET = secrets.token_hex(32)


def _make_token(user_id: str = "user-123", email: str = "dev@limasoft.pe") -> str:
    return jwt.encode(
        {"sub": user_id, "email": email, "name": "Dev"},
        TEST_SECRET,
        algorithm="HS256",
    )


def _sample_event(
    event_id: str,
    event_type: str,
    task_id: str = "task-1",
    user_id: str = "user-123",
    status: str = "pending",
    priority: str = "critical",
    created_at: str = "2026-06-01T10:00:00+00:00",
    completed_at: str | None = None,
) -> dict:
    return {
        "eventId": event_id,
        "eventType": event_type,
        "occurredAt": completed_at or created_at,
        "routing": {"channel": "webhook-urgent", "slaHours": 4},
        "task": {
            "id": task_id,
            "userId": user_id,
            "title": "Optimizar indices SQL",
            "status": status,
            "priority": priority,
            "slaDeadline": "2026-06-01T14:00:00+00:00",
            "createdAt": created_at,
            "updatedAt": completed_at or created_at,
            "completedAt": completed_at,
        },
    }


def test_idempotent_event_projection_and_resolution_metrics():
    store = AnalyticsStore(":memory:")

    notif1 = store.apply_event(_sample_event("evt-1", "task.created", task_id="t1"))
    assert notif1 is not None
    assert notif1["channel"] == "webhook-urgent"

    # Reintento del mismo evento debe ser idempotente
    dup = store.apply_event(_sample_event("evt-1", "task.created", task_id="t1"))
    assert dup is None

    # Segunda tarea pendiente
    store.apply_event(
        _sample_event("evt-2", "task.created", task_id="t2", priority="medium")
    )

    # Evento task.updated actualiza estado sin disparar nueva notificacion
    upd = store.apply_event(
        _sample_event(
            "evt-2b",
            "task.updated",
            task_id="t2",
            status="in_progress",
            priority="medium",
        )
    )
    assert upd is None

    # Completar t1 en 30 minutos (1800s), dentro del SLA de 4h
    notif2 = store.apply_event(
        _sample_event(
            "evt-3",
            "task.completed",
            task_id="t1",
            status="completed",
            completed_at="2026-06-01T10:30:00+00:00",
        )
    )
    assert notif2 is not None

    metrics = store.build_user_metrics("user-123")
    summary = metrics["summary"]
    assert summary["totalTasks"] == 2
    assert summary["pendingTasks"] == 0
    assert summary["inProgressTasks"] == 1
    assert summary["completedTasks"] == 1
    assert summary["completionRatePercent"] == 50.0
    assert summary["averageResolutionSeconds"] == 1800.0
    assert summary["averageResolutionMinutes"] == 30.0
    assert summary["slaComplianceRatePercent"] == 100.0
    # 3 notificaciones: evt-1 (created t1), evt-2 (created t2), evt-3 (completed t1)
    assert len(metrics["recentNotifications"]) == 3

    # Eliminar t2 reduce las proyecciones activas
    store.apply_event(_sample_event("evt-4", "task.deleted", task_id="t2"))
    after_delete = store.build_user_metrics("user-123")
    assert after_delete["summary"]["totalTasks"] == 1
    store.close()


def test_http_reports_json_csv_and_jwt_isolation():
    settings = Settings(
        REDIS_URL="redis://localhost:6379",
        JWT_SECRET=TEST_SECRET,
        ANALYTICS_DB_PATH=":memory:",
    )
    store = AnalyticsStore(":memory:")
    store.apply_event(_sample_event("evt-10", "task.created", user_id="user-A"))

    app = create_app(custom_settings=settings, custom_store=store, enable_worker=False)

    with TestClient(app) as client:
        # Sin token -> 401
        unauth = client.get("/analytics/reports")
        assert unauth.status_code == 401

        # Usuario A ve su tarea en JSON y CSV
        token_a = _make_token("user-A")
        res_json = client.get(
            "/analytics/reports?format=json",
            headers={"Authorization": f"Bearer {token_a}"},
        )
        assert res_json.status_code == 200
        assert res_json.json()["summary"]["totalTasks"] == 1
        summary = client.get("/analytics/summary", headers={"Authorization": f"Bearer {token_a}"}).json()
        assert summary["summary"] == res_json.json()["summary"]
        assert "tasks" not in summary
        assert client.get("/analytics/summary").status_code == 401
        notifications = client.get("/analytics/notifications", headers={"Authorization": f"Bearer {token_a}"})
        assert notifications.json()["data"] == summary["recentNotifications"]

        res_csv = client.get(
            "/analytics/reports?format=csv",
            headers={"Authorization": f"Bearer {token_a}"},
        )
        assert res_csv.status_code == 200
        assert "text/csv" in res_csv.headers["content-type"]
        assert "Optimizar indices SQL" in res_csv.text

        # Usuario B no ve tareas de Usuario A
        token_b = _make_token("user-B")
        res_b = client.get(
            "/analytics/reports",
            headers={"Authorization": f"Bearer {token_b}"},
        )
        assert res_b.status_code == 200
        assert res_b.json()["summary"]["totalTasks"] == 0

    store.close()


def test_csv_preserves_zero_and_escapes_spreadsheet_formulas():
    store = AnalyticsStore(":memory:")
    event = _sample_event("e1", "task.completed", status="completed",
                          completed_at="2026-06-01T10:00:00+00:00")
    event["task"]["slaDeadline"] = "2026-06-01T09:00:00+00:00"
    event["task"]["title"] = "=1+1"
    store.apply_event(event)
    csv = CsvReportExporter().export(store.build_user_metrics("user-123"))
    assert "average_resolution_seconds,0.0" in csv
    assert "sla_compliance_rate_percent,0.0" in csv
    assert "'=1+1" in csv
    store.close()


def test_delayed_events_cannot_overwrite_or_revive_a_deleted_task():
    store = AnalyticsStore(":memory:")
    for version, kind in [(3, "task.deleted"), (2, "task.updated"), (1, "task.created")]:
        event = _sample_event(str(version), kind)
        event["task"]["version"] = version
        store.apply_event(event)
    report = store.build_user_metrics("user-123")
    assert report["summary"]["totalTasks"] == 0
    assert not report["recentNotifications"]
    store.close()


def test_archives_only_explicit_reports_for_authenticated_user():
    settings = Settings(REDIS_URL="redis://localhost", JWT_SECRET=TEST_SECRET,
                        ANALYTICS_DB_PATH=":memory:", REPORTS_S3_BUCKET="test-bucket")
    headers = {"Authorization": f"Bearer {_make_token()}"}
    with patch("boto3.client") as client, TestClient(create_app(settings, enable_worker=False)) as http:
        assert http.get("/analytics/reports", headers=headers).status_code == 200
        assert http.post("/analytics/reports").status_code == 401
        put = client.return_value.put_object
        put.assert_not_called()
        response = http.post("/analytics/reports?format=csv", headers=headers)
        assert response.status_code == 200
        put.assert_called_once()
        args = put.call_args.kwargs
        assert args["Key"].startswith("reports/user-123/") and args["Key"].endswith(".csv")
        assert args["Bucket"] == "test-bucket" and args["Body"] == response.content
        summary = http.post("/analytics/reports?summary_only=true", headers=headers)
        assert "tasks" not in summary.json()
        assert "tasks" in json.loads(put.call_args.kwargs["Body"])


def test_legacy_delete_survives_restart_and_updates_use_only_one_version(tmp_path):
    path = str(tmp_path / "analytics.sqlite3")
    store = AnalyticsStore(path)
    store.apply_event(_sample_event("old-delete", "task.deleted"))
    store.close()
    store = AnalyticsStore(path)
    store.apply_event(_sample_event("late", "task.created"))
    assert store.build_user_metrics("user-123")["summary"]["totalTasks"] == 0
    for version in range(1, 101):
        event = _sample_event(str(version), "task.updated", task_id="modern")
        event["task"]["version"] = version
        store.apply_event(event)
    assert store._conn.execute("SELECT count(*) FROM processed_events").fetchone()[0] == 1
    assert store._conn.execute("SELECT version FROM task_versions WHERE task_id='modern'").fetchone()[0] == 100
    store.close()


def test_summary_handles_cancellations_and_deadline_boundary():
    store = AnalyticsStore(":memory:")
    store.apply_event(_sample_event("1", "task.updated", "cancel", status="cancelled"))
    for i, time in enumerate(("14:00:00.000", "14:00:00.001")):
        store.apply_event(_sample_event(f"done-{i}", "task.completed", f"t-{i}", status="completed",
                                        completed_at=f"2026-06-01T{time}Z"))
    full = store.build_user_metrics("user-123")
    summary = store.build_user_metrics("user-123", details=False)["summary"]
    assert summary == full["summary"]
    assert summary["completionRatePercent"] == 100
    assert summary["slaComplianceRatePercent"] == 50
    assert summary["averageResolutionSeconds"] == 14400
    assert {t["taskId"]: t["withinSla"] for t in full["tasks"]} == {"t-0": True, "t-1": False, "cancel": None}
    store.close()


def test_group_recovery_retries_a_disconnect_and_fatal_errors_stop_process():
    async def run():
        redis = AsyncMock()
        redis.xgroup_create.side_effect = [True, ConnectionError("offline"), True]
        redis.xautoclaim.side_effect = [ResponseError("NOGROUP"), ResponseError("fatal")]
        store = AnalyticsStore(":memory:")
        consumer = RedisStreamConsumer(redis, store, Settings(REDIS_URL="redis://localhost", JWT_SECRET=TEST_SECRET))
        with patch("app.worker.asyncio.sleep", new=AsyncMock()), patch("app.worker.signal.raise_signal") as stop:
            await consumer.start()
            await asyncio.gather(consumer._task, return_exceptions=True)
            assert redis.xgroup_create.await_count == 3
            assert redis.xautoclaim.await_count == 2
            stop.assert_called_once_with(signal.SIGTERM)
        store.close()

    asyncio.run(run())
