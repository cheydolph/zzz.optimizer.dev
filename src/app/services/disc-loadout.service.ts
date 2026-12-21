import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { DiscLoadout } from '../models/disc-loadout.model';
import { Disc } from '../models/disc.model';
import { readStoredArray, storageReadNotice } from '../utils/stored-array';
import { NotificationService } from './notification.service';

/**
 * Service for managing disc loadouts
 * Loadouts are one shared list that can be applied to any agent
 */
@Injectable({
  providedIn: 'root',
})
export class DiscLoadoutService {
  private readonly notificationService = inject(NotificationService);

  private loadoutsSubject = new BehaviorSubject<DiscLoadout[]>([]);
  public loadouts$: Observable<DiscLoadout[]> = this.loadoutsSubject.asObservable();

  private readonly STORAGE_KEY = 'zzz-optimizer-disc-loadouts';
  readonly MAX_LOADOUTS = 50;

  // Set when stored loadouts could not be read or backed up; saving would destroy them (BUG-15).
  private saveBlocked = false;

  constructor() {
    this.loadLoadouts();
  }

  private setLoadouts(loadouts: DiscLoadout[]): void {
    this.loadoutsSubject.next(loadouts);
  }

  /**
   * Load all disc loadouts from localStorage. Lists saved before the cap may hold more than
   * MAX_LOADOUTS; they are kept as they are.
   */
  private loadLoadouts(): void {
    const read = readStoredArray<DiscLoadout>(this.STORAGE_KEY);
    this.saveBlocked = read.saveBlocked;
    const notice = storageReadNotice('loadouts', read);
    if (notice) {
      this.notificationService.error(notice, 10000);
    }

    this.setLoadouts(read.items.map((loadout) => this.reviveDates(loadout)));
  }

