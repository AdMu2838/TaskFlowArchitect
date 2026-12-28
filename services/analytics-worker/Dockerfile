FROM docker.io/library/python:3.12-slim AS runner

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

RUN groupadd --system --gid 10001 appgroup \
    && useradd --system --uid 10001 --gid appgroup --no-create-home appuser \
    && mkdir -p /data \
    && chown -R appuser:appgroup /data /app

COPY requirements.txt ./
RUN pip install --no-cache-dir --timeout 60 -r requirements.txt

COPY app ./app

USER appuser
EXPOSE 8000

HEALTHCHECK --interval=10s --timeout=3s --start-period=8s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/analytics/health', timeout=2)"

CMD ["uvicorn", "app.main:get_asgi_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]

FROM runner AS aws
USER root
COPY requirements-aws.txt ./
# La imagen base trae pip 25.0; desde 25.2 se reanudan descargas parciales de botocore.
RUN pip install --no-cache-dir --timeout 30 'pip>=25.2'
RUN pip install --no-cache-dir --timeout 30 -r requirements-aws.txt
USER appuser
