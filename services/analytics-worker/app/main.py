from __future__ import annotations

from contextlib import asynccontextmanager
import logging
import os
import asyncio
from uuid import uuid4
from typing import Literal
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from redis.exceptions import RedisError
import redis.asyncio as aioredis

from .auth import AuthenticatedUser, get_current_user
from .config import Settings
from .exporters import EXPORTERS
from .store import AnalyticsStore
from .worker import RedisStreamConsumer

logging.basicConfig(level=logging.INFO, format="%(message)s")


def create_app(
    custom_settings: Settings | None = None,
    custom_store: AnalyticsStore | None = None,
    enable_worker: bool = True,
) -> FastAPI:
    settings = custom_settings or Settings(_secrets_dir=os.getenv("SECRETS_DIR"))

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store = custom_store or AnalyticsStore(settings.analytics_db_path)
        app.state.settings = settings
        app.state.store = store
        app.state.redis = None
        app.state.consumer = None
        if settings.reports_s3_bucket:
            import boto3
            app.state.s3 = boto3.client("s3")

        if enable_worker:
            redis_client = aioredis.from_url(settings.redis_url, decode_responses=True)
            consumer = RedisStreamConsumer(redis_client, store, settings)
            await consumer.start()
            app.state.redis = redis_client
            app.state.consumer = consumer

        try:
            yield
        finally:
            if app.state.consumer is not None:
                await app.state.consumer.stop()
            if app.state.redis is not None:
                await app.state.redis.aclose()
            if custom_store is None:
                store.close()

    app = FastAPI(
        title="TaskFlow Analytics & Notification Worker",
        version="1.0.0",
        docs_url="/analytics/docs",
        openapi_url="/analytics/openapi.json",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[settings.cors_origin] if settings.cors_origin != "*" else ["*"],
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app.get("/analytics/health")
    async def health(request: Request, response: Response):
        store: AnalyticsStore = request.app.state.store
        redis_client: aioredis.Redis | None = request.app.state.redis
        consumer: RedisStreamConsumer | None = request.app.state.consumer

        redis_status = "disabled"
        if redis_client is not None:
            try:
                redis_status = "up" if await redis_client.ping() else "down"
            except RedisError:
                redis_status = "down"

        sqlite_ok = await asyncio.to_thread(store.ping)
        healthy = sqlite_ok and (not enable_worker or (
            redis_status == "up" and consumer is not None and consumer.is_running
        ))
        if not healthy:
            response.status_code = 503
        return {
            "service": "taskflow-analytics-worker",
            "status": "ok" if healthy else "degraded",
            "dependencies": {
                "sqlite": "up" if sqlite_ok else "down",
                "redis": redis_status,
                "consumerRunning": consumer.is_running if consumer else False,
            },
        }

    @app.get("/analytics/summary")
    def summary(request: Request, user: AuthenticatedUser = Depends(get_current_user)):
        return request.app.state.store.build_user_metrics(user.user_id, details=False)

    @app.get("/analytics/reports")
    @app.post("/analytics/reports")
    def generate_report(
        request: Request,
        format: Literal["json", "csv"] = Query(default="json"),
        summary_only: bool = False,
        user: AuthenticatedUser = Depends(get_current_user),
    ):
        exporter = EXPORTERS[format]
        store: AnalyticsStore = request.app.state.store
        archive = request.method == "POST" and settings.reports_s3_bucket
        report_data = store.build_user_metrics(user.user_id, details=bool(archive) or not summary_only)

        if summary_only and not archive:
            return report_data
        body = exporter.export(report_data)
        if archive:
            from botocore.exceptions import BotoCoreError, ClientError
            try:
                request.app.state.s3.put_object(
                    Bucket=settings.reports_s3_bucket,
                    Key=f"reports/{user.user_id}/{uuid4()}.{exporter.file_extension}",
                    Body=body.encode("utf-8"),
                    ContentType=exporter.content_type,
                )
            except (ClientError, BotoCoreError) as exc:
                raise HTTPException(status_code=503, detail="No se pudo archivar el reporte") from exc
        if summary_only:
            del report_data["tasks"]
            return report_data
        return Response(
            content=body,
            media_type=exporter.content_type,
            headers={"Content-Disposition": 'attachment; filename="taskflow-report.csv"'}
            if format == "csv" else {},
        )

    @app.get("/analytics/notifications")
    def list_notifications(
        request: Request,
        user: AuthenticatedUser = Depends(get_current_user),
    ):
        store: AnalyticsStore = request.app.state.store
        return {"data": store.recent_notifications(user.user_id)}

    return app


def get_asgi_app() -> FastAPI:
    return create_app()
