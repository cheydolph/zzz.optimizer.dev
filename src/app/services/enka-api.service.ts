import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, throwError, from, timer } from 'rxjs';
import { switchMap, catchError, retryWhen, mergeMap, map } from 'rxjs/operators';
import { UID_IMPORT_MESSAGES, UidImportError } from '../utils/uid-import-errors';
import { Disc, MainStatType, SubStat, SubStatType } from '../models/disc.model';
import { DiscSlot } from '../models/agent.model';
import { WEngine } from '../models/wengine.model';
import { DbService } from './db.service';
import { DISC_MAIN_STAT_MAX } from '../constants/main-stat-possibilities';
import { environment } from '../../environments/environment';

// Enka API response interfaces
interface EnkaResponse {
  PlayerInfo: {
    SocialDetail?: {
      ProfileDetail?: {
        Nickname: string;
        Level: number;
      };
    };
    ShowcaseDetail?: {
      AvatarList: EnkaCharacter[];
    };
  };
}

interface EnkaCharacter {
  Id: number;
  Level: number;
  TalentLevel: number; // Mindscape level (0-6)
  CoreSkillEnhancement: number; // Core skill unlocked enhancements (A-F)
  ClaimedRewardList?: number[]; // Agent promotion rewards
  Weapon?: {
    Id: number;
    Level: number;
    Uid: number;
    BreakLevel: number; // W-Engine modification level
    UpgradeLevel: number; // W-Engine phase level (0-5)
  };
  EquippedList?: EnkaEquipment[];
}

interface EnkaEquipment {
  Slot: number; // 1-6
  Equipment: {
    Id: number;
    Level: number;
    MainPropertyList?: {
      PropertyId: number;
      PropertyValue: number;
    }[];
    RandomPropertyList?: {
      PropertyId: number;
      PropertyValue: number;
      PropertyLevel: number; // Number of rolls
    }[];
  };
}

// Property ID mappings from Enka to app stat types (from official docs)
const MAIN_STAT_PROPERTY_MAP: { [key: number]: MainStatType } = {
  11101: 'HP', // HP [Base]
  11102: 'HP%', // HP%
  11103: 'HP', // HP [Flat]
  12101: 'ATK', // ATK [Base]
  12102: 'ATK%', // ATK%
  12103: 'ATK', // ATK [Flat]
  13101: 'DEF', // Def [Base]
  13102: 'DEF%', // Def%
  13103: 'DEF', // Def [Flat]
  20101: 'CRIT_Rate', // Crit Rate [Base]
  20103: 'CRIT_Rate', // Crit Rate [Flat]
  21101: 'CRIT_DMG', // Crit DMG [Base]
  21103: 'CRIT_DMG', // Crit DMG [Flat]
  23101: 'PEN_Ratio', // Pen Ratio [Base]
  23103: 'PEN_Ratio', // Pen Ratio [Flat]
  30501: 'Energy_Regen', // Energy Regen [Base]
  30502: 'Energy_Regen', // Energy Regen%
  30503: 'Energy_Regen', // Energy Regen [Flat]
  31201: 'Anomaly_Proficiency', // Anomaly Proficiency [Base]
  31203: 'Anomaly_Proficiency', // Anomaly Proficiency [Flat]
  31401: 'Anomaly_Mastery', // Anomaly Mastery [Base]
  31402: 'Anomaly_Mastery', // Anomaly Mastery%
  31403: 'Anomaly_Mastery', // Anomaly Mastery [Flat]
  12201: 'Impact', // Impact [Base]
  12202: 'Impact', // Impact%
  // Element DMG stats
  31501: 'Element_DMG', // Physical DMG Bonus [Base]
  31503: 'Element_DMG', // Physical DMG Bonus [Flat]
  31601: 'Element_DMG', // Fire DMG Bonus [Base]
  31603: 'Element_DMG', // Fire DMG Bonus [Flat]
  31701: 'Element_DMG', // Ice DMG Bonus [Base]
  31703: 'Element_DMG', // Ice DMG Bonus [Flat]
  31801: 'Element_DMG', // Electric DMG Bonus [Base]
  31803: 'Element_DMG', // Electric DMG Bonus [Flat]
  // Wind element property IDs (v3.0) - Verified via Enka import for UID 1000016935 (Velina)
  32301: 'Element_DMG', // Wind DMG Bonus [Base] - ASSUMED (following pattern, not yet observed)
  32303: 'Element_DMG', // Wind DMG Bonus [Flat] - CONFIRMED (observed on Velina disc slot 5)
  31901: 'Element_DMG', // Ether DMG Bonus [Base]
  31903: 'Element_DMG', // Ether DMG Bonus [Flat]
};

