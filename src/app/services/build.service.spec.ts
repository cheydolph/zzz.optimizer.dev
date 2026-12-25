import { TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import type { Agent, DiscSlot } from '../models/agent.model';
import type { Disc, MainStatType, SubStatType } from '../models/disc.model';
import type { WEngine } from '../models/wengine.model';
import {
  type AgentBuild,
  BuildService,
  equippedDiscUidsOf,
  normalizeStoredBuild,
  resolveBuildDiscs,
  toStoredBuild,
} from './build.service';
import { DbService } from './db.service';
import { DiscService } from './disc.service';
import { NotificationService } from './notification.service';
import { ScoringService } from './scoring.service';
import { StatCalculatorService } from './stat-calculator.service';

describe('normalizeStoredBuild', () => {
  // A build as an old (1.0) export or an old localStorage entry has it: no refinement, toggles,
  // or enabledDiscs, and the old "Pen_Ratio" main stat name.
  const oldBuild = (): AgentBuild =>
    ({
      id: 'b1',
      agentId: '1011',
      equippedDiscs: {
        Drive5: { uid: 'd5', slot: 'Drive5', mainStat: { type: 'Pen_Ratio', value: 24 }, subStats: [] },
      },
    }) as unknown as AgentBuild; // deliberately missing fields, as stored by older versions

  it('fills the fields older builds lack and renames Pen_Ratio', () => {
    const build = oldBuild();
    normalizeStoredBuild(build);
    expect(build.wEngineRefinement).toBe(1);
    expect(build.includeWEngineBonuses).toBe(true);
    expect(build.includeMindscapeBonuses).toBe(true);
    expect(build.includePassiveBonuses).toBe(true);
    expect(build.enabledDiscs).toEqual({ Drive5: true });
    expect(Object.values(build.equippedDiscs)[0].mainStat.type).toBe('PEN_Ratio');
  });

  it('leaves fields that are already set', () => {
    const build = { ...oldBuild(), wEngineRefinement: 3, includeWEngineBonuses: false, enabledDiscs: {} };
    normalizeStoredBuild(build);
    expect(build.wEngineRefinement).toBe(3);
    expect(build.includeWEngineBonuses).toBe(false);
    expect(build.enabledDiscs).toEqual({});
  });
});

// BUG-17 (slice 4.6b): every value the service emits is deep-frozen here, so any later in-place write to an
// emitted array or build throws (ES modules run in strict mode) and the write path's test fails.
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

describe('BuildService immutable updates (BUG-17)', () => {
  const agent = { id: '1011', name: 'Anby', element: 'Electric', specialty: 'Stun', lvl60Stats: { hp: 1, atk: 2 } };
  let service: BuildService;
  let calc: { calls: number };

  function create(): BuildService {
    calc = { calls: 0 };
    const db = { getAgent: async (id: string) => (id === agent.id ? agent : undefined) } as unknown as DbService;
    // Stand-ins: the arguments of the stat and score calls are covered by the goldens; here only the copies matter
    const stats = {
      ensureDataLoaded: async () => undefined,
      clearCache: () => undefined,
      calculateFinalStats: () => ({ hp: 10, atk: 20 + calc.calls++ }),
    } as unknown as StatCalculatorService;
    const scoring = {
      ensureDataLoaded: async () => undefined,
      calculateCompositeBuildScore: () => ({ score: 42 }),
    } as unknown as ScoringService;
    const notifications = { error: () => undefined } as unknown as NotificationService;
    TestBed.configureTestingModule({
      providers: [
        { provide: DbService, useValue: db },
        { provide: StatCalculatorService, useValue: stats },
        { provide: ScoringService, useValue: scoring },
        { provide: NotificationService, useValue: notifications },
        // An empty inventory: ratings and saves use the discs stored with the builds
        { provide: DiscService, useValue: { whenLoaded: async () => undefined, getDiscIndex: () => new Map() } },
      ],
    });
    const created = TestBed.inject(BuildService);
    created.builds$.subscribe(deepFreeze);
    created.selectedBuild$.subscribe(deepFreeze);
    return created;
  }

  const disc = (slot: string, uid: string) =>
    ({ uid, slot, set: 'Woodpecker Electro', mainStat: { type: 'HP', value: 2200 }, subStats: [] }) as unknown as Disc;

  beforeEach(async () => {
    localStorage.clear();
    service = create();
    await service.loadBuilds();
  });

  it('creates, updates, equips, unequips, reorders, recalculates, imports, and deletes without writing into emitted values', async () => {
    const first = await service.createBuild(agent as unknown as Agent);
    const second = await service.createBuild(agent as unknown as Agent, 2);
    service.selectBuild(first);
    await service.updateBuild(first.id, { name: 'Renamed' });
    await service.updateBuild(first.id, { includeSetBonuses: false });
    await service.equipWEngine(first.id, { id: 'w1', name: 'W' } as unknown as WEngine);
    await service.equipDisc(first.id, disc('Drive1', 'd1'));
    await service.equipDisc(first.id, disc('Drive2', 'd2'));
    await service.unequipDisc(first.id, 'Drive1');
    await service.unequipWEngine(first.id);
    await service.reorderBuilds([...service.getBuilds()].reverse());
    await service.recalculateAllBuilds();
    await service.importBuildList([{ ...structuredClone(second), id: 'imported', equippedDiscs: {} }], false);
    await service.deleteBuild(second.id);

    const stored: AgentBuild[] = JSON.parse(localStorage.getItem('zzz-optimizer-builds') ?? '[]');
    expect(stored.map((b) => b.id)).toEqual([first.id, 'imported']);
    const updated = stored[0];
    expect(updated.name).toBe('Renamed');
    expect(updated.includeSetBonuses).toBe(false);
    expect(updated.equippedWEngine).toBeUndefined();
    expect(Object.keys(updated.equippedDiscs)).toEqual(['Drive2']);
    expect(updated.enabledDiscs).toEqual({ Drive2: true });
    expect(updated.score).toBe(42);
    expect(service.getBuilds()).toEqual(stored.map((b) => expect.objectContaining({ id: b.id })));
  });

  it('moves updatedAt for an edit, not for the In-Game Stats switches alone (BUG-09)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const build = await service.createBuild(agent as unknown as Agent);
      const editedAt = () => new Date(service.getBuildById(build.id)?.updatedAt ?? 0).toISOString();
      vi.setSystemTime(new Date('2026-02-01T00:00:00Z'));
      await service.updateBuild(build.id, { includeSetBonuses: false, include4pcBonuses: false });
      expect(editedAt()).toBe('2026-01-01T00:00:00.000Z');
      await service.updateBuild(build.id, { mindscapeLevel: 3 });
      expect(editedAt()).toBe('2026-02-01T00:00:00.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('emits a new array and a new build object on every change, and keeps untouched builds', async () => {
    const emitted: AgentBuild[][] = [];
    service.builds$.subscribe((b) => emitted.push(b));
    const a = await service.createBuild(agent as unknown as Agent);
    const b = await service.createBuild(agent as unknown as Agent);
    await service.updateBuild(a.id, { name: 'A2' });

    const [afterB, afterUpdate] = emitted.slice(-2);
    expect(afterUpdate).not.toBe(afterB);
    expect(afterUpdate[0]).not.toBe(afterB[0]);
    expect(afterUpdate[1]).toBe(afterB[1]);
    expect(afterUpdate[1].id).toBe(b.id);
  });

  it('keeps both changes when two updates of one build overlap', async () => {
    const build = await service.createBuild(agent as unknown as Agent);

    // Not awaited one by one, as the mindscape buttons and quick toggles call it
    await Promise.all([
      service.updateBuild(build.id, { includeSetBonuses: false }),
      service.updateBuild(build.id, { include4pcBonuses: false }),
    ]);

    const stored: AgentBuild[] = JSON.parse(localStorage.getItem('zzz-optimizer-builds') ?? '[]');
    expect(stored[0].includeSetBonuses).toBe(false);
    expect(stored[0].include4pcBonuses).toBe(false);
    expect(service.getBuildById(build.id)).toEqual(
      expect.objectContaining({ includeSetBonuses: false, include4pcBonuses: false }),
    );
  });

  it('resets only the builds whose active plan is gone, and saves nothing when none is (BUG-30)', async () => {
    const a = await service.createBuild(agent as unknown as Agent);
    await service.updateBuild(a.id, { activeUpgradePlanId: 'plan-kept' });
    const b = await service.createBuild(agent as unknown as Agent);
    await service.updateBuild(b.id, { activeUpgradePlanId: 'plan-gone' });
    const c = await service.createBuild(agent as unknown as Agent);
    service.selectBuild(service.getBuildById(b.id) ?? null);
    const selected: (AgentBuild | null)[] = [];
    service.selectedBuild$.subscribe((s) => selected.push(s));
    const before = service.getBuilds();

    await service.clearMissingPlanLinks(new Set(['plan-kept']));

    const after = service.getBuilds();
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[2]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1].activeUpgradePlanId).toBeUndefined();
    expect(after[1].updatedAt).toEqual(before[1].updatedAt);
    expect(selected.at(-1)).toBe(after[1]);
    const stored: AgentBuild[] = JSON.parse(localStorage.getItem('zzz-optimizer-builds') ?? '[]');
    expect(stored.map((s) => s.activeUpgradePlanId)).toEqual(['plan-kept', undefined, undefined]);
    expect([a.id, b.id, c.id]).toEqual(stored.map((s) => s.id));

    localStorage.removeItem('zzz-optimizer-builds');
    await service.clearMissingPlanLinks(new Set(['plan-kept']));
    expect(service.getBuilds()).toBe(after);
    expect(localStorage.getItem('zzz-optimizer-builds')).toBeNull();
  });
});

