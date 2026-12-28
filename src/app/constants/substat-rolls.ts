/**
 * ZZZ Disc Substat Roll Values
 *
 * In ZZZ, substat upgrades are STATIC - each roll always gives the same amount.
 * This differs from HSR where rolls have min/max ranges.
 *
 * Data source: https://www.prydwen.gg/zenless/guides/disk-drives-stats/
 * Verified: 2026-01-13
 */

/**
 * Static roll values per substat type
 * Each upgrade grants exactly this amount
 */
export const SUBSTAT_ROLL_VALUES: { [statType: string]: number } = {
  CRIT_Rate: 2.4, // +2.4% per roll
  CRIT_DMG: 4.8, // +4.8% per roll
  'ATK%': 3.0, // +3.0% per roll
  'HP%': 3.0, // +3.0% per roll
  'DEF%': 4.8, // +4.8% per roll
  ATK: 19, // +19 flat ATK per roll
  HP: 112, // +112 flat HP per roll
  DEF: 15, // +15 flat DEF per roll (S-Rank)
  PEN: 9, // +9 flat PEN per roll
  Anomaly_Proficiency: 9, // +9 flat Anomaly Proficiency per roll
  Anomaly_Mastery: 0, // Main stat only (Disc 6) - does not roll as substat
  Impact: 0, // Main stat only (Disc 6) - does not roll as substat
  Energy_Regen: 0, // Main stat only (Disc 6) - does not roll as substat
  PEN_Ratio: 0, // Not documented in source (main stat only?)
};

/**
 * Calculate how many rolls (upgrades) a substat has received
 *
 * @param statType - The type of stat (e.g., 'CRIT_Rate')
 * @param currentValue - The current total value of the stat
 * @returns Number of rolls this stat has received (rounded)
 */
export function calculateRollCount(statType: string, currentValue: number): number {
  const rollValue = SUBSTAT_ROLL_VALUES[statType];

  if (!rollValue || rollValue === 0) {
    return 0; // Unknown stat type or not rollable
  }

  // Divide current value by roll value to get roll count
  // Round to nearest integer since rolls are discrete
  return Math.round(currentValue / rollValue);
}
