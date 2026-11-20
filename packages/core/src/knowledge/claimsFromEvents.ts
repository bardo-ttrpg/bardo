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
  readonly revision: number;
  readonly visibility?: "player" | "gm" | string;
  readonly operations: readonly EventOperation[];
}

export interface DeriveContext {
  readonly characters: ReadonlySet<string>;
  readonly places: ReadonlySet<string>;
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
  // Array.isArray narrows the elements to any; the declared type is the one to loop over.
  const operations: readonly EventOperation[] = e.operations;
  if (e.visibility === "gm")
    return {
      claims,
      skipped: operations.map((_, op) => ({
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
  for (const [op, o] of operations.entries()) {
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
      default: {
        const _exhaustive: never = o;
        continue;
      }
    }
  }
  const seen = new Set<string>();
  const unique = claims.filter((c) => !seen.has(c.id) && seen.add(c.id));
  return { claims: unique, skipped };
}

export const MAX_WITNESSES = 8;

export interface Witnessed {
  readonly holders: readonly string[];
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

export function mergeClaims(
  existing: readonly Claim[],
  derived: readonly Claim[],
): Claim[] {
  const have = new Set(existing.map((c) => c.id));
  return [...existing, ...derived.filter((c) => !have.has(c.id))];
}
