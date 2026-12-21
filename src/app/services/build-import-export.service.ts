import { Injectable, inject } from '@angular/core';
import Dexie from 'dexie';
import { firstValueFrom } from 'rxjs';
import { BuildService, AgentBuild, resolveBuildsDiscs } from './build.service';
import { DiscService } from './disc.service';
import { DiscLoadoutService } from './disc-loadout.service';
import { UpgradePlanService } from './upgrade-plan.service';
import { DbService, ShareCustomization } from './db.service';
import { Disc } from '../models/disc.model';
import { DiscLoadout } from '../models/disc-loadout.model';
import { UpgradePlan } from '../models/upgrade-plan.model';
import { OWNING_UID_STORAGE_KEY, UID_HISTORY_STORAGE_KEY } from '../constants/storage-keys';

export interface ExportData {
  version: string;
  exportDate: string;
  builds: AgentBuild[];
  discs: Disc[];
  loadouts?: DiscLoadout[]; // Optional for backwards compatibility
  upgradePlans?: UpgradePlan[]; // 3.2 and later; absent in older files
  shareCustomizations?: ShareCustomization[]; // 3.2 and later; absent in older files
  checksum?: string; // 3.1 and later; absent in older exports
}

export interface ImportResult {
  success: boolean;
  message: string;
  buildsImported: number;
  discsImported: number;
  loadoutsImported: number;
  /** Loadouts left out because the list reached its cap */
  loadoutsSkipped: number;
  plansImported: number;
  shareCustomizationsImported: number;
}

interface StoreSnapshot {
  discs: Disc[];
  shareCustomizations: ShareCustomization[];
  builds: AgentBuild[];
  loadouts: DiscLoadout[];
  plans: UpgradePlan[];
  /** Replacing the builds clears the selection, so it is put back too */
  selectedBuildId: string | null;
}

interface LoadoutImportCounts {
  imported: number;
  skipped: number;
}

@Injectable({
  providedIn: 'root',
})
export class BuildImportExportService {
  private readonly buildService = inject(BuildService);
  private readonly discService = inject(DiscService);
  private readonly discLoadoutService = inject(DiscLoadoutService);
  private readonly upgradePlanService = inject(UpgradePlanService);
  private readonly db = inject(DbService);

  private readonly EXPORT_VERSION = '3.2';

  // Version history:
  // 1.0 - Initial version (basic builds and discs)
  // 2.0 - Added W-Engine refinement properties, mindscape effects, icons
  // 3.0 - Added disc loadouts support
  // 3.1 - Loadouts shared across agents; export carries a checksum so an
  //       edited or damaged file is refused on import (trunk 7.1.20)
  // 3.2 - Added upgrade plans (with their IDs, so builds keep their active plan) and share customizations

  /**
   * Export all builds, discs, loadouts, upgrade plans, and share customizations to JSON
   */
  async exportBuilds(): Promise<string> {
    // Builds go out with every equipped disc in full, joined from the inventory, so the file
    // stands on its own; on import they re-link to the file's discs by uid.
    await this.discService.whenLoaded();
    const exportData: ExportData = {
      version: this.EXPORT_VERSION,
      exportDate: new Date().toISOString(),
      builds: resolveBuildsDiscs(await this.buildService.getAllBuilds(), this.discService.getDiscIndex()),
      discs: await this.discService.getAllDiscs(),
      loadouts: this.discLoadoutService.getAllLoadouts(),
      upgradePlans: this.upgradePlanService.getPlans(),
      shareCustomizations: await this.db.getAllShareCustomizations(),
    };

    // checksum goes last, so stripping it on import leaves the same key order
    exportData.checksum = this.computeChecksum(exportData);

    return JSON.stringify(exportData, null, 2);
  }

  /**
   * Download builds as a JSON file
   */
  async downloadBuilds(): Promise<void> {
    const json = await this.exportBuilds();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    const timestamp = new Date().toISOString().replace(/:/g, '-').replace(/\..+/, '');
    link.download = `zzz-optimizer-builds-${timestamp}.json`;
    link.click();

    URL.revokeObjectURL(url);
  }

