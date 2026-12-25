import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { DbService } from './db.service';

export interface DiscSetBonus {
  pieces: number;
  description: string;
}

export interface DiscSet {
  id: string;
  name: string;
  bonuses: DiscSetBonus[];
  icon?: string;
}

@Injectable({
  providedIn: 'root',
})
export class DiscSetService {
  private readonly db = inject(DbService);

  private discSetsSubject = new BehaviorSubject<DiscSet[]>([]);
  public discSets$: Observable<DiscSet[]> = this.discSetsSubject.asObservable();

  constructor() {
    this.loadDiscSetsFromDb();
  }

  private async loadDiscSetsFromDb(): Promise<void> {
    try {
      const discSets = await this.db.getAllDiscSets();
      this.discSetsSubject.next(discSets);
    } catch (error) {
      console.error('Error loading disc sets from IndexedDB:', error);
      this.discSetsSubject.next([]);
    }
  }

  /**
   * Reload disc sets from database
   * Called after bulk import to refresh the cache
   */
  async reloadDiscSets(): Promise<void> {
    await this.loadDiscSetsFromDb();
  }
}
