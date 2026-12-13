/**
 * RIPEstat Data API client — keyless, public BGP/RPKI data.
 * https://stat.ripe.net/docs/02.data-api/
 *
 * PrefixSentry uses three endpoints:
 *   - rpki-validation : ROA validation state for an (origin ASN, prefix) pair
 *   - prefix-overview : who originates a prefix right now
 *   - announced-prefixes : what an ASN originates right now
 *
 * All parsing is defensive: RIPEstat wraps payloads in { status, data },
 * and we never let a malformed answer take the agent down.
 * Roadmap: the same interfaces back onto the Cloudflare Radar API
 * (api.cloudflare.com/client/v4/radar/...) when a RADAR_TOKEN is configured.
 */

const BASE = "https://stat.ripe.net/data";
const TIMEOUT_MS = 8000;
const UA = "PrefixSentry/1.0 (routing-security agent; github.com/kzobair/prefix-sentry)";

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!res.ok) {
    throw new Error(`RIPEstat ${res.status} for ${url.split("?")[0]}`);
  }
  return res.json();
}

function dataOf(payload: unknown): Record<string, unknown> {
  if (payload && typeof payload === "object" && "data" in payload) {
    const d = (payload as { data: unknown }).data;
    if (d && typeof d === "object") return d as Record<string, unknown>;
  }
  return {};
}

export type RpkiState = "valid" | "invalid" | "unknown" | "error";

export interface RpkiResult {
  prefix: string;
  asn: number;
  state: RpkiState;
  /** ROAs RIPEstat says it validated against, if any. */
  roas: { prefix: string; asn: string; maxLength: number; validity?: string }[];
}

/** ROA validation state for an origin/prefix pair. */
export async function rpkiValidation(asn: number, prefix: string): Promise<RpkiResult> {
  try {
    const d = dataOf(
      await getJson(
        `${BASE}/rpki-validation/data.json?resource=AS${asn}&prefix=${encodeURIComponent(prefix)}`
      )
    );
    const status = String(d["status"] ?? "unknown").toLowerCase();
    const state: RpkiState =
      status === "valid" ? "valid" : status === "invalid" ? "invalid" : "unknown";
    const roasRaw = Array.isArray(d["validating_roas"]) ? (d["validating_roas"] as unknown[]) : [];
    const roas = roasRaw.slice(0, 5).map((r) => {
      const o = (r ?? {}) as Record<string, unknown>;
      return {
        prefix: String(o["prefix"] ?? ""),
        asn: String(o["origin"] ?? o["asn"] ?? ""),
        maxLength: Number(o["max_length"] ?? 0),
        validity: o["validity"] ? String(o["validity"]) : undefined
      };
    });
    return { prefix, asn, state, roas };
  } catch {
    return { prefix, asn, state: "error", roas: [] };
  }
}

export interface PrefixOverview {
  prefix: string;
  announced: boolean;
  /** Origin ASNs currently announcing this prefix. */
  origins: { asn: number; holder: string }[];
  block: string;
}

/** Who originates a prefix right now. */
export async function prefixOverview(prefix: string): Promise<PrefixOverview> {
  try {
    const d = dataOf(
      await getJson(`${BASE}/prefix-overview/data.json?resource=${encodeURIComponent(prefix)}`)
    );
    const asnsRaw = Array.isArray(d["asns"]) ? (d["asns"] as unknown[]) : [];
    const origins = asnsRaw.map((a) => {
      const o = (a ?? {}) as Record<string, unknown>;
      return { asn: Number(o["asn"] ?? 0), holder: String(o["holder"] ?? "") };
    });
    const blockObj = (d["block"] ?? {}) as Record<string, unknown>;
    return {
      prefix,
      announced: Boolean(d["announced"]),
      origins,
      block: String(blockObj["desc"] ?? blockObj["name"] ?? "")
    };
  } catch {
    return { prefix, announced: false, origins: [], block: "" };
  }
}

export interface AnnouncedPrefixes {
  asn: number;
  count: number;
  sample: string[];
}

/** What an ASN originates right now (count + a small sample). */
export async function announcedPrefixes(asn: number, sampleSize = 5): Promise<AnnouncedPrefixes> {
  try {
    const d = dataOf(await getJson(`${BASE}/announced-prefixes/data.json?resource=AS${asn}`));
    const raw = Array.isArray(d["prefixes"]) ? (d["prefixes"] as unknown[]) : [];
    const prefixes = raw
      .map((p) => String(((p ?? {}) as Record<string, unknown>)["prefix"] ?? ""))
      .filter(Boolean);
    return { asn, count: prefixes.length, sample: prefixes.slice(0, sampleSize) };
  } catch {
    return { asn, count: 0, sample: [] };
  }
}

export interface AsnInfo {
  asn: number;
  holder: string;
  announced: boolean;
}

/** Holder name for an ASN. */
export async function asnInfo(asn: number): Promise<AsnInfo> {
  try {
    const d = dataOf(await getJson(`${BASE}/as-overview/data.json?resource=AS${asn}`));
    return {
      asn,
      holder: String(d["holder"] ?? ""),
      announced: Boolean(d["announced"])
    };
  } catch {
    return { asn, holder: "", announced: false };
  }
}
