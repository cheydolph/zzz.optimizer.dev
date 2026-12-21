import { Injectable, Injector, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { DbService } from './db.service';
import { StatCalculatorService } from './stat-calculator.service';
import { ScoringService } from './scoring.service';
import { NotificationService } from './notification.service';
import { Agent, BaseStats } from '../models/agent.model';
import { WEngine } from '../models/wengine.model';
import { Disc } from '../models/disc.model';
import { backUpStoredValue, readStoredArray, storageReadNotice } from '../utils/stored-array';
// Type only: DiscService is loaded on demand (attachDiscInventory), so it stays out of the initial bundle
import type { DiscService } from './disc.service';

const BUILDS_STORAGE_KEY = 'zzz-optimizer-builds';

/**
 * Represents a user's built character (agent + equipped gear)
 */
export interface AgentBuild {
  id: string; // Unique build ID
  agentId: string; // Reference to agent from reference data
  name: string; // Agent name (for display)
  element: string; // Agent element (for display)
  specialty: string; // Agent specialty (for display)
  level: number; // Agent level (default 60)
  mindscapeLevel: number; // 0-6
  equippedWEngine?: WEngine;
  wEngineRefinement: number; // 1-5 (number of copies: 1 copy = refinement 1, 5 copies = refinement 5)
  /**
   * Discs equipped in Drive1-6, as full objects. Not the source of truth: equippedDiscUids is,
   * and DiscService owns the discs. resolveBuildDiscs fills this from the inventory; a slot whose
   * disc is not in the inventory keeps the copy stored here. Storage keeps a copy only for such a
   * slot (toStoredBuild). Builds saved before 7.1.22 (dev: copies only) have no uid map; it is
   * derived from these copies (equippedDiscUidsOf).
   */
  equippedDiscs: { [slot: string]: Disc }; // Drive1-6
  /** Slot to disc uid: which disc each slot holds. Absent on builds saved before 7.1.22. */
  equippedDiscUids?: { [slot: string]: string };
  enabledDiscs?: { [slot: string]: boolean }; // Track which discs are enabled (default true)
  calculatedStats: BaseStats; // Final calculated stats
  score: number; // Overall build rating
  createdAt: Date;
  updatedAt: Date;
  // Toggle flags for bonus calculations (default true)
  includeWEngineBonuses?: boolean;
  includeMindscapeBonuses?: boolean;
  includePassiveBonuses?: boolean;
  includeSetBonuses?: boolean;
  include4pcBonuses?: boolean;
  // Active upgrade plan (overrides default weight system)
  activeUpgradePlanId?: string; // Reference to UpgradePlan ID
  // User-pinned scoring profile for agents with more than one build type.
  // Undefined = auto-detect from equipped discs (the default).
  preferredBuildType?: string; // 'CRIT' | 'Anomaly'
}

/**
 * Fills fields that older builds lack and fixes the old "Pen_Ratio" main stat name, in place.
 * Shared by loading from localStorage and by Data Manager imports, so an imported build is
 * scored with the same fields a reloaded one has.
 */
export function normalizeStoredBuild(build: AgentBuild): void {
  if (build.wEngineRefinement === undefined) {
    build.wEngineRefinement = 1; // Default to 1 copy
  }
  // Add toggle flags with default true if not present
  if (build.includeWEngineBonuses === undefined) {
    build.includeWEngineBonuses = true;
  }
  if (build.includeMindscapeBonuses === undefined) {
    build.includeMindscapeBonuses = true;
  }
  if (build.includePassiveBonuses === undefined) {
    build.includePassiveBonuses = true;
  }
  // Default every equipped disc to enabled
  if (build.enabledDiscs === undefined) {
    build.enabledDiscs = {};
    for (const slot of Object.keys(build.equippedDiscs ?? {})) {
      build.enabledDiscs[slot] = true;
    }
  }
  for (const disc of Object.values(build.equippedDiscs ?? {})) {
    // "Pen_Ratio" -> "PEN_Ratio": a casing mismatch introduced in earlier versions.
    // Widened to string because the old name is no longer part of MainStatType.
    if ((disc?.mainStat?.type as string) === 'Pen_Ratio') {
      disc.mainStat.type = 'PEN_Ratio';
    }
    // Drop substats saved without a stat type. The disc form pads to four rows, and older
    // builds persisted those blanks as { type: '' }. They match no weight table entry, so
    // scoring counted them as wasted stats and the rating came out lower than the gear deserved.
    // Written only when there is one, so normalizing a build that is already clean changes nothing.
    if (Array.isArray(disc?.subStats) && disc.subStats.some((s) => !s?.type)) {
      disc.subStats = disc.subStats.filter((s) => !!s?.type);
    }
  }
}

/** Discs by uid, as DiscService.getDiscIndex() returns them or a Map built from a disc list. */
export type DiscIndex = ReadonlyMap<string, Disc>;

/**
 * Slot to disc uid for a build: its equippedDiscUids, plus the uid of any embedded disc in a slot
 * the map does not name (builds saved before 7.1.22 have copies only).
 */
export function equippedDiscUidsOf(build: Pick<AgentBuild, 'equippedDiscs' | 'equippedDiscUids'>): {
  [slot: string]: string;
} {
  const uids: { [slot: string]: string } = { ...build.equippedDiscUids };
  for (const [slot, disc] of Object.entries(build.equippedDiscs ?? {})) {
    if (uids[slot] === undefined && disc?.uid) {
      uids[slot] = disc.uid;
    }
  }
  return uids;
}

/**
 * The build with each equipped disc taken from the inventory by uid. A slot whose disc is not in
 * the inventory keeps the copy embedded in the build; a slot with neither is left out (the uid
 * stays in equippedDiscUids). Pure: returns the same object when nothing changes, else a new one.
 */
export function resolveBuildDiscs(build: AgentBuild, discs: DiscIndex): AgentBuild {
  const embedded = build.equippedDiscs ?? {};
  const resolved: { [slot: string]: Disc } = {};
  let changed = false;
  for (const [slot, uid] of Object.entries(equippedDiscUidsOf(build))) {
    const disc = discs.get(uid) ?? embedded[slot];
    if (disc) {
      resolved[slot] = disc;
    }
    changed ||= disc !== embedded[slot];
  }
  if (!changed && Object.keys(resolved).length === Object.keys(embedded).length) {
    return build;
  }
  return { ...build, equippedDiscs: resolved };
}

/** resolveBuildDiscs for a list. Returns the same array when no build changes. */
export function resolveBuildsDiscs(builds: readonly AgentBuild[], discs: DiscIndex): AgentBuild[] {
  const resolved = builds.map((b) => resolveBuildDiscs(b, discs));
  return resolved.every((b, i) => b === builds[i]) ? (builds as AgentBuild[]) : resolved;
}

/**
 * The form a build is saved in: the uid of every slot, and a disc copy only for a slot whose disc
 * is not in the inventory, so it still renders if the disc is gone. Without an inventory (not
 * loaded yet) the copies are kept as they are. Pure: builds a new object.
 */
export function toStoredBuild(build: AgentBuild, discs: DiscIndex | undefined): AgentBuild {
  const equippedDiscUids = equippedDiscUidsOf(build);
  if (!discs) {
    return { ...build, equippedDiscUids };
  }
  const copies: { [slot: string]: Disc } = {};
  for (const [slot, uid] of Object.entries(equippedDiscUids)) {
    const disc = build.equippedDiscs?.[slot];
    if (disc && !discs.has(uid)) {
      copies[slot] = disc;
    }
  }
  return { ...build, equippedDiscs: copies, equippedDiscUids };
}

@Injectable({
  providedIn: 'root',
})
export class BuildService {
  private readonly db = inject(DbService);
  private readonly statCalculator = inject(StatCalculatorService);
  private readonly scoringService = inject(ScoringService);
  private readonly notificationService = inject(NotificationService);
  private readonly injector = inject(Injector);

  private buildsSubject = new BehaviorSubject<AgentBuild[]>([]);
  public builds$: Observable<AgentBuild[]> = this.buildsSubject.asObservable();

  private selectedBuildSubject = new BehaviorSubject<AgentBuild | null>(null);
  public selectedBuild$: Observable<AgentBuild | null> = this.selectedBuildSubject.asObservable();

  // BUG-17: the current builds. Every change replaces this array (and the changed build) instead of writing
  // into it, before any await, so a call that overlaps another's await reads its result; saveBuilds() emits it.
  // Nothing emitted is written to afterwards.
  private builds: AgentBuild[] = [];

  // Set when stored builds could not be read or backed up; saving would destroy them (BUG-15).
  private saveBlocked = false;

  // The disc inventory by uid, once loadDiscIndex() has loaded it. Until then builds are saved with
  // their embedded copies as they are.
  private discIndex?: DiscIndex;
  private inventoryAttached?: Promise<void>;

  constructor() {
    this.loadBuilds();
  }

  /**
   * Load all user builds from localStorage. Returns false when the stored builds could not be
   * read; a failed reload then keeps the builds already in memory, so builds on screen are not
   * blanked out (at startup there are none).
   */
  async loadBuilds(): Promise<boolean> {
    const read = readStoredArray<AgentBuild>(BUILDS_STORAGE_KEY);
    let builds = read.items;
    try {
      const before = JSON.stringify(builds);
      for (const build of builds) {
        normalizeStoredBuild(build);
      }
      // Write back only when normalizing changed something
      const after = JSON.stringify(builds);
      if (after !== before && !read.saveBlocked) {
        localStorage.setItem(BUILDS_STORAGE_KEY, after);
      }
    } catch (error) {
      // An entry that is not a build object: keep the stored text out of reach of the next save.
      console.error('Error loading builds:', error);
      const raw = localStorage.getItem(BUILDS_STORAGE_KEY) ?? '';
      read.backupKey = backUpStoredValue(BUILDS_STORAGE_KEY, raw) ?? undefined;
      read.saveBlocked = !read.backupKey;
      builds = [];
    }

    this.saveBlocked = read.saveBlocked;
    const notice = storageReadNotice('builds', read);
    if (notice) {
      this.notificationService.error(notice, 10000);
    }

    const failed = read.saveBlocked || read.backupKey !== undefined;
    if (failed && this.builds.length > 0) {
      return false;
    }

    this.builds = builds;
    this.buildsSubject.next(builds);

    // Re-sync selectedBuild if one is currently selected (e.g. after an Enka import reload)
    const selectedId = this.selectedBuildSubject.value?.id;
    const refreshed = selectedId ? builds.find((b) => b.id === selectedId) : undefined;
    if (refreshed) {
      this.selectedBuildSubject.next(refreshed);
    }
    return !failed;
  }

  /**
   * The disc inventory by uid, loading it on first use. DiscService is imported here, on demand, so
   * startup neither downloads it nor reads the discs table for builds; only a recalculation (ratings
   * use the inventory discs) needs it. Later saves then keep a disc copy only for slots whose disc
   * is not in the inventory. Undefined when the inventory cannot be loaded; a later call retries.
   */
  private async loadDiscIndex(): Promise<DiscIndex | undefined> {
    this.inventoryAttached ??= import('./disc.service').then(async ({ DiscService }) => {
      const discService: DiscService = this.injector.get(DiscService);
      await discService.whenLoaded();
      // The live index: DiscService rebuilds it on every inventory change
      this.discIndex = discService.getDiscIndex();
    });
    try {
      await this.inventoryAttached;
    } catch (error: unknown) {
      this.inventoryAttached = undefined;
      console.error('Disc inventory could not be loaded; ratings use the discs stored with the builds:', error);
    }
    return this.discIndex;
  }

  /**
   * Save builds to localStorage
   */
  private async saveBuilds(builds: AgentBuild[]) {
    this.builds = builds;

    if (this.saveBlocked) {
      console.error('Builds were not saved: the stored builds could not be read or backed up');
      this.buildsSubject.next(builds);
      return;
    }

    try {
      localStorage.setItem(BUILDS_STORAGE_KEY, JSON.stringify(builds.map((b) => toStoredBuild(b, this.discIndex))));
      this.buildsSubject.next(builds);
    } catch (error) {
      console.error('Error saving builds:', error);
      throw error;
    }
  }

  /**
   * Get all builds
   */
  getBuilds(): AgentBuild[] {
    return this.builds;
  }

  /**
   * Get build by ID
   */
  getBuildById(id: string): AgentBuild | undefined {
    return this.builds.find((b) => b.id === id);
  }

  /**
   * Get all builds for a specific agent
   */
  getBuildsByAgentId(agentId: string): AgentBuild[] {
    return this.builds.filter((b) => b.agentId === agentId);
  }

  /**
   * Create a new build from a reference agent
   */
  async createBuild(agent: Agent, mindscapeLevel: number = 0): Promise<AgentBuild> {
    const newBuild: AgentBuild = {
      id: this.generateId(),
      agentId: agent.id,
      name: agent.name,
      element: agent.element,
      specialty: agent.specialty,
      level: 60,
      mindscapeLevel: mindscapeLevel,
      wEngineRefinement: 1, // Default to 1 copy (refinement 1)
      equippedDiscs: {},
      enabledDiscs: {},
      calculatedStats: { ...agent.lvl60Stats }, // Start with base stats
      score: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      includeWEngineBonuses: true,
      includeMindscapeBonuses: true,
      includePassiveBonuses: true,
    };

    this.builds = [...this.builds, newBuild];

    // Recalculate stats to apply passive bonuses, W-Engine bonuses, etc.
    const calculated = await this.recalculateStats(newBuild);
    this.builds = this.builds.map((b) => (b === newBuild ? calculated : b));

    await this.saveBuilds(this.builds);

    return calculated;
  }

  /**
   * Update a build
   */
  async updateBuild(id: string, updates: Partial<AgentBuild>): Promise<void> {
    const index = this.builds.findIndex((b) => b.id === id);

    if (index === -1) {
      throw new Error(`Build ${id} not found`);
    }

    const updated: AgentBuild = {
      ...this.builds[index],
      ...updates,
      updatedAt: new Date(),
    };

    // Handle explicit undefined for equippedWEngine (to properly remove it)
    if ('equippedWEngine' in updates && updates.equippedWEngine === undefined) {
      delete updated.equippedWEngine;
    }
    // New discs replace the slot links too; the uid map is what the build is resolved by
    if (updates.equippedDiscs !== undefined && updates.equippedDiscUids === undefined) {
      updated.equippedDiscUids = equippedDiscUidsOf({ equippedDiscs: updates.equippedDiscs });
    }
    this.builds = this.builds.map((b, i) => (i === index ? updated : b));

    // Recalculate stats if equipment, refinement, mindscape, or toggle flags changed
    if (
      updates.equippedWEngine !== undefined ||
      updates.equippedDiscs !== undefined ||
      'equippedWEngine' in updates ||
      updates.wEngineRefinement !== undefined ||
      updates.mindscapeLevel !== undefined ||
      updates.includeWEngineBonuses !== undefined ||
      updates.includeMindscapeBonuses !== undefined ||
      updates.includePassiveBonuses !== undefined ||
      updates.includeSetBonuses !== undefined ||
      updates.include4pcBonuses !== undefined ||
      updates.preferredBuildType !== undefined ||
      'preferredBuildType' in updates ||
      updates.enabledDiscs !== undefined
    ) {
      this.statCalculator.clearCache();
      const calculated = await this.recalculateStats(updated);
      // A later update that started during the await replaced `updated` already; keep that one
      this.builds = this.builds.map((b) => (b === updated ? calculated : b));
    }

    await this.saveBuilds(this.builds);

    // Update selected build if it's the one being updated
    if (this.selectedBuildSubject.value?.id === id) {
      this.selectedBuildSubject.next(this.builds.find((b) => b.id === id) ?? null);
    }
  }

  /**
   * The build with its stats and score recalculated from its equipped gear (a new object; the argument is not
   * changed). The discs rated are the inventory's (resolveBuildDiscs); the returned build keeps its own
   * equippedDiscs. Returns the build itself when its agent is not in the database.
   */
  private async recalculateStats(stored: AgentBuild): Promise<AgentBuild> {
    // Get the agent reference data
    const agent = await this.db.getAgent(stored.agentId);
    if (!agent) {
      console.warn(`Agent ${stored.agentId} not found, using cached stats`);
      return stored;
    }

    const discIndex = await this.loadDiscIndex();
    const build = discIndex ? resolveBuildDiscs(stored, discIndex) : stored;

    // Ensure disc set equipment data is loaded for 4pc effects, and scoring data for the
    // score (a recalculation right after startup could otherwise store an INCOMPLETE rating)
    await this.statCalculator.ensureDataLoaded();
    await this.scoringService.ensureDataLoaded();

    // Calculate final stats using the stat calculator
    const calculatedStats = this.statCalculator.calculateFinalStats(
      agent,
      build.level,
      build.equippedWEngine || null,
      build.equippedDiscs,
      build.mindscapeLevel,
      build.wEngineRefinement,
      build.includeWEngineBonuses ?? true,
      build.includeMindscapeBonuses ?? true,
      build.includePassiveBonuses ?? true,
      build.enabledDiscs ?? {},
      build.includeSetBonuses ?? true,
      build.include4pcBonuses ?? true,
    );

    // Calculate and save build score
    const equippedDiscsArray = Object.values(build.equippedDiscs).filter((d) => d !== undefined);
    const scoreResult = this.scoringService.calculateCompositeBuildScore(
      build.agentId,
      calculatedStats,
      equippedDiscsArray,
      build.equippedWEngine,
      build.wEngineRefinement || 1,
      build.mindscapeLevel || 0,
      agent.name,
      agent.specialty,
      agent.element,
      build.level,
      // Agent passives (DEF Shred, LacerationBonus, ...) feed damage estimation.
      // Without them the damage component scores off un-buffed numbers.
      agent.scoring,
      undefined, // wengineScoring - W-Engine model carries no scoring data yet
      undefined, // upgradePlan
      build.preferredBuildType,
    );
    // Existing keys keep their place, so the stored JSON is unchanged
    return { ...stored, calculatedStats, score: scoreResult.score };
  }

  /**
   * Delete a build
   */
  async deleteBuild(id: string): Promise<void> {
    const builds = this.builds.filter((b) => b.id !== id);
    await this.saveBuilds(builds);

    // Clear selection if deleted build was selected
    if (this.selectedBuildSubject.value?.id === id) {
      this.selectedBuildSubject.next(null);
    }
  }

  /**
   * Reorder builds based on drag-and-drop
   */
  async reorderBuilds(builds: AgentBuild[]): Promise<void> {
    await this.saveBuilds(builds);
  }

  /**
   * Select a build
   */
  selectBuild(build: AgentBuild | null): void {
    this.selectedBuildSubject.next(build);
  }

  /**
   * Equip W-Engine to a build
   */
  async equipWEngine(buildId: string, wEngine: WEngine): Promise<void> {
    await this.updateBuild(buildId, {
      equippedWEngine: wEngine,
    });
  }

  /**
   * Unequip W-Engine from a build
   */
  async unequipWEngine(buildId: string): Promise<void> {
    await this.updateBuild(buildId, {
      equippedWEngine: undefined,
    });
  }

  /**
   * Equip disc to a build
   */
  async equipDisc(buildId: string, disc: Disc): Promise<void> {
    const build = this.getBuildById(buildId);
    if (!build) {
      throw new Error(`Build ${buildId} not found`);
    }

    const equippedDiscs = { ...build.equippedDiscs };
    equippedDiscs[disc.slot] = disc;
    // The stored build can hold uid-only slots (no disc object), so the uid map is carried over
    // from the build rather than rebuilt from equippedDiscs, which would drop those slots.
    const equippedDiscUids = { ...equippedDiscUidsOf(build), [disc.slot]: disc.uid };

    // Initialize enabledDiscs if needed and set this disc to enabled
    const enabledDiscs = { ...(build.enabledDiscs || {}) };
    enabledDiscs[disc.slot] = true;

    await this.updateBuild(buildId, {
      equippedDiscs: equippedDiscs,
      equippedDiscUids: equippedDiscUids,
      enabledDiscs: enabledDiscs,
    });
  }

  /**
   * Unequip disc from a build
   */
  async unequipDisc(buildId: string, slot: string): Promise<void> {
    const build = this.getBuildById(buildId);
    if (!build) {
      throw new Error(`Build ${buildId} not found`);
    }

    const equippedDiscs = { ...build.equippedDiscs };
    delete equippedDiscs[slot];
    // Carried over from the build for the same reason as in equipDisc: uid-only slots must survive
    const equippedDiscUids = equippedDiscUidsOf(build);
    delete equippedDiscUids[slot];

    // Also remove from enabledDiscs
    const enabledDiscs = { ...(build.enabledDiscs || {}) };
    delete enabledDiscs[slot];

    await this.updateBuild(buildId, {
      equippedDiscs: equippedDiscs,
      equippedDiscUids: equippedDiscUids,
      enabledDiscs: enabledDiscs,
    });
  }

  /**
   * Export all user builds as JSON
   */
  exportBuilds(): string {
    return JSON.stringify(this.builds, null, 2);
  }

  /**
   * Import builds from JSON
   */
  async importBuilds(jsonString: string): Promise<number> {
    try {
      const builds: AgentBuild[] = JSON.parse(jsonString);

      if (!Array.isArray(builds)) {
        throw new Error('Invalid builds format');
      }

      await this.saveBuilds(builds);
      return builds.length;
    } catch (error) {
      console.error('Error importing builds:', error);
      throw error;
    }
  }

  /**
   * Clear all builds
   */
  async clearAllBuilds(): Promise<void> {
    await this.saveBuilds([]);
    this.selectedBuildSubject.next(null);
  }

  /**
   * Get all builds (for export)
   */
  async getAllBuilds(): Promise<AgentBuild[]> {
    return this.builds;
  }

  /**
   * Recalculate stats for all builds
   * Useful after reloading reference data to ensure all builds use updated agent base stats
   */
  async recalculateAllBuilds(): Promise<void> {
    const recalculated = new Map<AgentBuild, AgentBuild>();
    for (const build of this.builds) {
      recalculated.set(build, await this.recalculateStats(build));
    }
    // A build an update replaced during the awaits keeps that update
    const builds = this.builds.map((b) => recalculated.get(b) ?? b);

    await this.saveBuilds(builds);

    // Update selected build if needed
    const selectedId = this.selectedBuildSubject.value?.id;
    if (selectedId) {
      const updatedBuild = builds.find((b) => b.id === selectedId);
      if (updatedBuild) {
        this.selectedBuildSubject.next(updatedBuild);
      }
    }
  }

  /**
   * BUG-30: builds whose active upgrade plan is not in `planIds` go back to the default plan. The other builds keep
   * their objects, and nothing is saved when no build changes.
   */
  async clearMissingPlanLinks(planIds: ReadonlySet<string>): Promise<void> {
    const isMissing = (b: AgentBuild) => !!b.activeUpgradePlanId && !planIds.has(b.activeUpgradePlanId);
    if (!this.builds.some(isMissing)) return;
    const builds = this.builds.map((b) => (isMissing(b) ? { ...b, activeUpgradePlanId: undefined } : b));

    await this.saveBuilds(builds);

    const selected = this.selectedBuildSubject.value;
    const refreshed = selected && isMissing(selected) ? builds.find((b) => b.id === selected.id) : undefined;
    if (refreshed) {
      this.selectedBuildSubject.next(refreshed);
    }
  }

  /**
   * Import builds with one save. A build whose ID already exists replaces it; with
   * `replaceExisting` the current builds are dropped first.
   */
  async importBuildList(imported: AgentBuild[], replaceExisting: boolean): Promise<void> {
    if (this.saveBlocked) {
      throw new Error('Builds cannot be saved: the stored builds could not be read or backed up');
    }
    const builds = replaceExisting ? [] : [...this.builds];
    for (const build of imported) {
      normalizeStoredBuild(build);
      const existingIndex = builds.findIndex((b) => b.id === build.id);
      if (existingIndex >= 0) {
        builds[existingIndex] = build;
      } else {
        builds.push(build);
      }
    }

    await this.saveBuilds(builds);
    if (replaceExisting) {
      this.selectedBuildSubject.next(null);
    }
  }

  /**
   * Generate unique ID for builds
   */
  private generateId(): string {
    return `build_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }
}
