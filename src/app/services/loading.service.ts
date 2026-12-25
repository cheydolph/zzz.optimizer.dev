import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

/**
 * The loading overlay's state. Each show() must be paired with one hide(); the overlay stays up while any caller
 * still holds it, so one caller's hide() cannot hide a spinner another caller still needs (BUG-24).
 */
@Injectable({
  providedIn: 'root',
})
export class LoadingService {
  private loadingSubject = new BehaviorSubject<boolean>(false);
  private holders = 0;

  loading$ = this.loadingSubject.asObservable();

  show() {
    this.holders++;
    this.loadingSubject.next(true);
  }

  hide() {
    // An unpaired hide() is ignored rather than taken from another caller
    if (this.holders === 0) return;
    this.holders--;
    if (this.holders === 0) this.loadingSubject.next(false);
  }
}
