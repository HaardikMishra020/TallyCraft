#!/bin/sh
# Starts Tally Craft in the container (CMD in the Dockerfile).
# With TALLY_CRAFT_LOCAL_AI=1 it also starts the local model (Ollama) in the background, at the lowest priority, listening on this
# container only, and downloads the model once if it is not in /data/ollama yet. The app starts at once and never waits for Ollama
# or the download: the site gives it only 90 seconds to answer. If Ollama stops, the app keeps working and Settings says "Not answering".
# Without TALLY_CRAFT_LOCAL_AI=1 nothing of Ollama runs.
set -u
if [ "${TALLY_CRAFT_LOCAL_AI:-}" = "1" ]; then
  export TALLY_CRAFT_OLLAMA_URL="http://127.0.0.1:11434"
  model="${TALLY_CRAFT_OLLAMA_MODEL:-qwen2.5:3b}"
  mkdir -p /data/ollama
  (
    export OLLAMA_HOST=127.0.0.1:11434 OLLAMA_MODELS=/data/ollama OLLAMA_KEEP_ALIVE=0 OLLAMA_NUM_PARALLEL=1 OLLAMA_MAX_LOADED_MODELS=1
    nice -n 19 ollama serve >/tmp/ollama.log 2>&1 &
    tries=0
    until ollama list >/dev/null 2>&1; do
      tries=$((tries + 1)); [ "$tries" -gt 120 ] && exit 0
      sleep 1
    done
    if ! ollama list | awk 'NR > 1 { print $1 }' | grep -qxF -e "$model" -e "$model:latest"; then
      nice -n 19 ollama pull "$model" >/tmp/ollama-pull.log 2>&1
    fi
  ) &
fi
exec node server/main.ts
