import { ChangeDetectionStrategy, Component, NgZone, OnInit, OnDestroy, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { NavigationComponent } from './components/navigation/navigation.component';
import { FooterComponent } from './components/footer/footer.component';
import { LoadingOverlayComponent } from './components/loading-overlay/loading-overlay.component';
import { NotificationComponent } from './components/notification/notification.component';
import { UpdateNotificationComponent } from './components/update-notification/update-notification.component';
import { AppInitService } from './services/app-init.service';
import { LoadingService } from './services/loading.service';
import { SwUpdateService } from './services/sw-update.service';
import { AnniversaryService } from './services/anniversary.service';

@Component({
  selector: 'app-root',
  imports: [
    RouterOutlet,
    NavigationComponent,
    FooterComponent,
    LoadingOverlayComponent,
    NotificationComponent,
    UpdateNotificationComponent,
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppComponent implements OnInit, OnDestroy {
  private readonly appInit = inject(AppInitService);
  private readonly loadingService = inject(LoadingService);
  private readonly swUpdate = inject(SwUpdateService);
  private readonly anniversary = inject(AnniversaryService);
  private readonly zone = inject(NgZone);

  title = 'zzz.optimizer';
  readonly isLoading = signal(false);
  readonly loadingMessage = signal('Loading...');
  private destroy$ = new Subject<void>();

  async ngOnInit() {
    // Initialize Service Worker update checking (clears caches on version change)
    await this.swUpdate.init();

    // Subscribe to loading state
    this.loadingService.loading$.pipe(takeUntil(this.destroy$)).subscribe((loading) => {
      this.isLoading.set(loading);
    });

    this.loadingService.message$.pipe(takeUntil(this.destroy$)).subscribe((message) => {
      this.loadingMessage.set(message);
    });

    // Auto-load reference data on app startup
    await this.appInit.initialize();

    // Check for anniversary celebration (January 10th)
    this.anniversary.checkAndCelebrate();

    // TEST ONLY: Expose anniversary test to window for console testing
    // Usage: Open console and run window['testAnniversary']()
    (window as any)['testAnniversary'] = () => this.anniversary.testCelebration();
  }

  /**
   * Skip to main content (MOB-16): focuses `<main>`, which takes `tabindex="-1"` only until focus leaves it or a pointer
   * presses in it (a permanent one would take focus on every click on page text). The two listeners exist only after a
   * skip and outside Angular's zone, so ordinary taps and clicks in the page run no change detection for them; each
   * removes both on its first run (based on GOV.UK Frontend's skip link, which resets on blur, plus a pointerdown reset).
   */
  protected skipToMain(event: Event, main: HTMLElement): void {
    event.preventDefault();
    main.setAttribute('tabindex', '-1');
    this.zone.runOutsideAngular(() => {
      const reset = (): void => {
        main.removeAttribute('tabindex');
        main.removeEventListener('blur', reset);
        main.removeEventListener('pointerdown', reset);
      };
      main.addEventListener('blur', reset);
      main.addEventListener('pointerdown', reset);
    });
    main.focus();
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
