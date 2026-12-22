import { TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import type { Disc, MainStatType, SubStatType } from '../models/disc.model';
import type { DiscSlot } from '../models/agent.model';
import { DbService } from './db.service';
import { DiscService } from './disc.service';

// BUG-17 class (slice 4.6b, NG-05a): updateDisc() emits a new array and never writes into the one it emitted
// before (deep-frozen here, so an in-place write throws).
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

describe('DiscService.updateDisc', () => {
  const disc = (uid: string) =>
    ({
      uid,
      slot: 'Drive1',
      set: 'Woodpecker Electro',
      level: 15,
      mainStat: { type: 'HP', value: 2200 },
      subStats: [],
    }) as unknown as Disc;

  it('emits a new array with a new disc object, keeps untouched discs, and leaves the emitted array alone', async () => {
    const stored = [disc('a'), disc('b')];
    const db = { getAllDiscs: async () => stored, updateDisc: async () => undefined } as unknown as DbService;
    TestBed.configureTestingModule({ providers: [{ provide: DbService, useValue: db }] });
    const service = TestBed.inject(DiscService);
    await service.loadDiscsFromDb();
    const emitted: Disc[][] = [];
    service.discs$.subscribe((d) => emitted.push(deepFreeze(d)));

    await service.updateDisc('b', { level: 12 });

    const [before, after] = emitted;
    expect(after).not.toBe(before);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toEqual({ ...disc('b'), level: 12 });
    expect(before[1].level).toBe(15);
  });
});

/**
 * Import saves discs with importDiscs, in one batch: a disc you already have
 * is replaced by the file's version, a new one is added. Clearing the inventory is one bulk
 * delete rather than one delete per disc.
 */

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

describe('DiscService', () => {
  let service: DiscService;
  let db: {
    getAllDiscs: Mock;
    putDiscs: Mock;
    clearDiscs: Mock;
    deleteDisc: Mock;
    updateDisc: Mock;
    updateDiscs: Mock;
    addDisc: Mock;
  };

  async function createWith(stored: Disc[]): Promise<void> {
    db = {
      getAllDiscs: vi.fn().mockResolvedValue(stored),
      putDiscs: vi.fn().mockResolvedValue(undefined),
      clearDiscs: vi.fn().mockResolvedValue(undefined),
      deleteDisc: vi.fn().mockResolvedValue(undefined),
      updateDisc: vi.fn().mockResolvedValue(1),
      updateDiscs: vi.fn().mockResolvedValue(undefined),
      addDisc: vi.fn().mockResolvedValue('uid'),
    };

    TestBed.configureTestingModule({
      providers: [{ provide: DbService, useValue: db }],
    });
    service = TestBed.inject(DiscService);
    // Let the constructor's load from the database finish
    await new Promise((resolve) => setTimeout(resolve));
  }

  describe('importDiscs', () => {
    it('adds discs you do not have', async () => {
      await createWith([disc({ uid: 'mine' })]);

      await service.importDiscs([disc({ uid: 'new1' }), disc({ uid: 'new2' })]);

      expect(service.getDiscs().map((d) => d.uid)).toEqual(['mine', 'new1', 'new2']);
      expect(service.getDiscById('new2')).toBeDefined();
    });

    it('replaces a disc you already have with the version in the file', async () => {
      await createWith([disc({ uid: 'mine', level: 9 })]);

      await service.importDiscs([disc({ uid: 'mine', level: 15 })]);

      expect(service.getDiscs().length).toBe(1);
      expect(service.getDiscById('mine')!.level).toBe(15);
    });

    it('writes the database once and tells subscribers once, however many discs', async () => {
      await createWith([]);
      const emissions: number[] = [];
      service.discs$.subscribe((d) => emissions.push(d.length));
      emissions.length = 0;

      const many = Array.from({ length: 300 }, (_, i) => disc({ uid: `d${i}` }));
      await service.importDiscs(many);

      expect(db.putDiscs).toHaveBeenCalledTimes(1);
      expect(emissions).toEqual([300]);
    });

    it('keeps one copy when the file lists the same disc twice', async () => {
      await createWith([]);

      await service.importDiscs([disc({ uid: 'x', level: 3 }), disc({ uid: 'x', level: 15 })]);

      expect(service.getDiscs().length).toBe(1);
      expect(service.getDiscById('x')!.level).toBe(15);
    });

    it('leaves the inventory unchanged when the database write fails', async () => {
      await createWith([disc({ uid: 'mine', level: 9 })]);
      db.putDiscs.mockRejectedValue(new Error('Storage full'));

      await expect(service.importDiscs([disc({ uid: 'mine', level: 15 }), disc({ uid: 'new' })])).rejects.toThrow();

      expect(service.getDiscs().length).toBe(1);
      expect(service.getDiscById('mine')!.level).toBe(9);
    });

    it('does nothing for an empty list', async () => {
      await createWith([disc({ uid: 'mine' })]);

      await service.importDiscs([]);

      expect(db.putDiscs).not.toHaveBeenCalled();
    });
  });

  describe('clearAllDiscs', () => {
    it('clears the database in one operation and empties the inventory', async () => {
      await createWith([disc({ uid: 'a' }), disc({ uid: 'b' }), disc({ uid: 'c' })]);

      await service.clearAllDiscs();

      expect(db.clearDiscs).toHaveBeenCalledTimes(1);
      expect(db.deleteDisc).not.toHaveBeenCalled();
      expect(service.getDiscs()).toEqual([]);
      expect(service.getDiscById('a')).toBeUndefined();
    });
  });

  describe('typeless substat repair on load', () => {
    it('drops substats without a type, saves the repairs in one write, and leaves the stored objects alone', async () => {
      const broken = deepFreeze(
        disc({
          uid: 'broken',
          subStats: [
            { type: '' as SubStatType, value: 112 },
            { type: 'CRIT_Rate' as SubStatType, value: 9.6 },
          ],
        }),
      );
      const blank = disc({ uid: 'blank', subStats: [{ type: '' as SubStatType, value: 0 }] });
      await createWith([broken, disc({ uid: 'fine' }), blank]);

      expect(service.getDiscById('broken')!.subStats).toEqual([{ type: 'CRIT_Rate', value: 9.6 }]);
      expect(db.updateDiscs).toHaveBeenCalledTimes(1);
      expect(db.updateDiscs).toHaveBeenCalledWith([
        { key: 'broken', changes: { subStats: [{ type: 'CRIT_Rate', value: 9.6 }] } },
        { key: 'blank', changes: { subStats: [] } },
      ]);
      expect(db.updateDisc).not.toHaveBeenCalled();
      expect(broken.subStats.length).toBe(2);
    });
  });
});
