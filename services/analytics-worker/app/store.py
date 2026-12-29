from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import threading
from typing import Any


class AnalyticsStore:
    """Almacen local de proyecciones de analitica y bitacora de notificaciones."""

    def __init__(self, db_path: str) -> None:
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock, self._conn:
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS processed_events (
                    event_id TEXT PRIMARY KEY,
                    event_type TEXT NOT NULL,
                    processed_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS task_projections (
                    task_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    status TEXT NOT NULL,
                    priority TEXT NOT NULL,
                    sla_deadline TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    completed_at TEXT
                );

                CREATE INDEX IF NOT EXISTS idx_proj_user ON task_projections(user_id);

                CREATE TEMP VIEW metrics AS
                SELECT *,
                    CASE WHEN status = 'completed' AND completed_at IS NOT NULL THEN
                        round(max(0, round((julianday(completed_at) - julianday(created_at)) * 86400000) / 1000.0), 2)
                    END AS seconds,
                    CASE WHEN status = 'completed' AND completed_at IS NOT NULL THEN
                        julianday(completed_at) <= julianday(sla_deadline)
                    END AS on_time
                FROM task_projections;

                CREATE TABLE IF NOT EXISTS task_versions (
                    task_id TEXT PRIMARY KEY,
                    version INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS notifications (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_id TEXT NOT NULL UNIQUE,
                    user_id TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    channel TEXT NOT NULL,
                    task_id TEXT NOT NULL,
                    task_title TEXT NOT NULL,
                    priority TEXT NOT NULL,
                    message TEXT NOT NULL,
                    dispatched_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, id DESC);
                """
            )

    def apply_event(self, event: dict[str, Any]) -> dict[str, Any] | None:
        """Aplica un evento de dominio de forma idempotente. Retorna la notificacion si aplica."""
        event_id = str(event["eventId"])
        event_type = str(event["eventType"])
        task = event["task"]
        routing = event.get("routing", {})
        channel = str(routing.get("channel", "email-standard"))
        now_iso = datetime.now(timezone.utc).isoformat()

        with self._lock, self._conn:
            # La versión sobrevive al borrado para que un reintento tardío no recree la tarea.
            version = task.get("version", 0)
            previous = self._conn.execute(
                "SELECT version FROM task_versions WHERE task_id = ?", (task["id"],)
            ).fetchone()
            if previous and (previous["version"] == 0 or previous["version"] >= version):
                return None
            if not version:
                # Solo los mensajes antiguos necesitan deduplicación por identificador.
                inserted = self._conn.execute(
                    "INSERT OR IGNORE INTO processed_events VALUES (?, ?, ?)",
                    (event_id, event_type, now_iso),
                )
                if not inserted.rowcount and event_type != "task.deleted":
                    return None
            if version or event_type == "task.deleted":
                self._conn.execute(
                    "INSERT OR REPLACE INTO task_versions VALUES (?, ?)", (task["id"], version)
                )

            if event_type == "task.deleted":
                self._conn.execute(
                    "DELETE FROM task_projections WHERE task_id = ?",
                    (task["id"],),
                )
            else:
                self._conn.execute(
                    """
                    INSERT INTO task_projections (
                        task_id, user_id, title, status, priority,
                        sla_deadline, created_at, updated_at, completed_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(task_id) DO UPDATE SET
                        title = excluded.title,
                        status = excluded.status,
                        priority = excluded.priority,
                        sla_deadline = excluded.sla_deadline,
                        updated_at = excluded.updated_at,
                        completed_at = excluded.completed_at
                    """,
                    (
                        task["id"],
                        task["userId"],
                        task["title"],
                        task["status"],
                        task["priority"],
                        task["slaDeadline"],
                        task["createdAt"],
                        task["updatedAt"],
                        task.get("completedAt"),
                    ),
                )

            notification: dict[str, Any] | None = None
            if event_type in ("task.created", "task.completed"):
                action_label = (
                    "Nueva tarea registrada"
                    if event_type == "task.created"
                    else "Tarea completada"
                )
                message = (
                    f"[{channel.upper()}] {action_label}: '{task['title']}' "
                    f"(prioridad: {task['priority']})"
                )
                self._conn.execute(
                    """
                    INSERT INTO notifications (
                        event_id, user_id, event_type, channel,
                        task_id, task_title, priority, message, dispatched_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        event_id,
                        task["userId"],
                        event_type,
                        channel,
                        task["id"],
                        task["title"],
                        task["priority"],
                        message,
                        now_iso,
                    ),
                )
                notification = {
                    "eventId": event_id,
                    "userId": task["userId"],
                    "eventType": event_type,
                    "channel": channel,
                    "taskId": task["id"],
                    "taskTitle": task["title"],
                    "priority": task["priority"],
                    "message": message,
                    "dispatchedAt": now_iso,
                }

            return notification

    def recent_notifications(self, user_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT id, event_type AS eventType, channel, task_id AS taskId, task_title AS taskTitle,
                       priority, message, dispatched_at AS dispatchedAt
                FROM notifications
                WHERE user_id = ?
                ORDER BY id DESC
                LIMIT 15
                """,
                (user_id,),
            )
            return [dict(row) for row in rows]

    def build_user_metrics(self, user_id: str, *, details: bool = True) -> dict[str, Any]:
        with self._lock:
            groups = self._conn.execute(
                """SELECT status, priority, count(*) AS n, count(seconds) AS samples,
                          sum(seconds) AS duration, sum(on_time) AS compliant
                   FROM metrics WHERE user_id = ? GROUP BY status, priority""",
                (user_id,),
            ).fetchall()
            notifications = self.recent_notifications(user_id)
            if details:
                task_rows = self._conn.execute(
                    """SELECT task_id AS taskId, title, status, priority, sla_deadline AS slaDeadline,
                              created_at AS createdAt, completed_at AS completedAt,
                              seconds AS resolutionSeconds, on_time AS withinSla
                       FROM metrics WHERE user_id = ? ORDER BY created_at DESC, task_id DESC""",
                    (user_id,),
                ).fetchall()

        counts = {
            "pending": 0,
            "in_progress": 0,
            "completed": 0,
            "cancelled": 0,
        }
        by_priority = {
            "low": 0,
            "medium": 0,
            "high": 0,
            "critical": 0,
        }

        samples = completed_within_sla = 0
        duration = 0.0
        for row in groups:
            counts[row["status"]] += row["n"]
            by_priority[row["priority"]] += row["n"]
            samples += row["samples"]
            duration += row["duration"] or 0
            completed_within_sla += row["compliant"] or 0

        total = sum(counts.values())
        active_denominator = total - counts["cancelled"]
        completion_rate = (
            round((counts["completed"] / active_denominator) * 100.0, 2)
            if active_denominator > 0
            else 0.0
        )

        avg_res_seconds = round(duration / samples, 2) if samples else None
        avg_res_minutes = (
            round(avg_res_seconds / 60.0, 2) if avg_res_seconds is not None else None
        )
        sla_compliance_rate = (
            round((completed_within_sla / samples) * 100.0, 2)
            if samples
            else None
        )

        result = {
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "summary": {
                "totalTasks": total,
                "pendingTasks": counts["pending"],
                "inProgressTasks": counts["in_progress"],
                "completedTasks": counts["completed"],
                "cancelledTasks": counts["cancelled"],
                "completionRatePercent": completion_rate,
                "averageResolutionSeconds": avg_res_seconds,
                "averageResolutionMinutes": avg_res_minutes,
                "slaComplianceRatePercent": sla_compliance_rate,
            },
            "byPriority": by_priority,
            "recentNotifications": notifications,
        }
        if details:
            tasks = [dict(row) for row in task_rows]
            for task in tasks:
                if task["withinSla"] is not None:
                    task["withinSla"] = bool(task["withinSla"])
            result["tasks"] = tasks
        return result

    def ping(self) -> bool:
        with self._lock:
            row = self._conn.execute("SELECT 1").fetchone()
            return row is not None

    def close(self) -> None:
        with self._lock:
            self._conn.close()