// Ported from trunk 7.1.22 (Jasmine) and adapted to the reworked disc-uid storage: builds link
// discs by uid, the inventory disc is used wherever builds are, and storage keeps a disc copy
// only for a slot whose disc is not in the inventory.
const STORAGE_KEY = 'zzz-optimizer-builds';

function invDisc(overrides: Partial<Disc> = {}): Disc {
  return {
    uid: 'disc-1',
    slot: 'Drive1' as DiscSlot,
    set: 'Woodpecker Electro',
    rarity: 'S',
    level: 15,
    mainStat: { type: 'HP' as MainStatType, value: 2200 },
    subStats: [{ type: 'CRIT_Rate' as SubStatType, value: 9.6 }],
    lock: false,
    ...overrides,
  };
}

function storedBuild(overrides: Partial<AgentBuild> = {}): AgentBuild {
  return {
    id: 'build-1',
    agentId: '1601',
    name: 'Sunbringer',
    element: 'Fire',
    specialty: 'Armorer',
    level: 60,
    mindscapeLevel: 0,
    wEngineRefinement: 1,
    equippedDiscs: {},
    calculatedStats: {},
    score: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    includeWEngineBonuses: true,
    includeMindscapeBonuses: true,
    includePassiveBonuses: true,
    ...overrides,
  } as AgentBuild; // calculatedStats is not read by these specs
}

