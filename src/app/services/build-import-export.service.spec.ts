import type { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstValueFrom, of } from 'rxjs';
import type { DiscSlot } from '../models/agent.model';
import type { Disc, MainStatType, SubStatType } from '../models/disc.model';
import type { DiscLoadout } from '../models/disc-loadout.model';
import { BuildImportExportService } from './build-import-export.service';
import { BuildService } from './build.service';
import { DiscLoadoutService } from './disc-loadout.service';
import { DataFileService } from './data-file.service';
import { DbService, type ShareCustomization } from './db.service';
import { NotificationService } from './notification.service';
import { ScoringService } from './scoring.service';
import { StatCalculatorService } from './stat-calculator.service';

// Legacy import through the real Data Manager import path (BUG-08, slice 4.1). jsdom has no
// IndexedDB, so DbService is replaced by an in-memory stand-in for the calls the import makes.
// The builds' agent is not in the stand-in, so recalculation keeps their stored stats (as the
// app does for an unknown agent) and no stat or scoring service is needed.
const LEGACY_V1 = readFileSync(join(process.cwd(), 'test-data', 'synthetic', 'legacy', 'v1-pen-ratio.json'), 'utf8');

function fakeDb(seedDiscs: Disc[] = []) {
  const discs = new Map<string, Disc>(seedDiscs.map((d) => [d.uid, d]));
  const shareCustomizations = new Map<string, ShareCustomization>();
  const table = <T>(map: Map<string, T>, key: (item: T) => string) => ({
    clear: async () => map.clear(),
    bulkPut: async (items: T[]) => {
      for (const item of items) {
        map.set(key(item), item);
      }
    },
  });
  return {
    discs: table(discs, (d) => d.uid),
    shareCustomizations: table(shareCustomizations, (c) => c.agentId),
    transaction: (_mode: string, _tables: unknown[], scope: () => unknown) => Promise.resolve(scope()),
    getAllDiscs: async () => [...discs.values()],
    getAllShareCustomizations: async () => [...shareCustomizations.values()],
    getAgent: async () => undefined,
    stored: { discs, shareCustomizations },
  };
}

function createService(seedDiscs: Disc[] = []) {
  const db = fakeDb(seedDiscs);
  // The stand-ins cover only what these import paths call; the real build, disc, loadout, and plan services run.
  const notifications = { error: () => undefined, warning: () => undefined };
  const http = { get: () => of({ agents: {} }) } as unknown as HttpClient;
  TestBed.configureTestingModule({
    providers: [
      { provide: DbService, useValue: db },
      { provide: NotificationService, useValue: notifications },
      { provide: StatCalculatorService, useValue: {} },
      { provide: ScoringService, useValue: {} },
      { provide: DataFileService, useValue: new DataFileService(http) },
    ],
  });
  return { db, service: TestBed.inject(BuildImportExportService) };
}

describe('BuildImportExportService legacy import', () => {
  beforeEach(() => localStorage.clear());

  it('imports a 1.0 export and stores the builds normalized (Pen_Ratio to PEN_Ratio)', async () => {
    const { db, service } = createService();

    const result = await service.importBuilds(LEGACY_V1, false);

    expect(result.success).toBe(true);
    expect(result.message).toBe('Successfully imported 1 builds, 1 discs (migrated from version 1.0)');
    const [build] = JSON.parse(localStorage.getItem('zzz-optimizer-builds') ?? '[]');
    expect(build.id).toBe('build_legacy_v1');
    expect(build.equippedDiscs.Drive5.mainStat.type).toBe('PEN_Ratio');
    expect(build.wEngineRefinement).toBe(1);
    expect(build.includeWEngineBonuses).toBe(true);
    expect(build.includeMindscapeBonuses).toBe(true);
    expect(build.includePassiveBonuses).toBe(true);
    expect(build.enabledDiscs).toEqual({ Drive5: true });
    expect(db.stored.discs.has('legacy-v1-drive5')).toBe(true);
    // A file without loadouts leaves the loadout list as it was (nothing to write in merge mode)
    expect(JSON.parse(localStorage.getItem('zzz-optimizer-disc-loadouts') ?? '[]')).toEqual([]);
  });

  it('keeps current plans and share customizations when Replace imports a file without them', async () => {
    const plan = { id: 'plan_keep', name: 'Keep', agentId: '1011' };
    localStorage.setItem('zzz-optimizer-upgrade-plans', JSON.stringify([plan]));
    const { db, service } = createService();
    db.stored.shareCustomizations.set('1011', { agentId: '1011', accentColor: '#123456' });

    const result = await service.importBuilds(LEGACY_V1, true);

    expect(result.success).toBe(true);
    expect(
      JSON.parse(localStorage.getItem('zzz-optimizer-upgrade-plans') ?? '[]').map((p: { id: string }) => p.id),
    ).toEqual(['plan_keep']);
    expect(db.stored.shareCustomizations.get('1011')?.accentColor).toBe('#123456');
  });
});

