/**
 * MyGeotab Service Add-In (WebWorker)
 *
 * Runs in the background while MyGeotab is open in the browser.
 * Available services: api, page, notifications, localStorage.
 *
 * Hosting note: By default, src/config.json uses a relative "serviceSrc"
 * packaged with the add-in for same-origin loading. External HTTPS hosting
 * requires a server serving valid JavaScript MIME types without CSP or
 * cross-origin restrictions.
 */
'use strict';

const SERVICE_NAME = <%- JSON.stringify(serviceName) %>;
const STORAGE_KEY = <%- JSON.stringify(root + ':lastRun') %>;
const NOTIFICATION_DURATION_MS = 10000;

/**
 * Factory for the Service Add-In.
 *
 * @param {object} service - MyGeotab Service Add-In services ({ api, page, notifications, localStorage }).
 * @param {object} [meta] - Add-In metadata (e.g. { solutionId }).
 * @returns {{ ready: Promise<void>, stop: Function, getState: Function }}
 */
const createServiceAddin = (service, meta = {}) => {
  const { api, page, notifications, localStorage } = service;

  const state = {
    isTabActive: true,
    solutionId: meta && meta.solutionId ? meta.solutionId : null,
    session: null,
    lastRun: null,
    activeNotification: null
  };

  const handleActiveChange = (event) => {
    state.isTabActive = Boolean(event && event.active);
  };

  if (page && typeof page.attach === 'function') {
    page.attach('activeChange', handleActiveChange);
  }

  const ready = (async () => {
    try {
      if (localStorage && typeof localStorage.get === 'function') {
        state.lastRun = await localStorage.get(STORAGE_KEY);
      }

      if (api && typeof api.getSession === 'function') {
        state.session = await api.getSession();
      }

      const now = new Date().toISOString();
      if (localStorage && typeof localStorage.set === 'function') {
        await localStorage.set(STORAGE_KEY, now);
        state.lastRun = now;
      }

      if (notifications && typeof notifications.show === 'function') {
        const userLabel = state.session && state.session.userName
          ? ` for ${state.session.userName}`
          : '';

        state.activeNotification = notifications.show({
          type: 'info',
          title: SERVICE_NAME,
          text: `Background service is running${userLabel}.`,
          duration: NOTIFICATION_DURATION_MS,
          buttons: [
            {
              title: 'Open Map',
              hideOnClick: true,
              click: () => {
                if (page && typeof page.go === 'function') {
                  Promise.resolve(page.go('map')).catch((err) => {
                    console.error('[<%= root %>] Failed to navigate to map:', err);
                  });
                }
              }
            },
            {
              title: 'Dismiss',
              hideOnClick: true,
              click: () => {
                if (state.activeNotification && typeof state.activeNotification.hide === 'function') {
                  state.activeNotification.hide();
                }
              }
            }
          ]
        });
      }
    } catch (err) {
      console.error('[<%= root %>] Failed to initialize service add-in:', err);
    }
  })();

  const stop = () => {
    if (page && typeof page.detach === 'function') {
      page.detach('activeChange', handleActiveChange);
    }
    if (state.activeNotification && typeof state.activeNotification.hide === 'function') {
      state.activeNotification.hide();
    }
  };

  const getState = () => ({ ...state });

  return { ready, stop, getState };
};

if (typeof geotab !== 'undefined' && geotab && geotab.addin) {
  geotab.addin.service = createServiceAddin;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createServiceAddin,
    SERVICE_NAME,
    STORAGE_KEY,
    NOTIFICATION_DURATION_MS
  };
}
