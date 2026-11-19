// What a command sees of the campaign. The CLI loads only what a command needs and passes it
// in; nothing here reads a file.
import type { CampaignConfig } from "./campaign/config.ts";
import type { EntityHeader } from "./entity/entityFile.ts";
import type { Claim } from "./knowledge/knowledge.ts";
import type { EngineState } from "./state.ts";

export interface Entity {
  readonly path: string;
  readonly header: EntityHeader;
  readonly body: string;
}

export interface Knowledge {
  readonly path: string;
  readonly holder: string;
  // null: the file does not exist yet.
  readonly text: string | null;
  readonly claims: readonly Claim[];
}

/** The context a command decides in. `seq` is the number the new event will get. */
export interface CommitContext {
  readonly seq: number;
  readonly ts: string; // wall clock, ISO 8601
  readonly today: string; // the play day, YYYY-MM-DD
  readonly minute: number; // the campaign clock
  // The engine state (clock, fight, schedule) read under the lock. Absent in tests that need
  // none: commands read it with engineOf.
  readonly state?: EngineState;
}

export type { CampaignConfig };
