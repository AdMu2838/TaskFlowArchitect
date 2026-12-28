from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import threading
from typing import Any


def _parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    normalized = value.replace("Z", "+00:00")
    return datetime.fromisoformat(normalized)


class AnalyticsStore:
    """Almacen local de proyecciones de analitica y bitacora de notificaciones."""

    def __init__(self, db_path: str) -> None:
        self._db_path = db_path
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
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
            existing = self._conn.execute(
                "SELECT 1 FROM processed_events WHERE event_id = ?",
                (event_id,),
            ).fetchone()
            if existing:
                return None

            self._conn.execute(
                "INSERT INTO processed_events (event_id, event_type, processed_at) VALUES (?, ?, ?)",
                (event_id, event_type, now_iso),
            )

            # La versión sobrevive al borrado para que un reintento tardío no recree la tarea.
            version = task.get("version", 0)
            previous = self._conn.execute(
                "SELECT version FROM task_versions WHERE task_id = ?", (task["id"],)
            ).fetchone()
            if previous and previous["version"] >= version:
                return None
            if version:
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

    def build_user_metrics(self, user_id: str) -> dict[str, Any]:
        with self._lock:
            task_rows = self._conn.execute(
                """
                SELECT task_id, title, status, priority, sla_deadline,
                       created_at, updated_at, completed_at
                FROM task_projections
                WHERE user_id = ?
                ORDER BY created_at DESC
                """,
                (user_id,),
            ).fetchall()

            notif_rows = self._conn.execute(
                """
                SELECT id, event_type, channel, task_id, task_title,
                       priority, message, dispatched_at
                FROM notifications
                WHERE user_id = ?
                ORDER BY id DESC
                LIMIT 15
                """,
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

        resolution_seconds_list: list[float] = []
        completed_within_sla = 0
        projected_tasks: list[dict[str, Any]] = []

        for row in task_rows:
            status = row["status"]
            priority = row["priority"]
            if status in counts:
                counts[status] += 1
            if priority in by_priority:
                by_priority[priority] += 1

            created_dt = _parse_iso(row["created_at"])
            completed_dt = _parse_iso(row["completed_at"])
            deadline_dt = _parse_iso(row["sla_deadline"])

            res_seconds: float | None = None
            within_sla: bool | None = None

            if status == "completed" and created_dt and completed_dt:
                res_seconds = round(max(0.0, (completed_dt - created_dt).total_seconds()), 2)
                resolution_seconds_list.append(res_seconds)
                if deadline_dt:
                    within_sla = completed_dt <= deadline_dt
                    if within_sla:
                        completed_within_sla += 1

            projected_tasks.append(
                {
                    "taskId": row["task_id"],
                    "title": row["title"],
                    "status": status,
                    "priority": priority,
                    "slaDeadline": row["sla_deadline"],
                    "createdAt": row["created_at"],
                    "completedAt": row["completed_at"],
                    "resolutionSeconds": res_seconds,
                    "withinSla": within_sla,
                }
            )

        total = len(task_rows)
        active_denominator = total - counts["cancelled"]
        completion_rate = (
            round((counts["completed"] / active_denominator) * 100.0, 2)
            if active_denominator > 0
            else 0.0
        )

        avg_res_seconds = (
            round(sum(resolution_seconds_list) / len(resolution_seconds_list), 2)
            if resolution_seconds_list
            else None
        )
        avg_res_minutes = (
            round(avg_res_seconds / 60.0, 2) if avg_res_seconds is not None else None
        )
        sla_compliance_rate = (
            round((completed_within_sla / len(resolution_seconds_list)) * 100.0, 2)
            if resolution_seconds_list
            else None
        )

        notifications = [
            {
                "id": r["id"],
                "eventType": r["event_type"],
                "channel": r["channel"],
                "taskId": r["task_id"],
                "taskTitle": r["task_title"],
                "priority": r["priority"],
                "message": r["message"],
                "dispatchedAt": r["dispatched_at"],
            }
            for r in notif_rows
        ]

        return {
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
            "tasks": projected_tasks,
        }

    def ping(self) -> bool:
        with self._lock:
            row = self._conn.execute("SELECT 1").fetchone()
            return row is not None

    def close(self) -> None:
        with self._lock:
            self._conn.close()
