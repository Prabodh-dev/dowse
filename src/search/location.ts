import type { Location } from '../extract/types.js';

/** Where a result is, as it is written after the file name: `:10-14`, ` p. 3` or ` > Budget > Q2`. */
export function locationSuffix(location: Location): string {
  switch (location.kind) {
    case 'lines':
      return location.startLine === location.endLine
        ? `:${location.startLine}`
        : `:${location.startLine}-${location.endLine}`;
    case 'page':
      return ` p. ${location.page}`;
    case 'heading':
      return location.path.length > 0 ? ` > ${location.path.join(' > ')}` : '';
  }
}

/** The fields `--json` adds for a location, and the old line fields (null when there are no lines). */
export function locationJson(location: Location): {
  startLine: number | null;
  endLine: number | null;
  location: Location;
} {
  return location.kind === 'lines'
    ? { startLine: location.startLine, endLine: location.endLine, location }
    : { startLine: null, endLine: null, location };
}
