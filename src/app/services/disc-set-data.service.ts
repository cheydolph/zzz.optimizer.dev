// Loads disc set data once and shares it, so each service doesn't fetch its own copy
import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { DISC_SET_EQUIPMENT_IDS } from '../constants/disc-set-ids';
import { versionedUrl } from '../utils/versioned-url';

export interface DiscSetEquipmentData {
  Id: number;
  Name: string;
  Desc2: string;
  Desc4: string;
  '4pcEffect':
    | {
        Properties: Array<{
          Name: string;
          Name2: string;
          Format: string;
          Value: number;
        }>;
      }
    | Array<{
        Condition?: {
          Type: string;
          Stat: string;
          Operator: string;
          Value: number;
        };
        Properties: Array<{
          Name: string;
          Name2: string;
          Format: string;
          Value: number;
        }>;
      }>;
}

@Injectable({
  providedIn: 'root',
})
export class DiscSetDataService {
  private discSetEquipmentData: { [setName: string]: DiscSetEquipmentData } = {};
  private discSetEquipmentById: { [setId: string]: DiscSetEquipmentData } = {};
  private loadPromise: Promise<void> | null = null;
  private isLoaded = false;

  constructor(private http: HttpClient) {}

  /**
   * Load disc set equipment data once and cache it
   * Subsequent calls return immediately if already loaded
   */
  async loadDiscSetData(): Promise<void> {
    // If already loaded, return immediately
    if (this.isLoaded) {
      return Promise.resolve();
    }

    // If currently loading, return existing promise
    if (this.loadPromise) {
      return this.loadPromise;
    }

    // Start loading
    this.loadPromise = this.loadDataInternal();
    return this.loadPromise;
  }

  private async loadDataInternal(): Promise<void> {
    const promises = DISC_SET_EQUIPMENT_IDS.map((id) =>
      firstValueFrom(this.http.get<DiscSetEquipmentData>(versionedUrl(`assets/data/equipment/${id}.json`))).catch(
        () => null,
      ),
    );

    const results = await Promise.all(promises);
    const missingIds: string[] = [];
    results.forEach((data, index) => {
      if (data) {
        this.discSetEquipmentData[data.Name] = data;
        this.discSetEquipmentById[DISC_SET_EQUIPMENT_IDS[index]] = data;
      } else {
        missingIds.push(DISC_SET_EQUIPMENT_IDS[index]);
      }
    });

    // A missing set used to be dropped silently, and its bonuses vanished from every stat
    // for the session. Fail instead, and let the next call retry.
    if (missingIds.length > 0) {
      this.loadPromise = null;
      const error = new Error(`Disc set data failed to load for set IDs ${missingIds.join(', ')}`);
      console.error('DiscSetDataService:', error.message);
      throw error;
    }

    this.isLoaded = true;
  }

  /**
   * Get disc set equipment data (must call loadDiscSetData first)
   */
  getDiscSetEquipmentData(): { [setName: string]: DiscSetEquipmentData } {
    if (!this.isLoaded) {
      // Empty before the first load; after a partial failure, the sets that did load
      console.warn('DiscSetDataService: Data not fully loaded, returning what is available');
    }
    return this.discSetEquipmentData;
  }

  /**
   * Get specific disc set by name
   */
  getDiscSet(setName: string): DiscSetEquipmentData | undefined {
    return this.discSetEquipmentData[setName];
  }

  /**
   * Get the raw equipment file for a set ID from DISC_SET_EQUIPMENT_IDS (must call loadDiscSetData first)
   */
  getDiscSetById(setId: string): DiscSetEquipmentData | undefined {
    return this.discSetEquipmentById[setId];
  }

  /**
   * Check if data is loaded
   */
  isDataLoaded(): boolean {
    return this.isLoaded;
  }
}
