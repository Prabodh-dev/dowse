// Loaded with `node --import bench/rss-hook.mjs ...`. When the process exits it writes its peak
// resident set size, in MiB, to the file named by DOWSE_BENCH_RSS. process.resourceUsage()
// reports it in kilobytes on Linux, Windows and macOS alike, so no platform tool is needed.
import { writeFileSync } from 'node:fs';

const file = process.env.DOWSE_BENCH_RSS;
if (file) {
  process.on('exit', () => {
    try {
      writeFileSync(file, String(process.resourceUsage().maxRSS / 1024));
    } catch {
      /* the measurement is lost, the program still ends as it would have */
    }
  });
}
