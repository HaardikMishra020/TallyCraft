#!/bin/sh
# Starts Tally Craft in the container (CMD in the Dockerfile). The app always starts at once (the site gives it 90 seconds to answer);
# nothing below may stop or delay it. Tested by test/container-start.test.ts with a pretend ollama and node.
#
# TALLY_CRAFT_LOCAL_AI=1: also start the local model (Ollama) in the background, at the lowest priority, listening on this container
#   only, and download the model once into the data folder. Ollama's own lines go to the app's log, each starting "[ollama] ".
#   If Ollama stops, the app keeps working and Settings says "Not answering".
#   With TALLY_CRAFT_MEANING_MODEL (such as bge-m3) the embedding model for finding ledgers by meaning is downloaded too, after the other.
#   Without TALLY_CRAFT_LOCAL_AI=1 that setting is dropped, since nothing would run it.
# TALLY_CRAFT_LOCAL_AI_REMOVE=1 (with the local model off): delete the downloaded model, since nobody can reach the data folder
#   from outside. Only "<data folder>/ollama" is ever deleted, and only after checking it.
# Every line this script prints starts "local model: ".
set -u
say() { printf 'local model: %s\n' "$*"; }

# The data folder, as the app uses it, without trailing slashes. The models are always in "ollama" directly inside it.
data="${TALLY_CRAFT_DATA:-/data}"
while [ "${data%/}" != "$data" ]; do data="${data%/}"; done
models="$data/ollama"
model="${TALLY_CRAFT_OLLAMA_MODEL:-qwen2.5:3b}"
meaning="${TALLY_CRAFT_MEANING_MODEL:-}"

remove_models() {
  case "$data" in
    '') say "not removed, because the data folder is /"; return ;;
    /*) ;;
    *) say "not removed, because the data folder ($data) is not an absolute path"; return ;;
  esac
  case "/$data/" in
    */./*|*/../*) say "not removed, because the data folder ($data) has . or .. in it"; return ;;
  esac
  if [ ! -d "$data" ]; then say "not removed, because the data folder ($data) does not exist"; return; fi
  if [ -L "$models" ]; then say "not removed, because $models is a link, not a folder"; return; fi
  if [ ! -e "$models" ]; then say "nothing to remove"; return; fi
  if [ ! -d "$models" ]; then say "not removed, because $models is not a folder"; return; fi
  size=$(du -sh "$models" 2>/dev/null | cut -f1)
  if rm -rf -- "$models"; then say "removed $models (${size:-size unknown})"; else say "could not remove all of $models"; fi
}

start_local() {
  export TALLY_CRAFT_OLLAMA_URL="http://127.0.0.1:11434"
  mkdir -p "$models"
  (
    # Ollama's debug output could name what people typed: it stays off, whatever the container says.
    unset OLLAMA_DEBUG
    export OLLAMA_HOST=127.0.0.1:11434 OLLAMA_MODELS="$models" OLLAMA_KEEP_ALIVE=0 OLLAMA_NUM_PARALLEL=1 OLLAMA_MAX_LOADED_MODELS=1
    say "starting Ollama"
    (nice -n 19 ollama serve 2>&1 | sed -u 's/^/[ollama] /') &
    waited=0
    until ollama list >/dev/null 2>&1; do
      if [ "$waited" -ge 120 ]; then say "Ollama not answering after 120 s; the app runs without it"; exit 0; fi
      sleep 1; waited=$((waited + 1))
    done
    say "Ollama answering after $waited s"
    for m in "$model" $meaning; do
      if ollama list 2>/dev/null | awk 'NR > 1 { print $1 }' | grep -qxF -e "$m" -e "$m:latest"; then
        say "already downloaded $m"
        continue
      fi
      say "downloading $m"
      # The progress bars are kept out of the log; only the end of the output is shown if it fails.
      out=$(mktemp)
      nice -n 19 ollama pull "$m" >"$out" 2>&1
      code=$?
      if [ "$code" -ne 0 ]; then
        esc=$(printf '\033')
        last=$(tr '\r' '\n' <"$out" | sed "s/${esc}\[[0-9;?]*[A-Za-z]//g" | grep -v '^[[:space:]]*$' | tail -n 5 | tr '\n' ' ')
        rm -f "$out"
        say "download failed (exit $code): ${last% }"
        exit 0
      fi
      rm -f "$out"
      say "downloaded $m"
    done
    say "ready ($model${meaning:+, $meaning})"
  ) &
}

if [ "${TALLY_CRAFT_LOCAL_AI:-}" = "1" ]; then
  if [ "${TALLY_CRAFT_LOCAL_AI_REMOVE:-}" = "1" ]; then say "not removed, because TALLY_CRAFT_LOCAL_AI=1 is also set"; fi
  start_local
else
  if [ "${TALLY_CRAFT_LOCAL_AI_REMOVE:-}" = "1" ]; then remove_models; fi
  if [ -n "$meaning" ]; then say "TALLY_CRAFT_MEANING_MODEL needs TALLY_CRAFT_LOCAL_AI=1, so finding ledgers by meaning stays off"; unset TALLY_CRAFT_MEANING_MODEL; fi
  say "off"
fi
exec node server/main.ts
