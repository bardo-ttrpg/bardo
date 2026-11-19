// What the listener holds after one character answered from its own claims: who told whom.
// Pure. It turns the claims a teller VOICED (`learn <who> --from <teller>`) into the listener's own
// `told` claims, through `tell` (knowledge/knowledge.ts), and nothing else.
//
// Invariants:
//   - only claims the reply actually voiced, at most MAX_VOICED_CLAIMS, and only the teller's
//     own: nothing is recorded for a reply that said nothing from claims;
//   - a secret, forgotten or unaware claim is never passed on (`tell` refuses; such a claim is
//     never voiced in the first place);
//   - strength is never upgraded: what was voiced as hearsay (a rumour, a belief, an inference,
//     or a claim that could only be passed on as a report) is recorded as `rumor`; a doubted
//     claim stays doubted; everything else is `told`, never `observed`;
//   - provenance: the claim's source is the telling world event (which names the teller, the
//     world revision and, through its stored result, the place); `at` is that event's revision;
//     the id names the teller and binds the event and the teller's own claim id;
//   - idempotent: the same event yields the same ids; and a thing this teller already told the
//     listener in the same words and at the same strength, and that the listener has not
//     forgotten, is not recorded a second time (so asking again cannot fill the file);
//   - the teller's record is never touched and the listener's existing claims never change.
import { sha256Hex } from "../hash.ts";
import { type Claim, tell } from "./knowledge.ts";

// At most this many claims are passed on in one telling.
export const MAX_VOICED_CLAIMS = 3;

export interface VoicedClaim {
  readonly claim: Claim;
  // The reply could only pass it on as a report ("I have heard it said").
  readonly uncertain: boolean;
}

const TOLD = "told";
// Every claim the teller told this listener starts with this.
export const toldPrefix = (teller: string) => `${TOLD}.${teller}.`;
// told.<teller>.<16 hex of (event, the teller's claim id)>. A teller whose id leaves no room
// (longer than 42 characters) yields an invalid id, and `tell` then records nothing.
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
  // The world event of the telling, and the world revision it produced.
  readonly eventId: string;
  readonly at: number;
  // What the listener's file holds now.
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
