'use strict';
// The only bridge between the sandboxed page and the main process. A small, fixed list of calls; no Node access.
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = ['status', 'restartEngine', 'uplinks', 'doctor', 'history', 'startSession', 'send', 'approve', 'cancel', 'setBackend',
  'setAccess', 'rememberBackend', 'pickFolder', 'pickFiles', 'pickPython', 'openExternal', 'copy', 'capture', 'imageData',
  'renameSession', 'deleteSession', 'pinSession', 'notify', 'changes', 'ls', 'context', 'showFolder',
  'memoryList', 'memorySearch', 'skillsList', 'skillRead', 'settingsGet', 'settingsSet', 'setAgents', 'cancelAgent',
  'reviewCommentSend', 'fileAccept', 'fileReject', 'agentMerge', 'agentDiscard', 'board', 'checkpoints', 'rewind', 'steer', 'sideAsk', 'previewOpen', 'previewBounds', 'previewNav', 'previewExternal', 'previewLog', 'previewClear', 'previewShot', 'runCommand', 'runCancel', 'runOutput', 'ghStatus', 'ghChecks', 'ghPrCreate', 'adoStatus', 'adoWorkItem', 'adoMyItems', 'adoPrStatus', 'compare', 'setAutoReview', 'schedulesList', 'scheduleSave', 'scheduleDelete', 'scheduleRunNow',
  'connectState', 'connectSave', 'jiraStatus', 'jiraIssue', 'jiraMyIssues', 'figmaStatus', 'figmaFile', 'figmaAttach', 'datadogStatus', 'datadogMonitors', 'datadogLogs',
  'mcpState', 'mcpSave', 'mcpCustomSave', 'mcpRemove', 'mcpTest', 'mcpDocs', 'mcpPlan', 'mcpApply', 'reportData', 'reportSave', 'reportOpen', 'reportReveal',
  'recallSearch', 'recallSummary', 'recallRebuild', 'recallSet',
  'gatewayState', 'gatewaySave', 'gatewayStart', 'gatewayStop', 'gatewayPair', 'gatewayUnpair', 'gatewayTest',
  'modelsState', 'modelsSave', 'modelsList', 'modelsTest', 'modelsPick', 'modelsRoutes',
  'runtimeGet', 'runtimeSet', 'runtimeTest', 'exportSessions'];

const LEARN = ['learnCandidates', 'learnEdit', 'learnApprove', 'learnReject', 'skillPatchList', 'skillPatchApprove', 'skillPatchReject', 'memorySuggest', 'memorySave', 'profileGet', 'profileSet', 'learnSettings'];
INVOKE.push(...LEARN);
const STUDIO = ['studioDesign', 'fileOpen', 'fileBounds', 'fileClose', 'dictateStatus', 'dictateTranscribe', 'themesState', 'themesSelect', 'themesImport', 'themesExport', 'themesDelete', 'pluginsList', 'pluginsEnable'];
INVOKE.push(...STUDIO);

const api = {};
for (const name of INVOKE) api[name] = (payload) => ipcRenderer.invoke('jade:' + name, payload);

function listen(channel) {
  return (fn) => {
    if (typeof fn !== 'function') return () => {};
    const wrapped = (_event, data) => fn(data);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  };
}
api.onEvent = listen('jade:event');
api.onEngine = listen('jade:engine');
api.onPreview = listen('jade:preview');
api.onTerm = listen('jade:term');

contextBridge.exposeInMainWorld('jade', Object.freeze(api));
