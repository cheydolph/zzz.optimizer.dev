import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SwUpdate, type UnrecoverableStateEvent, type VersionEvent } from '@angular/service-worker';
import { firstValueFrom, of, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SwUpdateService } from './sw-update.service';

const THIRTY_MINUTES = 30 * 60 * 1000;
const MAIN = 'main-ABCD1234.js';
const LEGACY_KEYS = ['app_version', 'sw_expecting_update', 'installed_ngsw_timestamp', 'broken_sw_detected'];
// Two server manifests and their version hashes, computed outside the app with Node's crypto (SHA-1 over the
// latin1 bytes of JSON.stringify(manifest), as the worker hashes them).
const NEWER_MANIFEST = { hashTable: { '/zzz.optimizer/main-NEWER999.js': 'hash' } };
const NEWER_HASH = '66aa9947fc1ec30a39c3a3691f7ab3c064380191';
const SAME_MAIN_MANIFEST = { hashTable: { '/zzz.optimizer/index.html': 'hash', [`/zzz.optimizer/${MAIN}`]: 'hash' } };
const SAME_MAIN_HASH = 'a26ed0f2e66e51b1821a261e98bd45d513603c92';

function ready(hash: string): VersionEvent {
  return { type: 'VERSION_READY', currentVersion: { hash: 'old' }, latestVersion: { hash } };
}

/** A stand-in for Angular's SwUpdate: events are pushed by the test, the two calls are spies. */
function fakeSwUpdate(isEnabled = true) {
  return {
    isEnabled,
    versionUpdates: new Subject<VersionEvent>(),
    unrecoverable: new Subject<UnrecoverableStateEvent>(),
    checkForUpdate: vi.fn(() => Promise.resolve(false)),
    activateUpdate: vi.fn(() => Promise.resolve(true)),
  };
}
type FakeSwUpdate = ReturnType<typeof fakeSwUpdate>;

function setup(sw: FakeSwUpdate) {
  TestBed.configureTestingModule({ providers: [{ provide: SwUpdate, useValue: sw }] });
  // The 30-minute check starts once the app is stable; make it stable at once.
  Object.defineProperty(TestBed.inject(ApplicationRef), 'isStable', { value: of(true) });
  const service = TestBed.inject(SwUpdateService);
  // jsdom cannot reload; the private reloadPage() is the one place the service reloads.
  const reload = vi
    .spyOn(service as unknown as { reloadPage(): void }, 'reloadPage')
    .mockImplementation(() => undefined);
  return { service, reload };
}

const bannerShown = (service: SwUpdateService) => firstValueFrom(service.updateAvailable);

/** The page's own main bundle, as the built index.html loads it. */
function addMainScript(): HTMLScriptElement {
  const script = document.createElement('script');
  script.src = MAIN;
  document.head.append(script);
  return script;
}

function stubManifest(manifest: unknown, ok = true) {
  const fetchMock = vi.fn(() => Promise.resolve({ ok, json: () => Promise.resolve(manifest) }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** caches and navigator.serviceWorker do not exist in jsdom; spies show that nothing deletes or unregisters. */
function stubWorkerStorage() {
  const cacheStorage = { keys: vi.fn(() => Promise.resolve([])), delete: vi.fn(() => Promise.resolve(true)) };
  vi.stubGlobal('caches', cacheStorage);
  const getRegistrations = vi.fn(() => Promise.resolve([]));
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistrations } });
  return { cacheStorage, getRegistrations };
}

