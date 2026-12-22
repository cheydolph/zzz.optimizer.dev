// services/disc.service.ts
import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { Disc } from '../models/disc.model';
import { DiscSlot } from '../models/agent.model';
import { DbService } from './db.service';

@Injectable({
  providedIn: 'root',
})
export class DiscService {
  private readonly db = inject(DbService);

  private discsSubject = new BehaviorSubject<Disc[]>([]);
  public discs$: Observable<Disc[]> = this.discsSubject.asObservable();

  // Indexes so lookups are O(1)
  private discsBySlot = new Map<DiscSlot, Disc[]>();
  private discsBySet = new Map<string, Disc[]>();
  private discsByUid = new Map<string, Disc>();
  private unequippedDiscs: Disc[] = [];

  // The first load, started by the constructor
  private readonly loaded: Promise<void>;

  constructor() {
    this.loaded = this.loadDiscsFromDb();
  }

  /** Resolves once the discs have been read from the database for the first time. */
  whenLoaded(): Promise<void> {
    return this.loaded;
  }

  /**
   * Every disc by uid. The live index: it is rebuilt in place on every inventory change, so read it
   * when needed rather than keeping a copy, and build a new Map from discs$ where a change must be seen.
   */
  getDiscIndex(): ReadonlyMap<string, Disc> {
    return this.discsByUid;
  }

  // Rebuild indexes when discs change
  private rebuildIndexes(discs: Disc[]): void {
    // Clear existing indexes
    this.discsBySlot.clear();
    this.discsBySet.clear();
    this.discsByUid.clear();
    this.unequippedDiscs = [];

    // Rebuild indexes
    for (const disc of discs) {
      // Index by uid - builds resolve their equipped discs through this on
      // every inventory change, so a linear scan per slot adds up.
      this.discsByUid.set(disc.uid, disc);

      // Index by slot
      if (!this.discsBySlot.has(disc.slot)) {
        this.discsBySlot.set(disc.slot, []);
      }
      // Set just above if it was missing
      this.discsBySlot.get(disc.slot)!.push(disc);

      // Index by set
      if (!this.discsBySet.has(disc.set)) {
        this.discsBySet.set(disc.set, []);
      }
      // Set just above if it was missing
      this.discsBySet.get(disc.set)!.push(disc);

      // Index unequipped
      if (!disc.equippedBy) {
        this.unequippedDiscs.push(disc);
      }
    }
  }

  async loadDiscsFromDb(): Promise<void> {
    try {
      const stored = await this.db.getAllDiscs();

      // Repair discs saved with typeless substats. The disc form pads to four
      // rows and older versions persisted those blanks as { type: '' }, which
      // match no weight table entry and were scored as wasted stats. Rewrite
      // the affected discs so the fix sticks rather than re-running every load.
      // A repaired disc is a new object (BUG-17 rule: never write into loaded data).
      const repaired: Disc[] = [];
      const discs = stored.map((disc) => {
        if (!Array.isArray(disc.subStats)) return disc;
        const cleaned = disc.subStats.filter((s) => !!s?.type);
        if (cleaned.length === disc.subStats.length) return disc;
        const fixed: Disc = { ...disc, subStats: cleaned };
        repaired.push(fixed);
        return fixed;
      });

      if (repaired.length > 0) {
        // Persisting the repair is best-effort. The in-memory discs are already
        // correct, so a write failure must not take the whole load down with it
        // and leave the user looking at an empty inventory.
        try {
          await this.db.updateDiscs(repaired.map((disc) => ({ key: disc.uid, changes: { subStats: disc.subStats } })));
        } catch (error) {
          console.error('Failed to persist disc substat repair:', error);
        }
      }

      this.rebuildIndexes(discs);
      this.discsSubject.next(discs);
    } catch (error) {
      console.error('Error loading discs from IndexedDB:', error);
      this.discsSubject.next([]);
    }
  }

  getDiscs(): Disc[] {
    return this.discsSubject.value;
  }

  getDiscById(uid: string): Disc | undefined {
    return this.discsByUid.get(uid);
  }

