---
name: refactoring
description: "Behaviour-preserving restructuring: pin the current behaviour with a test, subtract before adding, migrate every caller and delete the old API in the same change. Use for cleanup passes and reshaping code without changing what it does."
disable-model-invocation: true
---

# Refactoring

Follow `playbook.md` in this folder (pstack's refactoring playbook, kept verbatim). In this repo:

- Delegate mechanical edits with the Agent tool; ignore the playbook's Cursor model name.
- The pin is a test that runs in `pnpm check`. For changes that touch the CLI's output, the scripted playtests (`pnpm playtest --agent scripted --script core-10|rules-10|world-10`) and the leak tests are part of the pin.
- Skills the playbook names but this repo does not have (architect, figure-it-out, the other principle skills) are guidance by name only.
- Related principles here: `principle-subtract-before-you-add`, `principle-migrate-callers-then-delete-legacy-apis`.
