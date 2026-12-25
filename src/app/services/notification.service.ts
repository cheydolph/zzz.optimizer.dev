import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

export interface Notification {
  message: string;
  type: 'success' | 'error' | 'warning' | 'info';
  duration?: number;
}

@Injectable({
  providedIn: 'root',
})
export class NotificationService {
  private notificationSubject = new BehaviorSubject<Notification | null>(null);
  private hideSubject = new BehaviorSubject<boolean>(false);

  notification$ = this.notificationSubject.asObservable();
  hide$ = this.hideSubject.asObservable();

  private hideTimeout: any = null;

  show(message: string, type: 'success' | 'error' | 'warning' | 'info' = 'info', duration: number = 5000) {
    // Clear any existing timeout to prevent memory leaks
    if (this.hideTimeout) {
      clearTimeout(this.hideTimeout);
      this.hideTimeout = null;
    }

    this.notificationSubject.next({ message, type, duration });

    if (duration > 0) {
      this.hideTimeout = setTimeout(() => this.triggerHide(), duration);
    }
  }

  success(message: string, duration?: number) {
    this.show(message, 'success', duration);
  }

  error(message: string, duration?: number) {
    this.show(message, 'error', duration);
  }

  warning(message: string, duration?: number) {
    this.show(message, 'warning', duration);
  }

  // Trigger the hide animation
  triggerHide() {
    this.hideSubject.next(true);
  }

  // Actually hide the notification (called after animation completes)
  completeHide() {
    // Clear timeout when manually hiding
    if (this.hideTimeout) {
      clearTimeout(this.hideTimeout);
      this.hideTimeout = null;
    }
    this.notificationSubject.next(null);
    this.hideSubject.next(false);
  }
}
