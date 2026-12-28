import jwt
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.store import AnalyticsStore


TEST_SECRET = "test-secret-with-at-least-32-characters-length"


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
