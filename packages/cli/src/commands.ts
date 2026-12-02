import { Command } from "effect/cli";
import { add } from "./commands/add.ts";
import { bond } from "./commands/bond.ts";
import { brief, searchCommand } from "./commands/brief.ts";
import { check } from "./commands/check.ts";
import { clock } from "./commands/clock.ts";
import { condition, counter } from "./commands/counter.ts";
import { downtime } from "./commands/downtime.ts";
import { buy, market, pay, purse, sell } from "./commands/economy.ts";
import { encounter } from "./commands/encounter.ts";
import { discover, exit, hide, route, weather } from "./commands/explore.ts";
import { faction } from "./commands/faction.ts";
import { fight } from "./commands/fight.ts";
import { advance, create, xp } from "./commands/growth.ts";
import { guide } from "./commands/guide.ts";
import { history } from "./commands/history.ts";
import { init } from "./commands/init.ts";
import { equip, item, thing, unequip } from "./commands/items.ts";
import { lang } from "./commands/lang.ts";
import { learn } from "./commands/learn.ts";
import { map } from "./commands/map.ts";
import { module } from "./commands/module.ts";
import { move, travel } from "./commands/move.ts";
import { name } from "./commands/name.ts";
import { oracle } from "./commands/oracle.ts";
import { handout, player, spotlight } from "./commands/players.ts";
import { profile } from "./commands/profile.ts";
import { puzzle } from "./commands/puzzle.ts";
import { quest } from "./commands/quest.ts";
import { record } from "./commands/record.ts";
import { roll } from "./commands/roll.ts";
import { rules } from "./commands/rules.ts";
import { limits, pause, resume } from "./commands/safety.ts";
import { scene } from "./commands/scene.ts";
import { session } from "./commands/session.ts";
import { give, set } from "./commands/set.ts";
import { setup } from "./commands/setup.ts";
import { bardo } from "./commands/shared.ts";
import { simulationCommands } from "./commands/simulation.ts";
import { clue, thread } from "./commands/story.ts";
import { table } from "./commands/table.ts";
import { distrust, tell } from "./commands/tell.ts";
import { time } from "./commands/time.ts";
import { undo } from "./commands/undo.ts";
import { world } from "./commands/world.ts";

export const command = bardo.pipe(
  Command.withSubcommands([
    init,
    brief,
    searchCommand,
    setup,
    limits,
    pause,
    resume,
    session,
    module,
    guide,
    quest,
    thread,
    clue,
    add,
    create,
    scene,
    roll,
    rules,
    table,
    oracle,
    encounter,
    downtime,
    puzzle,
    ...simulationCommands,
    time,
    move,
    travel,
    route,
    exit,
    hide,
    discover,
    weather,
    map,
    fight,
    counter,
    condition,
    xp,
    advance,
    set,
    profile,
    bond,
    faction,
    clock,
    give,
    equip,
    unequip,
    thing,
    item,
    purse,
    pay,
    buy,
    sell,
    market,
    record,
    player,
    spotlight,
    handout,
    learn,
    tell,
    distrust,
    name,
    lang,
    check,
    history,
    undo,
    world,
  ]),
);
