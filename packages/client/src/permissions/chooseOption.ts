import type { ChoiceOption } from '@patch/wire/settings';

/** Save a chosen option. One that carries `confirm` is put to the person first, and a no saves nothing. */
export async function chooseOption(
  option: ChoiceOption,
  current: unknown,
  ask: (warning: NonNullable<ChoiceOption['confirm']>) => Promise<boolean>,
  save: (value: ChoiceOption['value']) => Promise<unknown>,
): Promise<void> {
  if (option.confirm && (option.value === current || !(await ask(option.confirm)))) return;
  await save(option.value);
}
