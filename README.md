# ⚡ PrefixSentry

**An AI routing-security agent on Cloudflare's Agents SDK.** Chat with it about any prefix or ASN: it pulls **live BGP origin and RPKI validation data**, explains route health in plain operator language using **Llama 3.3 on Workers AI**, keeps a **durable watchlist** (Durable Object SQLite), and **re-checks it hourly** — raising an alert the moment a watched route's RPKI state changes.

**Live demo:** https://prefix-sentry.kzobair.workers.dev

Built by **Md Zobair Khan** — network engineer, [MANRS](https://manrs.org) Fellow (2020) & Ambassador (2021), SANOG/bdNOG speaker — as the optional assignment for Cloudflare's **Network Operations Engineer** role.

> Why this app: the role is about triage, root-cause analysis and documentation at global scale. PrefixSentry automates the first ten minutes of every routing incident — *"is this prefix announced by who should announce it, does RPKI agree, and what do I do if not?"* — and turns the answer into operator language. It is the MANRS mission, implemented on Cloudflare primitives.

---

## Assignment components

| Requirement | Implementation |
|---|---|
| **LLM** | Llama 3.3 70B (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) via the **Workers AI binding** — no API keys |
| **Workflow / coordination** | **Agents SDK on Durable Objects**: one agent per room; hibernating WebSockets; `scheduleEvery()` drives the hourly re-check sweep |
| **User input via chat** | Zero-dependency chat UI served as **Workers static assets**, talking to the agent over its WebSocket endpoint |
| **Memory / state** | Watchlist in the agent's own **SQLite** (`this.sql`) + synced UI state via `this.setState()` — survives restarts and hibernation |

## What it does

- **Ask anything routable** — `check 1.1.1.0/24`, `AS13335`, `is 103.146.220.0/23 safe via AS58587?`
- **Live findings, then judgement** — origins and RPKI state are fetched per question (RIPEstat Data API; Cloudflare Radar-ready), handed to the model as a facts block, and explained with a verdict line, tight bullets, and **first MOP steps** when something is RPKI-invalid
- **Watch mode** — `watch 1.1.1.0/24 AS13335` (or the sidebar form) arms an hourly re-check; a state flip (`valid → invalid`, origin story changes) raises a broadcast alert
- **Ops-friendly surface** — `curl https://prefix-sentry.kzobair.workers.dev/agents/prefix-sentry/ops` returns the watchlist, alerts and last sweep as JSON

## Architecture

```
 browser (public/index.html, vanilla JS)
      │  WebSocket  /agents/prefix-sentry/<room>
      ▼
 ┌────────────────────────────────────────────────┐
 │  PrefixSentry extends Agent  (Durable Object)  │
 │   • onMessage: chat / watch / unwatch / recheck│
 │   • this.sql  : watches table (SQLite)         │
 │   • setState  : live sync to every client      │
 │   • scheduleEvery(3600, "recheckWatches")      │
 └──────┬─────────────────────────┬───────────────┘
        │                         │
        ▼                         ▼
  RIPEstat Data API         Workers AI binding
  (BGP origins, RPKI,       Llama 3.3 70B fp8-fast
   announced prefixes)      (explanation layer)
```

## Deploy (≈2 minutes)

Prereqs: Node 22+, a Cloudflare account (free tier works — Workers AI and SQLite-backed Durable Objects are both included).

```bash
git clone https://github.com/kzobair/prefix-sentry
cd prefix-sentry
npm install
npx wrangler deploy        # first run opens browser login
```

Open `https://prefix-sentry.kzobair.workers.dev`, and try:

```
check 1.1.1.0/24
AS13335
watch 1.1.1.0/24 AS13335
```

Local dev: `npx wrangler dev` (Workers AI executes remotely during dev — that is expected).

> **Note:** the demo deployment is unauthenticated by design — anyone with the URL can chat with the agent. For real NOC use, front it with Cloudflare Access; the agent code needs no changes.

## Design notes

- **Verified against the SDK, not the blog posts** — written and type-checked against `agents@0.34.1`'s own `.d.ts` (hibernating `onMessage`, idempotent `scheduleEvery` in `onStart`, tagged-template `sql`)
- **Two kinds of memory on purpose** — SQLite is the durable truth for the watchlist; `setState` mirrors it so every connected client's sidebar updates live, including after hibernation wake-ups
- **Defensive data layer** — every RIPEstat response is treated as hostile: wrapped access, 8 s timeouts, and an `error` state that never overwrites the last known good RPKI state during a sweep
- **The model never invents** — it only narrates the findings block; when no target is detected it says so and asks for one
- **Radar-ready** — the data layer is three small functions behind interfaces; pointing them at `api.cloudflare.com/client/v4/radar/*` with an API token is the designed next step

## Roadmap

Cloudflare Radar as primary data source → hijack-event feed on the alert channel → email channel for sweep alerts → per-watch TCM-style notes field → Cloudflare Access in front of rooms.

## AI-assisted build

This project was pair-programmed with an AI assistant (Claude), as the assignment explicitly encourages. The full prompt history is in [`PROMPTS.md`](./PROMPTS.md).

## License

MIT — see [LICENSE](./LICENSE).
