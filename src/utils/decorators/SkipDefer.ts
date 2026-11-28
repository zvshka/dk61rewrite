export const skipDeferCommands = new Set<string>();

/**
 * @param commandName имя команды, если оно отличается от имени метода
 */
export function SkipDefer(commandName?: string): MethodDecorator {
  return (target, propertyKey: string | symbol) => {
    if (typeof propertyKey === 'string' || commandName) {
      skipDeferCommands.add(commandName ?? (propertyKey as string));
    }
  };
}
