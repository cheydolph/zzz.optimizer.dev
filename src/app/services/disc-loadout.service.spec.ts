import { TestBed } from '@angular/core/testing';
import type { DiscSlot } from '../models/agent.model';
import type { DiscLoadout } from '../models/disc-loadout.model';
import type { Disc, MainStatType, SubStatType } from '../models/disc.model';
import { DiscLoadoutService } from './disc-loadout.service';
import { NotificationService } from './notification.service';

/**
 * Loadouts are one shared list, usable on any agent, capped at MAX_LOADOUTS.
 * A list already over the cap (from before it existed) is kept as is; only
 * new loadouts are refused.
 */

const STORAGE_KEY = 'zzz-optimizer-disc-loadouts';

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

function loadout(id: string, overrides: Partial<DiscLoadout> = {}): DiscLoadout {
  return {
    id,
    name: `Loadout ${id}`,
    equippedDiscs: { Drive1: disc() },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function seed(loadouts: unknown[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(loadouts));
}

function createService(): DiscLoadoutService {
  TestBed.configureTestingModule({
    providers: [{ provide: NotificationService, useValue: { error: () => undefined } }],
  });
  return TestBed.inject(DiscLoadoutService);
}

function many(count: number, prefix = 'l'): DiscLoadout[] {
  return Array.from({ length: count }, (_, i) => loadout(`${prefix}${i}`));
}

describe('DiscLoadoutService', () => {
  beforeEach(() => localStorage.removeItem(STORAGE_KEY));
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(STORAGE_KEY);
  });

  describe('shared list', () => {
    it('saves a loadout without tying it to an agent', () => {
      const service = createService();
      const saved = service.saveLoadout('Crit DPS', { Drive1: disc() });

      expect(saved).not.toBeNull();
      expect(saved!.agentId).toBeUndefined();
      expect(service.getAllLoadouts().length).toBe(1);
    });

    it('persists saved loadouts across a reload', () => {
      createService().saveLoadout('Crit DPS', { Drive1: disc() });
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!);

      expect(stored.length).toBe(1);
      expect(stored[0].name).toBe('Crit DPS');
    });

    it('loads old per-agent loadouts from every agent into one list', () => {
      seed([loadout('a', { agentId: 'ellen' }), loadout('b', { agentId: 'miyabi' }), loadout('c')]);
      const service = createService();

      expect(service.getAllLoadouts().map((l) => l.id)).toEqual(['a', 'b', 'c']);
    });

    it('rejects a blank name', () => {
      const service = createService();

      expect(service.saveLoadout('   ', { Drive1: disc() })).toBeNull();
      expect(service.getAllLoadouts().length).toBe(0);
    });

    it('deletes a loadout', () => {
      seed([loadout('a'), loadout('b')]);
      const service = createService();

      expect(service.deleteLoadout('a')).toBe(true);
      expect(service.getAllLoadouts().map((l) => l.id)).toEqual(['b']);
    });
  });

  describe('limit', () => {
    it('allows saving up to MAX_LOADOUTS and no further', () => {
      seed(many(49));
      const service = createService();

      expect(service.getRemainingSlots()).toBe(1);
      expect(service.saveLoadout('Last one', { Drive1: disc() })).not.toBeNull();
      expect(service.canAddLoadout()).toBe(false);
      expect(service.getRemainingSlots()).toBe(0);
      expect(service.saveLoadout('One too many', { Drive1: disc() })).toBeNull();
      expect(service.getAllLoadouts().length).toBe(service.MAX_LOADOUTS);
    });

    it('keeps a list already over the limit but blocks new saves', () => {
      seed(many(55));
      const service = createService();

      expect(service.getAllLoadouts().length).toBe(55);
      expect(service.getRemainingSlots()).toBe(0);
      expect(service.saveLoadout('New', { Drive1: disc() })).toBeNull();
      expect(service.getAllLoadouts().length).toBe(55);
    });

    it('allows saving again after deleting below the limit', () => {
      seed(many(50));
      const service = createService();

      service.deleteLoadout('l0');
      expect(service.canAddLoadout()).toBe(true);
      expect(service.saveLoadout('Back in', { Drive1: disc() })).not.toBeNull();
    });
  });

  describe('importLoadoutList', () => {
    it('adds new loadouts until the limit, then skips the rest', () => {
      seed(many(48));
      const service = createService();

      const result = service.importLoadoutList(many(5, 'new'), false);

      expect(result).toEqual({ imported: 2, skipped: 3 });
      expect(service.getAllLoadouts().length).toBe(50);
    });

    it('lets an existing loadout be replaced even when the list is full', () => {
      seed(many(50));
      const service = createService();

      const result = service.importLoadoutList([loadout('l3', { name: 'Renamed' })], false);

      expect(result).toEqual({ imported: 1, skipped: 0 });
      expect(service.getAllLoadouts().length).toBe(50);
      expect(service.getAllLoadouts().find((l) => l.id === 'l3')!.name).toBe('Renamed');
    });

    it('accepts loadouts that still carry a legacy agentId', () => {
      const service = createService();

      const result = service.importLoadoutList([loadout('old', { agentId: 'ellen' })], false);

      expect(result.imported).toBe(1);
    });

    it('writes storage once for the whole batch', () => {
      const service = createService();
      const setItem = vi.spyOn(Storage.prototype, 'setItem');

      service.importLoadoutList(many(10), false);

      expect(setItem).toHaveBeenCalledTimes(1);
    });

    it('does not write storage when everything was skipped', () => {
      seed(many(50));
      const service = createService();
      const setItem = vi.spyOn(Storage.prototype, 'setItem');

      const result = service.importLoadoutList(many(3, 'new'), false);

      expect(result).toEqual({ imported: 0, skipped: 3 });
      expect(setItem).not.toHaveBeenCalled();
    });
  });

  describe('importLoadoutList replace and failures', () => {
    it('replace mode drops the current loadouts first and still caps the list', () => {
      seed(many(10, 'mine'));
      const service = createService();

      const result = service.importLoadoutList(many(60, 'file'), true);

      expect(result).toEqual({ imported: 50, skipped: 10 });
      expect(service.getAllLoadouts().every((l) => l.id.startsWith('file'))).toBe(true);
    });

    it('throws and leaves the list unchanged when the save fails', () => {
      seed([loadout('a')]);
      const service = createService();
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('Storage full');
      });

      expect(() => service.importLoadoutList(many(2, 'new'), false)).toThrow('Storage full');
      expect(service.getAllLoadouts().map((l) => l.id)).toEqual(['a']);
    });

    it('restoreLoadouts puts back a list over the cap as it was', () => {
      const service = createService();

      service.restoreLoadouts(many(55));

      expect(service.getAllLoadouts().length).toBe(55);
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]').length).toBe(55);
    });
  });

  describe('dates', () => {
    it('turns stored date strings back into Dates', () => {
      seed([loadout('a')]);
      const service = createService();
      const createdAt = service.getAllLoadouts()[0].createdAt;

      expect(createdAt instanceof Date).toBe(true);
      expect(createdAt.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    });

    it('falls back to a valid date when one is missing or unreadable', () => {
      seed([{ ...loadout('a'), createdAt: undefined, updatedAt: 'not a date' }]);
      const service = createService();
      const { createdAt, updatedAt } = service.getAllLoadouts()[0];

      expect(Number.isNaN(createdAt.getTime())).toBe(false);
      expect(Number.isNaN(updatedAt.getTime())).toBe(false);
    });
  });

  describe('validateLoadout', () => {
    it('reports which slots are missing from the inventory', () => {
      const service = createService();
      const l = loadout('a', {
        equippedDiscs: { Drive1: disc({ uid: 'have' }), Drive2: disc({ uid: 'gone', slot: 'Drive2' as DiscSlot }) },
      });

      const result = service.validateLoadout(l, [disc({ uid: 'have' })]);

      expect(result.isValid).toBe(false);
      expect(result.availableSlots).toEqual(['Drive1']);
      expect(result.missingSlots).toEqual(['Drive2']);
    });
  });
});
