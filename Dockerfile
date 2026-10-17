FROM node:22-bookworm-slim AS builder

WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY website/package.json website/package-lock.json ./website/
COPY website/backend/package.json ./website/backend/package.json
COPY website/frontend/package.json ./website/frontend/package.json
WORKDIR /app/website
RUN npm ci

WORKDIR /app
COPY website/ ./website/
WORKDIR /app/website
RUN npm run build --workspace frontend \
    && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv \
    && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

WORKDIR /app
COPY --from=builder /app/website ./website
RUN pip install --no-cache-dir -r website/requirements.txt

COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 755 /usr/local/bin/entrypoint.sh

WORKDIR /app/website
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
