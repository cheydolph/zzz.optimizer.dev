import { MAIN_STAT_BY_SLOT } from '../constants/main-stat-possibilities';
import type { UpgradePlan } from '../models/upgrade-plan.model';

/**
 * The substat a slot can never roll, because it is that slot's only main stat: flat HP on Drive 1, flat ATK on
 * Drive 2, flat DEF on Drive 3 (a disc never rolls its main stat as a substat). Undefined for Drives 4 to 6, whose
 * main stat varies per disc (BUG-26).
 */
export function fixedMainStat(slot: string): string | undefined {
  if (!Object.hasOwn(MAIN_STAT_BY_SLOT, slot)) return undefined;
  const mains = MAIN_STAT_BY_SLOT[slot as keyof typeof MAIN_STAT_BY_SLOT]; // own key checked above
  return mains.length === 1 ? mains[0] : undefined;
}

/** Whether a cell of the plan editor's substat grid is a slot's fixed main stat, which no disc in that slot can roll. */
export function isFixedMainStatCell(slot: string, stat: string): boolean {
  return fixedMainStat(slot) === stat;
}

/**
 * The plan without a priority for any slot's fixed main stat (Drive 1 HP, Drive 2 ATK, Drive 3 DEF), which older
 * versions let a plan store and scoring then counted (BUG-26, LOGIC-27). Returns the same object when there is none
 * to remove; otherwise a copy whose other keys and values keep their order. Plans of an unexpected shape are
 * returned as they are.
 */
export function withoutFixedMainStatCells(plan: UpgradePlan): UpgradePlan {
  // Stored and imported plans are not validated, so the shape is checked here before anything is read
  const priorities: unknown = plan?.substatPriorities;
  if (typeof priorities !== 'object' || priorities === null) return plan;
  let changed = false;
  // Rebuilt with Object.fromEntries and rest copies, never by assignment, so an own "__proto__" key survives as data
  const cleaned = Object.fromEntries(
    Object.entries(priorities as UpgradePlan['substatPriorities']).map(([slot, cells]) => {
      const fixed = fixedMainStat(slot);
      if (fixed === undefined || typeof cells !== 'object' || cells === null || !Object.hasOwn(cells, fixed)) {
        return [slot, cells];
      }
      changed = true;
      const { [fixed]: _removed, ...rest } = cells;
      return [slot, rest];
    }),
  );
  return changed ? { ...plan, substatPriorities: cleaned } : plan;
}
