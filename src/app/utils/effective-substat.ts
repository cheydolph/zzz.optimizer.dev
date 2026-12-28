/** Miyabi's id: her Anomaly Proficiency always counts, whatever the build type's weights say. */
const MIYABI_ID = '1091';

/**
 * Whether a substat "counts" for a build (LOGIC-26, decided in Q17: option A). One rule for the substat breakdown and
 * its "Total Effective Substats", the bold substats on disc cards, and the highlighted substats on the share image:
 * - Miyabi: Anomaly Proficiency always counts.
 * - An agent with stat weights for the resolved build type: the exact stat type has a weight above 0 (low weights such
 *   as flat ATK's count, as the game and HoYoLAB count effective substats).
 * - An agent without weights: the legacy priorityStats list of agent-breakpoints.json names the stat type.
 */
export function isEffectiveSubstat(
  statType: string,
  agentId: string,
  buildWeights: { readonly [stat: string]: number },
  legacyPriorityStats: readonly string[] = [],
): boolean {
  if (agentId === MIYABI_ID && statType === 'Anomaly_Proficiency') return true;
  if (Object.keys(buildWeights).length > 0) return (buildWeights[statType] || 0) > 0;
  return legacyPriorityStats.includes(statType);
}
