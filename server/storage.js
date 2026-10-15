import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function readStoredGames(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!Array.isArray(parsed.games)) throw new Error('Stored games file has an invalid format.');
    return parsed.games;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error(`Could not read saved games at ${filePath}: ${error.message}`, { cause:error });
  }
}

export function writeStoredGames(filePath, games) {
  mkdirSync(dirname(filePath), { recursive:true });
  const temporaryPath = `${filePath}.tmp`;
  writeFileSync(temporaryPath, JSON.stringify({ version:1, games }), 'utf8');
  renameSync(temporaryPath, filePath);
}
