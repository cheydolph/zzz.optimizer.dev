import { environment } from '../../environments/environment';

/**
 * Appends the app version as a query parameter to asset URLs for cache busting.
 * When you update the version in package.json and rebuild, browsers will fetch fresh copies.
 *
 * Without the service worker (development, or a first visit before it installs) the query keeps the browser's HTTP
 * cache from answering with an older version's file. The service worker matches its `assets-data` group by path and
 * checks each file against the hash its manifest lists for the version, so the query does not change what it serves;
 * it would change where the worker looks, because Cache Storage keys on the full URL. During an update the worker
 * puts each data file the previous version had cached into the new version's cache under its plain path (copied if
 * unchanged, downloaded if changed), so the group sets `ignoreSearch` (ngsw-config.json) and that copy answers the
 * new `?v=` request, offline too (SW-04, SW-09).
 *
 * @param url - The asset URL (e.g., 'assets/data/agents.json')
 * @returns The URL with version query param (e.g., 'assets/data/agents.json?v=2.2.0')
 */
export function versionedUrl(url: string): string {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}v=${environment.appVersion}`;
}
