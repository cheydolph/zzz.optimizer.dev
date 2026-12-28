import { Injectable } from '@angular/core';
import { SPECIAL_ELEMENT_ICON_FILES } from '../constants/special-element-icons';
import { Element, Specialty } from '../models/agent.model';

/**
 * Service for mapping game data IDs and codes to application format
 */
@Injectable({
  providedIn: 'root',
})
export class DataMappingService {
  /**
   * Map raw game element codes to Element types
   */
  readonly elementMap: { [key: number]: Element } = {
    200: 'Physical',
    201: 'Fire',
    202: 'Ice',
    203: 'Electric',
    204: 'Wind',
    205: 'Ether',
    206: 'Lumen',
  };

  /**
   * Map raw game type codes to Specialty types
   * 1 = Attack, 2 = Stun, 3 = Anomaly, 4 = Support, 5 = Defense, 6 = Rupture, 7 = Armorer
   *
   * 7 = Armorer is confirmed: both released Armorers (Claret and Sunbringer)
   * carry specialty id 7 in agents.json.
   */
  readonly specialtyMap: { [key: number]: Specialty } = {
    1: 'Attack',
    2: 'Stun',
    3: 'Anomaly',
    4: 'Support',
    5: 'Defense',
    6: 'Rupture',
    7: 'Armorer',
  };

  /**
   * Map rank codes to rarity letters
   * 2 = B-rank, 3 = A-rank, 4+ = S-rank
   */
  readonly rarityMap: { [key: number]: 'S' | 'A' | 'B' } = {
    2: 'B',
    3: 'A',
    4: 'S',
    5: 'S',
  };

  /**
   * Get element from numeric code
   */
  getElement(code: number): Element {
    return this.elementMap[code] || 'Physical';
  }

  /**
   * Get specialty from numeric code
   */
  getSpecialty(code: number): Specialty {
    return this.specialtyMap[code] || 'Attack';
  }

  /**
   * Get specialty from string name (for weapon JSON format)
   */
  getSpecialtyFromName(name: string): Specialty {
    const nameMap: { [key: string]: Specialty } = {
      Attack: 'Attack',
      Stun: 'Stun',
      Anomaly: 'Anomaly',
      Support: 'Support',
      Defense: 'Defense',
      Rupture: 'Rupture',
      Armorer: 'Armorer',
    };
    return nameMap[name] || 'Attack';
  }

  /**
   * Get rarity from rank code
   */
  getRarity(rank: number): 'S' | 'A' | 'B' {
    return this.rarityMap[rank] || 'A';
  }

  /**
   * Get element icon path
   * Can accept a special element icon name (Frost, AuricInk, HonedEdge, GenesisFlare) or standard element
   */
  getElementIconPath(element: Element | string): string {
    // Check if it's a special element
    if (typeof element === 'string' && SPECIAL_ELEMENT_ICON_FILES[element]) {
      return `assets/data/images/elements/${SPECIAL_ELEMENT_ICON_FILES[element]}`;
    }

    // Standard element icons
    const iconMap: { [key in Element]: string } = {
      Physical: 'IconPhysical.webp',
      Fire: 'IconFire.webp',
      Ice: 'IconIce.webp',
      Electric: 'IconElectric.webp',
      Wind: 'IconWind.webp',
      Ether: 'IconEther.webp',
      Lumen: 'IconLumen.webp',
    };
    // Every caller passes a special icon name, handled above; an unknown name gets the Physical icon, as getElement
    // falls back to Physical (TS-08)
    const isElement = (value: string): value is Element => Object.hasOwn(iconMap, value);
    return `assets/data/images/elements/${isElement(element) ? iconMap[element] : iconMap.Physical}`;
  }
}
