from __future__ import annotations

from abc import ABC, abstractmethod
import csv
import io
import json
from typing import Any


class ReportExporter(ABC):
    content_type: str
    file_extension: str

    @abstractmethod
    def export(self, report_data: dict[str, Any]) -> str:
        raise NotImplementedError


class JsonReportExporter(ReportExporter):
    content_type = "application/json; charset=utf-8"
    file_extension = "json"

    def export(self, report_data: dict[str, Any]) -> str:
        return json.dumps(report_data, ensure_ascii=False, indent=2)


class CsvReportExporter(ReportExporter):
    content_type = "text/csv; charset=utf-8"
    file_extension = "csv"

    def export(self, report_data: dict[str, Any]) -> str:
        buffer = io.StringIO()
        writer = csv.writer(buffer)

        summary = report_data["summary"]
        writer.writerow(["metric", "value"])
        writer.writerow(["generated_at", report_data["generatedAt"]])
        writer.writerow(["total_tasks", summary["totalTasks"]])
        writer.writerow(["pending_tasks", summary["pendingTasks"]])
        writer.writerow(["in_progress_tasks", summary["inProgressTasks"]])
        writer.writerow(["completed_tasks", summary["completedTasks"]])
        writer.writerow(["cancelled_tasks", summary["cancelledTasks"]])
        writer.writerow(["completion_rate_percent", summary["completionRatePercent"]])
        writer.writerow(
            ["average_resolution_seconds", summary["averageResolutionSeconds"]]
        )
        writer.writerow(
            ["sla_compliance_rate_percent", summary["slaComplianceRatePercent"]]
        )
        writer.writerow([])

        writer.writerow(
            [
                "task_id",
                "title",
                "status",
                "priority",
                "created_at",
                "completed_at",
                "resolution_seconds",
                "within_sla",
            ]
        )
        for task in report_data["tasks"]:
            writer.writerow(
                [
                    task["taskId"],
                    "'" + task["title"] if task["title"].startswith(("=", "+", "-", "@")) else task["title"],
                    task["status"],
                    task["priority"],
                    task["createdAt"],
                    task["completedAt"] or "",
                    task["resolutionSeconds"] if task["resolutionSeconds"] is not None else "",
                    "" if task["withinSla"] is None else str(task["withinSla"]).lower(),
                ]
            )

        return buffer.getvalue()


EXPORTERS: dict[str, ReportExporter] = {
    "json": JsonReportExporter(),
    "csv": CsvReportExporter(),
}
