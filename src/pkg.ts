import { readFileSync } from 'node:fs';

export interface PackageInfo {
  name: string;
  version: string;
  engines: { node: string };
}

/** Reads package.json next to src/ or dist/. Works the same from both. */
export function readPackage(): PackageInfo {
  const url = new URL('../package.json', import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as PackageInfo;
}
