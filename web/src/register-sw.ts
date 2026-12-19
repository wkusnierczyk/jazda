/**
 * Registers the service worker, `/sw.js` (`src/sw/sw.ts`), from the first release: web push
 * (0.2.0) needs one, and it keeps the app's shell for when the phone is offline. A production build
 * only: `npm run dev` serves no `sw.js`, and a worker left from a build would serve stale files.
 * A browser without service workers (or a failed registration) leaves the app working without one.
 */
export async function registerServiceWorker(
  container: ServiceWorkerContainer | undefined = "serviceWorker" in navigator ? navigator.serviceWorker : undefined,
): Promise<ServiceWorkerRegistration | undefined> {
  if (container === undefined) return undefined;
  try {
    return await container.register("/sw.js", { scope: "/" });
  } catch (error) {
    console.warn("Service worker not registered:", error);
    return undefined;
  }
}
