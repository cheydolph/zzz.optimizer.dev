import { TestBed } from '@angular/core/testing';
import { LoadingService } from './loading.service';

// BUG-24 (slice 4.9a): the overlay stays up while any caller still holds it
describe('LoadingService', () => {
  let service: LoadingService;
  const showing = () => {
    let value = false;
    service.loading$.subscribe((v) => (value = v)).unsubscribe(); // a BehaviorSubject: emits the current value at once
    return value;
  };

  beforeEach(() => {
    service = TestBed.inject(LoadingService);
  });

  it('stays up until every caller that showed it has hidden it', () => {
    expect(showing()).toBe(false);
    service.show();
    service.show();
    service.hide();
    expect(showing()).toBe(true);
    service.hide();
    expect(showing()).toBe(false);
  });

  it('ignores a hide() with no show() to pair it with', () => {
    service.hide();
    service.show();
    expect(showing()).toBe(true);
    service.hide();
    expect(showing()).toBe(false);
  });
});
