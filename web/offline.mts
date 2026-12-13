// A browser can start checking during navigation, before register() resolves.
// Always observe that installer as well as future updatefound events.
export function watchUpdates(
  registration: ServiceWorkerRegistration,
  offer: (waiting: boolean) => void,
) {
  let checking = false,
    pendingReconnect = false,
    lastCheck = -Infinity;
  const refresh = () => {
    offer(Boolean(registration.waiting));
    if (registration.waiting) pendingReconnect = false;
    if (pendingReconnect && !checking && !registration.installing) {
      pendingReconnect = false;
      void check(true);
    }
  };
  const observe = () => {
    const worker = registration.installing ?? registration.waiting;
    worker?.addEventListener('statechange', refresh);
    refresh();
  };
  registration.onupdatefound = observe;
  observe();

  async function check(reconnected = false) {
    if (!registration.active || registration.waiting) return;
    if (checking || registration.installing) {
      // An online event can arrive before the interrupted request has failed.
      pendingReconnect ||= reconnected;
      return;
    }
    const now = performance.now();
    if (!reconnected && now - lastCheck < 5 * 60_000) return;
    checking = true;
    lastCheck = now;
    try {
      await registration.update();
    } catch {
      // Offline launches must keep using the active version. Retry on reconnect or resume.
    } finally {
      checking = false;
      refresh();
    }
  }
  return check;
}

// Do not reload on a late controller change after an unsuccessful attempt.
export function activateUpdate(container: ServiceWorkerContainer, worker: ServiceWorker) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      container.removeEventListener('controllerchange', changed);
      worker.removeEventListener('statechange', changed);
    };
    const changed = () => {
      // Safari can switch controllers before activation finishes. Reloading then
      // can leave the next page waiting for a state change it will never see.
      if (container.controller !== worker || worker.state !== 'activated') return;
      cleanup();
      resolve();
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Update activation timed out'));
    }, 15_000);
    container.addEventListener('controllerchange', changed);
    worker.addEventListener('statechange', changed);
    try {
      worker.postMessage({ type: 'activate-update' });
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

// navigator.serviceWorker.ready never rejects, including after a failed first installation.
export function waitForActiveWorker(
  registration: ServiceWorkerRegistration,
): Promise<ServiceWorker> {
  const worker = registration.active ?? registration.installing ?? registration.waiting;
  if (!worker) return Promise.reject(new Error('Offline installation did not start'));
  return new Promise((resolve, reject) => {
    const changed = () => {
      const active = registration.active;
      if (active?.state === 'activated' || worker.state === 'activated') {
        worker.removeEventListener('statechange', changed);
        resolve(active?.state === 'activated' ? active : worker);
      } else if (worker.state === 'redundant') {
        worker.removeEventListener('statechange', changed);
        reject(new Error('Offline installation was interrupted'));
      }
    };
    worker.addEventListener('statechange', changed);
    changed();
  });
}

export function waitForOfflineReady(
  container: ServiceWorkerContainer,
  registration: ServiceWorkerRegistration,
  onProgress?: (completed: number, total: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let active: ServiceWorker | undefined,
      timer: ReturnType<typeof setTimeout> | undefined,
      repairing = false,
      settled = false;
    const ready = new Set<ServiceWorker>(),
      incomplete = new Set<ServiceWorker>();
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      container.removeEventListener('message', message);
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const deadline = (delay: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(new Error('Offline readiness check timed out')), delay);
    };
    const request = (worker: ServiceWorker, type: 'status' | 'repair-offline') => {
      deadline(10_000);
      try {
        worker.postMessage({ type });
      } catch (error) {
        finish(error);
      }
    };
    const repair = (worker: ServiceWorker) => {
      if (repairing)
        finish(new Error('Offline files could not be restored. Reconnect and try again.'));
      else {
        repairing = true;
        request(worker, 'repair-offline');
      }
    };
    const message = (event: MessageEvent) => {
      const source = event.source as ServiceWorker | null;
      if (
        !source ||
        ![active, registration.active, registration.installing, registration.waiting].includes(
          source,
        )
      )
        return;
      const data = event.data;
      if (data?.type === 'offline-ready') {
        ready.add(source);
        if (source === active) finish();
      } else if (data?.type === 'offline-error') {
        incomplete.add(source);
        if (source === active) repair(source);
      } else if (data?.type === 'offline-repairing' && source === active && repairing) {
        deadline(5 * 60_000);
      } else if (
        data?.type === 'offline-progress' &&
        Number.isSafeInteger(data.completed) &&
        Number.isSafeInteger(data.total) &&
        data.total > 0 &&
        data.completed >= 0 &&
        data.completed <= data.total
      ) {
        if (source === active && repairing) deadline(5 * 60_000);
        onProgress?.(data.completed, data.total);
      }
    };
    container.addEventListener('message', message);
    // Older clients reload on controllerchange. A stale "activating" controller
    // can still verify its cache. Use the same bounded status check as usual.
    if (
      registration.active?.state === 'activating' &&
      registration.active === container.controller
    ) {
      active = registration.active;
      request(active, 'status');
      return;
    }
    void waitForActiveWorker(registration).then((worker) => {
      active = worker;
      if (incomplete.has(worker)) repair(worker);
      else if (ready.has(worker)) finish();
      else request(worker, 'status');
    }, finish);
  });
}
