# Tally Craft in a container (server mode). Node 26 runs the TypeScript directly.
# Settings that are not secret come from the ENV lines below; give TALLY_CRAFT_PUBLIC_HOST when deploying.
# Secrets are hidden settings, never in this file: TALLY_CRAFT_PASSWORD_HASH (from `npm run set-password -- --print`),
# and optionally TALLY_CRAFT_GROQ_KEY or TALLY_CRAFT_CLAUDE_KEY.
# TALLY_CRAFT_LOCAL_AI=1 also runs the local model on this server (tools/container-start.sh). It is off unless set.
# Ollama then listens on 127.0.0.1 inside the container only; the container publishes only the app's port.
# The local model (Ollama), used only when TALLY_CRAFT_LOCAL_AI=1 (README, "The local model"). Its release is checked against a
# fixed checksum, and only the program and its CPU libraries are kept (about 80 MB of the 1.7 GB download): no GPU parts.
FROM debian:bookworm-slim AS ollama
ARG OLLAMA_VERSION=v0.40.22
ARG OLLAMA_SHA256=6145ff43ff5238ad5ff4ddec271f45ab87e6f068dd6be8c288b95417e78c4bc2
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl zstd && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/ollama.tar.zst "https://github.com/ollama/ollama/releases/download/${OLLAMA_VERSION}/ollama-linux-amd64.tar.zst" \
 && echo "${OLLAMA_SHA256}  /tmp/ollama.tar.zst" | sha256sum -c - \
 && mkdir /ollama \
 && tar --zstd -xf /tmp/ollama.tar.zst -C /ollama --exclude='cuda_v*' --exclude='vulkan*' --exclude='rocm*' --exclude='mlx*' \
 && rm /tmp/ollama.tar.zst \
 && test -x /ollama/bin/ollama && test -d /ollama/lib/ollama

FROM node:26-slim
# The system's certificate list, from the stage above. Node has its own copy, but Ollama uses the system's to check the model
# registry's HTTPS certificate: without it, downloading the model fails with "certificate signed by unknown authority".
COPY --from=ollama /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
# Ollama finds its libraries in ../lib/ollama beside the program.
COPY --from=ollama /ollama/bin/ollama /usr/local/bin/ollama
COPY --from=ollama /ollama/lib/ollama /usr/local/lib/ollama
WORKDIR /app
COPY package.json package-lock.json ./
# The spreadsheet reader for bank statements is kept in the repository, so the build needs no other website.
COPY vendor ./vendor
RUN npm ci
COPY . .
RUN npm run build
ENV NODE_ENV=production \
    TALLY_CRAFT_MODE=server \
    TALLY_CRAFT_LISTEN_HOST=0.0.0.0 \
    TALLY_CRAFT_PORT=4820 \
    TALLY_CRAFT_DATA=/data
EXPOSE 4820
# The real app. It reaches Tally through Tally Craft Connector on your computer (npm run connector there). For the pretend Tally use tools/practice.ts.
# The start script runs the app at once, and the local model beside it only when TALLY_CRAFT_LOCAL_AI=1.
CMD ["sh", "tools/container-start.sh"]
