# Bardo MCP server

[Bardo](https://bardo.gg) as an MCP server: play a tabletop RPG with an AI Game Master in a chat app, with no terminal. Bardo keeps the rules you choose, rolls fair dice, holds the secrets each character has not learned and remembers the world, in plain files in a folder of your own. It works with any rulebook. Free and open source (MIT).

It is the same Bardo as the [`bardo` command](https://github.com/bardo-ttrpg/bardo-cli): the server runs it for each move, so a campaign started here plays the same from a coding agent, and back.

## Claude Desktop

Download [`bardo.mcpb`](https://github.com/bardo-ttrpg/bardo-cli/releases/latest/download/bardo.mcpb) and open it: Claude Desktop installs it in one click and runs it with its own Node.js, so there is nothing else to install. It asks for a campaigns folder (`Bardo` in your home folder unless you pick another). Then ask Claude: "Let's play a tabletop RPG with Bardo."

## Other apps

Any app that runs local MCP servers (Cursor, VS Code, Windsurf, Cline, Zed, Goose, LM Studio and more) takes this server in its MCP settings. It needs [Node.js](https://nodejs.org) 22.20 or newer:

```json
{
  "mcpServers": {
    "bardo": {
      "command": "npx",
      "args": ["-y", "@bardo-ttrpg/mcp"],
      "env": { "BARDO_CAMPAIGNS": "/path/to/your/campaigns" }
    }
  }
}
```

Leave out `env` to keep campaigns in `Bardo` in your home folder. Each app spells this file its own way; its MCP documentation says where it goes.

## What it gives the model

- **Instructions**: the Game Master's role and Bardo's hard rules, and how to play through the server. The model reads the rest of the guide from the campaign itself.
- **`campaigns`**: the campaigns in the campaigns folder.
- **`bardo`**: one Bardo command in one campaign (`["roll", "2d6", "--who", "wren", "--reason", "Wren climbs"]`), and what it prints.

A campaign is a folder directly inside the campaigns folder; the server never reads or writes a campaign outside it, and a call that names no campaign (the guide, help) runs where no campaign can be found. (Node keeps its compile cache in the system's temporary folder.) Your secrets are as safe as in the CLI: the model sees them only when it asks Bardo for the Game Master's view, and the player views never show them. The campaign files are yours: anyone who opens the folder sees everything.

## Licence

MIT. The server bundles the MCP SDK and its dependencies; their licences are in `dist/THIRD_PARTY_LICENSES`.
