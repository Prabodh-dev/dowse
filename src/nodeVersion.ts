export type Version = readonly [number, number, number];

/** Parses "v22.16.0" or "22.16.0". Missing minor or patch parts count as 0. */
export function parseVersion(text: string): Version | null {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(text.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/** Extracts the minimum from a simple ">=x.y.z" engines range. */
export function minimumFromRange(range: string): Version | null {
  const match = /^\s*>=\s*(v?\d+(?:\.\d+){0,2})\s*$/.exec(range);
  return match?.[1] ? parseVersion(match[1]) : null;
}

export interface NodeCheck {
  ok: boolean;
  message: string;
}

/** Compares the running Node version with an engines range such as ">=22.16.0". */
export function checkNodeVersion(found: string, range: string): NodeCheck {
  const have = parseVersion(found);
  const need = minimumFromRange(range);
  if (!have || !need) {
    return { ok: true, message: '' };
  }
  if (compareVersions(have, need) >= 0) {
    return { ok: true, message: '' };
  }
  return {
    ok: false,
    message:
      `dowse needs Node.js ${need.join('.')} or newer, but this is Node.js ${have.join('.')}. ` +
      `Please upgrade Node.js (required: ${range}, found: ${found}).`,
  };
}
