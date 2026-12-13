# PrefixSentry

An AI routing-security agent built on Cloudflare's Agents SDK. Chat with it about any ASN or prefix: it pulls live BGP origin and RPKI validation data, explains route health in plain operator language (Llama 3.3 on Workers AI), remembers the prefixes you ask it to watch (Durable Object state), and re-checks them on a schedule — flagging RPKI-invalid announcements and origin changes.

Built by Md Zobair Khan — network engineer, MANRS Fellow & Ambassador — as the optional assignment for Cloudflare's Network Operations Engineer role.

**Stack:** Agents SDK (Durable Objects) · Workers AI (Llama 3.3) · scheduled re-checks · chat UI on Workers · RIPEstat data (Cloudflare Radar-ready)

Full code, deployment guide and AI prompt history (PROMPTS.md) — see commits.