// Temporary type that includes Impact/Energy_Regen for API parsing
// We'll filter these out since they can't actually be disc substats
type EnkaSubStatType = SubStatType | 'Impact' | 'Energy_Regen' | 'Anomaly_Mastery';

const SUBSTAT_PROPERTY_MAP: { [key: number]: EnkaSubStatType } = {
  11103: 'HP', // HP [Flat]
  11102: 'HP%', // HP%
  12103: 'ATK', // ATK [Flat]
  12102: 'ATK%', // ATK%
  13103: 'DEF', // Def [Flat]
  13102: 'DEF%', // Def%
  20103: 'CRIT_Rate', // Crit Rate [Flat]
  21103: 'CRIT_DMG', // Crit DMG [Flat]
  23203: 'PEN', // PEN [Flat]
  23103: 'PEN', // Pen Ratio [Flat] - maps to PEN
  31203: 'Anomaly_Proficiency', // Anomaly Proficiency [Flat]
  31403: 'Anomaly_Mastery', // Anomaly Mastery [Flat]
  30503: 'Energy_Regen', // Energy Regen [Flat] - Invalid but Enka may send it
  12202: 'Impact', // Impact% - Invalid but Enka may send it
};

// Disc set ID mapping (Enka disc set ID to app disc set name)
// The disc ID from Enka is formatted as: [SetID][Slot] (e.g., 32241 = set 3220, slot 1)
// We extract the set by dividing by 10 and rounding down to nearest 100
const DISC_SET_MAP: { [key: number]: string } = {
  31000: 'Woodpecker Electro',
  31100: 'Puffer Electro',
  31200: 'Shockstar Disco',
  31300: 'Freedom Blues',
  31400: 'Hormone Punk',
  31500: 'Soul Rock',
  31600: 'Swing Jazz',
  31800: 'Chaos Jazz',
  31900: 'Proto Punk',
  32200: 'Inferno Metal',
  32300: 'Chaotic Metal',
  32400: 'Thunder Metal',
  32500: 'Polar Metal',
  32600: 'Fanged Metal',
  32700: 'Branch & Blade Song',
  32800: 'Astral Voice',
  32900: 'Shadow Harmony',
  33000: "Phaethon's Melody",
  33100: 'Yunkui Tales',
  33200: 'King of the Summit',
  33300: "Dawn's Bloom",
  33400: 'Moonlight Lullaby',
  33500: 'White Water Ballad',
  33600: 'Shining Aria',
  33700: 'Bunny in Wonderland',
  33800: 'Notes From the Chained',
  33900: 'Wuthering Salon',
  34000: 'The Sky Ablaze',
  34100: 'Feathered Fate',
  34200: 'Thorned Rose',
  34300: 'Monument of the Star',
  34400: 'Bloodwing Nocturne',
};

@Injectable({
  providedIn: 'root',
})
export class EnkaApiService {
  private readonly http = inject(HttpClient);
  private readonly dbService = inject(DbService);

  // Cloudflare Worker proxy URL, set in src/environments/environment.ts and
  // environment.prod.ts. It is public: it ships in the built app, so the
  // Worker itself must limit what it does (see cloudflare-worker.js).
  private readonly CLOUDFLARE_WORKER = environment.enkaProxyUrl;

