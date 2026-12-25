// services/sw-update.service.ts
import { ApplicationRef, DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SwUpdate } from '@angular/service-worker';
import { BehaviorSubject, interval } from 'rxjs';
import { first, switchMap } from 'rxjs/operators';

const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
// A worker in safe mode, or the safety worker of a cleanup deploy, never answers activateUpdate(); reload anyway.
const ACTIVATE_TIMEOUT_MS = 3000;

/** Keys that versions before 7.2.0 kept in localStorage for their own update checks; nothing reads them now. */
const LEGACY_KEYS = ['app_version', 'sw_expecting_update', 'installed_ngsw_timestamp', 'broken_sw_detected'];

/**
 * The hash the worker gives a version: SHA-1 over JSON.stringify(manifest), one byte per UTF-16 code unit (the
 * worker's sha1() keeps the low 8 bits of each charCodeAt). Rejects where crypto.subtle is missing (insecure origin).
 */
async function manifestHash(manifest: object): Promise<string> {
  const text = JSON.stringify(manifest);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    bytes[i] = text.charCodeAt(i) & 255;
  }
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Service worker updates. Every 30 minutes the worker is asked to look for a new version; once it has one ready,
 * the update button shows instead of a reload. The worker owns its caches: nothing here deletes them.
 */
@Injectable({
  providedIn: 'root',
})
export class SwUpdateService {
  private readonly swUpdate = inject(SwUpdate);
  private readonly appRef = inject(ApplicationRef);
  // init() is called from ngOnInit, outside an injection context, so takeUntilDestroyed() needs the ref passed in
  private readonly destroyRef = inject(DestroyRef);

  private readonly updateAvailable$ = new BehaviorSubject<boolean>(false);
  // The worker can announce the same version twice (two update checks at once); one answer per version is enough.
  private lastReadyHash?: string;

  /** True once a newer version is ready and this tab still runs the older code. */
  readonly updateAvailable = this.updateAvailable$.asObservable();

  /**
   * Start update checks. Call once at start-up. The returned promise settles at once; it is kept so callers can
   * catch an error without blocking start-up.
   */
  async init(): Promise<void> {
    this.removeLegacyKeys();

    if (!this.swUpdate.isEnabled) {
      return;
    }

    this.swUpdate.versionUpdates.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((event) => {
      if (event.type === 'VERSION_READY' && event.latestVersion.hash !== this.lastReadyHash) {
        this.lastReadyHash = event.latestVersion.hash;
        void this.onVersionReady(event.latestVersion.hash);
      } else if (event.type === 'VERSION_INSTALLATION_FAILED') {
        // The worker keeps serving the current version and tries again at the next check.
        console.warn('[SW Update] Installation failed:', event.error);
      }
    });

    this.swUpdate.unrecoverable.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((event) => {
      console.error('Service Worker unrecoverable state:', event.reason);
      this.notifyUnrecoverableState(
        'An error occurred that cannot be recovered from.\n' + 'Please reload the page to continue.',
      );
    });

    // No check at start: the worker already checks on every navigation.
    this.appRef.isStable
      .pipe(
        first((isStable) => isStable),
        switchMap(() => interval(UPDATE_CHECK_INTERVAL_MS)),
        switchMap(() =>
          this.swUpdate.checkForUpdate().catch((error: unknown) => {
            console.warn('[SW Update] Update check failed:', error);
            return false;
          }),
        ),
        // Last, so it also ends the interval inside switchMap when the service is destroyed (NG-06)
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  /**
   * Apply the update: switch this tab to the newest version, then reload. The worker keeps every version it still
   * needs, so the reload and lazy-loaded chunks are served from its caches, offline too (BUG-20).
   */
  async applyUpdate(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.swUpdate.activateUpdate(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ACTIVATE_TIMEOUT_MS);
        }),
      ]);
    } catch (error: unknown) {
      // A disabled worker rejects; the reload still loads whatever the server or the worker serves.
      console.error('[SW Update] Failed to activate the update:', error);
    } finally {
      clearTimeout(timer);
    }
    this.reloadPage();
  }

  /**
   * With navigationRequestStrategy "freshness", the first reload after a deploy already runs the new code while the
   * worker still assigns this tab the old version; its VERSION_READY then means nothing is left to update. So the
   * button shows unless the server's manifest is the announced version and lists the main bundle this page runs.
   */
  private async onVersionReady(latestHash: string): Promise<void> {
    if (!(await this.pageRunsVersion(latestHash))) {
      this.updateAvailable$.next(true);
      return;
    }
    try {
      // Later lazy chunks and data files then come from the new version's cache.
      await this.swUpdate.activateUpdate();
    } catch (error: unknown) {
      console.warn('[SW Update] Failed to activate the update:', error);
      this.updateAvailable$.next(true);
    }
  }

  /** Whether the server's ngsw.json is the announced version and lists this page's main-*.js; false when unsure. */
  private async pageRunsVersion(latestHash: string): Promise<boolean> {
    const mainFile = Array.from(document.scripts)
      .map((script) => script.src.split('/').pop() ?? '')
      .find((name) => /^main-[\w-]+\.js$/.test(name));
    if (!mainFile) {
      return false;
    }
    try {
      const url = new URL('ngsw.json', document.baseURI);
      url.searchParams.set('ngsw-cache-bust', String(Date.now()));
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) {
        return false;
      }
      const manifest: unknown = await response.json();
      if (typeof manifest !== 'object' || manifest === null || !('hashTable' in manifest)) {
        return false;
      }
      const { hashTable } = manifest;
      if (typeof hashTable !== 'object' || hashTable === null) {
        return false;
      }
      // Another deploy than the one announced (a stale or a newer ngsw.json) cannot answer for it.
      if ((await manifestHash(manifest)) !== latestHash) {
        return false;
      }
      return Object.keys(hashTable).some((path) => path.endsWith(`/${mainFile}`));
    } catch (error: unknown) {
      console.warn('[SW Update] Could not read ngsw.json:', error);
      return false;
    }
  }

  /** K1 (slice 4.9b): remove what older versions left; the keys only steered their own update checks. */
  private removeLegacyKeys(): void {
    try {
      for (const key of LEGACY_KEYS) {
        localStorage.removeItem(key);
      }
    } catch {
      // Storage blocked: there is nothing to remove then either.
    }
  }

  private notifyUnrecoverableState(message: string): void {
    if (confirm(message)) {
      this.reloadPage();
    }
  }

  private reloadPage(): void {
    document.location.reload();
  }
}
