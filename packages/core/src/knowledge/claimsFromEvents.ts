// How canonical play events become character knowledge claims. Pure. This is a derivation
// TABLE, not an inference engine: it records only what the event itself establishes about
// the characters it NAMES, and never invents knowledge.
//
//   awareness op        -> that NPC's aware/unaware claim about the topic (explicit evidence)
//   move                -> the mover now knows the destination firsthand
//   acquire/drop        -> the actor took part in that event
//   transfer            -> the actor and the recipient took part in that event
//   fact                -> NOTHING. A world fact changing teaches nobody; a character learns
//                          it only through an explicit awareness op (a told fact), or
//   fact + observation  -> when the caller states that ONE character established this fact
//                          by looking at its subject (a clue kept from an inspection or a
//                          reading), that character observed it: one claim, with the fact's
//                          own words when they fit a claim. Nobody else, present or not.
//   anything in a GM-only event, anyone merely present, the narrator, the owner -> NOTHING
//
// Presence is not perception (the existing awareness policy says the same): bystanders get
// no claim. Derived claims never carry content (`asserts`) and are never secret; belief and
// rumor claims come from `tell` and from owner-authored records, not from here.
// Ids are a hash of (event, holder, topic), so replaying or rebuilding from history yields
// the same claims, and merging never changes a claim that already exists.
import { sha256Hex } from "../hash.ts";
import { type Claim, type Ref, refKey, validateClaim } from "./knowledge.ts";

export type EventOperation =
  | {
      kind: "awareness";
      npc: string;
      topic:
        | { kind: "fact"; subject: string; key: string; revision: number }
        | { kind: "event"; eventId: string }
        | { kind: "turn"; resultId: string };
      state: "aware" | "unaware";
    }
  | { kind: "move"; actor: string; destination: string }
  | { kind: "acquire" | "drop"; actor: string; item: string }
  | { kind: "transfer"; actor: string; item: string; recipient: string }
  | { kind: "fact"; subject: string; key: string; value: unknown };

export interface CanonicalEvent {
  readonly id: string;
  readonly revision: number; // world version the event produced
  // "gm": hidden from the player; teaches no character anything.
  readonly visibility?: "player" | "gm" | string;
  readonly operations: readonly EventOperation[];
}

export interface DeriveContext {
  // Entity keys that are characters (player character or NPC). Anyone else holds no claims.
  readonly characters: ReadonlySet<string>;
  // Place ids that exist in the geography; only these become place claims.
  readonly places: ReadonlySet<string>;
  // Set by the caller, from records it has verified, only when the event records what one
  // character saw for itself: who looked, and at which entity. Never taken from the event's
  // own text. Facts about any other subject in the same event still teach nobody.
  readonly observation?: {
    readonly observer: string;
    readonly subject: string;
  };
}

export type SkipReason =
  | "GM_ONLY_EVENT"
  | "NOT_A_CHARACTER"
  | "NOT_A_PLACE"
  | "TOPIC_UNSUPPORTED"
  | "FACT_TEACHES_NOBODY"
  | "INVALID_EVENT";

export interface Derived {
  readonly claims: readonly Claim[];
  readonly skipped: readonly { op: number; reason: SkipReason }[];
}

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;

export const claimId = (eventId: string, holder: string, about: Ref) =>
  `k_${sha256Hex(JSON.stringify([eventId, holder, refKey(about)])).slice(0, 24)}`;

