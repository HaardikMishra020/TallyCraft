# Tally Craft in a container (server mode). Node 26 runs the TypeScript directly.
# Settings that are not secret come from the ENV lines below; give TALLY_CRAFT_PUBLIC_HOST when deploying.
# Secrets are hidden settings, never in this file: TALLY_CRAFT_PASSWORD_HASH (from `npm run set-password -- --print`),
# and optionally TALLY_CRAFT_GROQ_KEY or TALLY_CRAFT_CLAUDE_KEY.
FROM node:26-slim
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
CMD ["node", "server/main.ts"]
