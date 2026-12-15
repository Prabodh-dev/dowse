// Generates a deterministic corpus of ~200-word English-like chunks.
// The text is synthetic (seeded sentence templates over a fixed vocabulary), so it has realistic
// length and token statistics but no meaning. Throughput depends on token count, not meaning.
import { rng } from './lib.mjs';

const subjects = [
  'The project team',
  'A senior engineer',
  'The customer',
  'Our research group',
  'The committee',
  'A local volunteer',
  'The finance office',
  'The maintenance crew',
  'An external auditor',
  'The editorial board',
];
const verbs = [
  'reviewed',
  'documented',
  'postponed',
  'approved',
  'questioned',
  'summarised',
  'rewrote',
  'measured',
  'compared',
  'archived',
];
const objects = [
  'the quarterly report',
  'a long list of open issues',
  'the new storage layout',
  'several notes from the meeting',
  'the draft contract',
  'an older version of the proposal',
  'the energy usage figures',
  'a collection of scanned letters',
  'the migration plan',
  'the results of the survey',
];
const tails = [
  'before the end of the month',
  'after a lengthy discussion',
  'because the deadline had moved',
  'without any further comments',
  'while waiting for feedback',
  'in spite of the budget limits',
  'to avoid repeating earlier mistakes',
  'as part of the yearly cleanup',
  'once the weather improved',
  'so that everyone could read it offline',
];

export function makeChunks(count, wordsPerChunk = 200, seed = 1234) {
  const rand = rng(seed);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const chunks = [];
  for (let i = 0; i < count; i++) {
    const words = [];
    while (words.length < wordsPerChunk) {
      const sentence = `${pick(subjects)} ${pick(verbs)} ${pick(objects)} ${pick(tails)} (item ${Math.floor(rand() * 9000) + 1000}).`;
      words.push(...sentence.split(' '));
    }
    chunks.push(words.slice(0, wordsPerChunk).join(' '));
  }
  return chunks;
}
