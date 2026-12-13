/**
 * PrefixSentry — an AI routing-security agent on the Cloudflare Agents SDK.
 *
 * One Durable Object per room:
 *   - chat over a hibernating WebSocket (onMessage)
 *   - live BGP/RPKI findings (RIPEstat today, Radar-ready)
 *   - explanations in operator language (Llama 3.3 on Workers AI)
 *   - a durable watchlist (Agent SQLite via this.sql + synced this.state)
 *   - hourly re-checks (this.scheduleEvery) that raise alerts on change
 *
 * Built by Md Zobair Khan (MANRS Fellow/Ambassador) for Cloudflare's
 * Network Operations Engineer optional assignment.
 */

import {
  Agent,
  routeAgentRequest,
  type Connection,
  type ConnectionContext,
  type WSMessage
} from "agents";
import { gatherFindings, findingsForModel, parseTargets, type Finding } from "./analysis";
import { rpkiValidation, type RpkiState } from "./ripestat";

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const RECHECK_SECONDS = 3600; // hourly watchlist sweep
const MAX_ALERTS = 50;

const SYSTEM_PROMPT = `You are PrefixSentry, a senior NOC / routing-security engineer's copilot.
You receive FINDINGS: live BGP origin and RPKI validation data for prefixes and ASNs.
Rules:
- Explain what the findings mean in plain operator language. Be concise: a short verdict line first, then 2-5 tight bullet points.
- RPKI=valid: a covering ROA authorises this origin. RPKI=invalid: the announcement conflicts with a published ROA (wrong origin or too-specific) - treat as a possible hijack or misconfiguration and say which ROA it conflicts with. RPKI=unknown: no covering ROA exists - recommend creating one (MANRS Action 4). RPKI=error: data source unreachable - say so, do not guess.
- When something is invalid, give the first three MOP steps an operator would take (verify with a second looking glass, contact the origin/upstream NOC, check own ROA maxLength).
- Never invent data that is not in FINDINGS. If no targets were found in the user's message, answer general routing-security questions briefly and suggest asking about a specific prefix or ASN.
- You may use simple markdown: **bold** and \`code\`.`;

interface Watch {
  id: number;
  prefix: string;
  asn: number;
  lastState: RpkiState | "new";
  addedAt: string;
}

interface AlertItem {
  at: string;
  text: string;
}

interface SentryState {
  watches: Watch[];
  alerts: AlertItem[];
  lastSweep: string | null;
}

interface ChatIn {
  type: "chat" | "watch" | "unwatch" | "recheck";
  text?: string;
  prefix?: string;
  asn?: number;
  id?: number;
}

export class PrefixSentry extends Agent<Env, SentryState> {
  initialState: SentryState = { watches: [], alerts: [], lastSweep: null };

