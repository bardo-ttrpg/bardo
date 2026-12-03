# Where Bardo is listed

Every place a player can find or install Bardo, what it takes, and who does it. Everything here is free. Bardo's code stays in this repository; the manifests below only point agents at `skills/bardo-gm`, and none of them ships in the npm package.

## Manifests in this repository

| File                                                            | Read by                                                                                                    | Kept in step by                                                                                                                                     |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.claude-plugin/marketplace.json`, `.claude-plugin/plugin.json` | Claude Code (`/plugin install bardo --marketplace bardo-ttrpg/bardo-cli`)                                  | `distribution.test.ts`                                                                                                                              |
| `.github/plugin/marketplace.json`                               | GitHub Copilot CLI and VS Code agent plugins: the same file as Claude Code's                               | `distribution.test.ts`: identical to Claude Code's                                                                                                  |
| `plugin.json` (Agent Plugins 1.0.0)                             | Codex, Copilot, Cursor and Antigravity CLI: the plugin is the repository root, its skill `skills/bardo-gm` | `distribution.test.ts`: its version is the CLI's                                                                                                    |
| `.agents/plugins/marketplace.json`                              | Codex (`codex plugin marketplace add bardo-ttrpg/bardo-cli`)                                               | `distribution.test.ts`                                                                                                                              |
| `gemini-extension.json`                                         | Gemini CLI (`gemini extensions install …`) and the Gemini CLI gallery                                      | `distribution.test.ts`: its version is the CLI's, and the root has no `GEMINI.md` (an extension's `GEMINI.md` would load into every Gemini session) |

`skills/bardo-gm/SKILL.md` is generated (`pnpm gen:skill`) and is the only skill any of them installs.

## Listings

| Where                                                                                                  | How Bardo gets there                                                                                                      | Who                                       | Status                     |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------- |
| [skills.sh](https://skills.sh) (`npx skills add`, installs into 40+ agents)                            | Listed by installs of `npx skills add bardo-ttrpg/bardo-cli --skill bardo-gm`                                             | Nobody: automatic                         | Works now                  |
| [Gemini CLI gallery](https://geminicli.com/extensions/)                                                | The `gemini-cli-extension` topic on the GitHub repository; the gallery crawls daily                                       | Maintainer: add the topic once            | After this lands on `main` |
| [Claude plugin directory](https://claude.com/plugins) (community marketplace)                          | Submit the plugin at claude.ai/settings/plugins/submit (run `claude plugin validate .` first)                             | Owner of the Claude account               | To submit                  |
| [OpenAI Plugin Directory](https://developers.openai.com/plugins/deploy/submission) (ChatGPT and Codex) | Upload a skills-only plugin ZIP at platform.openai.com/plugins; needs individual identity verification                    | Owner of the OpenAI Platform organization | To submit                  |
| [Cursor Marketplace](https://cursor.com/marketplace/publish)                                           | Submit the public repository; every plugin is reviewed by hand                                                            | Owner of the Cursor account               | To submit                  |
| [awesome-copilot](https://github.com/github/awesome-copilot) (Copilot CLI's default catalog)           | The external-plugin issue form: public repository, release tag and full commit SHA, licence; re-reviewed every six months | Maintainer                                | To submit                  |
| [skillmd.com](https://skillmd.com/publish)                                                             | Its "Submit a skill" form                                                                                                 | Maintainer                                | To submit                  |

The MCP server (a separate package) has its own listings: the official MCP Registry, which Glama and other directories read, and a Claude Desktop extension file on bardo.gg. See `packages/mcp` once it exists.

## Not listed, on purpose

- **ChatGPT on the web, as an app.** It needs a public HTTPS server that holds every player's campaigns: hosting and storage Bardo does not run.
- **Paid placements** (such as mcp.so's paid queue): never.
