export type Step<T> = (
  ctx: T,
  next: () => Promise<void>,
) => void | Promise<void>;

export async function chain<T>(
  steps: readonly Step<T>[],
  ctx: T,
  run: () => void | Promise<void>,
  index = 0,
): Promise<void> {
  const step = steps[index];
  if (!step) return run();
  await step(ctx, () => chain(steps, ctx, run, index + 1));
}
