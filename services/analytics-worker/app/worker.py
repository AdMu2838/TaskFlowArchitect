from __future__ import annotations

import asyncio
import json
import logging
import signal
from typing import Any, Literal
from pydantic import AwareDatetime, BaseModel, Field, ValidationError
import redis.asyncio as aioredis
from redis.exceptions import ResponseError

from .config import Settings
from .store import AnalyticsStore

logger = logging.getLogger("taskflow.worker")


class TaskSnapshot(BaseModel):
    id: str
    userId: str
    title: str
    status: Literal["pending", "in_progress", "completed", "cancelled"]
    priority: Literal["low", "medium", "high", "critical"]
    createdAt: AwareDatetime
    updatedAt: AwareDatetime
    slaDeadline: AwareDatetime
    completedAt: AwareDatetime | None
    version: int = Field(default=0, ge=0)


class TaskEvent(BaseModel):
    eventId: str = Field(min_length=1)
    eventType: Literal["task.created", "task.completed", "task.updated", "task.deleted"]
    task: TaskSnapshot
    routing: dict[str, str | int] = Field(default_factory=dict)


class RedisStreamConsumer:
    def __init__(
        self,
        redis_client: aioredis.Redis,
        store: AnalyticsStore,
        settings: Settings,
    ) -> None:
        self._redis = redis_client
        self._store = store
        self._stream_key = settings.redis_stream_key
        self._group = settings.redis_consumer_group
        self._consumer = settings.redis_consumer_name
        self._idle_ms = settings.claim_idle_ms
        self._running = False
        self._task: asyncio.Task[None] | None = None

    @property
    def is_running(self) -> bool:
        return self._running and self._task is not None and not self._task.done()

    async def ensure_consumer_group(self) -> None:
        try:
            await self._redis.xgroup_create(
                name=self._stream_key,
                groupname=self._group,
                id="0",
                mkstream=True,
            )
        except ResponseError as exc:
            if "BUSYGROUP" not in str(exc):
                raise

    async def start(self) -> None:
        await self.ensure_consumer_group()
        self._running = True
        self._task = asyncio.create_task(self._consume_loop(), name="redis-stream-worker")
        self._task.add_done_callback(self._on_exit)

    def _on_exit(self, task: asyncio.Task[None]) -> None:
        if self._running and not task.cancelled():
            logger.critical("El consumidor terminó inesperadamente", exc_info=task.exception())
            signal.raise_signal(signal.SIGTERM)

    async def stop(self) -> None:
        self._running = False
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    async def _consume_loop(self) -> None:
        cursor = "0-0"
        recreate_group = False
        while self._running:
            try:
                if recreate_group:
                    await self.ensure_consumer_group()
                    recreate_group = False
                    cursor = "0-0"
                cursor, claimed, _ = await self._redis.xautoclaim(
                    self._stream_key, self._group, self._consumer, self._idle_ms,
                    start_id=cursor, count=25,
                )
                for entry_id, fields in claimed:
                    await self._handle_entry(entry_id, fields)
                await self._read_batch(100 if cursor != "0-0" else 1000)
            except asyncio.CancelledError:
                break
            except ResponseError as exc:
                if "NOGROUP" not in str(exc):
                    raise
                recreate_group = True
            except Exception as exc:  # noqa: BLE001
                logger.error(
                    json.dumps(
                        {
                            "level": "error",
                            "msg": "Error en bucle consumidor Redis Streams",
                            "error": str(exc),
                        }
                    )
                )
                await asyncio.sleep(2.0)

    async def _read_batch(self, block_ms: int) -> None:
        response = await self._redis.xreadgroup(
            groupname=self._group,
            consumername=self._consumer,
            streams={self._stream_key: ">"},
            count=25,
            block=block_ms,
        )
        if not response:
            return

        for _stream_name, entries in response:
            for entry_id, fields in entries:
                await self._handle_entry(entry_id, fields)

    async def _handle_entry(self, entry_id: str, fields: dict[str, Any]) -> None:
        raw_payload = fields.get("payload", "")
        pipe = self._redis.pipeline(transaction=True)
        try:
            event = TaskEvent.model_validate_json(raw_payload)
        except ValidationError:
            pending = await self._redis.xpending_range(
                self._stream_key, self._group, entry_id, entry_id, 1
            )
            if not pending or pending[0]["times_delivered"] < 3:
                return
            logger.error("Evento inválido enviado a DLQ: %s", entry_id)
            pipe.xadd(f"{self._stream_key}:dlq", {"source_id": entry_id, "payload": raw_payload})
        else:
            notification = await asyncio.to_thread(self._store.apply_event, event.model_dump(mode="json"))
            if notification:
                logger.info(
                    json.dumps(
                        {
                            "level": "info",
                            "service": "analytics-worker",
                            "action": "simulated_notification_sent",
                            "channel": notification["channel"],
                            "eventType": notification["eventType"],
                            "taskId": notification["taskId"],
                        },
                        ensure_ascii=False,
                    )
                )
        # Solo hay un grupo: retirar el mensaje después de persistir o enviarlo a la DLQ.
        pipe.xack(self._stream_key, self._group, entry_id)
        pipe.xdel(self._stream_key, entry_id)
        await pipe.execute()
