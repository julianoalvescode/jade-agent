'use strict';
// Evidence only (--capture-dir and --tour): the Devices page with fake device frames. No adb, no emulator, no screen capture:
// the phone screen, the window thumbnails and the computer-use state are fixed sample data drawn here as SVG.

const svg = (w, h, body) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);

function phoneFrame() {
  const apps = ['#1f9d55', '#e5732d', '#3b82f6', '#c026d3', '#eab308', '#14b8a6', '#ef4444', '#6366f1', '#0ea5e9', '#f97316', '#84cc16', '#ec4899'];
  const icons = apps.map((c, i) => `<rect x="${90 + (i % 4) * 240}" y="${700 + Math.floor(i / 4) * 300}" width="170" height="170" rx="42" fill="${c}"/>`).join('');
  return svg(1080, 2400, `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b2a6b"/><stop offset="1" stop-color="#0b0b1f"/></linearGradient></defs>
<rect width="1080" height="2400" fill="url(#g)"/>
<text x="64" y="90" font-family="sans-serif" font-size="44" fill="#fff">9:41</text>
<rect x="900" y="56" width="110" height="40" rx="10" fill="none" stroke="#fff" stroke-width="5"/><rect x="908" y="64" width="70" height="24" rx="4" fill="#fff"/>
<text x="540" y="420" font-family="sans-serif" font-size="150" font-weight="300" fill="#fff" text-anchor="middle">9:41</text>
<text x="540" y="500" font-family="sans-serif" font-size="46" fill="#c7c7ee" text-anchor="middle">Wednesday, December 23</text>
${icons}
<rect x="90" y="2060" width="900" height="190" rx="95" fill="#ffffff22"/>
<text x="540" y="2180" font-family="sans-serif" font-size="52" fill="#fff" text-anchor="middle">Search apps</text>
<rect x="400" y="2340" width="280" height="12" rx="6" fill="#fff"/>`);
}
function windowThumb(title, color) {
  return svg(240, 150, `<rect width="240" height="150" fill="${color}"/><rect width="240" height="22" fill="#00000055"/><text x="10" y="15" font-family="sans-serif" font-size="11" fill="#fff">${title}</text><rect x="14" y="40" width="150" height="8" rx="4" fill="#ffffffaa"/><rect x="14" y="58" width="190" height="8" rx="4" fill="#ffffff66"/><rect x="14" y="76" width="120" height="8" rx="4" fill="#ffffff66"/>`);
}
function windowShot() {
  return svg(960, 540, `<rect width="960" height="540" fill="#fffdf4"/><rect width="960" height="36" fill="#e9e6d8"/><text x="14" y="24" font-family="sans-serif" font-size="16" fill="#222">Notes - Untitled</text>
<text x="32" y="90" font-family="monospace" font-size="22" fill="#222">Shopping list</text><text x="32" y="130" font-family="monospace" font-size="22" fill="#222">- milk</text><text x="32" y="166" font-family="monospace" font-size="22" fill="#222">- eggs</text><text x="32" y="202" font-family="monospace" font-size="22" fill="#222">- coffee</text>`);
}

async function tourDevices({ js, until, shot, record }) {
  try {
    const state = {
      android: { adb: 'C:\\Users\\demo\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe', emulator: 'C:\\Users\\demo\\AppData\\Local\\Android\\Sdk\\emulator\\emulator.exe',
        avds: ['Pixel_7_API_34', 'Pixel_Tablet_API_33'], note: '',
        devices: [{ serial: 'emulator-5554', state: 'device', model: 'sdk gphone64 x86 64', emulator: true }] },
      ios: { supported: false, devices: [], note: 'The iOS Simulator needs a Mac with Xcode. This computer runs Windows.' },
      computer: { enabled: true, platform: 'win32', active: true, window: { name: 'Notes - Untitled', kind: 'window' }, helper: 'PowerShell (built in)', note: '' },
      platform: 'win32',
    };
    await js(`window.jadeApp.devices.demo(${JSON.stringify({ state, serial: 'emulator-5554', frame: { url: phoneFrame(), w: 1080, h: 2400 } })})`);
    await js("['panel', 'projects-rail'].forEach((id) => { const e = document.getElementById(id); if (e) { e.dataset.wasHidden = e.hidden ? '1' : ''; e.style.display = 'none'; } })");
    await js("window.jadeApp.openPage('devices')");
    if (!(await until("!!document.querySelector('.dv-screen') && !document.querySelector('.dv-screen').hidden", 15000))) { record('devices: the Android screen did not draw'); return; }
    await js("document.querySelector('.dv-pane').scrollIntoView({ block: 'center' })");
    await shot('devices-android');
    const sources = [['Notes - Untitled', '#c9a227', 'window:197234:0'], ['Calculator', '#2d6cdf', 'window:131072:0'], ['Entire screen', '#1b1b3a', 'screen:0:0']]
      .map(([name, c, id]) => ({ id, name, kind: id.startsWith('screen') ? 'screen' : 'window', thumb: windowThumb(name, c) }));
    await js(`(() => { const S = window.jadeApp.devices.state; S.sources = ${JSON.stringify(sources)}; S.shot = { url: ${JSON.stringify(windowShot())} }; S.last = 'Click at 120, 80 in the chosen window'; S.msg = ''; return window.jadeApp.devices.reload(); })()`);
    if (!(await until("!!document.querySelector('.dv-source') && !!document.querySelector('.dv-warn')", 15000))) { record('devices: the computer use card did not draw'); return; }
    await js("document.querySelector('.dv-danger').scrollIntoView({ block: 'start' })");
    await shot('devices-computer-use');
  } catch (e) {
    record('devices: ' + e);
  } finally {
    await js("['panel', 'projects-rail'].forEach((id) => { const e = document.getElementById(id); if (e) e.style.display = ''; }); window.jadeApp.devices.demo(null); window.jadeApp.closePage()").catch(() => {});
  }
}

module.exports = { tourDevices };
