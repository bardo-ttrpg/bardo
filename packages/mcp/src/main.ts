import { homedir } from "node:os";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import pkg from "../package.json" with { type: "json" };
import { bardoServer, campaignsRoot } from "./server.ts";

// The campaigns live in one folder: the one BARDO_CAMPAIGNS names (a desktop extension sets it
// from the folder the player picked), else Bardo in the home folder.
const root = campaignsRoot(process.env.BARDO_CAMPAIGNS, homedir());
await bardoServer(root, pkg.version).connect(new StdioServerTransport());