  /**
   * Save loadouts to localStorage. Returns false if nothing was written: saving is blocked, or
   * the browser refused the write (storage full, or blocked in some private modes).
   */
  private saveLoadouts(): boolean {
    if (this.saveBlocked) {
      console.error('[DiscLoadoutService] Loadouts were not saved: the stored loadouts could not be read or backed up');
      return false;
    }

    try {
      const loadouts = this.loadoutsSubject.value;
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(loadouts));
      return true;
    } catch (error) {
      console.error('[DiscLoadoutService] Error saving loadouts:', error);
      return false;
    }
  }

  /**
   * Get all loadouts
   */
  getAllLoadouts(): DiscLoadout[] {
    return this.loadoutsSubject.value;
  }

  /**
   * Check if the shared loadout list has room for another loadout.
   * Loadouts saved before the cap may push the count over it; those are
   * kept, only new saves are blocked.
   */
  canAddLoadout(): boolean {
    return this.loadoutsSubject.value.length < this.MAX_LOADOUTS;
  }

  /**
   * Get remaining loadout slots
   */
  getRemainingSlots(): number {
    return Math.max(0, this.MAX_LOADOUTS - this.loadoutsSubject.value.length);
  }

  /**
   * Save a new loadout. Loadouts are shared across all agents.
   */
  saveLoadout(name: string, equippedDiscs: { [slot: string]: Disc }): DiscLoadout | null {
    if (!this.canAddLoadout()) {
      console.warn('[DiscLoadoutService] Max loadouts reached');
      return null;
    }

    // Validate loadout name
    if (!name || name.trim().length === 0) {
      console.warn('[DiscLoadoutService] Invalid loadout name');
      return null;
    }

    const newLoadout: DiscLoadout = {
      id: this.generateId(),
      name: name.trim(),
      equippedDiscs: { ...equippedDiscs },
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const loadouts = [...this.loadoutsSubject.value, newLoadout];
    this.setLoadouts(loadouts);
    this.saveLoadouts();

    console.log('[DiscLoadoutService] Saved loadout:', newLoadout.name);
    return newLoadout;
  }

  /**
   * Delete a loadout
   */
  deleteLoadout(id: string): boolean {
    const loadouts = this.loadoutsSubject.value;
    const loadout = loadouts.find((l) => l.id === id);

    if (!loadout) {
      console.warn('[DiscLoadoutService] Loadout not found:', id);
      return false;
    }

    // Remove from array
    const newLoadouts = loadouts.filter((l) => l.id !== id);
    this.setLoadouts(newLoadouts);
    this.saveLoadouts();

    console.log('[DiscLoadoutService] Deleted loadout:', id);
    return true;
  }

  /**
   * Validate a loadout - check if all discs still exist in the provided disc inventory
   * Returns object with validation results and list of missing disc slots
   */
  validateLoadout(
    loadout: DiscLoadout,
    availableDiscs: Disc[],
  ): {
    isValid: boolean;
    missingSlots: string[];
    availableSlots: string[];
  } {
    const missingSlots: string[] = [];
    const availableSlots: string[] = [];

    // Create a Set of available disc UIDs for quick lookup
    const availableDiscUids = new Set(availableDiscs.map((d) => d.uid));

    // Check each disc in the loadout
    Object.entries(loadout.equippedDiscs).forEach(([slot, disc]) => {
      if (disc && availableDiscUids.has(disc.uid)) {
        availableSlots.push(slot);
      } else {
        missingSlots.push(slot);
      }
    });

    return {
      isValid: missingSlots.length === 0,
      missingSlots,
      availableSlots,
    };
  }

  /**
   * Import loadouts from a Data Manager backup with one save. A loadout whose ID already exists
   * replaces it and does not count toward the cap; with `replaceExisting` the current loadouts
   * are dropped first. New loadouts are added only while the list is under MAX_LOADOUTS; the rest
   * are skipped. Throws if the save fails, leaving the list unchanged, so the caller can roll back.
   */
  importLoadoutList(incoming: readonly DiscLoadout[], replaceExisting: boolean): { imported: number; skipped: number } {
    const loadouts = replaceExisting ? [] : [...this.loadoutsSubject.value];
    const indexById = new Map(loadouts.map((l, i) => [l.id, i]));
    let imported = 0;
    let skipped = 0;

    for (const loadout of incoming) {
      const existingIndex = indexById.get(loadout.id);
      if (existingIndex === undefined && loadouts.length >= this.MAX_LOADOUTS) {
        skipped++;
        continue;
      }

      const restored = this.reviveDates(loadout);
      if (existingIndex === undefined) {
        indexById.set(loadout.id, loadouts.length);
        loadouts.push(restored);
      } else {
        loadouts[existingIndex] = restored;
      }
      imported++;
    }

    if (imported > 0 || replaceExisting) {
      this.writeLoadouts(loadouts);
    }
    return { imported, skipped };
  }

  /**
   * Put back an exact earlier list, ignoring the cap: used to undo a failed import, and a list
   * from before the cap may hold more than MAX_LOADOUTS. Throws if the save fails.
   */
  restoreLoadouts(loadouts: readonly DiscLoadout[]): void {
    this.writeLoadouts([...loadouts]);
  }

  /**
   * Clear all loadouts (for data management)
   */
  clearAllLoadouts(): void {
    this.setLoadouts([]);
    this.saveLoadouts();
    console.log('[DiscLoadoutService] All loadouts cleared');
  }

  /** Save `loadouts` and then emit them. Throws, emitting nothing, if they cannot be saved. */
  private writeLoadouts(loadouts: DiscLoadout[]): void {
    if (this.saveBlocked) {
      throw new Error('Loadouts cannot be saved: the stored loadouts could not be read or backed up');
    }
    localStorage.setItem(this.STORAGE_KEY, JSON.stringify(loadouts));
    this.setLoadouts(loadouts);
  }

  /**
   * The loadout with its stored date strings turned back into Dates (a new object). A missing
   * or unreadable date falls back to now, because the date pipe in the modal throws on an
   * invalid Date.
   */
  private reviveDates(loadout: DiscLoadout): DiscLoadout {
    const toDate = (value: unknown): Date => {
      const date = new Date(value as string);
      return Number.isNaN(date.getTime()) ? new Date() : date;
    };
    return { ...loadout, createdAt: toDate(loadout.createdAt), updatedAt: toDate(loadout.updatedAt) };
  }

  /**
   * Generate a unique ID for a new loadout
   */
  private generateId(): string {
    return 'loadout_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
  }
}
