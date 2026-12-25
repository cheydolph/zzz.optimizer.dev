import { Injectable } from '@angular/core';
import Dexie, { Table } from 'dexie';
import { Agent } from '../models/agent.model';
import { WEngine } from '../models/wengine.model';
import { Disc } from '../models/disc.model';
import type { DiscSet } from './disc-set.service';
import { environment } from '../../environments/environment';

interface AppMetadata {
  key: string;
  value: string;
}

interface ShareCustomization {
  agentId: string;
  customAgentImage?: string;
  customBackgroundImage?: string;
  customBarImage?: string;
  agentImageArtist?: string;
  backgroundImageArtist?: string;
  barImageArtist?: string;
  accentColor?: string;
}

/**
 * Database Service
 *
 * What lives where:
 * - agents, wEngines, discSets tables = REFERENCE DATA (game database, loaded from assets on the
 *   first run and again after a version change)
 * - discs table = USER DATA (the user's disc inventory)
 * - shareCustomizations table = USER DATA (share image settings per agent)
 * - metadata table = the version the reference data was loaded for
 *
 * Reference data is loaded from assets/data (agents.json, wengines.json, equipment/*.json) and
 * users never modify it. Builds, upgrade plans, disc loadouts, the UID history and the owning UID
 * are user data too, but they live in localStorage (BuildService, UpgradePlanService,
 * DiscLoadoutService, the character tab), not in this database.
 */
@Injectable({
  providedIn: 'root',
})
export class DbService extends Dexie {
  // The Table fields below are assigned by Dexie in the constructor through this.version().stores()
  // REFERENCE DATA - Loaded from assets, not user-modifiable
  agents!: Table<Agent, string>;
  wEngines!: Table<WEngine, string>;
  discSets!: Table<DiscSet, string>;

  // USER DATA - Created and managed by users
  discs!: Table<Disc, string>;

  // APP METADATA - the dataVersion record: the app version the reference data was loaded for
  metadata!: Table<AppMetadata, string>;

  // SHARE CUSTOMIZATIONS - User's custom share image settings per agent
  shareCustomizations!: Table<ShareCustomization, string>;

  constructor() {
    super('ZZZOptimizerDB');

    this.version(1).stores({
      // Reference data tables
      agents: 'id, name, rarity, element, specialty',
      wEngines: 'id, name, rarity, specialty',

      // User data tables
      discs: 'uid, slot, set, rarity, equippedBy',
    });

    // Version 2: Add disc sets table
    this.version(2).stores({
      // Reference data tables
      agents: 'id, name, rarity, element, specialty',
      wEngines: 'id, name, rarity, specialty',
      discSets: 'id, name',

      // User data tables
      discs: 'uid, slot, set, rarity, equippedBy',
    });

    // Version 3: Add metadata table for version tracking
    this.version(3).stores({
      // Reference data tables
      agents: 'id, name, rarity, element, specialty',
      wEngines: 'id, name, rarity, specialty',
      discSets: 'id, name',

      // User data tables
      discs: 'uid, slot, set, rarity, equippedBy',

      // App metadata
      metadata: 'key',
    });

    // Version 4: Add shareCustomizations table for per-agent share image settings
    this.version(4).stores({
      // Reference data tables
      agents: 'id, name, rarity, element, specialty',
      wEngines: 'id, name, rarity, specialty',
      discSets: 'id, name',

      // User data tables
      discs: 'uid, slot, set, rarity, equippedBy',

      // App metadata
      metadata: 'key',

      // Share customizations
      shareCustomizations: 'agentId',
    });
  }

  async getAgent(id: string): Promise<Agent | undefined> {
    return await this.agents.get(id);
  }

  async getAllAgents(): Promise<Agent[]> {
    return await this.agents.toArray();
  }

  async getAllWEngines(): Promise<WEngine[]> {
    return await this.wEngines.toArray();
  }

  // Disc operations
  async addDisc(disc: Disc): Promise<string> {
    return await this.discs.add(disc);
  }

  /** Delete every disc in one operation. */
  async clearDiscs(): Promise<void> {
    await this.discs.clear();
  }

  /**
   * Add or overwrite many discs in one transaction: either all are saved or,
   * if any write fails, none are.
   */
  async putDiscs(discs: Disc[]): Promise<void> {
    await this.transaction('rw', this.discs, async () => {
      await this.discs.bulkPut(discs);
    });
  }

  async updateDisc(uid: string, changes: Partial<Disc>): Promise<number> {
    return await this.discs.update(uid, changes);
  }

  /**
   * Change fields of many stored discs in one operation. A disc that is no longer stored is
   * skipped, not added back.
   */
  async updateDiscs(updates: { key: string; changes: Partial<Disc> }[]): Promise<void> {
    await this.discs.bulkUpdate(updates);
  }

  async getAllDiscs(): Promise<Disc[]> {
    return await this.discs.toArray();
  }

  // Disc Set operations
  async getAllDiscSets(): Promise<DiscSet[]> {
    return await this.discSets.toArray();
  }

  // Clear reference data only
  async clearReferenceData(): Promise<void> {
    await this.agents.clear();
    await this.wEngines.clear();
    await this.discSets.clear();
  }

  // Check if reference data is loaded
  async hasReferenceData(): Promise<boolean> {
    const agentCount = await this.agents.count();
    const wEngineCount = await this.wEngines.count();
    const discSetCount = await this.discSets.count();
    return agentCount > 0 && wEngineCount > 0 && discSetCount > 0;
  }

  // Version tracking methods
  async getStoredDataVersion(): Promise<string | null> {
    try {
      const record = await this.metadata.get('dataVersion');
      return record?.value || null;
    } catch {
      return null;
    }
  }

  getCurrentAppVersion(): string {
    return environment.appVersion;
  }

  /**
   * Check if reference data needs to be reloaded due to version mismatch
   * Returns true if:
   * - No data exists
   * - Stored version doesn't match current app version
   */
  async needsDataReload(): Promise<boolean> {
    const hasData = await this.hasReferenceData();
    if (!hasData) {
      return true;
    }

    const storedVersion = await this.getStoredDataVersion();
    const currentVersion = this.getCurrentAppVersion();

    if (!storedVersion) {
      return true;
    }

    if (storedVersion !== currentVersion) {
      return true;
    }

    return false;
  }

  /**
   * Force the next startup to re-seed reference data from assets.
   *
   * The version gate above only fires when the app version changes, so game data
   * that drifts within a single release (a new agent added to agents.json, or a
   * service worker that served a stale copy during the last reseed) stays stale
   * indefinitely. Callers that detect such drift - e.g. an Enka import returning
   * agent IDs we don't recognize - use this to recover on the next reload.
   */
  async invalidateReferenceData(): Promise<void> {
    await this.metadata.delete('dataVersion');
  }

  // Share customization operations
  async getShareCustomization(agentId: string): Promise<ShareCustomization | undefined> {
    return await this.shareCustomizations.get(agentId);
  }

  async saveShareCustomization(customization: ShareCustomization): Promise<string> {
    return await this.shareCustomizations.put(customization);
  }

  async deleteShareCustomization(agentId: string): Promise<void> {
    await this.shareCustomizations.delete(agentId);
  }

  async getAllShareCustomizations(): Promise<ShareCustomization[]> {
    return await this.shareCustomizations.toArray();
  }
}

// Export the interface for use in other services
export type { ShareCustomization };
