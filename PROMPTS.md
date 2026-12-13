# Prompt history — PrefixSentry

The assignment encourages AI-assisted coding and asks for the prompt history. This project was
pair-programmed with **Claude** (claude.ai) in a single working session on 13 December 2026.
Below are the actual prompts that drove the build, in order, lightly trimmed for readability.
The full conversation transcript is available on request.

## 1. Context and concept

> *[pasted the Cloudflare Network Operations Engineer job ad]*

> **https://developers.cloudflare.com/agents/** — *(shared the Agents platform docs to anchor the build on the Agents SDK rather than a plain Worker)*

> Concept brief agreed with the assistant: a routing-security agent for NOC engineers — chat about any ASN/prefix, live BGP origin + RPKI validation data, plain-language explanation via Llama 3.3 on Workers AI, a durable watchlist with scheduled re-checks and alerts. Chosen because it maps the job (triage, RCA, documentation, automation) and my background (MANRS Fellow/Ambassador, national DWDM/IP backbone operations) onto Cloudflare primitives.

## 2. Repo bootstrap

> i need to mention the github repo in the application
> *(→ created the public repo and README first so the Greenhouse form could be submitted; code landed the same day)*

## 3. Engineering prompts (the build itself)

The following instructions were given to the assistant during implementation:

1. **"Use the current `agents` npm package, not memory — install it and read the type definitions before writing any code."** → `agents@0.34.1` was installed; `Agent` class surface (`onMessage`, `onConnect`, `onRequest`, `this.sql`, `setState`, `schedule`/`scheduleEvery`, broadcast) was confirmed from `dist/*.d.ts` before `src/server.ts` was written. First `tsc --noEmit` pass was clean.
2. **"Generate the Worker types from wrangler.jsonc"** → `npx wrangler types`; confirmed the `AI` binding type and that `@cf/meta/llama-3.3-70b-instruct-fp8-fast` exists in the generated model catalog (no `as any` casts).
3. **"Data layer: RIPEstat Data API, keyless, with defensive parsing"** → `src/ripestat.ts`: `rpki-validation`, `prefix-overview`, `announced-prefixes`, `as-overview`; 8-second timeouts; an `error` state that never overwrites last-known-good during sweeps; interfaces kept narrow so Cloudflare Radar can replace RIPEstat behind them.
4. **"Target extraction must handle how NOC people actually type"** → `src/analysis.ts`: regexes for `AS13335`, bare prefixes v4/v6, and pairs in one line (`watch 1.1.1.0/24 AS13335`); caps on targets per message.
5. **"System prompt: senior routing-security engineer voice; verdict first; MOP steps on invalid; never invent data beyond the findings block."**
6. **"Watchlist: SQLite as durable truth, setState as the live mirror; hourly `scheduleEvery` armed idempotently in `onStart`; alerts broadcast on state change only."**
7. **"UI: single static HTML file, zero dependencies, dark NOC aesthetic — chat pane, watchlist with RPKI state pills, alerts feed, re-check button; speak raw JSON over the agent's WebSocket and also consume the SDK's state-sync messages."**
8. **"README: map the four assignment components explicitly; include the deploy steps, the unauthenticated-demo warning, and the Radar roadmap."**

## Honesty note

The architecture decisions, the routing-security domain knowledge, and the operator framing are
mine; the assistant wrote code to those instructions, verified it against the installed SDK types,
and we iterated together. That division of labour is exactly how I use AI tooling in operations work.

— Md Zobair Khan
