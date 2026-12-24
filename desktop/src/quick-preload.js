'use strict';
// Preload of the quick-entry window only: a small fixed list. It exposes the same capture names as the main window's API (window.jade),
// so the one capture UI works in both, and a few calls of its own.
const { contextBridge, ipcRenderer } = require('electron');

const api = {};
for (const name of ['captureSources', 'capturePick', 'captureSave']) api[name] = (payload) => ipcRenderer.invoke('quick:' + name, payload);
api.submit = (payload) => ipcRenderer.invoke('quick:submit', payload);
api.resize = (payload) => ipcRenderer.invoke('quick:resize', payload);
api.close = () => ipcRenderer.invoke('quick:close');
api.themesState = () => ipcRenderer.invoke('quick:themesState');
api.onTheme = (fn) => { if (typeof fn === 'function') ipcRenderer.on('quick:theme', (_e, d) => fn(d)); };
api.onShown = (fn) => { if (typeof fn === 'function') ipcRenderer.on('quick:shown', (_e, d) => fn(d)); };
contextBridge.exposeInMainWorld('jade', Object.freeze(api));
