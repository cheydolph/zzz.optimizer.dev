/**
 * The stat keys of agent-breakpoints.json (`breakpoints`), which are also the names of the matching `BaseStats`
 * fields. The order is the file's order and the order new upgrade plans list their custom breakpoints in.
 */
export const BREAKPOINT_STAT_KEYS = [
  'hp',
  'atk',
  'def',
  'impact',
  'anomalyMastery',
  'critRate',
  'critDmg',
  'anomalyProficiency',
  'pen',
  'penRatio',
  'energyRegen',
] as const;

export type BreakpointStatKey = (typeof BREAKPOINT_STAT_KEYS)[number];

export function isBreakpointStatKey(key: string): key is BreakpointStatKey {
  return (BREAKPOINT_STAT_KEYS as readonly string[]).includes(key);
}

/**
 * The weight keys of agent-stat-weights.json that count for each breakpoint stat: a stat is a priority when any of
 * them has weight 1.0 or more. Typed by a string index so a lookup with an unknown key gives undefined.
 */
export const BREAKPOINT_TO_WEIGHT_KEYS: { readonly [key: string]: readonly string[] } = {
  critRate: ['CRIT_Rate'],
  critDmg: ['CRIT_DMG'],
  atk: ['ATK%', 'ATK'],
  hp: ['HP%', 'HP'],
  def: ['DEF%', 'DEF'],
  anomalyProficiency: ['Anomaly_Proficiency'],
  anomalyMastery: ['Anomaly_Mastery'],
  pen: ['PEN'],
  penRatio: ['PEN_Ratio'],
  impact: ['Impact'],
  energyRegen: ['Energy_Regen'],
};
