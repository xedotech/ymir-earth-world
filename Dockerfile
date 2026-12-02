# Multi-stage production Dockerfile for Ymir World (3D WebGL UI + 17 Real Scientific Python Solvers)
FROM node:22-slim AS web-builder
WORKDIR /app/web
COPY web/package.json web/package-lock.json* ./
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM python:3.11-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy

RUN pip install --no-cache-dir uv

WORKDIR /app
COPY pyproject.toml README.md AGENTS.md ./
COPY src/ ./src/
RUN uv sync --no-dev --python 3.11

COPY --from=web-builder /app/web/dist ./web/dist

RUN useradd -m ymir && mkdir -p /app/data /app/exports && chown -R ymir:ymir /app
USER ymir

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health')"

CMD ["uv", "run", "uvicorn", "ymir.api.server:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2"]
