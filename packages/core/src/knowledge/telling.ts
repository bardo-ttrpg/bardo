import { sha256Hex } from "../hash.ts";
import { type Claim, tell } from "./knowledge.ts";

export const MAX_VOICED_CLAIMS = 3;

export interface VoicedClaim {
  readonly claim: Claim;
  readonly uncertain: boolean;
}

const TOLD = "told";
/**
 * What told claims' ids name a teller by: its id, or for a teller hidden behind a shown_as (whose
 * id the views would not otherwise show) a neutral tag made from it.
 */
export const tellerTag = (id: string, hidden: boolean) =>
  hidden ? `x${sha256Hex(id).slice(0, 12)}` : id;
export const toldPrefix = (teller: string) => `${TOLD}.${teller}.`;
export const toldClaimId = (
  teller: string,
  eventId: string,
  sourceClaimId: string,
) =>
  `${toldPrefix(teller)}${sha256Hex(JSON.stringify([eventId, sourceClaimId])).slice(0, 16)}`;

const sameTelling = (a: Claim, b: Claim) =>
  a.about.kind === b.about.kind &&
  a.about.id === b.about.id &&
  a.named === b.named &&
  a.mode === b.mode &&
  a.state === b.state &&
  a.asserts === b.asserts;

export function toldClaims(input: {
  readonly voiced: readonly VoicedClaim[];
  readonly teller: string;
  readonly listener: string;
  readonly eventId: string;
  readonly at: number;
  readonly existing: readonly Claim[];
  /** What the told claims' ids name the teller by (default its id): neutral for a hidden teller. */
  readonly tag?: string;
}): Claim[] {
  const { teller, listener, eventId, at } = input;
  const tag = input.tag ?? teller;
  const prefix = toldPrefix(tag);
  const held = input.existing.filter(
    (c) =>
      c.holder === listener &&
      c.state !== "forgotten" &&
      c.id.startsWith(prefix),
  );
  const ids = new Set(input.existing.map((c) => c.id));
  const out: Claim[] = [];
  for (const { claim, uncertain } of input.voiced.slice(0, MAX_VOICED_CLAIMS)) {
    if (claim.holder !== teller || claim.asserts === undefined) continue;
    const made = tell(
      uncertain ? { ...claim, mode: "rumor" } : claim,
      listener,
      eventId,
      at,
      toldClaimId(tag, eventId, claim.id),
    );
    if (!made.ok || ids.has(made.claim.id)) continue;
    if ([...held, ...out].some((c) => sameTelling(c, made.claim))) continue;
    ids.add(made.claim.id);
    out.push(made.claim);
  }
  return out;
}