  /**
   * Fetch player data from Enka Network API by UID, through our Cloudflare Worker.
   *
   * All traffic goes through our own Worker. Public CORS proxies were used as a fallback before
   * (BUILD-16), but sending a player's UID through a third party let an unrelated operator log UIDs
   * or alter the response, so without a configured Worker the import fails with a clear message.
   * Retries rate-limit errors (429) with exponential backoff.
   */
  fetchPlayerData(uid: string): Observable<EnkaImportResult> {
    if (!this.CLOUDFLARE_WORKER) {
      return throwError(() => new UidImportError(UID_IMPORT_MESSAGES.notConfigured));
    }
    // The UID is sent trimmed and encoded; the worker accepts digits only, so check that first
    const trimmedUid = uid.trim();
    if (!/^\d+$/.test(trimmedUid)) {
      return throwError(() => new UidImportError(UID_IMPORT_MESSAGES.badUid));
    }
    // fresh=1 bypasses the worker's 5 minute cache - imports are always user
    // initiated, and serving a stale profile makes the app report that builds
    // are up to date when the user just changed their gear in game.
    const requestUrl = `${this.CLOUDFLARE_WORKER}?uid=${encodeURIComponent(trimmedUid)}&fresh=1`;

    return this.http.get<EnkaResponse>(requestUrl).pipe(
      // Rate limited (429): back off and retry
      retryWhen((errors) =>
        errors.pipe(
          mergeMap((error, index) => {
            // Only retry when Enka rate limits. Our own worker's per-IP limit
            // lasts a minute, so retrying it would only use up more of it.
            if (error.status === 429 && !EnkaApiService.isProxyRateLimit(error) && index < 3) {
              const delay = Math.pow(2, index) * 500; // 500ms, 1s, 2s
              return timer(delay);
            }
            // Don't retry other errors
            return throwError(() => error);
          }),
        ),
      ),
      // A captive portal or intercepting proxy on the user's network can answer
      // 200 with something else, so the body is inspected before it is treated as a profile.
      map((response) => this.assertUsableResponse(response)),
      switchMap((response) => from(this.transformEnkaData(uid, response))),
      catchError((error) => {
        console.error('Enka API error:', error);
        return throwError(() => new UidImportError(this.describeError(error)));
      }),
    );
  }

  /**
   * Guard against the import endpoint handing back something that is not a profile.
   *
   * The Cloudflare Worker rejects non-JSON upstream responses, but a captive
   * portal or an intercepting proxy on the user's network can still answer 200
   * with an error payload or an HTML page, which Angular surfaces as a string
   * rather than an object. Without this check the failure would surface much
   * later as a confusing transform error.
   */
  private assertUsableResponse(response: EnkaResponse): EnkaResponse {
    if (!response || typeof response !== 'object') {
      throw { status: 502, proxyFailure: true };
    }

    // Every real ZZZ profile response carries PlayerInfo. Its absence means
    // the proxy returned an error envelope, or Enka returned an error body
    // that the proxy flattened into a 200.
    if (!('PlayerInfo' in response) || !response.PlayerInfo) {
      throw { status: 502, proxyFailure: true };
    }

    return response;
  }

  /** The worker's own per-IP limit, as opposed to Enka rate limiting it. */
  private static isProxyRateLimit(error: { error?: unknown }): boolean {
    const body = error?.error as { error?: string } | null | undefined;
    return !!body && typeof body === 'object' && body.error === 'proxy_rate_limited';
  }

