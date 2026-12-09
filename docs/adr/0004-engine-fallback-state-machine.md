# Engine fallback: an explicit per-Engine state machine

`search_web` asks one Engine at a time in a fixed order and moves to the next on failure or an empty
answer. Each Engine is in exactly one of four states, and one fixed table maps each error kind to a
state and a duration. The decision is recorded in the closed ticket
[Engine fallback state machine and error kinds](https://github.com/amaldevice/pi-research-tools/issues/55).

## Decision

States: `ready`, `no_key`, `cooling_down`, `disabled_for_session`. In memory only.

| Kind | State | Duration |
|---|---|---|
| `auth`, `config` | `disabled_for_session` | until the process restarts or pi reloads |
| `quota` | `cooling_down` | `Retry-After` if sent, else 1 hour |
| `rate_limit` | `cooling_down` | `Retry-After` capped at 5 minutes, else 60 seconds |
| `blocked` | `cooling_down` | 30 minutes |
| `transient`, `network` | `cooling_down` | 30 seconds |
| empty answer | no change | none |

No counters, no escalating backoff, no trial request. A success never changes state. Each Engine's
adapter maps its own signals to a kind; no other code decides a kind. A named `engine` gets no
Fallback and ignores `cooling_down`. Budgets: 8 seconds per Engine, 25 seconds overall.

## Considered Options

- **Skip-and-move-on without state** (pi-web-access's `auto` chain): rejected. A spent quota would
  cost one failed request on every call.
- **Persisting cooldowns to disk**: rejected for v1. Each `pi-research` call is a new process and
  starts every Engine `ready`; a stale file is a worse failure than one extra request.
- **Treating every 429 as quota and every 403 as a bad key** (Sasmita's classifier): rejected. The
  research (`docs/research/keyed-engine-contracts.md`, `docs/research/keyless-engine-contracts.md`)
  shows Tavily, Exa, Parallel, TinyFish, SearXNG and Exa MCP signal quota and rate limits
  differently, and TinyFish uses a 429 for both.
- **Escalating backoff**: rejected as state with no evidence it is needed.

## Consequences

- A quota failure costs one request and is remembered for an hour, which keeps keyless Engines
  (SearXNG, Exa MCP) answering when every key is spent.
- A new Engine is one adapter and one registry entry, and the table above does not change.
- Parallel's bare 429 stays `rate_limit` until a live call shows otherwise.
- The README must say Exa MCP's terms are ambiguous (the terms bar bots, the docs invite keyless use).
