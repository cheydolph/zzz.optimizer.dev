import { TestBed } from '@angular/core/testing';
import Dexie from 'dexie';
import { IDBKeyRange, indexedDB } from 'fake-indexeddb';
import type { DiscSlot } from '../models/agent.model';
import type { Disc, MainStatType, SubStatType } from '../models/disc.model';
import { DbService } from './db.service';
import { DiscService } from './disc.service';

/**
 * These run against an in-memory IndexedDB (fake-indexeddb, deleted after each test), to prove
 * what the mocked specs cannot: that a batch of discs is saved all-or-nothing, so a failed import
 * never leaves half a file written to the database.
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

/** A disc the database cannot store: a function cannot be saved to IndexedDB. */
function unsavableDisc(uid: string): Disc {
  return { ...disc({ uid }), broken: () => 'not storable' } as unknown as Disc;
}

async function storedUids(db: DbService): Promise<string[]> {
  return (await db.discs.toArray()).map((d) => d.uid).sort();
}

// Dexie reads its IndexedDB from Dexie.dependencies, which it fills when it loads. The test
// bundle can load Dexie before any global IndexedDB exists (jsdom has none), so point it at the
// in-memory one here, before DbService is created. Only the specs that need a database do this.
Dexie.dependencies.indexedDB = indexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;

/**
 * Close the test's connection and delete its database, so the next test starts empty. Skips a
 * database that was never created (setup failed), so the test reports its own error.
 */
async function deleteDatabase(db: DbService | undefined): Promise<void> {
  if (!db) return;
  db.close();
  await Dexie.delete(db.name);
}

describe('DbService (IndexedDB)', () => {
  let db: DbService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    db = TestBed.inject(DbService);
  });

  afterEach(() => deleteDatabase(db));

  describe('putDiscs', () => {
    it('saves every disc in the batch', async () => {
      await db.putDiscs([disc({ uid: 'a' }), disc({ uid: 'b' }), disc({ uid: 'c' })]);

      expect(await storedUids(db)).toEqual(['a', 'b', 'c']);
    });

    it('overwrites a stored disc with the same uid', async () => {
      await db.putDiscs([disc({ uid: 'a', level: 9 })]);

      await db.putDiscs([disc({ uid: 'a', level: 15 })]);

      expect((await db.discs.get('a'))!.level).toBe(15);
      expect(await db.discs.count()).toBe(1);
    });

    it('saves none of the batch when one disc fails', async () => {
      await db.putDiscs([disc({ uid: 'kept', level: 9 })]);

      await expect(
        db.putDiscs([
          disc({ uid: 'new1' }),
          disc({ uid: 'kept', level: 15 }),
          unsavableDisc('bad'),
          disc({ uid: 'new2' }),
        ]),
      ).rejects.toThrow();

      // Nothing from the failed batch got in, and the earlier disc is untouched
      expect(await storedUids(db)).toEqual(['kept']);
      expect((await db.discs.get('kept'))!.level).toBe(9);
    });
  });

  describe('updateDiscs', () => {
    it('changes only the given fields, and does not bring back a deleted disc', async () => {
      await db.putDiscs([disc({ uid: 'a', level: 9 }), disc({ uid: 'b' })]);

      await db.updateDiscs([
        { key: 'a', changes: { subStats: [] } },
        { key: 'gone', changes: { subStats: [] } },
      ]);

      expect(await db.discs.get('a')).toEqual(disc({ uid: 'a', level: 9, subStats: [] }));
      expect(await db.discs.get('b')).toEqual(disc({ uid: 'b' }));
      expect(await storedUids(db)).toEqual(['a', 'b']);
    });
  });

  describe('clearDiscs', () => {
    it('deletes every disc', async () => {
      await db.putDiscs([disc({ uid: 'a' }), disc({ uid: 'b' })]);

      await db.clearDiscs();

      expect(await db.discs.count()).toBe(0);
    });
  });
});

describe('DiscService import (IndexedDB)', () => {
  let db: DbService;
  let service: DiscService;

  beforeEach(async () => {
    TestBed.configureTestingModule({});
    db = TestBed.inject(DbService);
    await db.putDiscs([disc({ uid: 'mine', level: 9 })]);

    service = TestBed.inject(DiscService);
    await service.whenLoaded();
  });

  afterEach(() => deleteDatabase(db));

  it('loads the stored inventory', () => {
    expect(service.getDiscs().map((d) => d.uid)).toEqual(['mine']);
  });

  it("saves a file's discs to the database and the inventory", async () => {
    await service.importDiscs([disc({ uid: 'mine', level: 15 }), disc({ uid: 'new' })]);

    expect(await storedUids(db)).toEqual(['mine', 'new']);
    expect((await db.discs.get('mine'))!.level).toBe(15);
    expect(service.getDiscById('mine')!.level).toBe(15);
  });

  it('a failed batch changes neither the database nor the inventory', async () => {
    await expect(
      service.importDiscs([disc({ uid: 'mine', level: 15 }), disc({ uid: 'new' }), unsavableDisc('bad')]),
    ).rejects.toThrow();

    expect(await storedUids(db)).toEqual(['mine']);
    expect((await db.discs.get('mine'))!.level).toBe(9);
    expect(service.getDiscs().map((d) => d.uid)).toEqual(['mine']);
    expect(service.getDiscById('mine')!.level).toBe(9);
  });

  it('clearing the inventory empties the database too', async () => {
    await service.clearAllDiscs();

    expect(await db.discs.count()).toBe(0);
    expect(service.getDiscs()).toEqual([]);
  });
});