  /**
   * Turn a failed request into a message that tells the user what actually
   * went wrong and what (if anything) they can do about it.
   *
   * The status codes below are the ones Enka documents for
   * /api/zzz/uid/{uid}, plus the codes our own Cloudflare Worker adds when it
   * cannot reach Enka at all. Keeping them distinct matters because the fixes
   * are completely different: a 404 is the user's problem to solve, a 424 is
   * miHoYo's, and a 502 is ours.
   */
  private describeError(error: {
    status?: number;
    proxyFailure?: boolean;
    configurationMissing?: boolean;
    error?: unknown;
  }): string {
    const m = UID_IMPORT_MESSAGES;

    // No import endpoint is configured. Checked first: it also carries status 0.
    if (error?.configurationMissing) {
      return m.notConfigured;
    }

    // No HTTP status at all means the request worked but turning the profile
    // into builds failed (transformEnkaData threw), not that the UID is wrong.
    if (typeof error?.status !== 'number') {
      return m.unreadable;
    }

    switch (error.status) {
      case 0:
        // No HTTP response reached us: offline, DNS failure, blocked by an
        // extension, or the request was rejected before it left the browser.
        return m.offline;
      case 400:
        return m.badUid;
      case 403:
        return m.refused;
      case 404:
        return m.notFound;
      case 424:
        // Enka's documented "cannot get data from the game" code. Nearly always
        // ZZZ version maintenance, which lasts hours - retrying now is pointless.
        return m.maintenance;
      case 429:
        return EnkaApiService.isProxyRateLimit(error) ? m.tooManyImports : m.serviceBusy;
    }

    // 500, and 502/503/504 from our worker when Enka is unreachable or
    // answered with something that is not a profile
    if (error.status >= 500) {
      return m.serviceDown;
    }

    return m.fetchFailed;
  }

  /**
   * Transform Enka API response into app data models
   */
  private async transformEnkaData(uid: string, data: EnkaResponse): Promise<EnkaImportResult> {
    const builds: EnkaBuildData[] = [];
    const discs: Disc[] = [];
    const unknownAgentIds: string[] = [];

    const avatarList = data.PlayerInfo?.ShowcaseDetail?.AvatarList || [];

    // Get reference data for validation, indexed by id: every showcased agent and its
    // W-Engine is looked up, and a linear scan of ~100 W-Engines per agent adds up for no reason.
    const [referenceAgents, referenceWEngines] = await Promise.all([
      this.dbService.getAllAgents(),
      this.dbService.getAllWEngines(),
    ]);
    const agentsById = new Map(referenceAgents.map((a) => [a.id, a]));
    const wEnginesById = new Map(referenceWEngines.map((w) => [w.id, w]));

    for (const character of avatarList) {
      // Validate agent exists in reference data
      const agentId = character.Id.toString();
      const agent = agentsById.get(agentId);

      if (!agent) {
        // Agent is missing from local reference data - usually means the app's
        // game data predates this agent's release. Track it so the caller can
        // tell the user instead of silently reporting "everything up to date".
        console.warn(`Unknown agent ID from Enka: ${agentId}`);
        unknownAgentIds.push(agentId);
        continue;
      }

      // Transform W-Engine
      const { wEngine, wEngineLevel, wEngineRefinement } = this.transformWeapon(character, wEnginesById);

      // Transform Discs
      const characterDiscs = this.transformCharacterDiscs(character, agentId, discs);

      // Mindscape level from TalentLevel field
      const mindscapeLevel = character.TalentLevel || 0;

      builds.push({
        agentId,
        level: character.Level,
        mindscapeLevel,
        wEngine,
        wEngineLevel,
        wEngineRefinement,
        discs: characterDiscs,
      });
    }

    const playerInfo = data.PlayerInfo?.SocialDetail?.ProfileDetail;

    return {
      uid,
      playerName: playerInfo?.Nickname || 'Unknown',
      playerLevel: playerInfo?.Level || 0,
      builds,
      totalDiscs: discs.length,
      unknownAgentIds,
      showcaseCount: avatarList.length,
      timestamp: new Date().toISOString(),
    };
  }

  /** The showcased W-Engine, if the app knows it; refinement 1 unless a known W-Engine is equipped. */
  private transformWeapon(
    character: EnkaCharacter,
    wEnginesById: Map<string, WEngine>,
  ): { wEngine: WEngine | undefined; wEngineLevel: number | undefined; wEngineRefinement: number } {
    let wEngine: WEngine | undefined;
    let wEngineLevel: number | undefined;
    let wEngineRefinement: number = 1;

    if (character.Weapon) {
      const wEngineId = character.Weapon.Id.toString();
      wEngine = wEnginesById.get(wEngineId);

      if (!wEngine) {
        console.warn(`Unknown W-Engine ID from Enka: ${wEngineId}`);
      } else {
        wEngineLevel = character.Weapon.Level;
        // UpgradeLevel is the W-Engine Phase Level which represents refinement (W1-W5)
        // UpgradeLevel 1 = W1, UpgradeLevel 5 = W5
        wEngineRefinement = Math.max(1, Math.min(character.Weapon.UpgradeLevel || 1, 5));
      }
    }
    return { wEngine, wEngineLevel, wEngineRefinement };
  }

