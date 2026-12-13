/**
 * Target extraction and findings assembly.
 *
 * A NOC engineer types things like:
 *   "is 103.146.220.0/23 safe?"            → prefix
 *   "check AS58587"                        → ASN
 *   "watch 1.1.1.0/24 AS13335"             → pair
 * We pull every ASN and prefix out of the text, gather live data for each,
 * and hand the model a compact, factual findings block to explain.
 */

import {
  announcedPrefixes,
  asnInfo,
  prefixOverview,
  rpkiValidation,
  type RpkiResult
} from "./ripestat";

export interface Targets {
  asns: number[];
  prefixes: string[];
}

const ASN_RE = /\bAS[\s-]?(\d{1,10})\b/gi;
const V4_PREFIX_RE = /\b((?:\d{1,3}\.){3}\d{1,3}\/\d{1,2})\b/g;
const V6_PREFIX_RE = /\b([0-9a-f:]{2,39}\/\d{1,3})\b/gi;

export function parseTargets(text: string): Targets {
  const asns = new Set<number>();
  const prefixes = new Set<string>();

  for (const m of text.matchAll(ASN_RE)) {
    const n = Number(m[1]);
    if (n > 0 && n < 4294967296) asns.add(n);
  }
  for (const m of text.matchAll(V4_PREFIX_RE)) {
    const [ip, len] = m[1].split("/");
    const octetsOk = ip.split(".").every((o) => Number(o) <= 255);
    if (octetsOk && Number(len) <= 32) prefixes.add(m[1]);
  }
  for (const m of text.matchAll(V6_PREFIX_RE)) {
    const [ip, len] = m[1].split("/");
    if (ip.includes(":") && Number(len) <= 128) prefixes.add(m[1].toLowerCase());
  }
  return { asns: [...asns].slice(0, 4), prefixes: [...prefixes].slice(0, 4) };
}

export interface PrefixFinding {
  kind: "prefix";
  prefix: string;
  announced: boolean;
  block: string;
  origins: { asn: number; holder: string; rpki: RpkiResult }[];
}

export interface AsnFinding {
  kind: "asn";
  asn: number;
  holder: string;
  announcedCount: number;
  sample: { prefix: string; rpki: RpkiResult }[];
}

export type Finding = PrefixFinding | AsnFinding;

/** Gather live data for every extracted target. */
export async function gatherFindings(targets: Targets): Promise<Finding[]> {
  const findings: Finding[] = [];

  for (const prefix of targets.prefixes) {
    const ov = await prefixOverview(prefix);
    // Validate against stated origins; if an ASN was given in the same
    // message, validate against that too (catches "wrong-origin" questions).
    const originAsns = ov.origins.map((o) => o.asn);
    for (const asn of targets.asns) {
      if (!originAsns.includes(asn)) originAsns.push(asn);
    }
    const origins = [];
    for (const asn of originAsns.slice(0, 4)) {
      const holder =
        ov.origins.find((o) => o.asn === asn)?.holder ?? (await asnInfo(asn)).holder;
      origins.push({ asn, holder, rpki: await rpkiValidation(asn, prefix) });
    }
    findings.push({ kind: "prefix", prefix, announced: ov.announced, block: ov.block, origins });
  }

  // ASNs asked about on their own (no prefix in the same message).
  if (targets.prefixes.length === 0) {
    for (const asn of targets.asns) {
      const [info, ann] = await Promise.all([asnInfo(asn), announcedPrefixes(asn, 3)]);
      const sample = [];
      for (const prefix of ann.sample) {
        sample.push({ prefix, rpki: await rpkiValidation(asn, prefix) });
      }
      findings.push({
        kind: "asn",
        asn,
        holder: info.holder,
        announcedCount: ann.count,
        sample
      });
    }
  }
  return findings;
}

/** Compact, model-friendly rendering of findings (facts only, no prose). */
export function findingsForModel(findings: Finding[]): string {
  const lines: string[] = [];
  for (const f of findings) {
    if (f.kind === "prefix") {
      lines.push(
        `PREFIX ${f.prefix} | announced=${f.announced}${f.block ? ` | block=${f.block}` : ""}`
      );
      for (const o of f.origins) {
        const roa = o.rpki.roas[0];
        lines.push(
          `  origin AS${o.asn}${o.holder ? ` (${o.holder})` : ""} | RPKI=${o.rpki.state}` +
            (roa ? ` | ROA ${roa.prefix} maxLen=${roa.maxLength} origin ${roa.asn}` : " | no covering ROA reported")
        );
      }
    } else {
      lines.push(
        `ASN AS${f.asn}${f.holder ? ` (${f.holder})` : ""} | announces ${f.announcedCount} prefixes`
      );
      for (const s of f.sample) {
        lines.push(`  sample ${s.prefix} | RPKI=${s.rpki.state}`);
      }
    }
  }
  return lines.join("\n");
}
