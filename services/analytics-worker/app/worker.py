from __future__ import annotations

import asyncio
import json
import logging
from typing import Any
import redis.asyncio as aioredis
from redis.exceptions import ResponseError

from .config import Settings
from .store import AnalyticsStore

logger = logging.getLogger("taskflow.worker")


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

    async def stop(self) -> None:
        self._running = False
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    async def _consume_loop(self) -> None:
        # Procesar primero mensajes pendientes sin ACK antes de leer nuevos ('>')
        await self._read_batch("0", block_ms=None)

        while self._running:
            try:
                await self._read_batch(">", block_ms=2000)
            except asyncio.CancelledError:
                break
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

    async def _read_batch(self, stream_id: str, block_ms: int | None) -> None:
        response = await self._redis.xreadgroup(
            groupname=self._group,
            consumername=self._consumer,
            streams={self._stream_key: stream_id},
            count=25,
            block=block_ms,
        )
        if not response:
            return

        for _stream_name, entries in response:
            for entry_id, fields in entries:
                await self._handle_entry(entry_id, fields)

    async def _handle_entry(self, entry_id: str, fields: dict[str, Any]) -> None:
        raw_payload = fields.get("payload")
        if raw_payload:
            event = json.loads(raw_payload)
            notification = self._store.apply_event(event)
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
                            "message": notification["message"],
                        },
                        ensure_ascii=False,
                    )
                )
        await self._redis.xack(self._stream_key, self._group, entry_id)