describe('disc-uid helpers', () => {
  const index = (...discs: Disc[]) => new Map(discs.map((d) => [d.uid, d]));

  it('derives the uid map of a build saved before 7.1.22 from its disc copies', () => {
    const build = storedBuild({ equippedDiscs: { Drive1: invDisc({ uid: 'legacy-1' }) } });
    expect(equippedDiscUidsOf(build)).toEqual({ Drive1: 'legacy-1' });
  });

  it('resolves equipped discs from the inventory, not the stored copy', () => {
    const stale = invDisc({ uid: 'abc', subStats: [] });
    const current = invDisc({ uid: 'abc', subStats: [{ type: 'HP' as SubStatType, value: 112 }] });
    const build = storedBuild({ equippedDiscUids: { Drive1: 'abc' }, equippedDiscs: { Drive1: stale } });

    const resolved = resolveBuildDiscs(build, index(current));

    expect(resolved.equippedDiscs['Drive1']).toBe(current);
    expect(build.equippedDiscs['Drive1']).toBe(stale);
  });

  it('keeps the embedded disc when it is missing from the inventory', () => {
    const orphan = invDisc({ uid: 'gone' });
    const build = storedBuild({ equippedDiscUids: { Drive1: 'gone' }, equippedDiscs: { Drive1: orphan } });

    expect(resolveBuildDiscs(build, index()).equippedDiscs['Drive1']).toBe(orphan);
  });

  it('fills a slot stored by uid only, and returns the same build when nothing changes', () => {
    const disc = invDisc({ uid: 'abc' });
    const uidOnly = storedBuild({ equippedDiscUids: { Drive1: 'abc' }, equippedDiscs: {} });

    const resolved = resolveBuildDiscs(uidOnly, index(disc));

    expect(resolved.equippedDiscs).toEqual({ Drive1: disc });
    expect(resolveBuildDiscs(resolved, index(disc))).toBe(resolved);
  });

  it('stores a disc copy only for a slot whose disc is not in the inventory', () => {
    const kept = invDisc({ uid: 'kept', slot: 'Drive1' as DiscSlot });
    const gone = invDisc({ uid: 'gone', slot: 'Drive2' as DiscSlot });
    const build = storedBuild({ equippedDiscs: { Drive1: kept, Drive2: gone } });

    const stored = toStoredBuild(build, index(kept));

    expect(stored.equippedDiscUids).toEqual({ Drive1: 'kept', Drive2: 'gone' });
    expect(stored.equippedDiscs).toEqual({ Drive2: gone });
  });

  it('keeps every copy when the inventory is not known', () => {
    const disc = invDisc({ uid: 'abc' });
    const stored = toStoredBuild(storedBuild({ equippedDiscs: { Drive1: disc } }), undefined);

    expect(stored.equippedDiscs).toEqual({ Drive1: disc });
    expect(stored.equippedDiscUids).toEqual({ Drive1: 'abc' });
  });

  it('strips substats saved without a stat type, and leaves a clean build untouched', () => {
    const corrupt = storedBuild({
      equippedDiscs: {
        Drive1: invDisc({
          subStats: [
            { type: 'CRIT_Rate' as SubStatType, value: 9.6 },
            { type: '' as SubStatType, value: 112 },
          ],
        }),
      },
    });
    normalizeStoredBuild(corrupt);
    expect(corrupt.equippedDiscs['Drive1'].subStats).toEqual([{ type: 'CRIT_Rate', value: 9.6 }]);

    const clean = deepFreeze(storedBuild({ enabledDiscs: { Drive1: true }, equippedDiscs: { Drive1: invDisc() } }));
    expect(() => normalizeStoredBuild(clean)).not.toThrow();
  });
});

