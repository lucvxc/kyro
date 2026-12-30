import type { Bot } from "discordeno";

interface SubmittedComponent {
  type: number;
  custom_id?: string;
  label?: string;
  description?: string;
  component?: SubmittedComponent;
  values?: (string | bigint)[];
}

interface GuildPayload {
  id: string;
  presences?: Record<string, unknown>[];
}

const labelType = 18;
const uploadType = 19;

export const customizers = {
  user(_bot: Bot, _payload: unknown, user: Record<string, unknown>) {
    if (user.discriminator === "0")
      Object.defineProperty(user, "tag", {
        value: user.username,
        enumerable: true,
      });
    return user;
  },
  component(bot: Bot, payload: unknown, component: object | undefined) {
    const raw = payload as SubmittedComponent;
    if (raw.type === labelType)
      return {
        type: raw.type,
        label: raw.label,
        description: raw.description,
        component: raw.component
          ? bot.transformers.component(bot, raw.component as never)
          : undefined,
      };
    if (raw.type === uploadType)
      return { type: raw.type, customId: raw.custom_id, values: raw.values };
    return component && raw.values
      ? { ...component, values: raw.values }
      : component;
  },
  guild(bot: Bot, payload: unknown, guild: { presences?: unknown }) {
    const raw = payload as GuildPayload;
    if (raw.presences)
      guild.presences = raw.presences.map((presence) =>
        bot.transformers.presence(bot, {
          ...presence,
          guild_id: raw.id,
        } as never),
      );
    return guild;
  },
};
