import process from "node:process";

// The lock runs every property under one fixed seed, so a pass or a failure can be repeated.
// OFS_SEED explores another seed; fast-check prints the seed and the shrunk case when one fails.
const SEED = 20261228;

// A test that demands that its runs reach certain cases gives an example of each beside these
// settings, so the demand holds under every seed. fast-check runs the examples first and counts
// them among numRuns.
/** @param {number} numRuns @returns {{ seed: number, numRuns: number }} */
export function settings(numRuns) {
  const given = process.env.OFS_SEED;
  return { seed: given === undefined ? SEED : Number(given), numRuns };
}
