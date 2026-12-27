import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import helpers from 'yeoman-test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const generatorPath = path.resolve(__dirname, '../generators/app');

function readJson(dir, relPath) {
  const fullPath = path.join(dir, relPath);
  assert.ok(fs.existsSync(fullPath), `Expected file to exist: ${relPath}`);
  return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
}

function readText(dir, relPath) {
  const fullPath = path.join(dir, relPath);
  assert.ok(fs.existsSync(fullPath), `Expected file to exist: ${relPath}`);
  return fs.readFileSync(fullPath, 'utf8');
}

function assertWebpackConfigsExist(dir, pkg) {
  const scripts = pkg.scripts || {};
  for (const [scriptName, cmd] of Object.entries(scripts)) {
    const configMatch = cmd.match(/--config\s+([^\s]+)/);
    if (configMatch) {
      const configFile = configMatch[1];
      assert.ok(
        fs.existsSync(path.join(dir, configFile)),
        `Script "${scriptName}" references missing webpack config: ${configFile}`
      );
    } else if (/\bwebpack\b/.test(cmd)) {
      assert.ok(
        fs.existsSync(path.join(dir, 'webpack.config.js')),
        `Script "${scriptName}" invokes webpack without existing webpack.config.js`
      );
    }
  }
}

/**
 * Minimal DOM fake that explicitly rejects innerHTML writes to enforce safe DOM construction.
 */
function createFakeDom() {
  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.className = '';
      this.type = '';
      this.textContent = '';
      this.attributes = new Map();
      this.children = [];
      this.listeners = new Map();
    }

    set innerHTML(_val) {
      throw new Error('innerHTML assignment is forbidden in generated Map Add-In');
    }

    get innerHTML() {
      throw new Error('innerHTML access is forbidden in generated Map Add-In');
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }

    appendChild(child) {
      this.children.push(child);
      return child;
    }

    addEventListener(event, handler) {
      if (!this.listeners.has(event)) {
        this.listeners.set(event, new Set());
      }
      this.listeners.get(event).add(handler);
    }

    removeEventListener(event, handler) {
      const set = this.listeners.get(event);
      if (set) {
        set.delete(handler);
      }
    }

    dispatchEvent(event) {
      const set = this.listeners.get(event);
      if (set) {
        for (const handler of set) {
          handler();
        }
      }
    }

    findByRole(role) {
      if (this.getAttribute('data-role') === role) {
        return this;
      }
      for (const child of this.children) {
        const match = child.findByRole(role);
        if (match) return match;
      }
      return null;
    }

    findByTag(tag) {
      if (this.tagName === tag.toUpperCase()) {
        return this;
      }
      for (const child of this.children) {
        const match = child.findByTag(tag);
        if (match) return match;
      }
      return null;
    }
  }

  return {
    FakeElement,
    document: {
      createElement: (tag) => new FakeElement(tag)
    }
  };
}

/**
 * Strict MyGeotab Map Add-In service fakes enforcing real MyGeotab contracts:
 * - FrameCanvas / MarkerCanvasElement / CircleCanvasElement
 * - FrameTooltip / MainTooltip.validate()
 */
