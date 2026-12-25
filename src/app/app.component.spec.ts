import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppComponent } from './app.component';
import { AnniversaryService } from './services/anniversary.service';
import { AppInitService } from './services/app-init.service';
import { SwUpdateService } from './services/sw-update.service';

// SW-06 (slice 4.9b): the game-data load must not wait for the service worker update checks, and a failure in them
// must not stop the start-up. The component is built in an injection context, not rendered: only ngOnInit's order is
// under test, and its child components need providers this test does not care about.
describe('AppComponent start-up order (SW-06)', () => {
  let initialize: ReturnType<typeof vi.fn>;
  let swInit: ReturnType<typeof vi.fn>;
  let checkAndCelebrate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    initialize = vi.fn(() => Promise.resolve());
    swInit = vi.fn();
    checkAndCelebrate = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: AppInitService, useValue: { initialize } },
        { provide: SwUpdateService, useValue: { init: swInit } },
        { provide: AnniversaryService, useValue: { checkAndCelebrate, testCelebration: vi.fn() } },
      ],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // ngOnInit sets this development-only console hook
    Reflect.deleteProperty(window, 'testAnniversary');
  });

  const create = () => TestBed.runInInjectionContext(() => new AppComponent());

  it('starts the data load while the update checks are still pending', async () => {
    swInit.mockReturnValue(new Promise(() => undefined)); // never settles
    const app = create();
    await app.ngOnInit();
    expect(swInit).toHaveBeenCalledTimes(1);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(checkAndCelebrate).toHaveBeenCalledTimes(1);
    app.ngOnDestroy();
  });

  it('logs a failed update-check start and still loads the data', async () => {
    const error = new Error('no worker');
    swInit.mockReturnValue(Promise.reject(error));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = create();
    await app.ngOnInit();
    await Promise.resolve();
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('Error starting service worker update checks:', error);
    app.ngOnDestroy();
  });
});
