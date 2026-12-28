import { TestBed } from '@angular/core/testing';
import type { UpgradePlan } from '../models/upgrade-plan.model';
import { BuildService } from './build.service';
import { DataFileService } from './data-file.service';
import { NotificationService } from './notification.service';
import { UpgradePlanService } from './upgrade-plan.service';

// BUG-17 (slice 4.6b): every value the service emits is deep-frozen here, so any later in-place write to an
// emitted array or plan throws (ES modules run in strict mode) and the write path's test fails.
// The plan-link reset (BUG-30) is covered in its own block below; elsewhere it has no builds to change.
const noBuilds = { clearMissingPlanLinks: async () => undefined } as unknown as BuildService;

function createService(
  dataFiles: DataFileService,
  notifications: NotificationService,
  builds: BuildService,
): UpgradePlanService {
  TestBed.configureTestingModule({
    providers: [
      { provide: DataFileService, useValue: dataFiles },
      { provide: NotificationService, useValue: notifications },
      { provide: BuildService, useValue: builds },
    ],
  });
  return TestBed.inject(UpgradePlanService);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

describe('UpgradePlanService immutable updates (BUG-17)', () => {
  let service: UpgradePlanService;

  beforeEach(() => {
    localStorage.clear();
    const dataFiles = {
      load: async () => ({ agents: { '1011': { breakpoints: { atk: { min: 1000, optimal: 2000 } } } } }),
    } as unknown as DataFileService;
    const notifications = { error: () => undefined } as unknown as NotificationService;
    service = createService(dataFiles, notifications, noBuilds);
    service.plans$.subscribe(deepFreeze);
    service.selectedPlan$.subscribe(deepFreeze);
  });

  const stored = (): UpgradePlan[] => JSON.parse(localStorage.getItem('zzz-optimizer-upgrade-plans') ?? '[]');

  it('creates, updates, duplicates, imports, and deletes without writing into emitted values', async () => {
    const plan = await service.createPlan('1011', 'First');
    service.selectPlan(plan);
    service.updatePlan(plan.id, {
      name: 'Renamed',
      substatPriorities: { ...plan.substatPriorities, Drive1: { 'ATK%': 'Essential' } },
    });
    const copy = service.duplicatePlan(plan.id);
    service.importPlans(JSON.stringify({ upgradePlans: [{ ...structuredClone(plan), name: 'Imported' }] }));
    service.importPlanList([{ ...structuredClone(plan), id: 'restored', name: 'Restored' }], false);
    service.deletePlan(copy?.id ?? '');

    expect(stored().map((p) => p.name)).toEqual(['Renamed', 'Imported', 'Restored']);
    expect(stored()[0].substatPriorities).toEqual(expect.objectContaining({ Drive1: { 'ATK%': 'Essential' } }));
    expect(stored()[0].customBreakpoints).toEqual({ atk: { min: 1000, optimal: 2000 } });
  });

  it('emits a new array and a new plan object on update, and keeps untouched plans', async () => {
    const emitted: UpgradePlan[][] = [];
    service.plans$.subscribe((p) => emitted.push(p));
    const a = await service.createPlan('1011', 'A');
    await service.createPlan('1011', 'B');
    service.updatePlan(a.id, { name: 'A2' });

    const [afterB, afterUpdate] = emitted.slice(-2);
    expect(afterUpdate).not.toBe(afterB);
    expect(afterUpdate[0]).not.toBe(afterB[0]);
    expect(afterUpdate[0].name).toBe('A2');
    expect(afterUpdate[1]).toBe(afterB[1]);
  });
});

describe('UpgradePlanService plan-editor drafts (slice 4.6b)', () => {
  let service: UpgradePlanService;

  beforeEach(() => {
    localStorage.clear();
    const dataFiles = { load: async () => ({ agents: {} }) } as unknown as DataFileService;
    const notifications = { error: () => undefined } as unknown as NotificationService;
    service = createService(dataFiles, notifications, noBuilds);
    service.plans$.subscribe(deepFreeze);
  });

  it('keeps one draft per plan that never reaches the store or an export', async () => {
    const plan = await service.createPlan('1011', 'Plan');
    const draft = service.getDraft(plan);
    expect(draft).not.toBe(plan);
    draft.substatPriorities = { ...draft.substatPriorities, Drive1: { 'ATK%': 'Essential' } };
    service.markDraftEdited(plan.id);

    expect(service.getDraft(plan)).toBe(draft);
    expect(service.getPlanById(plan.id)?.substatPriorities).toEqual(expect.objectContaining({ Drive1: {} }));
    expect(service.exportPlans()).not.toContain('Essential');
    expect(localStorage.getItem('zzz-optimizer-upgrade-plans')).not.toContain('Essential');
    expect(service.hasUnsavedEdits(plan.id)).toBe(true);
  });

  it('keeps the saved draft with no unsaved edits after a Save', async () => {
    const plan = await service.createPlan('1011', 'Plan');
    const draft = service.getDraft(plan);
    draft.name = 'Saved';
    service.markDraftEdited(plan.id);
    service.updatePlan(plan.id, structuredClone(draft));
    service.markDraftSaved(draft);

    expect(service.hasUnsavedEdits(plan.id)).toBe(false);
    expect(service.getDraft(plan)).toBe(draft);
    expect(service.getPlanById(plan.id)?.name).toBe('Saved');
  });

  it('drops a draft once the stored plan changes, or is deleted, restored over, or cleared', async () => {
    const a = await service.createPlan('1011', 'A');
    const b = await service.createPlan('1011', 'B');
    const c = await service.createPlan('1011', 'C');
    const draftA = service.getDraft(a);
    service.markDraftEdited(a.id);
    service.updatePlan(a.id, { name: 'A from elsewhere' });
    expect(service.hasUnsavedEdits(a.id)).toBe(false);
    expect(service.getDraft(a)).not.toBe(draftA);
    expect(service.getDraft(a).name).toBe('A from elsewhere');

    const draftB = service.getDraft(b);
    service.importPlanList([{ ...structuredClone(b), name: 'B restored' }], false);
    expect(service.getDraft(b)).not.toBe(draftB);
    expect(service.getDraft(b).name).toBe('B restored');

    service.getDraft(c);
    service.markDraftEdited(c.id);
    service.deletePlan(c.id);
    expect(service.hasUnsavedEdits(c.id)).toBe(false);

    service.getDraft(a);
    service.markDraftEdited(a.id);
    service.clearAllPlans();
    expect(service.hasUnsavedEdits(a.id)).toBe(false);
  });

  it('keeps the drafts of other plans through a merge import', async () => {
    const plan = await service.createPlan('1011', 'Plan');
    const draft = service.getDraft(plan);
    service.markDraftEdited(plan.id);
    service.importPlans(JSON.stringify({ upgradePlans: [{ ...structuredClone(plan), name: 'Imported' }] }));
    expect(service.getDraft(plan)).toBe(draft);
    expect(service.hasUnsavedEdits(plan.id)).toBe(true);
  });

  it('returns the last selected plan as stored now, or nothing once it is deleted', async () => {
    const plan = await service.createPlan('1011', 'Plan');
    service.selectPlan(plan);
    service.importPlanList([{ ...structuredClone(plan), name: 'Restored' }], false);
    expect(service.getSelectedStoredPlan()?.name).toBe('Restored');
    service.deletePlan(plan.id);
    expect(service.getSelectedStoredPlan()).toBeUndefined();
  });
});

describe('UpgradePlanService resets builds of removed plans (BUG-30)', () => {
  let service: UpgradePlanService;
  let calls: string[][];

  beforeEach(() => {
    localStorage.clear();
    calls = [];
    const dataFiles = { load: async () => ({ agents: {} }) } as unknown as DataFileService;
    const notifications = { error: () => undefined } as unknown as NotificationService;
    const builds = {
      clearMissingPlanLinks: async (ids: ReadonlySet<string>) => {
        calls.push([...ids]);
      },
    } as unknown as BuildService; // only the reset is called
    service = createService(dataFiles, notifications, builds);
  });

  it('passes the remaining plan IDs after a delete, a replace restore, and a clear', async () => {
    const a = await service.createPlan('1011', 'A');
    const b = await service.createPlan('1011', 'B');
    service.deletePlan(a.id);
    service.importPlanList([{ ...structuredClone(b), id: 'restored' }], true);
    service.clearAllPlans();
    expect(calls).toEqual([[b.id], ['restored'], []]);
  });

  it('leaves builds alone on a create, an update, a duplicate, and a merge import', async () => {
    const a = await service.createPlan('1011', 'A');
    service.updatePlan(a.id, { name: 'A2' });
    service.duplicatePlan(a.id);
    service.importPlans(JSON.stringify({ upgradePlans: [structuredClone(a)] }));
    service.importPlanList([{ ...structuredClone(a), id: 'merged' }], false);
    expect(calls).toEqual([]);
  });

  it('keeps every link while a backup of unreadable plans exists', async () => {
    const a = await service.createPlan('1011', 'A');
    localStorage.setItem('zzz-optimizer-upgrade-plans-backup', '[{"id":"lost"');
    service.deletePlan(a.id);
    service.clearAllPlans();
    expect(calls).toEqual([]);
  });
});

describe('UpgradePlanService removes the fixed main-stat cells (BUG-26)', () => {
  const KEY = 'zzz-optimizer-upgrade-plans';
  // A plan as stored or exported: dates as JSON text
  const base = {
    agentId: '1011',
    description: '',
    setPreferences: { type: '4pc+2pc', preferredSets: ['Woodpecker Electro'] },
    mainStatPreferences: { Drive4: { 'ATK%': 'Acceptable' }, Drive5: {}, Drive6: {} },
    customBreakpoints: { atk: { min: 1000, optimal: 2000 } },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  };
  const cleanPriorities = {
    Drive1: { 'HP%': 'Nice', CRIT_Rate: 'Important' },
    Drive2: {},
    Drive3: { PEN: 'Nice' },
    Drive4: { HP: 'Essential' },
    Drive5: {},
    Drive6: {},
  };
  const withCells = {
    id: 'plan_cells',
    name: 'Cells',
    ...base,
    substatPriorities: {
      Drive1: { 'HP%': 'Nice', HP: 'Essential', CRIT_Rate: 'Important' },
      Drive2: { ATK: 'Ignore' },
      Drive3: { DEF: 'Important', PEN: 'Nice' },
      Drive4: { HP: 'Essential' },
      Drive5: {},
      Drive6: {},
    },
  };
  const cleared = { ...withCells, substatPriorities: cleanPriorities };
  const without = { id: 'plan_none', name: 'None', ...base, substatPriorities: cleanPriorities };

  const stored = (): unknown[] => JSON.parse(localStorage.getItem(KEY) ?? '[]');
  const create = () => {
    const dataFiles = { load: async () => ({ agents: {} }) } as unknown as DataFileService;
    const notifications = { error: vi.fn(), warning: vi.fn(), success: vi.fn() };
    const service = createService(dataFiles, notifications as unknown as NotificationService, noBuilds);
    service.plans$.subscribe(deepFreeze);
    return { service, notifications };
  };

  beforeEach(() => localStorage.clear());

  it('removes the cells from stored plans when they load, and stores the result', () => {
    localStorage.setItem(KEY, JSON.stringify([withCells, without]));
    const { service } = create();

    expect(service.getPlans()).toEqual([cleared, without]);
    expect(localStorage.getItem(KEY)).toBe(JSON.stringify([cleared, without]));
  });

  it('never rewrites stored plans that have none of the cells', () => {
    // Indented, which the app never writes: any rewrite would show
    const raw = JSON.stringify([without, { id: 'plan_bare', name: 'Bare', agentId: '1011' }], null, 2);
    localStorage.setItem(KEY, raw);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    try {
      const { service } = create();
      expect(service.getPlans()).toEqual(JSON.parse(raw));
      expect(setItem).not.toHaveBeenCalled();
      expect(localStorage.getItem(KEY)).toBe(raw);
    } finally {
      setItem.mockRestore();
    }
  });

  it('keeps the cleaned plans in memory when the stored copy cannot be written, and stores them at the next save', async () => {
    localStorage.setItem(KEY, JSON.stringify([withCells]));
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw Object.assign(new Error('Storage full'), { name: 'QuotaExceededError' });
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let service: UpgradePlanService;
    try {
      ({ service } = create());
      expect(setItem).toHaveBeenCalledWith(KEY, JSON.stringify([cleared]));
      expect(error).toHaveBeenCalledTimes(1);
      expect(service.getPlans()).toEqual([cleared]);
    } finally {
      setItem.mockRestore();
      error.mockRestore();
    }
    expect(stored()).toEqual([withCells]);
    await service.createPlan('1011', 'Next');
    expect(stored()[0]).toEqual(cleared);
  });

  it('cleans the plans among malformed stored entries and leaves those entries as they are', () => {
    const entries = [null, 'text', { id: 'plan_bare', name: 'Bare', agentId: '1011' }, withCells];
    localStorage.setItem(KEY, JSON.stringify(entries));
    const { service } = create();
    expect(service.getPlans()).toEqual([null, 'text', entries[2], cleared]);
    expect(stored()).toEqual([null, 'text', entries[2], cleared]);
  });

  it('removes the cells from an Upgrade Plans import of an old export file', () => {
    const { service } = create();
    const oldFile = JSON.stringify(
      { version: '1.0', exportDate: '2025-06-01T00:00:00.000Z', upgradePlans: [withCells, without] },
      null,
      2,
    );

    expect(service.importPlans(oldFile)).toBe(2);

    const [first, second] = stored() as (typeof withCells)[];
    expect(first.substatPriorities).toEqual(cleanPriorities);
    expect(second.substatPriorities).toEqual(cleanPriorities);
    // New IDs as before; everything else as in the file
    expect({ ...first, id: cleared.id }).toEqual(cleared);
    expect({ ...second, id: without.id }).toEqual(without);
  });

  it('removes the cells from a Data Manager restore, merged and replacing', () => {
    const { service } = create();
    service.importPlanList([structuredClone(withCells)] as unknown as UpgradePlan[], false);
    expect(stored()).toEqual([cleared]);

    service.importPlanList(
      [{ ...structuredClone(withCells), id: 'plan_r' }, structuredClone(without)] as unknown as UpgradePlan[],
      true,
    );
    expect(stored()).toEqual([{ ...cleared, id: 'plan_r' }, without]);
  });

  it('does not store the cells through updatePlan, and emits the stored plan as the selected one', async () => {
    const { service } = create();
    const plan = await service.createPlan('1011', 'Plan');
    service.selectPlan(plan);
    const selected: (UpgradePlan | null)[] = [];
    service.selectedPlan$.subscribe((p) => selected.push(p));
    service.updatePlan(plan.id, {
      substatPriorities: structuredClone(withCells.substatPriorities) as UpgradePlan['substatPriorities'],
    });
    expect(service.getPlanById(plan.id)?.substatPriorities).toEqual(cleanPriorities);
    expect((stored() as UpgradePlan[])[0].substatPriorities).toEqual(cleanPriorities);
    expect(selected.at(-1)).toBe(service.getPlanById(plan.id));
  });

  it('keeps every other plan object as it is when it saves', async () => {
    const { service } = create();
    const a = await service.createPlan('1011', 'A');
    const b = await service.createPlan('1011', 'B');
    const before = service.getPlans();
    service.updatePlan(a.id, { name: 'A2' });
    expect(service.getPlans()[1]).toBe(before[1]);
    expect(service.getPlanById(b.id)).toBe(before[1]);
  });
});
