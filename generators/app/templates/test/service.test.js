'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  createServiceAddin,
  STORAGE_KEY
} = require('../src/app/scripts/service');

function createMockServices(overrides = {}) {
  const store = new Map();
  const listeners = new Map();
  const shownNotifications = [];
  const navigatedPages = [];

  const service = {
    api: {
      getSession: async () => ({
        database: 'demo_db',
        userName: 'driver@example.com',
        sessionId: 'sess-123',
        domain: 'my.geotab.com'
      }),
      call: async () => [],
      multiCall: async () => [],
      ...(overrides.api || {})
    },
    page: {
      getCurrentPageName: async () => 'map',
      get: async () => ({}),
      set: async () => true,
      go: async (pageName) => {
        navigatedPages.push(pageName);
        return true;
      },
      hasAccessToPage: async () => true,
      getFilterState: async () => [],
      getFilterValue: async () => ({ relation: 'And', items: [] }),
      attach: (eventName, handler) => {
        listeners.set(eventName, handler);
      },
      detach: (eventName) => {
        listeners.delete(eventName);
      },
      ...(overrides.page || {})
    },
    notifications: {
      show: (options) => {
        let hidden = false;
        const handle = {
          hide: () => {
            hidden = true;
          },
          isHidden: () => hidden
        };
        shownNotifications.push({ options, handle });
        return handle;
      },
      ...(overrides.notifications || {})
    },
    localStorage: {
      get: async (key) => (store.has(key) ? store.get(key) : undefined),
      set: async (key, value) => {
        store.set(key, String(value));
        return true;
      },
      remove: async (key) => store.delete(key),
      ...(overrides.localStorage || {})
    }
  };

  return { service, store, listeners, shownNotifications, navigatedPages };
}

test('initializes session, localStorage, activeChange listener, and notification', async () => {
  const { service, store, listeners, shownNotifications, navigatedPages } = createMockServices();
  const instance = createServiceAddin(service, { solutionId: 'sol-1' });
  await instance.ready;

  assert.equal(listeners.has('activeChange'), true);
  assert.equal(store.has(STORAGE_KEY), true);

  const state = instance.getState();
  assert.equal(state.solutionId, 'sol-1');
  assert.equal(state.session.userName, 'driver@example.com');
  assert.equal(state.isTabActive, true);

  // Simulate browser tab visibility change
  listeners.get('activeChange')({ active: false });
  assert.equal(instance.getState().isTabActive, false);
  listeners.get('activeChange')({ active: true });
  assert.equal(instance.getState().isTabActive, true);

  // Validate notification contract (duration in ms, max 2 buttons)
  assert.equal(shownNotifications.length, 1);
  const { options } = shownNotifications[0];
  assert.equal(options.duration, 10000);
  assert.ok(Array.isArray(options.buttons));
  assert.ok(options.buttons.length <= 2);

  // Trigger primary button action
  options.buttons[0].click();
  assert.deepEqual(navigatedPages, ['map']);

  instance.stop();
  assert.equal(listeners.has('activeChange'), false);
});

test('registers cleanly on frozen geotab global with Proxy addin (MyGeotab WebWorker contract)', () => {
  const capturedConstructors = [];
  const frozenGeotab = Object.freeze({
    addin: new Proxy(
      {},
      {
        set: (target, key, value) => {
          target[key] = value;
          capturedConstructors.push({ key, value });
          return true;
        }
      }
    )
  });

  const scriptPath = path.resolve(__dirname, '../src/app/scripts/service.js');
  const source = fs.readFileSync(scriptPath, 'utf8');
  const sandbox = {
    geotab: frozenGeotab,
    console
  };

  vm.runInNewContext(source, sandbox, { filename: scriptPath });

  assert.equal(capturedConstructors.length, 1);
  assert.equal(capturedConstructors[0].key, 'service');
  assert.equal(typeof capturedConstructors[0].value, 'function');
  assert.equal(typeof frozenGeotab.addin.service, 'function');
});

test('handles rejected promises from api, localStorage, and page.go without throwing', async () => {
  const errors = [];
  const originalConsoleError = console.error;
  console.error = (...args) => errors.push(args);

  try {
    // Rejected api.getSession
    const apiFail = createMockServices({
      api: {
        getSession: async () => {
          throw new Error('session unavailable');
        }
      }
    });
    const instApi = createServiceAddin(apiFail.service);
    await instApi.ready;
    assert.equal(instApi.getState().session, null);

    // Rejected localStorage.get
    const storageFail = createMockServices({
      localStorage: {
        get: async () => {
          throw new Error('storage read failed');
        }
      }
    });
    const instStorage = createServiceAddin(storageFail.service);
    await instStorage.ready;
    assert.equal(instStorage.getState().lastRun, null);

    // Rejected page.go on notification button click
    const navFail = createMockServices({
      page: {
        go: async () => {
          throw new Error('navigation denied');
        }
      }
    });
    const instNav = createServiceAddin(navFail.service);
    await instNav.ready;
    assert.equal(navFail.shownNotifications.length, 1);
    navFail.shownNotifications[0].options.buttons[0].click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.ok(errors.length >= 3, 'Expected errors to be logged cleanly');
  } finally {
    console.error = originalConsoleError;
  }
});
