import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { DbService } from './db.service';
import { AgentService } from './agent.service';
import { WEngineService } from './wengine.service';
import { DiscSetService } from './disc-set.service';
import { DataTransformerService } from './data-transformer.service';
import { DiscSetDataService } from './disc-set-data.service';
import { Agent } from '../models/agent.model';
import { WEngine } from '../models/wengine.model';
import { DISC_SET_EQUIPMENT_IDS } from '../constants/disc-set-ids';
import { versionedUrl } from '../utils/versioned-url';

/**
 * Data Import Service
 *
 * Handles two kinds of data:
 *
 * 1. REFERENCE DATA (from assets/data/*.json):
 *    - agents.json, wengines.json, equipment/*.json (disc sets)
 *    - Loaded on the first run and again after a version change
 *    - Never modified by the user
 *    - Provides the game database for builds
 *
 * 2. USER DATA (user's personal data): the disc inventory and share image settings in IndexedDB;
 *    builds, upgrade plans, disc loadouts and UID history in localStorage. Backups (export and
 *    import) go through BuildImportExportService; this service only loads, checks and clears
 *    reference data.
 */
@Injectable({
  providedIn: 'root',
})
export class DataImportService {
  private readonly http = inject(HttpClient);
  private readonly db = inject(DbService);
  private readonly agentService = inject(AgentService);
  private readonly wEngineService = inject(WEngineService);
  private readonly discSetService = inject(DiscSetService);
  private readonly transformer = inject(DataTransformerService);
  private readonly discSetData = inject(DiscSetDataService);

  /**
   * Import REFERENCE DATA from assets/data/agents.json, wengines.json and the disc set files in equipment/,
   * replacing the stored reference tables in one transaction
   */
  async importReferenceDataFromIndividualFiles(): Promise<{ agents: number; wEngines: number; discSets: number }> {
    try {
      // Load the index files to get IDs
      const agentsData = await firstValueFrom(this.http.get<any>(versionedUrl('assets/data/agents.json')));
      const wEnginesIndex = await firstValueFrom(this.http.get<any>(versionedUrl('assets/data/wengines.json')));

      // Handle both array and object formats for agents
      let agentIds: string[];
      let agentsIndex: any;

      if (Array.isArray(agentsData)) {
        // Array format: extract IDs from the 'id' field
        agentIds = agentsData.map((agent) => String(agent.id));
        // Create an index object for backward compatibility
        agentsIndex = {};
        agentsData.forEach((agent) => {
          agentsIndex[String(agent.id)] = agent;
        });
      } else {
        // Object format: use keys directly
        agentIds = Object.keys(agentsData);
        agentsIndex = agentsData;
      }

      const wEngineIds = Object.keys(wEnginesIndex);

      // Transform all agents directly from agents.json (now includes Icon field). One agent
      // that fails to transform is skipped, as transformWEngines already does for W-Engines.
      const agents: Agent[] = [];
      for (const id of agentIds) {
        try {
          const agent = this.transformer.transformAgentWithDetailedStats(id, agentsIndex[id]);
          if (agent) {
            agents.push(agent);
          }
        } catch (error) {
          console.warn(`Failed to transform agent ${id}:`, error);
        }
      }

      // Load W-Engines from wengines.json (already has correct level 60 stats and Effect.Properties)
      const wEngines = wEngineIds
        .map((id) => this.transformer.transformWEngines({ [id]: wEnginesIndex[id] })[0])
        .filter((w): w is WEngine => w !== undefined);

      // The disc set files come from the shared loader the stat and scoring services already
      // started, so they are not requested twice. A file that fails to load fails the import, so
      // the previous reference data stays in place and the next start retries.
      await this.discSetData.loadDiscSetData();
      const discSets = DISC_SET_EQUIPMENT_IDS.map(
        (id) => this.transformer.transformDiscSets({ [id]: this.discSetData.getDiscSetById(id) })[0],
      );

      // Clear and write in one transaction, stamping the version last: if any step fails,
      // the old tables and version stay as they were. Only Dexie promises are chained inside
      // (no await of other promises), which would end the transaction early.
      const db = this.db;
      const version = db.getCurrentAppVersion();
      await db.transaction('rw', [db.agents, db.wEngines, db.discSets, db.metadata], () =>
        db.agents
          .clear()
          .then(() => db.wEngines.clear())
          .then(() => db.discSets.clear())
          .then(() => db.agents.bulkPut(agents))
          .then(() => db.wEngines.bulkPut(wEngines))
          .then(() => db.discSets.bulkPut(discSets))
          .then(() => db.metadata.put({ key: 'dataVersion', value: version })),
      );

      // Refresh the in-memory copies from the new tables
      await this.agentService.loadAgents();
      await this.wEngineService.loadWEngines();
      await this.discSetService.reloadDiscSets();

      return {
        agents: agents.length,
        wEngines: wEngines.length,
        discSets: discSets.length,
      };
    } catch (error) {
      console.error('Error importing from individual files:', error);
      throw error;
    }
  }

  /**
   * Clear only REFERENCE DATA (keeps user data intact)
   */
  async clearReferenceData(): Promise<void> {
    await this.db.clearReferenceData();
  }

  /**
   * Check if data needs to be reloaded due to version mismatch
   * This returns true if the app version changed since data was last loaded
   */
  async needsDataReload(): Promise<boolean> {
    return await this.db.needsDataReload();
  }
}
