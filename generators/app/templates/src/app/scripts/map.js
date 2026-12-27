/**
 * MyGeotab Map Add-In
 *
 * Uses documented Map Add-In services:
 * api, page, map, canvas, tooltip, events
 */
geotab.addin.<%= root %> = (elt, service) => {
  'use strict';

  const ADDIN_NAME = <%- JSON.stringify(name) %>;
  const MARKER_ICON_URI = 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">' +
    '<circle cx="8" cy="8" r="6" fill="#0078d3" stroke="#ffffff" stroke-width="2"/>' +
    '</svg>'
  );

  const { api, page, map, canvas, tooltip, events } = service;

  const container = document.createElement('div');
  container.className = '<%= root %>-map-addin';

  const header = document.createElement('div');
  header.className = '<%= root %>-map-addin__header';

  const titleEl = document.createElement('h3');
  titleEl.className = '<%= root %>-map-addin__title';
  titleEl.textContent = ADDIN_NAME;

  const statusEl = document.createElement('span');
  statusEl.className = '<%= root %>-map-addin__status';
  statusEl.setAttribute('data-role', 'status');
  statusEl.textContent = 'Initializing...';

  header.appendChild(titleEl);
  header.appendChild(statusEl);

  const body = document.createElement('div');
  body.className = '<%= root %>-map-addin__body';

  const sessionEl = document.createElement('p');
  sessionEl.className = '<%= root %>-map-addin__meta';
  sessionEl.setAttribute('data-role', 'session');

  const boundsEl = document.createElement('p');
  boundsEl.className = '<%= root %>-map-addin__meta';
  boundsEl.setAttribute('data-role', 'bounds');

  const devicesEl = document.createElement('p');
  devicesEl.className = '<%= root %>-map-addin__meta';
  devicesEl.setAttribute('data-role', 'devices');

  const actions = document.createElement('div');
  actions.className = '<%= root %>-map-addin__actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = '<%= root %>-map-addin__btn';
  refreshBtn.setAttribute('data-role', 'refresh');
  refreshBtn.textContent = 'Refresh';

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = '<%= root %>-map-addin__btn';
  clearBtn.setAttribute('data-role', 'clear');
  clearBtn.textContent = 'Clear Canvas';

  actions.appendChild(refreshBtn);
  actions.appendChild(clearBtn);

  body.appendChild(sessionEl);
  body.appendChild(boundsEl);
  body.appendChild(devicesEl);
  body.appendChild(actions);

  container.appendChild(header);
  container.appendChild(body);

  if (elt) {
    elt.appendChild(container);
  }

  let markers = [];
  let loadRequestId = 0;

  const getEntityLabel = (data) => {
    const entity = data && data.entity;
    if (entity && entity.id) {
      return String(entity.id);
    }
    if (entity && Array.isArray(entity.exceptions)) {
      return `${entity.exceptions.length} exception(s)`;
    }
    return (data && data.type) || 'entity';
  };

  const clearMarkers = () => {
    markers = [];
    if (canvas && typeof canvas.clear === 'function') {
      canvas.clear();
    }
    if (tooltip && typeof tooltip.hide === 'function') {
      tooltip.hide();
    }
  };

  const renderBounds = async () => {
    if (!map || typeof map.getBounds !== 'function') {
      return;
    }
    try {
      const bounds = await map.getBounds();
      if (bounds && boundsEl) {
        boundsEl.textContent = `Map bounds loaded (${JSON.stringify(bounds)})`;
      }
    } catch (err) {
      if (boundsEl) {
        boundsEl.textContent = `Unable to read map bounds: ${err.message || err}`;
      }
    }
  };

  const loadDevices = async () => {
    const requestId = ++loadRequestId;
    if (statusEl) {
      statusEl.textContent = 'Loading devices...';
    }
    try {
      const [session, filterState, devices] = await Promise.all([
        api.getSession(),
        page && typeof page.getFilterState === 'function' ? page.getFilterState() : Promise.resolve([]),
        api.call('Get', {
          typeName: 'Device',
          resultsLimit: 10
        })
      ]);

      if (requestId !== loadRequestId) {
        return;
      }

      if (sessionEl && session) {
        sessionEl.textContent = `User: ${session.userName} (${session.database})`;
      }

      const groupCount = Array.isArray(filterState) ? filterState.length : 0;
      const deviceList = Array.isArray(devices) ? devices : [];
      if (devicesEl) {
        devicesEl.textContent = `Devices: ${deviceList.length} | Active group filters: ${groupCount}`;
      }

      clearMarkers();
      if (canvas && typeof canvas.marker === 'function' && map && typeof map.getBounds === 'function') {
        const bounds = await map.getBounds();
        if (requestId !== loadRequestId) {
          return;
        }
        if (bounds && bounds.ne && bounds.sw && deviceList.length > 0) {
          const centerLat = (bounds.ne.lat + bounds.sw.lat) / 2;
          const centerLng = (bounds.ne.lng + bounds.sw.lng) / 2;
          const marker = canvas.marker({ lat: centerLat, lng: centerLng }, 16, 16, MARKER_ICON_URI, 1);
          markers.push({ marker, device: deviceList[0] });
        }
      }

      if (statusEl) {
        statusEl.textContent = 'Ready';
      }
    } catch (err) {
      if (requestId !== loadRequestId) {
        return;
      }
      if (statusEl) {
        statusEl.textContent = `Error: ${err.message || err}`;
      }
    }
  };

  const handleFilterChange = () => {
    loadDevices();
  };

  const handleBlur = () => {
    if (tooltip && typeof tooltip.hide === 'function') {
      tooltip.hide();
    }
  };

  const handleMapChanged = () => {
    renderBounds();
  };

  const handleEntityOver = (data) => {
    if (tooltip && typeof tooltip.show === 'function' && data && data.entity) {
      const label = getEntityLabel(data);
      tooltip.show({
        main: label,
        secondary: [data.type || 'entity'],
        additional: [ADDIN_NAME]
      }, 20);
    }
  };

  const handleEntityOut = () => {
    if (tooltip && typeof tooltip.hide === 'function') {
      tooltip.hide();
    }
  };

  const handleEntityClick = (data) => {
    if (statusEl && data && data.entity) {
      statusEl.textContent = `Selected: ${getEntityLabel(data)}`;
    }
  };

  const handleRefreshClick = () => {
    loadDevices();
    renderBounds();
  };

  const handleClearClick = () => {
    clearMarkers();
    if (statusEl) {
      statusEl.textContent = 'Canvas cleared';
    }
  };

  const cleanup = () => {
    clearMarkers();
    if (page && typeof page.detach === 'function') {
      page.detach('filterChange', handleFilterChange);
      page.detach('blur', handleBlur);
    }
    if (map && typeof map.detach === 'function') {
      map.detach('changed', handleMapChanged);
    }
    if (events && typeof events.detach === 'function') {
      events.detach('over', handleEntityOver);
      events.detach('out', handleEntityOut);
      events.detach('click', handleEntityClick);
    }
    refreshBtn.removeEventListener('click', handleRefreshClick);
    clearBtn.removeEventListener('click', handleClearClick);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('unload', cleanup);
    }
  };

  if (page && typeof page.attach === 'function') {
    page.attach('filterChange', handleFilterChange);
    page.attach('blur', handleBlur);
  }

  if (map && typeof map.attach === 'function') {
    map.attach('changed', handleMapChanged);
  }

  if (events && typeof events.attach === 'function') {
    events.attach('over', handleEntityOver);
    events.attach('out', handleEntityOut);
    events.attach('click', handleEntityClick);
  }

  refreshBtn.addEventListener('click', handleRefreshClick);
  clearBtn.addEventListener('click', handleClearClick);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('unload', cleanup);
  }

  renderBounds();
  loadDevices();

  return { cleanup };
};