  /**
   * Import builds from JSON data. The whole file is validated before anything is written, and
   * a failed write restores every store to its state before the import (BUG-07).
   */
  async importBuilds(jsonData: string, replaceExisting: boolean = false): Promise<ImportResult> {
    try {
      const data: ExportData = JSON.parse(jsonData);

      // Files from 3.1 on carry a checksum: refuse one that was edited or damaged
      const integrity = this.checkIntegrity(data);
      if (!integrity.valid) {
        return this.failure(`Invalid import file: ${integrity.message}`);
      }

      // Validate data structure
      const validation = this.validateImportData(data);
      if (!validation.valid) {
        return this.failure(`Invalid import file: ${validation.message}`);
      }

      // Check version compatibility
      const fileVersion = data.version || '1.0'; // Default to 1.0 for old files
      const compatibilityCheck = this.checkVersionCompatibility(fileVersion);
      if (!compatibilityCheck.compatible) {
        return this.failure(compatibilityCheck.message);
      }

      // Migrate data if from older version
      const migratedData = this.migrateData(data, fileVersion);
      const loadouts = await this.writeImport(migratedData, replaceExisting);

      // Recalculate every imported build against current reference data.
      // Imported builds carry the score they were exported with, which goes stale
      // if agent stats or stat weights changed since the export was taken.
      // Runs after discs are imported so disc lookups resolve.
      if (migratedData.builds.length > 0) {
        try {
          await this.buildService.recalculateAllBuilds();
        } catch (error) {
          // A failed recalculation should not fail the import - the builds are
          // already saved, they just keep their exported scores until next edit.
          console.warn('Failed to recalculate builds after import:', error);
        }
      }

      return this.success(migratedData, fileVersion, loadouts);
    } catch (error) {
      return this.failure(`Import failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  private success(data: ExportData, fileVersion: string, loadouts: LoadoutImportCounts): ImportResult {
    const counts = {
      buildsImported: data.builds.length,
      discsImported: data.discs.length,
      loadoutsImported: loadouts.imported,
      loadoutsSkipped: loadouts.skipped,
      plansImported: data.upgradePlans?.length ?? 0,
      shareCustomizationsImported: data.shareCustomizations?.length ?? 0,
    };
    const optional = [
      counts.loadoutsImported > 0 ? `, ${counts.loadoutsImported} loadouts` : '',
      counts.plansImported > 0 ? `, ${counts.plansImported} upgrade plans` : '',
      counts.shareCustomizationsImported > 0 ? `, ${counts.shareCustomizationsImported} share image settings` : '',
    ].join('');
    const versionWarning = fileVersion !== this.EXPORT_VERSION ? ` (migrated from version ${fileVersion})` : '';
    const skippedMessage =
      counts.loadoutsSkipped > 0
        ? `. ${counts.loadoutsSkipped} loadout(s) skipped: the ${this.discLoadoutService.MAX_LOADOUTS}-loadout limit was reached`
        : '';

    return {
      success: true,
      message: `Successfully imported ${counts.buildsImported} builds, ${counts.discsImported} discs${optional}${versionWarning}${skippedMessage}`,
      ...counts,
    };
  }

  private failure(message: string): ImportResult {
    return {
      success: false,
      message,
      buildsImported: 0,
      discsImported: 0,
      loadoutsImported: 0,
      loadoutsSkipped: 0,
      plansImported: 0,
      shareCustomizationsImported: 0,
    };
  }

  /**
   * Write every store. Discs and share customizations go in one Dexie transaction; builds,
   * loadouts, and plans live in localStorage, which a transaction cannot cover, so each is
   * written with one save and the snapshot taken first restores all stores if any save fails.
   * Plans and share customizations are replaced only when the file carries them (3.2 and later).
   * Returns how many loadouts were imported and how many the loadout cap left out.
   */
  private async writeImport(data: ExportData, replaceExisting: boolean): Promise<LoadoutImportCounts> {
    const snapshot = await this.takeSnapshot();
    const replacePlans = replaceExisting && data.upgradePlans !== undefined;
    const replaceCustomizations = replaceExisting && data.shareCustomizations !== undefined;

    try {
      await this.writeDexieStores(data.discs, data.shareCustomizations ?? [], replaceExisting, replaceCustomizations);
      // Builds are saved against the new inventory: a disc copy is kept only for a disc it lacks
      await this.discService.loadDiscsFromDb();
      await this.buildService.importBuildList(data.builds, replaceExisting);
      const loadouts = this.discLoadoutService.importLoadoutList(data.loadouts ?? [], replaceExisting);
      this.upgradePlanService.importPlanList(data.upgradePlans ?? [], replacePlans);
      return loadouts;
    } catch (error) {
      await this.restoreSnapshot(snapshot);
      throw error;
    } finally {
      // Reload rather than append in memory: merge mode may have overwritten existing discs
      await this.discService.loadDiscsFromDb();
    }
  }

  private async takeSnapshot(): Promise<StoreSnapshot> {
    const selected = await firstValueFrom(this.buildService.selectedBuild$);
    return {
      discs: await this.db.getAllDiscs(),
      shareCustomizations: await this.db.getAllShareCustomizations(),
      builds: this.buildService.getBuilds(),
      loadouts: this.discLoadoutService.getAllLoadouts(),
      plans: this.upgradePlanService.getPlans(),
      selectedBuildId: selected?.id ?? null,
    };
  }

  private async restoreSnapshot(snapshot: StoreSnapshot): Promise<void> {
    try {
      await this.writeDexieStores(snapshot.discs, snapshot.shareCustomizations, true, true);
      await this.discService.loadDiscsFromDb();
      await this.buildService.importBuildList(snapshot.builds, true);
      // The exact earlier list, past the loadout cap if it was already over it
      this.discLoadoutService.restoreLoadouts(snapshot.loadouts);
      this.upgradePlanService.importPlanList(snapshot.plans, true);
      // Replacing the builds clears the selection; put it back (trunk 7.1.20)
      const selected = snapshot.selectedBuildId ? this.buildService.getBuildById(snapshot.selectedBuildId) : undefined;
      if (selected) {
        this.buildService.selectBuild(selected);
      }
    } catch (error) {
      console.error('Failed to restore data after a failed import:', error);
    }
  }

  private writeDexieStores(
    discs: Disc[],
    customizations: ShareCustomization[],
    replaceDiscs: boolean,
    replaceCustomizations: boolean,
  ): Promise<unknown> {
    const db = this.db;
    // Only Dexie promises are chained inside the transaction; awaiting any other promise
    // there would let it commit early.
    return db.transaction('rw', [db.discs, db.shareCustomizations], () =>
      Dexie.Promise.resolve()
        .then(() => (replaceDiscs ? db.discs.clear() : undefined))
        .then(() => (replaceCustomizations ? db.shareCustomizations.clear() : undefined))
        .then(() => db.discs.bulkPut(discs))
        .then(() => db.shareCustomizations.bulkPut(customizations)),
    );
  }

  /**
   * Clear all user data, keeping reference data: builds, discs, loadouts, upgrade plans,
   * share customizations, and UID history, each through its owner so in-memory state resets
   * too (BUG-05). Lives here, not in DataImportService, so these services stay out of the
   * initial bundle; only the Data Manager uses it.
   */
  async clearUserData(): Promise<void> {
    await this.discService.clearAllDiscs();
    await this.db.shareCustomizations.clear();
    await this.buildService.clearAllBuilds();
    this.discLoadoutService.clearAllLoadouts();
    this.upgradePlanService.clearAllPlans();
    localStorage.removeItem(UID_HISTORY_STORAGE_KEY);
    localStorage.removeItem(OWNING_UID_STORAGE_KEY);
  }

  /**
   * Clear reference data and all user data
   */
  async clearAllData(): Promise<void> {
    await this.db.clearReferenceData();
    await this.clearUserData();
  }

  /**
   * Check if the import file version is compatible with the current app version
   */
  private checkVersionCompatibility(fileVersion: string): { compatible: boolean; message: string } {
    const supportedVersions = ['1.0', '2.0', '3.0', '3.1', '3.2']; // List of versions we can import

    // Parse version numbers for comparison
    const parseVersion = (version: string): number => {
      const [major, minor] = version.split('.').map(Number);
      return major * 100 + (minor || 0);
    };

    const fileVersionNum = parseVersion(fileVersion);
    const currentVersionNum = parseVersion(this.EXPORT_VERSION);

    // Check if version is supported
    if (!supportedVersions.includes(fileVersion)) {
      // Check if file is from a future version
      if (fileVersionNum > currentVersionNum) {
        return {
          compatible: false,
          message: `Import file is from a newer version (${fileVersion}). Please update ZZZ Optimizer to import this file.`,
        };
      }

      // Unknown/unsupported version
      return {
        compatible: false,
        message: `Unsupported import file version (${fileVersion}). Supported versions: ${supportedVersions.join(', ')}`,
      };
    }

    // File version is supported
    if (fileVersionNum < currentVersionNum) {
      // Older version - will be migrated
      return {
        compatible: true,
        message: `Import file will be migrated from version ${fileVersion} to ${this.EXPORT_VERSION}`,
      };
    }

    // Same version
    return {
      compatible: true,
      message: 'Import file version matches current version',
    };
  }

  /**
   * Check the file's checksum. Exports from before 3.1 have none and are
   * accepted so existing backups still import; from 3.1 on it is required.
   * This catches hand edits and damaged files. It is not tamper-proof: the
   * app's code is public, so a determined person could recompute it.
   */
  private checkIntegrity(data: ExportData): { valid: boolean; message: string } {
    if (!data || typeof data !== 'object') {
      return { valid: false, message: 'File is not an export' };
    }

    const [major, minor] = String(data.version || '1.0')
      .split('.')
      .map(Number);
    const needsChecksum = major > 3 || (major === 3 && (minor || 0) >= 1);
    if (!needsChecksum) {
      return { valid: true, message: 'Older export, no checksum' };
    }

    const { checksum, ...payload } = data;
    if (typeof checksum !== 'string' || checksum !== this.computeChecksum(payload)) {
      return {
        valid: false,
        message: 'The file was changed after it was exported or is damaged. Export it again from ZZZ Optimizer.',
      };
    }
    return { valid: true, message: 'Checksum matches' };
  }

  /**
   * 53-bit hash (cyrb53) of the export without its checksum. Synchronous and
   * works without a secure context, unlike crypto.subtle.
   */
  private computeChecksum(payload: Omit<ExportData, 'checksum'>): string {
    const text = JSON.stringify(payload);
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  }

  /**
   * Validate import data structure. Returns the first problem found.
   */
  private validateImportData(data: ExportData): { valid: boolean; message: string } {
    const message =
      this.validateArrayFields(data) ??
      this.findMissingField('Build', data.builds, ['id', 'agentId', 'equippedDiscs']) ??
      this.findMissingField('Disc', data.discs, ['uid', 'slot', 'set']) ??
      this.findInvalidLoadout(data.loadouts ?? []) ??
      this.findMissingField('Upgrade plan', data.upgradePlans ?? [], ['id', 'agentId']) ??
      this.findMissingField('Share customization', data.shareCustomizations ?? [], ['agentId']);

    return message ? { valid: false, message } : { valid: true, message: 'Import data is valid' };
  }

  private validateArrayFields(data: ExportData): string | null {
    // Check for required fields
    if (!data.builds) {
      return 'Missing builds data';
    }
    if (!data.discs) {
      return 'Missing discs data';
    }
    if (!Array.isArray(data.builds)) {
      return 'Builds data must be an array';
    }
    if (!Array.isArray(data.discs)) {
      return 'Discs data must be an array';
    }

    // Optional arrays (older files lack them)
    const optional: [string, unknown][] = [
      ['Loadouts', data.loadouts],
      ['Upgrade plans', data.upgradePlans],
      ['Share customizations', data.shareCustomizations],
    ];
    for (const [label, value] of optional) {
      if (value !== undefined && !Array.isArray(value)) {
        return `${label} data must be an array`;
      }
    }
    return null;
  }

  /**
   * The message for the first item missing one of `fields`, or null. `equippedDiscs` only has to
   * be present on builds (it may be empty), which `undefined` checks; other fields must be truthy.
   */
  private findMissingField<T extends object>(label: string, items: readonly T[], fields: string[]): string | null {
    for (let i = 0; i < items.length; i++) {
      const item = items[i] as Record<string, unknown>; // Read by field name only
      for (const field of fields) {
        const missing = label === 'Build' && field === 'equippedDiscs' ? item[field] === undefined : !item[field];
        if (missing) {
          return `${label} at index ${i} missing required field: ${field}`;
        }
      }
    }
    return null;
  }

  /** The message for the first loadout that cannot be used, or null. Loadouts are shared, so no agentId. */
  private findInvalidLoadout(loadouts: readonly unknown[]): string | null {
    for (let i = 0; i < loadouts.length; i++) {
      const problem = this.loadoutProblem(loadouts[i]);
      if (problem) {
        return `Loadout at index ${i} ${problem}`;
      }
    }
    return null;
  }

  private loadoutProblem(value: unknown): string | null {
    if (!value || typeof value !== 'object') {
      return 'is not a loadout';
    }
    const loadout = value as Partial<Record<keyof DiscLoadout, unknown>>; // Each field is checked below
    if (!loadout.id || typeof loadout.id !== 'string') {
      return 'missing required field: id';
    }
    if (typeof loadout.name !== 'string' || loadout.name.trim().length === 0) {
      return 'missing required field: name';
    }
    const discs = loadout.equippedDiscs;
    if (!discs || typeof discs !== 'object' || Array.isArray(discs)) {
      return 'missing required field: equippedDiscs';
    }
    // Each slot must hold a disc; the loadout modal reads uid and set from every one
    const isDisc = (disc: unknown) => {
      const d = disc as Partial<Disc> | null; // Read by field name only
      return !!d && typeof d === 'object' && !!d.uid && !!d.set;
    };
    return Object.values(discs).every(isDisc) ? null : 'has an invalid disc';
  }

  /**
   * Migrate data from older versions to current format
   */
  private migrateData(data: ExportData, fromVersion: string): ExportData {
    const migratedData = { ...data };

    // Version 3.0 added loadouts; earlier files have none. Build fields added since 1.0
    // (W-Engine refinement, toggle flags, enabledDiscs, the PEN_Ratio name) are filled by
    // normalizeStoredBuild when the builds are imported, the same as when they are loaded.
    if (fromVersion === '1.0' || fromVersion === '2.0') {
      migratedData.loadouts = migratedData.loadouts ?? [];
    }

    // Version 3.2 added upgradePlans and shareCustomizations. They stay undefined for older
    // files, so Replace mode keeps the current plans and share settings.

    // Update version to current
    migratedData.version = this.EXPORT_VERSION;

    return migratedData;
  }

  /**
   * Read file from input element
   */
  async readFileAsText(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        if (e.target?.result) {
          // readAsText below always produces a string result
          resolve(e.target.result as string);
        } else {
          reject(new Error('Failed to read file'));
        }
      };
      reader.onerror = () => reject(new Error('File reading error'));
      reader.readAsText(file);
    });
  }
}
