# SPEC 01: Adaptive context for llama.cpp

## Scope

`llama.cpp` KV capacity is selected by the inference process before requests
arrive. The harness therefore separates physical profiles from logical context
control:

- physical profile: `llama-server` startup flags and slots;
- request affinity: stable `id_slot` plus `cache_prompt: true`;
- logical projection: prune/archive/compact model-visible event output;
- telemetry: actual `/slots` and response usage written to agent runs.

The server never claims it dynamically resized a KV allocation.

## Supported request contract

`LlamaContextEngine`:

- pins `orchestrator` to slot `0` by default;
- assigns each subagent run a stable slot from `SCRAPYARD_LLAMA_SUBAGENT_SLOTS`;
- sends `id_slot` and `cache_prompt: true` in llama.cpp-compatible request
  fields;
- reads live `n_past`, context size, processing state, and reported cache tokens
  from `GET /slots`.

Slot 0 is reserved for the main prefix; short-lived subagents cannot evict it by
round-robin slot reuse.

## Physical profile guidance

| Profile | Intended launch shape                                                                 | Note                       |
| ------- | ------------------------------------------------------------------------------------- | -------------------------- |
| normal  | `-fa -ctk q8_0 -ctv q8_0 --ctx-size 524288 --parallel 4` or 2-slot 256k configuration | day-to-day work            |
| heavy   | `-fa -ctk q8_0 -ctv q8_0 --ctx-size 491520 --parallel 1`                              | long single-task refactor  |
| burst   | `-fa -ctk q4_0 -ctv q4_0 --ctx-size 1048576 --parallel 1`                             | exceptional one-shot audit |

Profile switching is an external supervisor concern. The current server sends
slot-affine requests and reads slot health; it does not pretend to restart or
resize a live `llama-server`.

## Logical watermarks

The manifest reserves:

- 64k sweet spot: no compaction;
- prune earlier tool output after the last three turns;
- soft compaction at 0.78 of the active profile;
- an explicit `allow_auto_burst_1m` flag, default `false` until a real process
  supervisor is configured.

Archived output is referenced rather than deleting the immutable event. The
system prompt and tool schema prefix are never edited during pruning.

## Telemetry

`agent_runs` already stores prompt, cached, and completion tokens. `/slots` is
read independently so cache state is measured, not inferred from chat output.
The REST endpoint `GET /v1/llama/slots/:slotId` exposes current health for UI and
diagnostics.