  async addDisc(disc: Disc): Promise<void> {
    await this.db.addDisc(disc);
    const current = this.discsSubject.value;
    const updated = [...current, disc];
    this.rebuildIndexes(updated);
    this.discsSubject.next(updated);
  }

  /**
   * Save discs from an import file in one batch. A disc you already have is
   * replaced by the file's version; the rest are added. The database write is
   * all-or-nothing, and the inventory is updated (and its subscribers told)
   * once at the end, not once per disc. Throws if the write fails, leaving the
   * inventory unchanged.
   */
  async importDiscs(discs: Disc[]): Promise<void> {
    if (discs.length === 0) {
      return;
    }

    await this.db.putDiscs(discs);

    const byUid = new Map(this.discsSubject.value.map((d) => [d.uid, d] as const));
    for (const disc of discs) {
      byUid.set(disc.uid, disc);
    }
    const updated = [...byUid.values()];
    this.rebuildIndexes(updated);
    this.discsSubject.next(updated);
  }

  async updateDisc(uid: string, updates: Partial<Disc>): Promise<void> {
    const current = this.discsSubject.value;
    const index = current.findIndex((d) => d.uid === uid);
    if (index !== -1) {
      await this.db.updateDisc(uid, updates);
      // A new array: the emitted one is never written to (BUG-17, slice 4.6b)
      const updated = current.map((d, i) => (i === index ? { ...d, ...updates } : d));
      this.rebuildIndexes(updated);
      this.discsSubject.next(updated);
    }
  }

  async deleteDisc(uid: string): Promise<void> {
    await this.db.deleteDisc(uid);
    const current = this.discsSubject.value.filter((d) => d.uid !== uid);
    this.rebuildIndexes(current);
    this.discsSubject.next(current);
  }

  // Indexed lookup, O(1)
  getDiscsBySlot(slot: DiscSlot): Disc[] {
    return this.discsBySlot.get(slot) || [];
  }

  // Indexed lookup, O(1)
  getDiscsBySet(setName: string): Disc[] {
    return this.discsBySet.get(setName) || [];
  }

  // Uses the pre-filtered unequipped list
  getUnequippedDiscs(): Disc[] {
    return this.unequippedDiscs;
  }

  /**
   * Unequipped discs above a minimum level.
   * Reduces search space by filtering out low-level discs
   */
  getUnequippedDiscsForOptimization(minLevel: number = 0): Disc[] {
    if (minLevel <= 0) {
      return this.getUnequippedDiscs();
    }
    return this.discsSubject.value.filter((d) => !d.equippedBy && d.level >= minLevel);
  }

  getDiscsEquippedBy(agentId: string): Disc[] {
    return this.discsSubject.value.filter((d) => d.equippedBy === agentId);
  }

  async equipDisc(uid: string, agentId: string): Promise<void> {
    const disc = this.getDiscById(uid);
    if (disc) {
      // Unequip any disc in the same slot from this agent
      const sameSlotDisc = this.getDiscsEquippedBy(agentId).find((d) => d.slot === disc.slot);
      if (sameSlotDisc) {
        await this.updateDisc(sameSlotDisc.uid, { equippedBy: undefined });
      }

      // Equip the new disc
      await this.updateDisc(uid, { equippedBy: agentId });
    }
  }

  async unequipDisc(uid: string): Promise<void> {
    await this.updateDisc(uid, { equippedBy: undefined });
  }

  // Legacy scoring methods removed - now handled by ScoringService

  exportDiscs(): string {
    return JSON.stringify(this.discsSubject.value, null, 2);
  }

  async getAllDiscs(): Promise<Disc[]> {
    return this.discsSubject.value;
  }

  async clearAllDiscs(): Promise<void> {
    // One bulk clear of the discs table, instead of a delete per disc
    await this.db.clearDiscs();
    // Indexes must be cleared too - getDiscById() reads the uid index, so
    // leaving it populated would keep resolving discs that no longer exist.
    this.rebuildIndexes([]);
    this.discsSubject.next([]);
  }
}