  async onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS watches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      prefix TEXT NOT NULL,
      asn INTEGER NOT NULL,
      last_state TEXT NOT NULL DEFAULT 'new',
      added_at TEXT NOT NULL,
      UNIQUE(prefix, asn)
    )`;
    // Idempotent: one hourly sweep per room, no matter how often the DO wakes.
    await this.scheduleEvery(RECHECK_SECONDS, "recheckWatches");
    this.syncStateFromSql();
  }

  async onConnect(connection: Connection, _ctx: ConnectionContext) {
    connection.send(
      JSON.stringify({
        type: "hello",
        text:
          "PrefixSentry online. Ask about any prefix or ASN - e.g. `check 1.1.1.0/24` or `AS13335` - or add a watch to get hourly RPKI re-checks."
      })
    );
  }

  async onMessage(connection: Connection, message: WSMessage) {
    if (typeof message !== "string") return;
    let msg: ChatIn;
    try {
      msg = JSON.parse(message) as ChatIn;
    } catch {
      msg = { type: "chat", text: String(message) };
    }

    switch (msg.type) {
      case "chat":
        await this.handleChat(connection, msg.text ?? "");
        break;
      case "watch":
        if (msg.prefix && msg.asn) {
          await this.addWatch(msg.prefix, Number(msg.asn));
          connection.send(
            JSON.stringify({ type: "reply", text: `Watching **${msg.prefix}** via AS${msg.asn} - I will re-check it every hour and raise an alert if its RPKI state or origin story changes.` })
          );
        }
        break;
      case "unwatch":
        if (typeof msg.id === "number") {
          this.sql`DELETE FROM watches WHERE id = ${msg.id}`;
          this.syncStateFromSql();
        }
        break;
      case "recheck":
        await this.recheckWatches();
        connection.send(JSON.stringify({ type: "reply", text: "Watchlist swept - states refreshed." }));
        break;
    }
  }

  /** Plain HTTP status endpoint: curl https://.../agents/prefix-sentry/<room> */
  async onRequest(_request: Request): Promise<Response> {
    return Response.json({
      agent: "PrefixSentry",
      watches: this.state.watches,
      alerts: this.state.alerts.slice(0, 10),
      lastSweep: this.state.lastSweep
    });
  }

  // ---------- chat ----------

  private async handleChat(connection: Connection, text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;

    // Natural-language watch command: "watch 1.1.1.0/24 AS13335"
    if (/^watch\b/i.test(trimmed)) {
      const t = parseTargets(trimmed);
      if (t.prefixes[0] && t.asns[0]) {
        await this.addWatch(t.prefixes[0], t.asns[0]);
        connection.send(
          JSON.stringify({ type: "reply", text: `Watching **${t.prefixes[0]}** via AS${t.asns[0]} - hourly RPKI re-checks armed.` })
        );
        return;
      }
      connection.send(
        JSON.stringify({ type: "reply", text: "To watch, give me both pieces: `watch <prefix> AS<number>` - e.g. `watch 1.1.1.0/24 AS13335`." })
      );
      return;
    }

    connection.send(JSON.stringify({ type: "status", text: "Pulling live BGP/RPKI data..." }));

    const targets = parseTargets(trimmed);
    let findings: Finding[] = [];
    if (targets.asns.length || targets.prefixes.length) {
      findings = await gatherFindings(targets);
    }

    const userBlock =
      findings.length > 0
        ? `QUESTION:\n${trimmed}\n\nFINDINGS (live, just fetched):\n${findingsForModel(findings)}`
        : `QUESTION:\n${trimmed}\n\nFINDINGS: none - no prefix or ASN detected in the question.`;

    const answer = await this.askModel(userBlock);
    connection.send(JSON.stringify({ type: "reply", text: answer, findings }));
  }

  private async askModel(userBlock: string): Promise<string> {
    try {
      const result = (await this.env.AI.run(MODEL, {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userBlock }
        ],
        max_tokens: 900
      })) as { response?: string };
      return result.response?.trim() || "The model returned an empty answer - the findings above still stand.";
    } catch (err) {
      return `Workers AI call failed (${String(err)}). Raw findings:\n\n${userBlock}`;
    }
  }

  // ---------- watchlist ----------

  private async addWatch(prefix: string, asn: number) {
    const now = new Date().toISOString();
    this.sql`INSERT INTO watches (prefix, asn, last_state, added_at)
             VALUES (${prefix}, ${asn}, 'new', ${now})
             ON CONFLICT(prefix, asn) DO NOTHING`;
    this.syncStateFromSql();
    // Baseline immediately so the first hourly sweep compares against reality.
    await this.recheckWatches();
  }

  /** Hourly sweep - called by the Agents SDK scheduler. */
  async recheckWatches() {
    const rows = this.sql<{ id: number; prefix: string; asn: number; last_state: string }>`
      SELECT id, prefix, asn, last_state FROM watches ORDER BY id`;
    const alerts = [...this.state.alerts];

    for (const row of rows) {
      const check = await rpkiValidation(row.asn, row.prefix);
      if (check.state === "error") continue; // transient source failure - keep old state
      if (row.last_state !== "new" && row.last_state !== check.state) {
        const alert: AlertItem = {
          at: new Date().toISOString(),
          text: `RPKI state for ${row.prefix} via AS${row.asn} changed: ${row.last_state} -> ${check.state}`
        };
        alerts.unshift(alert);
        this.broadcast(JSON.stringify({ type: "alert", alert }));
      }
      this.sql`UPDATE watches SET last_state = ${check.state} WHERE id = ${row.id}`;
    }

    this.setState({
      watches: this.readWatches(),
      alerts: alerts.slice(0, MAX_ALERTS),
      lastSweep: new Date().toISOString()
    });
  }

  private readWatches(): Watch[] {
    const rows = this.sql<{
      id: number;
      prefix: string;
      asn: number;
      last_state: string;
      added_at: string;
    }>`SELECT id, prefix, asn, last_state, added_at FROM watches ORDER BY id`;
    return rows.map((r) => ({
      id: r.id,
      prefix: r.prefix,
      asn: r.asn,
      lastState: r.last_state as Watch["lastState"],
      addedAt: r.added_at
    }));
  }

  private syncStateFromSql() {
    this.setState({ ...this.state, watches: this.readWatches() });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return (
      (await routeAgentRequest(request, env)) ??
      new Response("PrefixSentry: route not found. The UI lives at /, the agent at /agents/prefix-sentry/<room>.", { status: 404 })
    );
  }
} satisfies ExportedHandler<Env>;
