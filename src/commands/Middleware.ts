import type { Step } from "../core/Chain.ts";
import type { Context } from "./Context.ts";

export type Next = () => Promise<void>;
export type Middleware = Step<Context>;
