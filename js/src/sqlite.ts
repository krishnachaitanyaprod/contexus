// node:sqlite needs no native add-on. Its "experimental" warning is about the API, not the files written, so it is hidden.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const message = typeof warning === 'string' ? warning : warning?.message;
  if (typeof message === 'string' && message.includes('SQLite is an experimental feature')) return;
  return (emit as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

const sqlite = await import('node:sqlite');
export const DatabaseSync = sqlite.DatabaseSync;
export type Database = InstanceType<typeof sqlite.DatabaseSync>;

export function openReadOnly(path: string): Database {
  return new DatabaseSync(path, { readOnly: true });
}