  /** The character's discs by slot; each transformed disc is also appended to `discs`, in Enka's order. */
  private transformCharacterDiscs(
    character: EnkaCharacter,
    agentId: string,
    discs: Disc[],
  ): { [key in DiscSlot]?: Disc } {
    const characterDiscs: { [key in DiscSlot]?: Disc } = {};

    if (character.EquippedList) {
      for (const equipped of character.EquippedList) {
        const disc = this.transformDisc(equipped, agentId);
        if (disc) {
          characterDiscs[disc.slot] = disc;
          discs.push(disc);
        } else {
          console.warn(`  Failed to transform disc in slot ${equipped.Slot}`);
        }
      }
    } else {
      console.warn(`Character ${agentId} has no EquippedList!`);
    }
    return characterDiscs;
  }

  /**
   * Transform Enka disc equipment to app Disc model
   */
  private transformDisc(equipped: EnkaEquipment, agentId: string): Disc | null {
    const disc = equipped.Equipment;
    const slot = this.mapSlotToDiscSlot(equipped.Slot);

    if (!slot) {
      console.warn(`Invalid disc slot: ${equipped.Slot}`);
      return null;
    }

    // Get disc set name and rarity
    // Disc ID format: [SuitId][Rarity][Slot] (e.g., 32241 = set 32200, rarity 4 (S), slot 1)
    // Extract: last digit = slot, 2nd last = rarity (2=B, 3=A, 4=S), rest = suit
    const discIdStr = disc.Id.toString();
    const rarityDigit = parseInt(discIdStr[discIdStr.length - 2]);
    const suitIdStr = discIdStr.substring(0, discIdStr.length - 2) + '00';
    const setId = parseInt(suitIdStr);

    const setName = DISC_SET_MAP[setId] || `Unknown Set ${setId}`;
    const rarity: 'B' | 'A' | 'S' = rarityDigit === 2 ? 'B' : rarityDigit === 3 ? 'A' : 'S';

    // Parse main stat
    const mainStatData = disc.MainPropertyList?.[0];
    if (!mainStatData) {
      console.warn(`Disc missing main stat`);
      return null;
    }

    const mainStatType = MAIN_STAT_PROPERTY_MAP[mainStatData.PropertyId];
    if (!mainStatType) {
      console.warn(`Unknown main stat property ID: ${mainStatData.PropertyId}`);
      return null;
    }

    // Calculate main stat value from app constants
    const mainStatValue = this.mainStatValueFor(slot, mainStatType);

    // Parse substats
    const subStats = this.transformSubstats(disc.RandomPropertyList);

    return {
      uid: `enka-${crypto.randomUUID()}`,
      slot,
      set: setName,
      rarity,
      level: disc.Level,
      mainStat: {
        type: mainStatType,
        value: mainStatValue,
      },
      subStats,
      equippedBy: agentId,
      lock: false,
    };
  }

  /** Main stat value of an S-rank +15 disc: fixed on Drives 1-3, DISC_MAIN_STAT_MAX on Drives 4-6. */
  private mainStatValueFor(slot: DiscSlot, mainStatType: MainStatType): number {
    let mainStatValue = 0;
    const slotNum = parseInt(slot.replace('Drive', ''));
    if (slotNum >= 1 && slotNum <= 3) {
      // Drive 1-3 have fixed main stats
      const fixedValues: Record<string, number> = {
        Drive1: 2200, // HP
        Drive2: 316, // ATK
        Drive3: 184, // DEF
      };
      mainStatValue = fixedValues[slot] || 0;
    } else if (slotNum >= 4 && slotNum <= 6) {
      // Drive 4-6 use DISC_MAIN_STAT_MAX lookup
      // slotNum (parsed from slot) is checked to be 4-6 just above
      const slotKey = slot as 'Drive4' | 'Drive5' | 'Drive6';
      const maxValues = DISC_MAIN_STAT_MAX[slotKey];
      if (maxValues && maxValues[mainStatType] !== undefined) {
        mainStatValue = maxValues[mainStatType];
      }
    }
    return mainStatValue;
  }

