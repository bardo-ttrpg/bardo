// The `bardo` command tree. Each handler (one file per command family under commands/) is thin:
// load what the command needs, decide in @bardo/core, commit through the store, show the
// decision's player view (in core, beside the decision), print.
import { Command } from "effect/cli";
import { add } from "./commands/add.ts";
import { check } from "./commands/check.ts";
import { condition, counter } from "./commands/counter.ts";
import { fight } from "./commands/fight.ts";
import { history } from "./commands/history.ts";
import { init } from "./commands/init.ts";
import { learn } from "./commands/learn.ts";
import { move, travel } from "./commands/move.ts";
import { record } from "./commands/record.ts";
import { roll } from "./commands/roll.ts";
import { rules } from "./commands/rules.ts";
import { scene } from "./commands/scene.ts";
import { bardo } from "./commands/shared.ts";
import { time } from "./commands/time.ts";
import { undo } from "./commands/undo.ts";
import { world } from "./commands/world.ts";

export const command = bardo.pipe(
  Command.withSubcommands([
    init,
    add,
    scene,
    roll,
    rules,
    time,
    move,
    travel,
    fight,
    counter,
    condition,
    record,
    learn,
    check,
    history,
    undo,
    world,
  ]),
);
