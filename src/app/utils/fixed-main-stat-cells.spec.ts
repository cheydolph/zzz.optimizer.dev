import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UpgradePlan } from '../models/upgrade-plan.model';
import { fixedMainStat, isFixedMainStatCell, withoutFixedMainStatCells } from './fixed-main-stat-cells';

// BUG-26 (slice 4.9e): Drives 1 to 3 always have flat HP, ATK and DEF as their main stat, and a disc never rolls its
// main stat as a substat, so a plan's priority for those three cells is removed when plans load and when they are saved.
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

function plan(substatPriorities: unknown): UpgradePlan {
  return {
    id: 'plan_1',
    name: 'Plan',
    agentId: '1011',
    description: '',
    setPreferences: { type: '4pc+2pc', preferredSets: [] },
    mainStatPreferences: { Drive4: { 'ATK%': 'Acceptable' }, Drive5: {}, Drive6: {} },
    substatPriorities,
    customBreakpoints: { atk: { min: 1000, optimal: 2000 } },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  } as unknown as UpgradePlan; // the stored shape: dates as JSON text, priorities as given
}

describe('fixedMainStat and isFixedMainStatCell', () => {
  it('names flat HP, ATK and DEF for Drives 1 to 3 and nothing for Drives 4 to 6', () => {
    expect(['Drive1', 'Drive2', 'Drive3', 'Drive4', 'Drive5', 'Drive6'].map(fixedMainStat)).toEqual([
      'HP',
      'ATK',
      'DEF',
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('marks only those three cells', () => {
    expect(isFixedMainStatCell('Drive1', 'HP')).toBe(true);
    expect(isFixedMainStatCell('Drive2', 'ATK')).toBe(true);
    expect(isFixedMainStatCell('Drive3', 'DEF')).toBe(true);
    expect(isFixedMainStatCell('Drive1', 'HP%')).toBe(false);
    expect(isFixedMainStatCell('Drive2', 'HP')).toBe(false);
    expect(isFixedMainStatCell('Drive4', 'HP')).toBe(false);
  });

  it('ignores slot names that are not own keys', () => {
    expect(fixedMainStat('toString')).toBeUndefined();
    expect(fixedMainStat('__proto__')).toBeUndefined();
    expect(isFixedMainStatCell('constructor', 'HP')).toBe(false);
  });
});

describe('withoutFixedMainStatCells', () => {
  it('removes the three cells, whatever their priority, and keeps every other key, value and order', () => {
    const before = deepFreeze(
      plan({
        Drive1: { 'HP%': 'Ignore', HP: 'Essential', CRIT_Rate: 'Important' },
        Drive2: { ATK: 'Ignore', 'ATK%': 'Nice' },
        Drive3: { DEF: 'Important' },
        Drive4: { HP: 'Essential', ATK: 'Nice', DEF: 'Ignore' },
        Drive5: {},
        Drive6: { PEN: 'Essential' },
      }),
    );

    const after = withoutFixedMainStatCells(before);

    expect(after).not.toBe(before);
    expect(after.substatPriorities).toEqual({
      Drive1: { 'HP%': 'Ignore', CRIT_Rate: 'Important' },
      Drive2: { 'ATK%': 'Nice' },
      Drive3: {},
      Drive4: { HP: 'Essential', ATK: 'Nice', DEF: 'Ignore' },
      Drive5: {},
      Drive6: { PEN: 'Essential' },
    });
    expect(Object.keys(after.substatPriorities)).toEqual(['Drive1', 'Drive2', 'Drive3', 'Drive4', 'Drive5', 'Drive6']);
    const { Drive1: drive1After, Drive4: drive4After } = after.substatPriorities;
    expect(Object.keys(drive1After)).toEqual(['HP%', 'CRIT_Rate']);
    // Everything outside substatPriorities is the same, in the same order; untouched slots are the same objects
    const { substatPriorities: _a, ...restAfter } = after;
    const { substatPriorities: _b, ...restBefore } = before;
    expect(JSON.stringify(restAfter)).toBe(JSON.stringify(restBefore));
    expect(Object.keys(after)).toEqual(Object.keys(before));
    const { Drive4: drive4Before } = before.substatPriorities;
    expect(drive4After).toBe(drive4Before);
  });

  it('returns the same object when the plan has none of the cells', () => {
    const before = deepFreeze(plan({ Drive1: { 'HP%': 'Essential' }, Drive2: {}, Drive4: { HP: 'Essential' } }));
    expect(withoutFixedMainStatCells(before)).toBe(before);
  });

  it('returns plans of an unexpected shape as they are', () => {
    for (const priorities of [undefined, null, 'text', 42]) {
      const odd = plan(priorities);
      expect(withoutFixedMainStatCells(odd)).toBe(odd);
    }
    const oddSlots = plan({ Drive1: null, Drive2: 'text', Drive3: 7 });
    expect(withoutFixedMainStatCells(oddSlots)).toBe(oddSlots);
    for (const notAPlan of [null, undefined, 'text']) {
      expect(withoutFixedMainStatCells(notAPlan as unknown as UpgradePlan)).toBe(notAPlan);
    }
  });

  it('gives the same plan on a second run', () => {
    const once = withoutFixedMainStatCells(plan({ Drive1: { HP: 'Essential' }, Drive3: { DEF: 'Nice' } }));
    expect(withoutFixedMainStatCells(once)).toBe(once);
  });
});

const FIXED_CELLS = [
  ['Drive1', 'HP'],
  ['Drive2', 'ATK'],
  ['Drive3', 'DEF'],
] as const;

/** Every upgrade plan of the synthetic fixtures (test-data/synthetic/fixtures), as stored there. */
function fixturePlans(): UpgradePlan[] {
  const dir = join(process.cwd(), 'test-data', 'synthetic', 'fixtures');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .flatMap((file) => (JSON.parse(readFileSync(join(dir, file), 'utf8')) as { cases: { plan?: UpgradePlan }[] }).cases)
    .flatMap((c) => (c.plan ? [c.plan] : []));
}

describe('withoutFixedMainStatCells on the synthetic fixture plans', () => {
  it('removes exactly the three cells from every plan and nothing else', () => {
    const plans = fixturePlans();
    let changed = 0;
    for (const stored of plans) {
      const expected = structuredClone(stored);
      for (const [slot, stat] of FIXED_CELLS) delete expected.substatPriorities[slot]?.[stat];
      const after = withoutFixedMainStatCells(deepFreeze(stored));
      expect(JSON.stringify(after)).toBe(JSON.stringify(expected));
      if (after !== stored) changed++;
    }
    // 88 plan cases, 80 of them with at least one of the cells (86 and 78 in slice 4.9e step 1, plus Kafka's fixture in
    // the trunk 7.1.25 merge); an approved fixture change (generate-fixtures.mjs) means updating these counts
    expect([plans.length, changed]).toEqual([88, 80]);
  });
});