  /** Enka substats as app substats; unknown ones and Impact/Energy_Regen are skipped with a warning. */
  private transformSubstats(randomPropertyList: EnkaEquipment['Equipment']['RandomPropertyList']): SubStat[] {
    const subStats: SubStat[] = [];
    if (randomPropertyList) {
      for (const subStatData of randomPropertyList) {
        const subStatType = SUBSTAT_PROPERTY_MAP[subStatData.PropertyId];
        if (!subStatType) {
          console.warn(`Unknown substat property ID: ${subStatData.PropertyId}`);
          continue;
        }

        // Filter out Impact and Energy_Regen - these can only be main stats, not substats
        if (subStatType === 'Impact' || subStatType === 'Energy_Regen') {
          console.warn(`Ignoring invalid disc substat: ${subStatType} (property ID ${subStatData.PropertyId})`);
          continue;
        }

        // Convert substat value using rolls
        const subStatValue = this.convertSubstatValue(
          subStatData.PropertyId,
          subStatData.PropertyValue,
          subStatData.PropertyLevel || 1,
        );

        subStats.push({
          type: subStatType as SubStatType, // Safe cast after filtering
          value: subStatValue,
          rolls: subStatData.PropertyLevel || 1,
        });
      }
    }
    return subStats;
  }

  /**
   * Map Enka slot number (1-6) to app DiscSlot
   */
  private mapSlotToDiscSlot(slot: number): DiscSlot | null {
    const slotMap: { [key: number]: DiscSlot } = {
      1: 'Drive1',
      2: 'Drive2',
      3: 'Drive3',
      4: 'Drive4',
      5: 'Drive5',
      6: 'Drive6',
    };
    return slotMap[slot] || null;
  }

  /**
   * Convert Enka substat value to app value format
   * Substats need to be multiplied by PropertyLevel (number of rolls)
   */
  private convertSubstatValue(propertyId: number, value: number, propertyLevel: number): number {
    // Percentage stats: divide by 100, then multiply by rolls
    const percentagePropertyIds = [
      11102,
      12102,
      13102, // HP%, ATK%, DEF%
      20103, // CRIT_Rate
      21103, // CRIT_DMG
      23103, // PEN_Ratio
      30502,
      30503, // Energy_Regen
      31402,
      31403, // Anomaly_Mastery
      12202, // Impact%
    ];

    if (percentagePropertyIds.includes(propertyId)) {
      // Example: 240 value with 3 rolls → (240/100) * 3 = 2.4 * 3 = 7.2%
      // Round to 1 decimal place to avoid floating point errors like 7.1999999999999
      const result = (value / 100) * propertyLevel;
      return Math.round(result * 10) / 10;
    }

    // Flat stats: multiply by rolls
    // Example: 15 value with 3 rolls → 15 * 3 = 45
    // Round to nearest integer to avoid floating point errors
    return Math.round(value * propertyLevel);
  }
}

// Result types
export interface EnkaImportResult {
  uid: string;
  playerName: string;
  playerLevel: number;
  builds: EnkaBuildData[];
  totalDiscs: number;
  /** Agent IDs present on the profile but missing from local reference data. */
  unknownAgentIds: string[];
  /** Number of agents on the Enka showcase before any were filtered out. */
  showcaseCount: number;
  timestamp: string;
}

export interface EnkaBuildData {
  agentId: string;
  level: number;
  mindscapeLevel: number; // 0 to 6 from Enka, stored as AgentBuild.mindscapeLevel (number)
  wEngine?: WEngine;
  wEngineLevel?: number;
  wEngineRefinement?: number;
  discs: {
    [key in DiscSlot]?: Disc;
  };
}
