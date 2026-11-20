import { sha256Hex } from "../hash.ts";
import { type Claim, tell } from "./knowledge.ts";

export const MAX_VOICED_CLAIMS = 3;

export interface VoicedClaim {
  readonly claim: Claim;
  readonly uncertain: boolean;
}

const TOLD = "told";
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
}): Claim[] {
  const { teller, listener, eventId, at } = input;
  const prefix = toldPrefix(teller);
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
      toldClaimId(teller, eventId, claim.id),
    );
    if (!made.ok || ids.has(made.claim.id)) continue;
    if ([...held, ...out].some((c) => sameTelling(c, made.claim))) continue;
    ids.add(made.claim.id);
    out.push(made.claim);
  }
  return out;
}
