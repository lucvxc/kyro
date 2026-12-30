import {
  InteractionTypes,
  type Attachment,
  type InteractionCallbackData,
} from "discordeno";
import { messageOptions, type MessagePolicy } from "../ui/Message.ts";
import { Services, type ServiceToken } from "../core/Services.ts";
import {
  isComponentInteraction,
  type ComponentInput,
  type ComponentReply,
} from "./Cmp.ts";

export class ComponentContext {
  public readonly client;
  #deferredReply = false;

  public constructor(
    public readonly interaction: ComponentInput,
    public readonly id: string,
    public readonly params: readonly string[] = id.split(":").slice(1),
    public readonly services: Services = new Services(),
    public readonly signal: AbortSignal = new AbortController().signal,
    public readonly messagePolicy: MessagePolicy = {},
  ) {
    this.client = interaction.bot;
  }

  public get user() {
    return this.interaction.user;
  }
  public get guild() {
    return this.interaction.guildId ? this.interaction.guild : null;
  }
  public get values(): readonly string[] {
    return this.interaction.data?.values?.map(String) ?? [];
  }
  public field(name: string): string | null {
    return this.#valuesFor(name)[0] ?? null;
  }
  public strings(name: string): readonly string[] {
    return this.#valuesFor(name);
  }
  public channelIds(name: string): readonly string[] {
    return this.#valuesFor(name);
  }
  public files(name: string): readonly Attachment[] {
    const resolved = this.interaction.data?.resolved?.attachments;
    return this.#valuesFor(name).flatMap((id) => {
      const file = resolved?.get(BigInt(id));
      return file ? [file] : [];
    });
  }
  public get waiting(): boolean {
    return !this.interaction.acknowledged || this.#deferredReply;
  }
  public async showModal(modal: InteractionCallbackData): Promise<void> {
    if (this.interaction.type !== InteractionTypes.MessageComponent)
      throw new Error("Only buttons and selects can show modals.");
    await this.interaction.respond(modal);
  }
  public async reply(content: ComponentReply): Promise<void> {
    if (!this.#deferredReply) return this.#respond(content);
    this.#deferredReply = false;
    await this.interaction.edit(
      messageOptions(content, false, this.messagePolicy),
    );
  }
  public private(content: ComponentReply): Promise<void> {
    return this.#respond(content, true);
  }
  public fail(message: string): Promise<void> {
    return this.#deferredReply ? this.reply(message) : this.private(message);
  }
  public async update(content: ComponentReply): Promise<void> {
    if (!isComponentInteraction(this.interaction))
      throw new Error("Only components and modals can update their message.");
    await this.interaction.edit(
      messageOptions(content, false, this.messagePolicy),
    );
  }
  public async defer(): Promise<void> {
    await this.interaction.deferEdit();
  }
  public async deferReply(privateResponse = false): Promise<void> {
    await this.interaction.defer(privateResponse);
    this.#deferredReply = true;
  }
  public followUp(
    content: ComponentReply,
    privateResponse = false,
  ): Promise<void> {
    return this.#respond(content, privateResponse);
  }
  public async deleteReply(messageId?: bigint): Promise<void> {
    await this.interaction.delete(messageId);
  }
  public service<T>(token: ServiceToken<T>): T {
    return this.services.get(token);
  }

  async #respond(content: ComponentReply, ephemeral = false): Promise<void> {
    this.#deferredReply = false;
    await this.interaction.respond(
      messageOptions(content, ephemeral, this.messagePolicy),
    );
  }

  #valuesFor(name: string): string[] {
    const rows = (this.interaction.data?.components ?? []) as ComponentData[];
    const field = rows
      .flatMap(componentChildren)
      .find((component) => component.customId === name);
    return (field?.values ?? [field?.value ?? []].flat()).map(String);
  }
}

interface ComponentData {
  customId?: string;
  value?: string;
  values?: (string | bigint)[];
  component?: ComponentData;
  components?: (ComponentData | undefined)[];
}
function componentChildren(component: ComponentData): ComponentData[] {
  const children = [
    ...(component.components ?? []),
    component.component,
  ].filter((child) => child !== undefined);
  return children.length ? children.flatMap(componentChildren) : [component];
}
