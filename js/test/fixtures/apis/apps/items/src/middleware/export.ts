import { readFileSync } from 'node:fs';

export function exportToFile(payload: unknown): void {
  if (!payload) throw new Error('Nothing to export');
  readFileSync('/dev/null');
}
