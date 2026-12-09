export const weakMobile = Object.freeze({
  width: 393,
  height: 852,
  latency: 75,
  download: 650 * 1024 / 8,
  upload: 450 * 1024 / 8,
});

export async function coldPage(browser, network = weakMobile) {
  const context = await browser.newContext({ viewport: { width: network.width, height: network.height } });
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
  await session.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: network.latency,
    downloadThroughput: network.download,
    uploadThroughput: network.upload,
    connectionType: 'cellular3g',
  });
  await session.send('Performance.enable');
  await page.addInitScript(() => {
    window.campusShifts = [];
    new PerformanceObserver(entries => {
      for (const entry of entries.getEntries()) {
        if (!entry.hadRecentInput) window.campusShifts.push({ value: entry.value, time: entry.startTime });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const requests = [];
  session.on('Network.requestWillBeSent', event => {
    requests.push({ pathname: new URL(event.request.url).pathname, time: event.timestamp, type: event.type });
  });
  return { context, page, session, requests };
}

function scriptOnly(resource) {
  return resource.pathname.startsWith('/assets/') && resource.pathname.endsWith('.js');
}

export async function measure(probe, mark) {
  const value = await probe.page.evaluate(name => {
    const entries = performance.getEntriesByType('resource');
    return {
      resources: entries.map(resource => ({
        pathname: new URL(resource.name).pathname,
        first: resource.startTime,
        duration: resource.duration,
        transfer: resource.transferSize,
        decoded: resource.decodedBodySize,
      })),
      reached: performance.getEntriesByName('campus:' + name + ':ready').at(-1)?.startTime ?? null,
      layoutShift: window.campusShifts.reduce((score, shift) => score + shift.value, 0),
      viewport: document.documentElement.clientWidth,
      content: document.querySelector('main').scrollWidth,
    };
  }, mark);
  const { metrics } = await probe.session.send('Performance.getMetrics');
  const valueOf = name => metrics.find(metric => metric.name === name)?.value ?? null;
  const scripts = value.resources.filter(scriptOnly);
  return {
    ...value, scripts,
    scriptTransfer: scripts.reduce((bytes, resource) => bytes + resource.transfer, 0),
    firstWasServerRendered: value.resources.filter(resource => resource.pathname.includes('/availability')).length === 0,
    tasksMs: valueOf('TaskDuration') * 1000,
    scriptMs: valueOf('ScriptDuration') * 1000,
    layoutMs: valueOf('LayoutDuration') * 1000,
    requests: probe.requests.slice(),
  };
}

export async function waitReady(page, stage) {
  await page.waitForFunction(view => {
    const state = document.querySelector('#task-panel').dataset.state;
    return state === 'error' || state === view;
  }, stage);
  const error = page.locator('#page-message [role=alert]');
  if (await error.count()) throw new Error(await error.innerText());
}
