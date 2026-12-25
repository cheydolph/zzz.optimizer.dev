// services/agent.service.ts
import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { Agent } from '../models/agent.model';
import { DbService } from './db.service';

@Injectable({
  providedIn: 'root',
})
export class AgentService {
  private readonly db = inject(DbService);

  private agentsSubject = new BehaviorSubject<Agent[]>([]);
  public agents$: Observable<Agent[]> = this.agentsSubject.asObservable();

  constructor() {
    this.loadAgents();
  }

  async loadAgents() {
    try {
      const agents = await this.db.getAllAgents();
      this.agentsSubject.next(agents);
    } catch (error) {
      console.error('Error loading agents from IndexedDB:', error);
      this.agentsSubject.next([]);
    }
  }
}
