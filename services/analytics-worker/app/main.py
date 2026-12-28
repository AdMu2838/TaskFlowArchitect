from __future__ import annotations

from contextlib import asynccontextmanager
import logging
from typing import Literal
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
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
    settings = custom_settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store = custom_store or AnalyticsStore(settings.analytics_db_path)
        app.state.settings = settings
        app.state.store = store
        app.state.redis = None
        app.state.consumer = None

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
    async def health(request: Request):
        store: AnalyticsStore = request.app.state.store
        redis_client: aioredis.Redis | None = request.app.state.redis
        consumer: RedisStreamConsumer | None = request.app.state.consumer

        redis_status = "disabled"
        if redis_client is not None:
            pong = await redis_client.ping()
            redis_status = "up" if pong else "down"

        return {
            "service": "taskflow-analytics-worker",
            "status": "ok" if store.ping() else "degraded",
            "dependencies": {
                "sqlite": "up" if store.ping() else "down",
                "redis": redis_status,
                "consumerRunning": consumer.is_running if consumer else False,
            },
        }

    @app.get("/analytics/reports")
    @app.post("/analytics/reports")
    async def generate_report(
        request: Request,
        format: Literal["json", "csv"] = Query(default="json"),
        user: AuthenticatedUser = Depends(get_current_user),
    ):
        exporter = EXPORTERS.get(format)
        if exporter is None:
            raise HTTPException(status_code=400, detail="Formato no soportado")

        store: AnalyticsStore = request.app.state.store
        report_data = store.build_user_metrics(user.user_id)

        if format == "json":
            return report_data

        csv_body = exporter.export(report_data)
        return Response(
            content=csv_body,
            media_type=exporter.content_type,
            headers={
                "Content-Disposition": 'attachment; filename="taskflow-report.csv"'
            },
        )

    @app.get("/analytics/notifications")
    async def list_notifications(
        request: Request,
        user: AuthenticatedUser = Depends(get_current_user),
    ):
        store: AnalyticsStore = request.app.state.store
        metrics = store.build_user_metrics(user.user_id)
        return {"data": metrics["recentNotifications"]}

    return app


def get_asgi_app() -> FastAPI:
    return create_app()