describe('BuildService disc persistence', () => {
  let inventory: Map<string, Disc>;
  let ratedDiscs: Record<string, Disc>[];
  let discStub: { whenLoaded: Mock; getDiscIndex: Mock };

  function makeService(): BuildService {
    const agent = { id: '1601', name: 'Sunbringer', element: 'Fire', specialty: 'Armorer', lvl60Stats: {} };
    TestBed.configureTestingModule({
      providers: [
        { provide: DbService, useValue: { getAgent: async () => agent } },
        {
          provide: StatCalculatorService,
          useValue: {
            ensureDataLoaded: async () => undefined,
            clearCache: () => undefined,
            calculateFinalStats: (_a: unknown, _l: unknown, _w: unknown, discs: Record<string, Disc>) => {
              ratedDiscs.push(discs);
              return {};
            },
          },
        },
        {
          provide: ScoringService,
          useValue: { ensureDataLoaded: async () => undefined, calculateCompositeBuildScore: () => ({ score: 1 }) },
        },
        { provide: NotificationService, useValue: { error: () => undefined } },
        { provide: DiscService, useValue: discStub },
      ],
    });
    return TestBed.inject(BuildService);
  }

  const written = (): AgentBuild[] => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    localStorage.clear();
    inventory = new Map();
    ratedDiscs = [];
    discStub = { whenLoaded: vi.fn(async () => undefined), getDiscIndex: vi.fn(() => inventory) };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  describe('reloading', () => {
    it('reports success when builds load', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([storedBuild()]));
      const service = makeService();

      expect(await service.loadBuilds()).toBe(true);
      expect(service.getBuilds().map((b) => b.id)).toEqual(['build-1']);
    });

    it('reports failure when stored builds cannot be read', async () => {
      const service = makeService();
      localStorage.setItem(STORAGE_KEY, '{ not json');

      expect(await service.loadBuilds()).toBe(false);
    });

    it('keeps the builds on screen when a reload fails', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([storedBuild()]));
      const service = makeService();
      await service.loadBuilds();
      let current: AgentBuild[] = [];
      service.builds$.subscribe((b) => (current = b));

      localStorage.setItem(STORAGE_KEY, '{ not json');
      expect(await service.loadBuilds()).toBe(false);

      expect(current.map((b) => b.id)).toEqual(['build-1']);
    });

    it('starts with no builds when storage cannot be read at startup', async () => {
      localStorage.setItem(STORAGE_KEY, '{ not json');
      const service = makeService();
      await service.loadBuilds();

      expect(service.getBuilds()).toEqual([]);
    });
  });

  describe('loading', () => {
    it('loads builds from 7.1.22 (uids and copies) and from dev (copies only) without a migration write', async () => {
      const disc = invDisc({ uid: 'abc' });
      const both = [
        storedBuild({
          id: 'trunk',
          enabledDiscs: { Drive1: true },
          equippedDiscUids: { Drive1: 'abc' },
          equippedDiscs: { Drive1: disc },
        }),
        storedBuild({ id: 'dev', enabledDiscs: { Drive1: true }, equippedDiscs: { Drive1: disc } }),
      ];
      const text = JSON.stringify(both);
      localStorage.setItem(STORAGE_KEY, text);

      const service = makeService();
      await service.loadBuilds();

      expect(localStorage.getItem(STORAGE_KEY)).toBe(text);
      expect(service.getBuilds().map((b) => Object.keys(b.equippedDiscs))).toEqual([['Drive1'], ['Drive1']]);
    });

    it('strips substats saved without a stat type and saves the repair', async () => {
      const corrupt = invDisc({
        uid: 'abc',
        subStats: [
          { type: 'CRIT_Rate' as SubStatType, value: 9.6 },
          { type: '' as SubStatType, value: 112 },
        ],
      });
      localStorage.setItem(STORAGE_KEY, JSON.stringify([storedBuild({ equippedDiscs: { Drive1: corrupt } })]));

      const service = makeService();
      await service.loadBuilds();

      expect(service.getBuildById('build-1')?.equippedDiscs['Drive1'].subStats.length).toBe(1);
      expect(written()[0].equippedDiscs['Drive1'].subStats.length).toBe(1);
    });

    it('does not load the disc inventory', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([storedBuild()]));
      const service = makeService();
      await service.loadBuilds();

      expect(discStub.whenLoaded).not.toHaveBeenCalled();
      expect(discStub.getDiscIndex).not.toHaveBeenCalled();
    });
  });

  describe('saving and rating', () => {
    it('rates the inventory disc, keeps the uid, and stores no copy of a disc the inventory has', async () => {
      const stale = invDisc({ uid: 'abc', level: 9 });
      const current = invDisc({ uid: 'abc', level: 15 });
      inventory.set('abc', current);
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify([storedBuild({ enabledDiscs: { Drive1: true }, equippedDiscs: { Drive1: stale } })]),
      );
      const service = makeService();
      await service.loadBuilds();

      await service.updateBuild('build-1', { mindscapeLevel: 2 });

      expect(ratedDiscs.at(-1)?.['Drive1']).toBe(current);
      expect(written()[0].equippedDiscUids).toEqual({ Drive1: 'abc' });
      expect(written()[0].equippedDiscs).toEqual({});
    });

    it('keeps a copy of a disc the inventory lacks', async () => {
      const orphan = invDisc({ uid: 'gone' });
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify([storedBuild({ enabledDiscs: { Drive1: true }, equippedDiscs: { Drive1: orphan } })]),
      );
      const service = makeService();
      await service.loadBuilds();

      await service.updateBuild('build-1', { mindscapeLevel: 2 });

      expect(written()[0].equippedDiscs['Drive1'].uid).toBe('gone');
    });

    it('links the new discs when equipped discs are replaced', async () => {
      const service = makeService();
      await service.loadBuilds();
      const build = await service.createBuild({
        id: '1601',
        name: 'Sunbringer',
        element: 'Fire',
        specialty: 'Armorer',
        lvl60Stats: {},
      } as unknown as Agent);
      const disc = invDisc({ uid: 'new' });
      inventory.set('new', disc);

      await service.equipDisc(build.id, disc);

      expect(service.getBuildById(build.id)?.equippedDiscUids).toEqual({ Drive1: 'new' });
      expect(written()[0].equippedDiscUids).toEqual({ Drive1: 'new' });
    });

    it('keeps uid-only slots when another disc is equipped or unequipped', async () => {
      inventory.set('abc', invDisc({ uid: 'abc' }));
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify([
          storedBuild({ enabledDiscs: { Drive1: true }, equippedDiscs: {}, equippedDiscUids: { Drive1: 'abc' } }),
        ]),
      );
      const service = makeService();
      await service.loadBuilds();
      const second = invDisc({ uid: 'two', slot: 'Drive2' as DiscSlot });
      inventory.set('two', second);

      await service.equipDisc('build-1', second);
      expect(written()[0].equippedDiscUids).toEqual({ Drive1: 'abc', Drive2: 'two' });

      await service.unequipDisc('build-1', 'Drive2');
      expect(written()[0].equippedDiscUids).toEqual({ Drive1: 'abc' });
    });
  });
});