export function deriveClaims(e: CanonicalEvent, ctx: DeriveContext): Derived {
  const claims: Claim[] = [];
  const skipped: { op: number; reason: SkipReason }[] = [];
  if (
    !NAME.test(e.id) ||
    !Number.isSafeInteger(e.revision) ||
    e.revision < 0 ||
    !Array.isArray(e.operations)
  )
    return { claims, skipped: [{ op: -1, reason: "INVALID_EVENT" }] };
  if (e.visibility === "gm")
    return {
      claims,
      skipped: e.operations.map((_, op) => ({
        op,
        reason: "GM_ONLY_EVENT" as const,
      })),
    };
  const add = (
    op: number,
    holder: string,
    about: Ref,
    over: Partial<Claim>,
    rev = e.revision,
  ) => {
    if (!ctx.characters.has(holder))
      return void skipped.push({ op, reason: "NOT_A_CHARACTER" });
    const claim: Claim = {
      id: claimId(e.id, holder, about),
      holder,
      about,
      mode: "observed",
      aware: true,
      state: "active",
      source: { kind: "event", ref: e.id },
      sourceRevision: rev,
      at: e.revision,
      secret: false,
      ...over,
    };
    if (validateClaim(claim).length > 0)
      return void skipped.push({ op, reason: "TOPIC_UNSUPPORTED" });
    claims.push(claim);
  };
  for (const [op, o] of e.operations.entries()) {
    switch (o.kind) {
      case "awareness": {
        const t = o.topic;
        const about: Ref | null =
          t.kind === "fact"
            ? { kind: "fact", id: `${t.subject}#${t.key}` }
            : t.kind === "event"
              ? { kind: "event", id: t.eventId }
              : null;
        if (!about) {
          skipped.push({ op, reason: "TOPIC_UNSUPPORTED" });
          continue;
        }
        add(
          op,
          o.npc,
          about,
          { aware: o.state === "aware" },
          t.kind === "fact" ? t.revision : e.revision,
        );
        continue;
      }
      case "move":
        if (!ctx.places.has(o.destination)) {
          skipped.push({ op, reason: "NOT_A_PLACE" });
          continue;
        }
        {
          add(op, o.actor, { kind: "place", id: o.destination }, {});
          continue;
        }
      case "acquire":
      case "drop": {
        add(op, o.actor, { kind: "event", id: e.id }, {});
        continue;
      }
      case "transfer":
        add(op, o.actor, { kind: "event", id: e.id }, {});
        add(op, o.recipient, { kind: "event", id: e.id }, {});
        continue;
      case "fact": {
        const seen = ctx.observation;
        if (!seen || o.subject !== seen.subject) {
          skipped.push({ op, reason: "FACT_TEACHES_NOBODY" });
          continue;
        }
        if (!ctx.characters.has(seen.observer)) {
          skipped.push({ op, reason: "NOT_A_CHARACTER" });
          continue;
        }
        // The claim points at the fact when its name fits a reference, else at the event that
        // recorded it; it carries the fact's words only when they fit a claim's text. Each
        // fallback drops detail, never invents any.
        const text = typeof o.value === "string" ? o.value.trim() : undefined;
        const refs: Ref[] = [
          { kind: "fact", id: `${o.subject}#${o.key}` },
          { kind: "event", id: e.id },
        ];
        let made = false;
        search: for (const about of refs)
          for (const asserts of text === undefined
            ? [undefined]
            : [text, undefined]) {
            const claim: Claim = {
              id: claimId(e.id, seen.observer, about),
              holder: seen.observer,
              about,
              mode: "observed",
              aware: true,
              state: "active",
              ...(asserts === undefined ? {} : { asserts }),
              source: { kind: "event", ref: e.id },
              sourceRevision: e.revision,
              at: e.revision,
              secret: false,
            };
            if (validateClaim(claim).length === 0) {
              claims.push(claim);
              made = true;
              break search;
            }
          }
        if (!made) skipped.push({ op, reason: "TOPIC_UNSUPPORTED" });
        continue;
      }
    }
  }
  // One claim per (holder, topic) per event: later operations in the same event do not stack.
  const seen = new Set<string>();
  const unique = claims.filter((c) => !seen.has(c.id) && seen.add(c.id));
  return { claims: unique, skipped };
}

// ---- witnesses -----------------------------------------------------------------------
// Characters who were in the place when a player-visible fact changed there. The CALLER
// (knowledge/witnesses.ts) decides, from stored rows only, who they are and which fact
// changes they could see; this only turns that record into claims. A witness holds the fact
// firsthand (mode "observed", sourced to the event), with the fact's own words when they are
// a string that fits a claim. Nothing else about the event: moves, takes and hand-overs teach
// witnesses nothing, and a GM-only event teaches nobody.
export const MAX_WITNESSES = 8;

export interface Witnessed {
  readonly holders: readonly string[];
  // The fact changes (subject, key) that were player-visible in that place at that time.
  readonly facts: readonly { readonly subject: string; readonly key: string }[];
}

export function deriveWitnessClaims(
  e: CanonicalEvent,
  witnessed: Witnessed,
): Claim[] {
  if (
    e.visibility === "gm" ||
    !NAME.test(e.id) ||
    !Number.isSafeInteger(e.revision) ||
    e.revision < 0 ||
    !Array.isArray(e.operations)
  )
    return [];
  const out: Claim[] = [];
  const seen = new Set<string>();
  for (const holder of witnessed.holders.slice(0, MAX_WITNESSES))
    for (const o of e.operations) {
      if (
        o.kind !== "fact" ||
        !witnessed.facts.some((f) => f.subject === o.subject && f.key === o.key)
      )
        continue;
      const about: Ref = { kind: "fact", id: `${o.subject}#${o.key}` };
      const text = typeof o.value === "string" ? o.value.trim() : undefined;
      for (const asserts of text === undefined
        ? [undefined]
        : [text, undefined]) {
        const claim: Claim = {
          id: claimId(e.id, holder, about),
          holder,
          about,
          mode: "observed",
          aware: true,
          state: "active",
          ...(asserts === undefined ? {} : { asserts }),
          source: { kind: "event", ref: e.id },
          sourceRevision: e.revision,
          at: e.revision,
          secret: false,
        };
        if (validateClaim(claim).length === 0) {
          if (!seen.has(claim.id)) {
            seen.add(claim.id);
            out.push(claim);
          }
          break;
        }
      }
    }
  return out;
}

// Adds derived claims that are not already present. An existing claim is never modified,
// replaced or reordered: replaying history is idempotent and cannot rewrite what a
// character already holds.
export function mergeClaims(
  existing: readonly Claim[],
  derived: readonly Claim[],
): Claim[] {
  const have = new Set(existing.map((c) => c.id));
  return [...existing, ...derived.filter((c) => !have.has(c.id))];
}
