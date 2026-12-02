import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ChangeDetectorRef, NgZone } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { EMPTY } from 'rxjs';
import { CharacterTabComponent } from './character-tab.component';

// jsdom has no IntersectionObserver: a stand-in that records what it observes and lets a test report a crossing
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  readonly targets: Element[] = [];
  readonly createdInZone = NgZone.isInAngularZone();
  disconnected = false;

  constructor(private readonly callback: IntersectionObserverCallback) {
    FakeIntersectionObserver.instances.push(this);
  }

  observe(target: Element) {
    this.targets.push(target);
  }

  disconnect() {
    this.disconnected = true;
  }

  // isIntersecting false means the page is scrolled past the sentinel (more than 300 px). The component reads only
  // isIntersecting, so a partial entry is enough, and it never uses the observer argument.
  report(isIntersecting: boolean) {
    this.callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
}

// NG-09 (slice 4.7b): the window keydown and resize listeners moved from @HostListener to `host`; the scroll
// listener is registered outside the Angular zone (passive) and removed when the component is destroyed (PERF-17).
// PERF-18 (slice 4.8a): the 300 px check comes from an IntersectionObserver on a sentinel at the top of the page,
// created after the first render; the scroll listener no longer reads window.pageYOffset.
describe('CharacterTabComponent window listeners', () => {
  let fixture: ComponentFixture<CharacterTabComponent>;
  let component: CharacterTabComponent;
  let http: HttpTestingController;
  const saved = { innerWidth: window.innerWidth };

  const setWidth = (value: number) =>
    Object.defineProperty(window, 'innerWidth', { value, configurable: true, writable: true });
  const scroll = () => window.dispatchEvent(new Event('scroll'));
  const flushRequests = () => {
    for (const req of http.match(() => true)) req.flush({}, { status: 404, statusText: 'Not Found' });
  };
  // Renders once inside the Angular zone, so the zone check below means something, and returns the observer. The
  // observer is created in an afterNextRender hook, which fixture.detectChanges() does not run; TestBed.tick() does.
  const render = () => {
    TestBed.inject(NgZone).run(() => {
      fixture.detectChanges();
      TestBed.tick();
    });
    flushRequests();
    expect(FakeIntersectionObserver.instances).toHaveLength(1);
    return FakeIntersectionObserver.instances[0];
  };

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    FakeIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        {
          provide: SwUpdate,
          useValue: {
            isEnabled: false,
            versionUpdates: EMPTY,
            unrecoverable: EMPTY,
            checkForUpdate: () => Promise.resolve(false),
            activateUpdate: () => Promise.resolve(false),
          },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    // Not rendered yet: the listeners are registered when the component is created
    fixture = TestBed.createComponent(CharacterTabComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    flushRequests();
    setWidth(saved.innerWidth);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows the scroll-to-top button past 300 px on mobile, marking the view only when it toggles', () => {
    const observer = render();
    // the component's own ChangeDetectorRef (private), reached through a cast
    const markForCheck = vi.spyOn((component as unknown as { cdr: ChangeDetectorRef }).cdr, 'markForCheck');
    component.isMobile = true;

    observer.report(false);
    expect(component.showScrollTopButton).toBe(true);
    scroll();
    expect(component.showScrollTopButton).toBe(true);
    observer.report(true);
    expect(component.showScrollTopButton).toBe(false);
    scroll();
    expect(markForCheck).toHaveBeenCalledTimes(2);

    component.isMobile = false;
    observer.report(false);
    scroll();
    expect(component.showScrollTopButton).toBe(false);
  });

  it('observes a 300 px sentinel at the top of the page, outside the Angular zone, and removes both on destroy', () => {
    expect(FakeIntersectionObserver.instances).toHaveLength(0);
    const observer = render();
    expect(observer.createdInZone).toBe(false);
    expect(observer.targets).toHaveLength(1);
    const sentinel = observer.targets[0] as HTMLElement; // created by the component as a div
    expect(sentinel.parentElement).toBe(document.body);
    expect(sentinel.getAttribute('aria-hidden')).toBe('true');
    const { position, top, left, height, pointerEvents } = sentinel.style;
    expect({ position, top, left, height, pointerEvents }).toEqual({
      position: 'absolute',
      top: '0px',
      left: '0px',
      height: '300px',
      pointerEvents: 'none',
    });

    fixture.destroy();
    expect(observer.disconnected).toBe(true);
    expect(sentinel.isConnected).toBe(false);
  });

  it('shows the button at the next scroll event after a resize into the phone width, as before', () => {
    setWidth(1366);
    window.dispatchEvent(new Event('resize'));
    const observer = render();
    observer.report(false);
    expect(component.showScrollTopButton).toBe(false);

    setWidth(800);
    window.dispatchEvent(new Event('resize'));
    expect(component.isMobile).toBe(true);
    expect(component.showScrollTopButton).toBe(false);
    scroll();
    expect(component.showScrollTopButton).toBe(true);
  });

  it('registers the scroll listener passive and outside the Angular zone, and removes it on destroy', () => {
    fixture.destroy();
    // Record how a fresh instance registers its scroll listener (the zone is read at registration time: jsdom's
    // dispatchEvent runs listeners in the caller's zone, so a dispatched event cannot show it)
    const added: { listener: EventListenerOrEventListenerObject; inZone: boolean; options: unknown }[] = [];
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'scroll') added.push({ listener, inZone: NgZone.isInAngularZone(), options });
      add(type, listener, options);
    });
    const remove = vi.spyOn(window, 'removeEventListener');
    const zone = TestBed.inject(NgZone);
    expect(zone.run(() => NgZone.isInAngularZone())).toBe(true); // a real zone, so inZone below means something

    fixture = zone.run(() => TestBed.createComponent(CharacterTabComponent));
    const handler = vi.spyOn(fixture.componentInstance, 'onWindowScroll');
    expect(added).toEqual([{ listener: expect.any(Function), inZone: false, options: { passive: true } }]);

    scroll();
    expect(handler).toHaveBeenCalledTimes(1);
    fixture.destroy();
    expect(remove).toHaveBeenCalledWith('scroll', added[0].listener);
    scroll();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('still updates isMobile on resize and closes the W-Engine picker on Escape', () => {
    setWidth(800);
    window.dispatchEvent(new Event('resize'));
    expect(component.isMobile).toBe(true);
    setWidth(1366);
    window.dispatchEvent(new Event('resize'));
    expect(component.isMobile).toBe(false);

    // (the confirm dialog this test used is a native dialog since slice 4.8a step 4 and closes itself)
    component.showWEnginePicker = true;
    const escapeKey = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    window.dispatchEvent(escapeKey);
    expect(component.showWEnginePicker).toBe(false);
    expect(escapeKey.defaultPrevented).toBe(true);
  });
});
