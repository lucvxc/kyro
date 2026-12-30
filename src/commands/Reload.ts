import type { Kyro } from "../Kyro.ts";
import { cmd, type Cmd } from "./Cmd.ts";

export function reload(kyro: Kyro): Cmd {
  return cmd({
    name: "kyro reload",
    description: "Reload Kyro files",
    aliases: ["ky reload"],
    type: "message",
    meta: { help: false },
    middleware: [kyro.ownerOnly],
    run: async (ctx) => {
      await kyro.reload();
      await ctx.reply("Kyro reloaded successfully.");
    },
  });
}
