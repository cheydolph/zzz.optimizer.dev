import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { UID_IMPORT_MESSAGES, UidImportError } from '../utils/uid-import-errors';
import { DbService } from './db.service';
import { EnkaApiService } from './enka-api.service';

// BUILD-16: imports go only through our own Worker. Without one the import fails with a message
// instead of falling back to public CORS proxies, and a failed request never moves to another host.
// A failed UID fetch always ends in one of the plain messages in UID_IMPORT_MESSAGES: never a
// status code, and never text from the profile service or the browser.
describe('EnkaApiService', () => {
  const WORKER = 'https://worker.example.test/';
  const UID = '1234567890';
  let service: EnkaApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: DbService, useValue: { getAllAgents: async () => [], getAllWEngines: async () => [] } },
      ],
    });
    service = TestBed.inject(EnkaApiService);
    http = TestBed.inject(HttpTestingController);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    http.verify();
  });

  /** The test environment stub has no Worker URL; this sets one on the instance. */
  function configureWorker(url: string): void {
    // The field is private and readonly; tests set it the way environment.enkaProxyUrl would.
    (service as unknown as { CLOUDFLARE_WORKER: string }).CLOUDFLARE_WORKER = url;
  }

  it('fails with the not-configured message and sends nothing when no Worker is set', async () => {
    await expect(firstValueFrom(service.fetchPlayerData('12345678'))).rejects.toThrow(
      UID_IMPORT_MESSAGES.notConfigured,
    );
  });

  it('rejects a UID that is not digits before sending anything', async () => {
    configureWorker(WORKER);
    await expect(firstValueFrom(service.fetchPlayerData('12ab'))).rejects.toThrow(UID_IMPORT_MESSAGES.badUid);
  });

  it('asks the Worker for a fresh profile, with the UID trimmed and encoded', async () => {
    configureWorker(WORKER);
    const result = firstValueFrom(service.fetchPlayerData(' 12345678 '));
    const req = http.expectOne(`${WORKER}?uid=12345678&fresh=1`);
    req.flush({ PlayerInfo: { SocialDetail: { ProfileDetail: { Nickname: 'Proxy', Level: 60 } } } });
    const data = await result;
    expect(data.playerName).toBe('Proxy');
    expect(data.builds).toEqual([]);
  });

  it('keeps using the Worker after a network failure (no rotation to another host)', async () => {
    configureWorker(WORKER);
    const first = firstValueFrom(service.fetchPlayerData('12345678'));
    http.expectOne(`${WORKER}?uid=12345678&fresh=1`).error(new ProgressEvent('error'), { status: 0 });
    await expect(first).rejects.toThrow(UID_IMPORT_MESSAGES.offline);

    const second = firstValueFrom(service.fetchPlayerData('12345678'));
    const req = http.expectOne((r) => r.url.startsWith(WORKER));
    req.flush({ PlayerInfo: { SocialDetail: { ProfileDetail: { Nickname: 'Proxy', Level: 60 } } } });
    await expect(second).resolves.toMatchObject({ playerName: 'Proxy' });
  });

  it('treats a 200 without PlayerInfo as an unreachable API, not as a profile', async () => {
    configureWorker(WORKER);
    const result = firstValueFrom(service.fetchPlayerData('12345678'));
    http.expectOne(`${WORKER}?uid=12345678&fresh=1`).flush('<html>captive portal</html>');
    await expect(result).rejects.toThrow(UID_IMPORT_MESSAGES.serviceDown);
  });

  /** Start a fetch, answer it, and return the error it ends with. */
  function failWith(status: number, body: object = { error: 'raw upstream text' }): Promise<unknown> {
    configureWorker(WORKER);
    const result = firstValueFrom(service.fetchPlayerData(UID)).then(
      () => {
        throw new Error('expected the fetch to fail');
      },
      (error: unknown) => error,
    );
    http.expectOne((r) => r.url.startsWith(WORKER)).flush(body, { status, statusText: 'Status text' });
    return result;
  }

  const cases: [number, string][] = [
    [400, UID_IMPORT_MESSAGES.badUid],
    [403, UID_IMPORT_MESSAGES.refused],
    [404, UID_IMPORT_MESSAGES.notFound],
    [424, UID_IMPORT_MESSAGES.maintenance],
    [500, UID_IMPORT_MESSAGES.serviceDown],
    [502, UID_IMPORT_MESSAGES.serviceDown],
    [503, UID_IMPORT_MESSAGES.serviceDown],
    [504, UID_IMPORT_MESSAGES.serviceDown],
    [418, UID_IMPORT_MESSAGES.fetchFailed],
  ];

  for (const [status, message] of cases) {
    it(`a ${status} response shows a plain message`, async () => {
      const error = await failWith(status);

      expect(error instanceof UidImportError).toBe(true);
      expect((error as Error).message).toBe(message);
      expect((error as Error).message).not.toContain(String(status));
      expect((error as Error).message).not.toContain('raw upstream text');
    });
  }

  it('the not-configured and bad-UID guards throw UidImportError', async () => {
    const notConfigured = await firstValueFrom(service.fetchPlayerData(UID)).catch((e: unknown) => e);
    expect(notConfigured instanceof UidImportError).toBe(true);

    configureWorker(WORKER);
    const badUid = await firstValueFrom(service.fetchPlayerData('12ab')).catch((e: unknown) => e);
    expect(badUid instanceof UidImportError).toBe(true);
  });

  it('our own rate limit says to wait a minute, without retrying', async () => {
    const error = await failWith(429, { error: 'proxy_rate_limited' });

    expect((error as Error).message).toBe(UID_IMPORT_MESSAGES.tooManyImports);
  });

  it('the profile service being busy retries, then says so', () => {
    vi.useFakeTimers();
    try {
      configureWorker(WORKER);
      let error: Error | undefined;
      service.fetchPlayerData(UID).subscribe({ error: (e: Error) => (error = e) });

      // First try plus three retries, with backoff in between
      for (let attempt = 0; attempt < 4; attempt++) {
        http.expectOne(() => true).flush({}, { status: 429, statusText: 'Too Many Requests' });
        vi.advanceTimersByTime(2000);
      }

      expect(error?.message).toBe(UID_IMPORT_MESSAGES.serviceBusy);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a profile that cannot be read says so instead of blaming the UID', async () => {
    configureWorker(WORKER);
    const result = firstValueFrom(service.fetchPlayerData(UID)).catch((e: Error) => e);
    // Passes the profile check, but AvatarList is not a list, so reading it throws
    http.expectOne(() => true).flush({ PlayerInfo: { ShowcaseDetail: { AvatarList: 42 } } });

    expect(((await result) as Error).message).toBe(UID_IMPORT_MESSAGES.unreadable);
  });
});