function createStrictMapServices(options = {}) {
  const markerCalls = [];
  const circleCalls = [];
  const tooltipShows = [];
  let tooltipHideCount = 0;
  let canvasClearCount = 0;
  const pageHandlers = new Map();
  const mapHandlers = new Map();
  const eventHandlers = new Map();

  const isValidCoords = (coords) =>
    Boolean(
      coords &&
      ((typeof coords.lat === 'number' && typeof coords.lng === 'number') ||
        (typeof coords.x === 'number' && typeof coords.y === 'number'))
    );

  const validateTooltipImage = (image) =>
    Boolean(image && (typeof image.url === 'string' || image.buffer instanceof ArrayBuffer));

  const validateTooltip = (pattern, sequence) =>
    Boolean(pattern && (pattern.main || validateTooltipImage(pattern.image))) &&
    (!sequence || typeof sequence === 'number');

  const attachMap = (store, event, handler) => {
    if (!store.has(event)) {
      store.set(event, new Set());
    }
    store.get(event).add(handler);
  };

  const detachMap = (store, event, handler) => {
    const set = store.get(event);
    if (set) {
      set.delete(handler);
    }
  };

  const service = {
    api: {
      getSession: options.getSession || (async () => ({ userName: 'tester@example.com', database: 'demo_db' })),
      call: options.apiCall || (async () => [{ id: 'b1' }, { id: 'b2' }])
    },
    page: {
      getFilterState: async () => [{ id: 'GroupCompanyId' }],
      attach: (event, handler) => attachMap(pageHandlers, event, handler),
      detach: (event, handler) => detachMap(pageHandlers, event, handler)
    },
    map: {
      getBounds: async () => ({
        ne: { lat: 43.7, lng: -79.3 },
        sw: { lat: 43.6, lng: -79.5 }
      }),
      attach: (event, handler) => attachMap(mapHandlers, event, handler),
      detach: (event, handler) => detachMap(mapHandlers, event, handler)
    },
    canvas: {
      marker: (coords, width, height, source, zIndex) => {
        if (!isValidCoords(coords)) {
          throw new TypeError('canvas.marker requires valid coords ({ lat, lng } or { x, y })');
        }
        if (typeof width !== 'number' || typeof height !== 'number') {
          throw new TypeError('canvas.marker requires numeric width and height (frameCanvas.ts / MarkerCanvasElement.create)');
        }
        const validSource = (typeof source === 'string' && source !== '') || source instanceof ArrayBuffer;
        if (!validSource) {
          throw new TypeError('canvas.marker requires non-empty string URI or ArrayBuffer source');
        }
        if (typeof zIndex !== 'number') {
          throw new TypeError('canvas.marker requires numeric zIndex as 5th argument');
        }
        const entry = { coords, width, height, source, zIndex };
        markerCalls.push(entry);
        return entry;
      },
      circle: (coords, radius, zIndex) => {
        if (!isValidCoords(coords) || typeof radius !== 'number' || typeof zIndex !== 'number') {
          throw new TypeError('canvas.circle requires (coords, radius: number, zIndex: number)');
        }
        const entry = { coords, radius, zIndex };
        circleCalls.push(entry);
        return entry;
      },
      clear: () => {
        canvasClearCount += 1;
      }
    },
    tooltip: {
      show: (pattern, sequence) => {
        if (!validateTooltip(pattern, sequence)) {
          throw new TypeError('tooltip.show(pattern, sequence) failed MainTooltip.validate()');
        }
        tooltipShows.push({ pattern, sequence });
      },
      hide: () => {
        tooltipHideCount += 1;
      }
    },
    events: {
      attach: (event, handler) => attachMap(eventHandlers, event, handler),
      detach: (event, handler) => detachMap(eventHandlers, event, handler)
    }
  };

  return {
    service,
    markerCalls,
    circleCalls,
    tooltipShows,
    getTooltipHideCount: () => tooltipHideCount,
    getCanvasClearCount: () => canvasClearCount,
    pageHandlers,
    mapHandlers,
    eventHandlers
  };
}

