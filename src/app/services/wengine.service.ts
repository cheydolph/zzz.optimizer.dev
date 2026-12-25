// services/wengine.service.ts
import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { WEngine } from '../models/wengine.model';
import { DbService } from './db.service';

@Injectable({
  providedIn: 'root',
})
export class WEngineService {
  private readonly db = inject(DbService);

  private wEnginesSubject = new BehaviorSubject<WEngine[]>([]);
  public wEngines$: Observable<WEngine[]> = this.wEnginesSubject.asObservable();

  constructor() {
    this.loadWEngines();
  }

  async loadWEngines() {
    try {
      const wEngines = await this.db.getAllWEngines();
      this.wEnginesSubject.next(wEngines);
    } catch (error) {
      console.error('Error loading W-Engines from IndexedDB:', error);
      this.wEnginesSubject.next([]);
    }
  }
}
