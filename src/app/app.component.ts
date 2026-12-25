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
  readonly isLoading = signal(false);
  private destroy$ = new Subject<void>();

  async ngOnInit() {
    // Subscribe to loading state
    this.loadingService.loading$.pipe(takeUntil(this.destroy$)).subscribe((loading) => {
      this.isLoading.set(loading);
    });

    // Service worker update checking and the game-data load do not depend on each other, so the data load does not
    // wait for init() (SW-06). On the start path the reference tables have one owner: DataImportService clears and
    // refills them in one transaction.
    this.swUpdate
      .init()
      .catch((error: unknown) => console.error('Error starting service worker update checks:', error));

    // Auto-load reference data on app startup
    await this.appInit.initialize();

    // Check for anniversary celebration (January 10th)
    this.anniversary.checkAndCelebrate();

    // Development builds only (BUG-22): run window['testAnniversary']() in the console to see the celebration. ngDevMode,
    // not isDevMode(): production builds define it as false, so this block is removed from them, not just skipped.
    if (typeof ngDevMode === 'undefined' || ngDevMode) {
      (window as unknown as Record<string, unknown>)['testAnniversary'] = () => this.anniversary.testCelebration();
    }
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