// Ported from trunk 7.1.20-7.1.22 (Jasmine) onto the real services above: export 3.2 with a checksum,
// shared loadouts capped at 50, and loadout validation without agentId.
const LOADOUT_KEY = 'zzz-optimizer-disc-loadouts';

function disc(overrides: Partial<Disc> = {}): Disc {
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

function build(): Record<string, unknown> {
  return { id: 'build-1', agentId: '1601', name: 'Test', equippedDiscs: {} };
}

function loadout(id: string, overrides: Record<string, unknown> = {}): DiscLoadout {
  return {
    id,
    name: `Loadout ${id}`,
    equippedDiscs: { Drive1: disc() },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as unknown as DiscLoadout; // Dates as an export file holds them, strings
}

/** A file as an older (pre-3.1) version of the app would have written it. */
function oldExport(version: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      version,
      exportDate: '2026-01-01T00:00:00.000Z',
      builds: [build()],
      discs: [disc()],
      loadouts: [loadout('old', { agentId: '1601' })],
      ...overrides,
    },
    null,
    2,
  );
}

/** The private checksum, to write a file as trunk 7.1.20-7.1.22 (export 3.1) did. */
interface WithChecksum {
  computeChecksum(payload: object): string;
}

describe('BuildImportExportService export 3.2, checksum, and loadouts', () => {
  let service: BuildImportExportService;
  let db: ReturnType<typeof fakeDb>;
  let loadouts: DiscLoadoutService;
  const storageError = () => Object.assign(new Error('Storage full'), { name: 'QuotaExceededError' });

  beforeEach(() => {
    localStorage.clear();
    ({ db, service } = createService([disc()]));
    loadouts = TestBed.inject(DiscLoadoutService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  async function exportWithLoadouts(count: number): Promise<string> {
    loadouts.importLoadoutList(
      Array.from({ length: count }, (_, i) => loadout(`e${i}`)),
      false,
    );
    return service.exportBuilds();
  }

  describe('checksum', () => {
    it('writes version 3.2 and a checksum', async () => {
      const data = JSON.parse(await service.exportBuilds());

      expect(data.version).toBe('3.2');
      expect(typeof data.checksum).toBe('string');
      expect(data.checksum.length).toBeGreaterThan(0);
    });

    it('imports its own export unchanged', async () => {
      const file = await exportWithLoadouts(2);

      const result = await service.importBuilds(file, true);

      expect(result.success).toBe(true);
      expect(result.loadoutsImported).toBe(2);
    });

    it('refuses an export with a loadout name edited, and writes nothing', async () => {
      const file = await exportWithLoadouts(1);
      const edited = file.replace('"Loadout e0"', '"Loadout e0 edited"');
      expect(edited).not.toBe(file);
      const storedLoadouts = localStorage.getItem(LOADOUT_KEY);

      const result = await service.importBuilds(edited, true);

      expect(result.success).toBe(false);
      expect(result.message).toContain('changed after it was exported');
      expect(localStorage.getItem(LOADOUT_KEY)).toBe(storedLoadouts);
      expect([...db.stored.discs.keys()]).toEqual(['disc-1']);
    });

    it('refuses an export with a stat value edited', async () => {
      const file = await service.exportBuilds();
      const edited = file.replace('2200', '9999');
      expect(edited).not.toBe(file);

      const result = await service.importBuilds(edited);

      expect(result.success).toBe(false);
    });

    it('refuses a 3.2 export with its checksum removed', async () => {
      const data = JSON.parse(await service.exportBuilds());
      delete data.checksum;

      const result = await service.importBuilds(JSON.stringify(data));

      expect(result.success).toBe(false);
      expect(result.message).toContain('changed after it was exported');
    });

    it("does not depend on the file's formatting", async () => {
      const compact = JSON.stringify(JSON.parse(await service.exportBuilds()));

      const result = await service.importBuilds(compact);

      expect(result.success).toBe(true);
    });
  });

  describe('older exports', () => {
    for (const version of ['1.0', '2.0', '3.0']) {
      it(`imports a ${version} file with no checksum`, async () => {
        const result = await service.importBuilds(oldExport(version), true);

        expect(result.success).toBe(true);
        expect(result.buildsImported).toBe(1);
        expect(result.discsImported).toBe(1);
      });
    }

    it('imports a trunk 3.1 file (checksum, shared loadouts, builds linked by disc uid)', async () => {
      const payload = {
        version: '3.1',
        exportDate: '2026-12-01T00:00:00.000Z',
        builds: [{ ...build(), equippedDiscUids: { Drive1: 'disc-1' }, equippedDiscs: { Drive1: disc() } }],
        discs: [disc()],
        loadouts: [loadout('shared')],
      };
      const checksum = (service as unknown as WithChecksum).computeChecksum(payload);

      const result = await service.importBuilds(JSON.stringify({ ...payload, checksum }), true);

      expect(result.success).toBe(true);
      expect(result.message).toContain('(migrated from version 3.1)');
      expect(loadouts.getAllLoadouts().map((l) => l.id)).toEqual(['shared']);
    });

    it('imports loadouts that still carry an agentId', async () => {
      const result = await service.importBuilds(oldExport('3.0'), true);

      expect(result.loadoutsImported).toBe(1);
      expect(loadouts.getAllLoadouts().map((l) => l.id)).toEqual(['old']);
    });

    it('refuses a file from a newer version', async () => {
      const result = await service.importBuilds(oldExport('9.0'));

      expect(result.success).toBe(false);
    });
  });

  describe('upgrade plans with a fixed main-stat priority (BUG-26)', () => {
    it('imports a 3.2 backup without Drive 1 HP, Drive 2 ATK and Drive 3 DEF priorities, keeping the rest', async () => {
      const plan = {
        id: 'plan_cells',
        name: 'Cells',
        agentId: '1601',
        description: '',
        setPreferences: { type: '4pc+2pc', preferredSets: [] },
        mainStatPreferences: { Drive4: {}, Drive5: {}, Drive6: {} },
        substatPriorities: {
          Drive1: { HP: 'Essential', 'HP%': 'Nice' },
          Drive2: { ATK: 'Important' },
          Drive3: { DEF: 'Essential', CRIT_Rate: 'Important' },
          Drive4: { HP: 'Nice' },
          Drive5: {},
          Drive6: {},
        },
        customBreakpoints: {},
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      };
      const payload = {
        version: '3.2',
        exportDate: '2026-12-01T00:00:00.000Z',
        builds: [build()],
        discs: [disc()],
        loadouts: [],
        upgradePlans: [plan],
        shareCustomizations: [],
      };
      const checksum = (service as unknown as WithChecksum).computeChecksum(payload);

      const result = await service.importBuilds(JSON.stringify({ ...payload, checksum }), true);

      expect(result.success).toBe(true);
      expect(result.plansImported).toBe(1);
      const [stored] = JSON.parse(localStorage.getItem('zzz-optimizer-upgrade-plans') ?? '[]');
      expect(stored).toEqual({
        ...plan,
        substatPriorities: {
          Drive1: { 'HP%': 'Nice' },
          Drive2: {},
          Drive3: { CRIT_Rate: 'Important' },
          Drive4: { HP: 'Nice' },
          Drive5: {},
          Drive6: {},
        },
      });
    });
  });

  describe('broken files', () => {
    it('refuses text that is not JSON', async () => {
      const result = await service.importBuilds('{ not json');

      expect(result.success).toBe(false);
      expect(result.message).toContain('Import failed');
    });

    const badLoadouts: [string, unknown][] = [
      ['a loadout entry that is null', null],
      ['a loadout whose name is not text', loadout('bad', { name: { evil: true } })],
      ['a loadout whose name is blank', loadout('bad', { name: '   ' })],
      ['a loadout whose discs are a list instead of slots', loadout('bad', { equippedDiscs: [disc()] })],
    ];
    for (const [label, bad] of badLoadouts) {
      it(`refuses ${label}`, async () => {
        const result = await service.importBuilds(oldExport('3.0', { loadouts: [bad] }));

        expect(result.success).toBe(false);
      });
    }

    it('refuses a loadout whose disc is null', async () => {
      const file = oldExport('3.0', { loadouts: [loadout('bad', { equippedDiscs: { Drive1: null } })] });

      const result = await service.importBuilds(file);

      expect(result.success).toBe(false);
      expect(result.message).toContain('invalid disc');
    });

    it('refuses a loadout whose disc has no uid', async () => {
      const { uid: _uid, ...noUid } = disc();
      const file = oldExport('3.0', { loadouts: [loadout('bad', { equippedDiscs: { Drive1: noUid } })] });

      const result = await service.importBuilds(file);

      expect(result.success).toBe(false);
    });

    it('imports a loadout with no createdAt and gives it a valid date', async () => {
      const { createdAt: _createdAt, ...noDate } = loadout('nodate');
      const file = oldExport('3.0', { loadouts: [noDate] });

      const result = await service.importBuilds(file, true);

      expect(result.success).toBe(true);
      const imported = loadouts.getAllLoadouts().find((l) => l.id === 'nodate');
      expect(Number.isNaN(imported?.createdAt.getTime())).toBe(false);
    });
  });

  describe('failed saves', () => {
    beforeEach(() => {
      loadouts.restoreLoadouts([loadout('myLoadout')]);
    });

    it('replace: loadouts that will not save undo the import and restore the old data', async () => {
      const realSetItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string, value: string) => {
        if (key === LOADOUT_KEY && value.includes('"newL"')) throw storageError();
        realSetItem.call(localStorage, key, value);
      });

      const result = await service.importBuilds(
        oldExport('3.0', { discs: [disc({ uid: 'new1' })], loadouts: [loadout('newL')] }),
        true,
      );

      expect(result.success).toBe(false);
      expect(result.message).toContain('Import failed');
      expect(loadouts.getAllLoadouts().map((l) => l.id)).toEqual(['myLoadout']);
      expect(JSON.parse(localStorage.getItem(LOADOUT_KEY) ?? '[]').map((l: { id: string }) => l.id)).toEqual([
        'myLoadout',
      ]);
      expect([...db.stored.discs.keys()]).toEqual(['disc-1']);
    });

    it('replace: a failed import puts back the build you had selected', async () => {
      await service.importBuilds(oldExport('3.0'), true);
      const buildService = TestBed.inject(BuildService);
      buildService.selectBuild(buildService.getBuildById('build-1') ?? null);
      vi.spyOn(loadouts, 'importLoadoutList').mockImplementation(() => {
        throw new Error('Unexpected');
      });

      const result = await service.importBuilds(oldExport('3.0', { builds: [] }), true);

      expect(result.success).toBe(false);
      expect(result.message).toContain('Unexpected');
      const selected = await firstValueFrom(buildService.selectedBuild$);
      expect(selected?.id).toBe('build-1');
      expect(buildService.getBuilds().map((b) => b.id)).toEqual(['build-1']);
    });

    it('merge: loadouts that will not save leave the list as it was', async () => {
      const realSetItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string, value: string) => {
        if (key === LOADOUT_KEY) throw storageError();
        realSetItem.call(localStorage, key, value);
      });

      const result = await service.importBuilds(oldExport('3.0', { loadouts: [loadout('newL')] }));

      expect(result.success).toBe(false);
      expect(loadouts.getAllLoadouts().map((l) => l.id)).toEqual(['myLoadout']);
    });

    it('a restore puts back a loadout list that was already over the cap', async () => {
      loadouts.restoreLoadouts(Array.from({ length: 55 }, (_, i) => loadout(`old${i}`)));
      const realSetItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string, value: string) => {
        if (key === LOADOUT_KEY && value.includes('"newL"')) throw storageError();
        realSetItem.call(localStorage, key, value);
      });

      const result = await service.importBuilds(oldExport('3.0', { loadouts: [loadout('newL')] }), true);

      expect(result.success).toBe(false);
      expect(loadouts.getAllLoadouts().length).toBe(55);
    });
  });

  describe('loadout limit on import', () => {
    it('stops at the limit and says how many were skipped', async () => {
      loadouts.importLoadoutList(
        Array.from({ length: 48 }, (_, i) => loadout(`have${i}`)),
        false,
      );
      const incoming = Array.from({ length: 5 }, (_, i) => loadout(`new${i}`));

      const result = await service.importBuilds(oldExport('3.0', { loadouts: incoming }));

      expect(result.success).toBe(true);
      expect(result.loadoutsImported).toBe(2);
      expect(result.loadoutsSkipped).toBe(3);
      expect(result.message).toContain(', 2 loadouts');
      expect(result.message).toContain('3 loadout(s) skipped');
      expect(loadouts.getAllLoadouts().length).toBe(50);
    });

    it('re-importing your own full export skips nothing', async () => {
      const file = await exportWithLoadouts(50);

      const result = await service.importBuilds(file);

      expect(result.success).toBe(true);
      expect(result.message).not.toContain('skipped');
      expect(loadouts.getAllLoadouts().length).toBe(50);
    });

    it('replace mode keeps the first 50 of a bigger file', async () => {
      const incoming = Array.from({ length: 60 }, (_, i) => loadout(`f${i}`));

      const result = await service.importBuilds(oldExport('3.0', { loadouts: incoming }), true);

      expect(result.loadoutsImported).toBe(50);
      expect(loadouts.getAllLoadouts()[49].id).toBe('f49');
    });
  });
});