describe('generator-addin', function () {
  this.timeout(15000);

  it('scaffolds a plain JS MyGeotabPage add-in with valid manifest and files', async () => {
    const result = await helpers
      .run(generatorPath)
      .withOptions({ skipInstall: true })
      .withAnswers({
        name: 'Fleet Report',
        isReactBased: false,
        type: 'MyGeotabPage',
        supportEmail: 'support@example.com',
        host: 'https://example.com/addin',
        path: 'ActivityId',
        menuName: 'Fleet Report'
      });

    const dir = result.cwd;
    const pkg = readJson(dir, 'package.json');
    assert.equal(pkg.name, 'fleetReport');
    assert.equal(pkg.scripts.build, 'webpack');
    assertWebpackConfigsExist(dir, pkg);

    const config = readJson(dir, 'src/config.json');
    assert.equal(config.name, 'Fleet Report');
    assert.equal(config.supportEmail, 'support@example.com');
    assert.equal(config.items.length, 1);
    assert.equal(config.items[0].url, 'fleetReport.html');
    assert.equal(config.items[0].category, 'ActivityId');
    assert.equal(config.items[0].menuName.en, 'Fleet Report');
    assert.equal(config.items[0].icon, 'images/icon.svg');
    assert.equal(config.dev.dist.host, 'https://example.com/addin/');

    assert.ok(fs.existsSync(path.join(dir, 'src/app/fleetReport.html')));
    assert.ok(fs.existsSync(path.join(dir, 'src/app/scripts/main.js')));
    assert.ok(fs.existsSync(path.join(dir, 'src/app/styles/main.css')));
    assert.ok(fs.existsSync(path.join(dir, 'webpack.config.js')));
    assert.ok(fs.existsSync(path.join(dir, 'webpack.dev.js')));
  });

  it('scaffolds a React + Zenith 3.x + TypeScript MyGeotabPage add-in', async () => {
    const result = await helpers
      .run(generatorPath)
      .withOptions({ skipInstall: true })
      .withAnswers({
        name: 'Zenith Fleet',
        isReactBased: true,
        type: 'MyGeotabPage',
        supportEmail: 'support@example.com',
        host: 'https://example.com/zenith/',
        path: 'AssetsId',
        menuName: 'Zenith Fleet',
        isZenithBased: true,
        isTypeScriptBased: true
      });

    const dir = result.cwd;
    const pkg = readJson(dir, 'package.json');
    assert.equal(pkg.dependencies['@geotab/zenith'], '^3.20.0');
    assert.equal(pkg.dependencies['chart.js'], '^4.4.6');
    assert.equal(pkg.dependencies.react, '^19.2.0');
    assert.equal(pkg.dependencies['react-dom'], '^19.2.0');
    assert.equal(pkg.devDependencies['@types/react'], '^19.2.0');
    assert.equal(pkg.devDependencies['@types/react-dom'], '^19.2.0');
    assertWebpackConfigsExist(dir, pkg);

    const tsconfig = readJson(dir, 'tsconfig.json');
    assert.equal(tsconfig.compilerOptions.jsx, 'react');

    const config = readJson(dir, 'src/config.json');
    assert.equal(config.items[0].url, 'zenithFleet.html');

    assert.ok(fs.existsSync(path.join(dir, 'src/app/scripts/components/App.tsx')));
    assert.ok(fs.existsSync(path.join(dir, 'src/app/scripts/components/ProgressChart.tsx')));
    const zenithSummary = readText(dir, 'src/app/scripts/components/ZenithSummary.tsx');
    assert.match(zenithSummary, /3\.20\.0/);
    assert.doesNotMatch(zenithSummary, /February 25, 2025/);
    assert.match(zenithSummary, /December 18, 2026/);
    assert.ok(fs.existsSync(path.join(dir, 'src/app/scripts/main.js')));
  });

  it('scaffolds a React + Zenith 3.x + JS MyGeotabPage add-in', async () => {
    const result = await helpers
      .run(generatorPath)
      .withOptions({ skipInstall: true })
      .withAnswers({
        name: 'Zenith JS Page',
        isReactBased: true,
        type: 'MyGeotabPage',
        supportEmail: 'support@example.com',
        host: 'https://example.com/zenith-js/',
        path: 'AssetsId',
        menuName: 'Zenith JS Page',
        isZenithBased: true,
        isTypeScriptBased: false
      });

    const dir = result.cwd;
    const pkg = readJson(dir, 'package.json');
    assert.equal(pkg.dependencies['@geotab/zenith'], '^3.20.0');
    assert.equal(pkg.dependencies.react, '^19.2.0');
    assertWebpackConfigsExist(dir, pkg);

    assert.ok(fs.existsSync(path.join(dir, 'src/app/scripts/components/App.jsx')));
    assert.ok(fs.existsSync(path.join(dir, 'src/app/scripts/components/DevicesPage.jsx')));
  });

  it('scaffolds a MyGeotabButton add-in with valid manifest and button script', async () => {
    const result = await helpers
      .run(generatorPath)
      .withOptions({ skipInstall: true })
      .withAnswers({
        name: 'Quick Action',
        isReactBased: false,
        type: 'MyGeotabButton',
        supportEmail: 'support@example.com',
        host: 'https://example.com/btn/',
        page: 'map',
        menuName: 'Run Quick Action'
      });

    const dir = result.cwd;
    const pkg = readJson(dir, 'package.json');
    assertWebpackConfigsExist(dir, pkg);

    const config = readJson(dir, 'src/config.json');
    assert.equal(config.items.length, 1);
    assert.equal(config.items[0].page, 'map');
    assert.equal(config.items[0].click, 'quickAction.js');
    assert.equal(config.items[0].buttonName.en, 'Run Quick Action');
    assert.equal(config.items[0].icon, 'images/icon.svg');

    const script = readText(dir, 'src/app/scripts/quickAction.js');
    assert.match(script, /geotab\.customButtons\.quickAction/);
  });

  it('scaffolds a DrivePage add-in with DriveAppLink category and lifecycle hooks', async () => {
    const result = await helpers
      .run(generatorPath)
      .withOptions({ skipInstall: true })
      .withAnswers({
        name: 'Driver Checklist',
        isReactBased: false,
        type: 'DrivePage',
        supportEmail: 'support@example.com',
        host: 'https://example.com/drive/',
        menuName: 'Checklist'
      });

    const dir = result.cwd;
    const pkg = readJson(dir, 'package.json');
    assertWebpackConfigsExist(dir, pkg);

    const config = readJson(dir, 'src/config.json');
    assert.equal(config.items[0].category, 'DriveAppLink/');
    assert.equal(config.items[0].url, 'driverChecklist.html');
    assert.equal(config.items[0].menuName.en, 'Checklist');

    const mainJs = readText(dir, 'src/app/scripts/main.js');
    assert.match(mainJs, /startup:\s*function/);
    assert.match(mainJs, /shutdown:\s*function/);
  });

  it('scaffolds and executes a MyGeotabMap add-in against strict real MyGeotab signatures', async () => {
    // Verify strict fakes reject invalid signatures (2-arg marker, swapped tooltip.show)
    const sanity = createStrictMapServices();
    assert.throws(() => sanity.service.canvas.marker({ lat: 1, lng: 2 }, 1), TypeError);
    assert.throws(() => sanity.service.tooltip.show({ type: 'device', entity: { id: 'b1' } }, { main: 'x' }), TypeError);

    const result = await helpers
      .run(generatorPath)
      .withOptions({ skipInstall: true })
      .withAnswers({
        name: 'Zone Inspector',
        isReactBased: false,
        type: 'MyGeotabMap',
        supportEmail: 'support@example.com',
        host: 'HTTP://example.com/map-addin'
      });

    const dir = result.cwd;
    const pkg = readJson(dir, 'package.json');
    assert.equal(pkg.name, 'zoneInspector');
    assert.equal(pkg.scripts.build, 'webpack');
    assert.equal(pkg.scripts.dev, undefined);
    assert.equal(pkg.scripts.serve, undefined);
    assertWebpackConfigsExist(dir, pkg);

    const config = readJson(dir, 'src/config.json');
    assert.equal(config.name, 'Zone Inspector');
    assert.equal(config.items.length, 1);
    assert.equal(config.items[0].page, 'map');
    assert.deepEqual(config.items[0].mapScript, {
      src: 'https://example.com/map-addin/zoneInspector.js',
      style: 'https://example.com/map-addin/zoneInspector.css'
    });

    const mapScript = readText(dir, 'src/app/scripts/zoneInspector.js');
    assert.doesNotMatch(mapScript, /\binnerHTML\b/);

    const css = readText(dir, 'src/app/styles/main.css');
    assert.match(css, /\.zoneInspector-map-addin/);
    assert.ok(fs.existsSync(path.join(dir, 'webpack.config.js')));
    assert.equal(fs.existsSync(path.join(dir, 'webpack.dev.js')), false);

    // Execute generated Map Add-In against strict MyGeotab fakes
    const { FakeElement, document } = createFakeDom();
    const strict = createStrictMapServices();
    const geotab = { addin: {} };
    const windowListeners = new Map();
    const sandbox = {
      geotab,
      document,
      window: {
        addEventListener: (ev, fn) => windowListeners.set(ev, fn),
        removeEventListener: (ev) => windowListeners.delete(ev)
      },
      console,
      encodeURIComponent
    };

    vm.runInNewContext(mapScript, sandbox, { filename: 'zoneInspector.js' });
    assert.equal(typeof geotab.addin.zoneInspector, 'function');

    const rootElt = new FakeElement('div');
    const handle = geotab.addin.zoneInspector(rootElt, strict.service);

    // Allow initial async loadDevices / renderBounds to settle
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(strict.markerCalls.length, 1);
    assert.equal(strict.markerCalls[0].width, 16);
    assert.equal(strict.markerCalls[0].height, 16);
    assert.equal(strict.markerCalls[0].zIndex, 1);
    assert.ok(strict.markerCalls[0].source.startsWith('data:image/svg+xml;utf8,'));

    // Test over & click with device entity (real payload: { type, entity: { id } })
    const overHandlers = [...strict.eventHandlers.get('over')];
    const clickHandlers = [...strict.eventHandlers.get('click')];
    const blurHandlers = [...strict.pageHandlers.get('blur')];
    assert.equal(overHandlers.length, 1);
    assert.equal(clickHandlers.length, 1);
    assert.equal(blurHandlers.length, 1);

    overHandlers[0]({ type: 'device', entity: { id: 'b42' } });
    assert.equal(strict.tooltipShows.length, 1);
    assert.equal(strict.tooltipShows[0].pattern.main, 'b42');
    assert.deepEqual(Array.from(strict.tooltipShows[0].pattern.secondary), ['device']);
    assert.deepEqual(Array.from(strict.tooltipShows[0].pattern.additional), ['Zone Inspector']);
    assert.equal(strict.tooltipShows[0].sequence, 20);

    // Test exceptions payload (no entity.id, has entity.exceptions array)
    clickHandlers[0]({ type: 'exceptions', entity: { exceptions: [{ id: 'e1' }, { id: 'e2' }] } });
    const statusEl = rootElt.findByRole('status');
    assert.equal(statusEl.textContent, 'Selected: 2 exception(s)');

    // Blur hides tooltip
    const hidesBeforeBlur = strict.getTooltipHideCount();
    blurHandlers[0]();
    assert.equal(strict.getTooltipHideCount(), hidesBeforeBlur + 1);

    // Cleanup detaches all listeners
    handle.cleanup();
    assert.equal(strict.pageHandlers.get('filterChange').size, 0);
    assert.equal(strict.pageHandlers.get('blur').size, 0);
    assert.equal(strict.mapHandlers.get('changed').size, 0);
    assert.equal(strict.eventHandlers.get('over').size, 0);
    assert.equal(strict.eventHandlers.get('out').size, 0);
    assert.equal(strict.eventHandlers.get('click').size, 0);
  });

  it('scaffolds a MyGeotabService add-in with relative default serviceSrc, no unused index.js, and passing unit tests', async () => {
    const result = await helpers
      .run(generatorPath)
      .withOptions({ skipInstall: true })
      .withAnswers({
        name: 'Fleet Monitor',
        isReactBased: false,
        type: 'MyGeotabService',
        supportEmail: 'support@example.com',
        host: '',
        serviceName: 'Fleet Monitor Service'
      });

    const dir = result.cwd;
    const pkg = readJson(dir, 'package.json');
    assert.equal(pkg.name, 'fleetMonitor');
    assert.equal(pkg.scripts.build, 'webpack');
    assert.equal(pkg.scripts.test, 'node --test');
    assert.equal(pkg.scripts.dev, undefined);
    assert.equal(pkg.scripts.serve, undefined);
    assertWebpackConfigsExist(dir, pkg);

    // Service Add-In should not generate unused src/app/index.js or webpack.dev.js
    assert.equal(fs.existsSync(path.join(dir, 'src/app/index.js')), false);
    assert.equal(fs.existsSync(path.join(dir, 'webpack.dev.js')), false);

    const config = readJson(dir, 'src/config.json');
    assert.equal(config.name, 'Fleet Monitor');
    assert.equal(config.items.length, 1);
    assert.equal(config.items[0].serviceName, 'Fleet Monitor Service');
    assert.equal(config.items[0].serviceSrc, 'fleetMonitor.js');
    assert.ok(!config.items[0].serviceSrc.includes('example.com'));

    const serviceScript = readText(dir, 'src/app/scripts/service.js');
    assert.match(serviceScript, /geotab\.addin\.service\s*=/);
    assert.doesNotMatch(serviceScript, /geotab\.addin\s*=/);

    // Run generated unit tests directly with node --test
    const testOutput = execFileSync(process.execPath, ['--test'], {
      cwd: dir,
      encoding: 'utf8'
    });
    assert.match(testOutput, /pass/);
  });

  it('normalizes uppercase HTTP:// host URLs for external MyGeotabService hosting', async () => {
    const result = await helpers
      .run(generatorPath)
      .withOptions({ skipInstall: true })
      .withAnswers({
        name: 'Fleet Monitor',
        isReactBased: false,
        type: 'MyGeotabService',
        supportEmail: 'support@example.com',
        host: 'HTTP://cdn.example.com/service-addin',
        serviceName: 'Fleet Monitor Service'
      });

    const config = readJson(result.cwd, 'src/config.json');
    assert.equal(config.items[0].serviceSrc, 'https://cdn.example.com/service-addin/fleetMonitor.js');
  });

  it('safely escapes dangerous names with quotes, ampersands, backticks, and template expressions', async () => {
    const dangerousName = 'O\'Brien & "Co" `${1+1}`';

    // 1. Map Add-In
    const mapResult = await helpers
      .run(generatorPath)
      .withOptions({ skipInstall: true })
      .withAnswers({
        name: dangerousName,
        isReactBased: false,
        type: 'MyGeotabMap',
        supportEmail: 'support@example.com',
        host: 'https://example.com/map/'
      });

    const mapDir = mapResult.cwd;
    const mapPkg = readJson(mapDir, 'package.json');
    const mapConfig = readJson(mapDir, 'src/config.json');
    assert.equal(mapConfig.name, dangerousName);

    const mapRoot = mapPkg.name;
    assert.match(mapRoot, /^[a-zA-Z][a-zA-Z0-9]*$/);
    const mapScript = readText(mapDir, `src/app/scripts/${mapRoot}.js`);
    assert.doesNotMatch(mapScript, /\binnerHTML\b/);

    const { FakeElement, document } = createFakeDom();
    const strict = createStrictMapServices();
    const geotab = { addin: {} };
    vm.runInNewContext(mapScript, {
      geotab,
      document,
      window: { addEventListener: () => {}, removeEventListener: () => {} },
      console,
      encodeURIComponent
    });

    const rootElt = new FakeElement('div');
    geotab.addin[mapRoot](rootElt, strict.service);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const titleEl = rootElt.findByTag('h3');
    assert.equal(titleEl.textContent, dangerousName);

    const [overHandler] = [...strict.eventHandlers.get('over')];
    overHandler({ type: 'device', entity: { id: 'b9' } });
    assert.equal(strict.tooltipShows[0].pattern.additional[0], dangerousName);

    // 2. Service Add-In
    const svcResult = await helpers
      .run(generatorPath)
      .withOptions({ skipInstall: true })
      .withAnswers({
        name: dangerousName,
        isReactBased: false,
        type: 'MyGeotabService',
        supportEmail: 'support@example.com',
        host: '',
        serviceName: dangerousName
      });

    const svcDir = svcResult.cwd;
    const svcConfig = readJson(svcDir, 'src/config.json');
    assert.equal(svcConfig.name, dangerousName);
    assert.equal(svcConfig.items[0].serviceName, dangerousName);

    const svcScript = readText(svcDir, 'src/app/scripts/service.js');
    const captured = [];
    const frozenGeotab = Object.freeze({
      addin: new Proxy({}, {
        set: (t, k, v) => {
          t[k] = v;
          captured.push(v);
          return true;
        }
      })
    });
    vm.runInNewContext(svcScript, { geotab: frozenGeotab, console });
    assert.equal(captured.length, 1);

    const shown = [];
    const instance = captured[0]({
      api: { getSession: async () => ({ userName: 'u' }) },
      page: { attach: () => {}, detach: () => {}, go: async () => true },
      notifications: { show: (opts) => { shown.push(opts); return { hide: () => {} }; } },
      localStorage: { get: async () => undefined, set: async () => true }
    });
    await instance.ready;
    assert.equal(shown.length, 1);
    assert.equal(shown[0].title, dangerousName);
  });
});