describe('SwUpdateService (SW-05, BUG-20)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, 'serviceWorker');
    for (const key of LEGACY_KEYS) {
      localStorage.removeItem(key);
    }
  });

  it('removes the keys older versions left and keeps every other key (K1)', async () => {
    for (const key of LEGACY_KEYS) {
      localStorage.setItem(key, 'true');
    }
    localStorage.setItem('assumptionsAcknowledged', 'true');
    try {
      const { service } = setup(fakeSwUpdate(false));
      await service.init();
      for (const key of LEGACY_KEYS) {
        expect(localStorage.getItem(key)).toBeNull();
      }
      expect(localStorage.getItem('assumptionsAcknowledged')).toBe('true');
    } finally {
      localStorage.removeItem('assumptionsAcknowledged');
    }
  });

  it('starts no subscription and no timer when the worker is disabled', async () => {
    vi.useFakeTimers();
    const sw = fakeSwUpdate(false);
    const { service } = setup(sw);
    await service.init();
    expect(sw.versionUpdates.observed).toBe(false);
    expect(sw.unrecoverable.observed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(THIRTY_MINUTES);
    expect(sw.checkForUpdate).not.toHaveBeenCalled();
  });

  it('asks the worker once every 30 minutes, survives a failed check, and stops when destroyed (NG-06)', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const sw = fakeSwUpdate();
    sw.checkForUpdate.mockRejectedValueOnce(new Error('offline'));
    const { service } = setup(sw);
    await service.init();
    expect(sw.checkForUpdate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(THIRTY_MINUTES - 1);
    expect(sw.checkForUpdate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(sw.checkForUpdate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(THIRTY_MINUTES);
    expect(sw.checkForUpdate).toHaveBeenCalledTimes(2);

    TestBed.resetTestingModule();

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(THIRTY_MINUTES);
    expect(sw.checkForUpdate).toHaveBeenCalledTimes(2);
  });

  it('shows the button when a version is ready and the server lists another main bundle', async () => {
    const script = addMainScript();
    try {
      const fetchMock = stubManifest(NEWER_MANIFEST);
      const sw = fakeSwUpdate();
      const { service } = setup(sw);
      await service.init();
      sw.versionUpdates.next(ready(NEWER_HASH));
      await vi.waitFor(async () => expect(await bannerShown(service)).toBe(true));
      expect(sw.activateUpdate).not.toHaveBeenCalled();
      // The first call's arguments: the URL object and the init the service passed to fetch().
      const [url, options] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
      expect(String(url)).toMatch(/\/ngsw\.json\?ngsw-cache-bust=\d+$/);
      expect(options.cache).toBe('no-store');
    } finally {
      script.remove();
    }
  });

  it('activates the ready version without the button when this page already runs its main bundle (U1)', async () => {
    const script = addMainScript();
    try {
      stubManifest(SAME_MAIN_MANIFEST);
      const sw = fakeSwUpdate();
      const { service, reload } = setup(sw);
      await service.init();
      sw.versionUpdates.next(ready(SAME_MAIN_HASH));
      await vi.waitFor(() => expect(sw.activateUpdate).toHaveBeenCalledTimes(1));
      expect(await bannerShown(service)).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      script.remove();
    }
  });

  it('answers each ready version once, even when the worker announces it twice', async () => {
    const script = addMainScript();
    try {
      const fetchMock = stubManifest(NEWER_MANIFEST);
      const sw = fakeSwUpdate();
      const { service } = setup(sw);
      await service.init();
      sw.versionUpdates.next(ready(NEWER_HASH));
      sw.versionUpdates.next(ready(NEWER_HASH));
      await vi.waitFor(async () => expect(await bannerShown(service)).toBe(true));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      sw.versionUpdates.next(ready('another'));
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    } finally {
      script.remove();
    }
  });

  it('shows the button when the manifest cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const script = addMainScript();
    try {
      const fetchMock = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
      vi.stubGlobal('fetch', fetchMock);
      const sw = fakeSwUpdate();
      const { service } = setup(sw);
      await service.init();
      sw.versionUpdates.next(ready(SAME_MAIN_HASH));
      await vi.waitFor(async () => expect(await bannerShown(service)).toBe(true));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sw.activateUpdate).not.toHaveBeenCalled();
    } finally {
      script.remove();
    }
  });

  it.each([
    ['the response is not OK', () => stubManifest(SAME_MAIN_MANIFEST, false)],
    ['the manifest has no hash table', () => stubManifest({ configVersion: 1 })],
    ['the manifest is another version than the one announced', () => stubManifest(SAME_MAIN_MANIFEST)],
  ])('shows the button when %s', async (_case, stub) => {
    const script = addMainScript();
    try {
      stub();
      const sw = fakeSwUpdate();
      const { service } = setup(sw);
      await service.init();
      sw.versionUpdates.next(ready(NEWER_HASH));
      await vi.waitFor(async () => expect(await bannerShown(service)).toBe(true));
      expect(sw.activateUpdate).not.toHaveBeenCalled();
    } finally {
      script.remove();
    }
  });

  it('shows the button without a request when the page has no main bundle script', async () => {
    const fetchMock = stubManifest(SAME_MAIN_MANIFEST);
    const sw = fakeSwUpdate();
    const { service } = setup(sw);
    await service.init();
    sw.versionUpdates.next(ready(SAME_MAIN_HASH));
    await vi.waitFor(async () => expect(await bannerShown(service)).toBe(true));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the button when the silent activation fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const script = addMainScript();
    try {
      stubManifest(SAME_MAIN_MANIFEST);
      const sw = fakeSwUpdate();
      sw.activateUpdate.mockRejectedValueOnce(new Error('no client'));
      const { service } = setup(sw);
      await service.init();
      sw.versionUpdates.next(ready(SAME_MAIN_HASH));
      await vi.waitFor(async () => expect(await bannerShown(service)).toBe(true));
    } finally {
      script.remove();
    }
  });

  it('ignores the other version events', async () => {
    const fetchMock = stubManifest(NEWER_MANIFEST);
    const sw = fakeSwUpdate();
    const { service, reload } = setup(sw);
    await service.init();
    sw.versionUpdates.next({ type: 'NO_NEW_VERSION_DETECTED', version: { hash: 'old' } });
    sw.versionUpdates.next({ type: 'VERSION_DETECTED', version: { hash: 'new' } });
    expect(await bannerShown(service)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sw.activateUpdate).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('only warns when an installation fails: no button, no cache deletion, no unregister, no reload', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { cacheStorage, getRegistrations } = stubWorkerStorage();
    const sw = fakeSwUpdate();
    const { service, reload } = setup(sw);
    await service.init();
    sw.versionUpdates.next({
      type: 'VERSION_INSTALLATION_FAILED',
      version: { hash: 'new' },
      error: 'Hash mismatch',
    });
    expect(warn).toHaveBeenCalledWith('[SW Update] Installation failed:', 'Hash mismatch');
    expect(await bannerShown(service)).toBe(false);
    expect(cacheStorage.keys).not.toHaveBeenCalled();
    expect(cacheStorage.delete).not.toHaveBeenCalled();
    expect(getRegistrations).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('applies an update by activating it and then reloading, leaving the caches alone', async () => {
    const { cacheStorage } = stubWorkerStorage();
    const sw = fakeSwUpdate();
    const { service, reload } = setup(sw);
    await service.applyUpdate();
    expect(sw.activateUpdate).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sw.activateUpdate.mock.invocationCallOrder[0]).toBeLessThan(reload.mock.invocationCallOrder[0]);
    expect(cacheStorage.keys).not.toHaveBeenCalled();
    expect(cacheStorage.delete).not.toHaveBeenCalled();
  });

  it('reloads after 3 s when the worker never answers the activation', async () => {
    vi.useFakeTimers();
    const sw = fakeSwUpdate();
    sw.activateUpdate.mockReturnValueOnce(new Promise<boolean>(() => undefined));
    const { service, reload } = setup(sw);
    const applying = service.applyUpdate();
    await vi.advanceTimersByTimeAsync(2999);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await applying;
    expect(reload).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still reloads when activating the update fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sw = fakeSwUpdate();
    sw.activateUpdate.mockRejectedValueOnce(new Error('Service workers are disabled or not supported by this browser'));
    const { service, reload } = setup(sw);
    await service.applyUpdate();
    expect(error).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('asks before reloading in an unrecoverable state, with the same message as before', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const sw = fakeSwUpdate();
    const { service, reload } = setup(sw);
    await service.init();
    const event: UnrecoverableStateEvent = { type: 'UNRECOVERABLE_STATE', reason: 'missing chunk' };

    sw.unrecoverable.next(event);
    expect(confirm).toHaveBeenCalledWith(
      'An error occurred that cannot be recovered from.\nPlease reload the page to continue.',
    );
    expect(reload).not.toHaveBeenCalled();

    sw.unrecoverable.next(event);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
