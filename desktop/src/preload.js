'use strict';
// The only bridge between the sandboxed page and the main process. A small, fixed list of calls; no Node access.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE = ['status', 'restartEngine', 'uplinks', 'doctor', 'history', 'startSession', 'send', 'approve', 'cancel', 'setBackend',
  'setAccess', 'rememberBackend', 'pickFolder', 'pickFiles', 'pickPython', 'openExternal', 'copy', 'capture', 'imageData',
  'renameSession', 'deleteSession', 'pinSession', 'notify', 'changes', 'ls', 'context', 'showFolder',
  'memoryList', 'memorySearch', 'skillsList', 'skillRead', 'settingsGet', 'settingsSet', 'setAgents', 'cancelAgent',
  'reviewCommentSend', 'fileAccept', 'fileReject', 'agentMerge', 'agentDiscard', 'board', 'checkpoints', 'rewind', 'steer', 'sideAsk', 'previewOpen', 'previewBounds', 'previewNav', 'previewExternal', 'previewLog', 'previewClear', 'previewShot', 'runCommand', 'runCancel', 'runOutput', 'ghStatus', 'ghChecks', 'ghPrCreate', 'adoStatus', 'adoWorkItem', 'adoMyItems', 'adoPrStatus', 'compare', 'setAutoReview', 'schedulesList', 'scheduleSave', 'scheduleDelete', 'scheduleRunNow',
  'connectState', 'connectSave', 'jiraStatus', 'jiraIssue', 'jiraMyIssues', 'figmaStatus', 'figmaFile', 'figmaAttach', 'datadogStatus', 'datadogMonitors', 'datadogLogs',
  'mcpState', 'mcpSave', 'mcpCustomSave', 'mcpRemove', 'mcpTest', 'mcpDocs', 'mcpPlan', 'mcpApply', 'reportData', 'reportSave', 'reportOpen', 'reportReveal',
  'recallSearch', 'recallSummary', 'recallRebuild', 'recallSet',
  'gatewayState', 'gatewaySave', 'gatewayStart', 'gatewayStop', 'gatewayPair', 'gatewayUnpair', 'gatewayTest',
  'gatewayChannelStart', 'gatewayChannelStop', 'gatewayPairStart', 'gatewayTeamsLogin', 'gatewayTeamsChats', 'gatewayTeamsPick',
  'modelsState', 'modelsSave', 'modelsList', 'modelsTest', 'modelsPick', 'modelsRoutes',
  'runtimeGet', 'runtimeSet', 'runtimeTest', 'exportSessions',
  'editorTree', 'editorFiles', 'editorRead', 'editorWrite', 'editorCreate', 'editorRename', 'editorDelete', 'editorStat', 'editorSearch', 'editorHead', 'workspaceBranches', 'workspaceCreate', 'workspaceList', 'workspaceMerge', 'workspaceArchive', 'workspaceDeleteBranch', 'workspacePr', 'workspaceTouch', 'reposStatus', 'dropPrepare', 'dropCopy', 'projectsGet', 'projectsDispatch', 'projectsTree', 'projectsScan', 'projectReveal', 'agentsInfo', 'usage', 'usageLive', 'accountAdd', 'accountStatus', 'accountRename', 'accountSave', 'accountRemove', 'accountDefault', 'setAccount', 'customCliSave', 'customCliClear', 'customCliTest', 'appReply',
  'appctlReply', 'appctlStop', 'appctlResume', 'appctlState', 'appctlAudit', 'appctlAuditClear'];
const DEVICES = ['devicesState', 'devicesStart', 'devicesStop', 'devicesShot', 'devicesInput', 'devicesInstall', 'devicesIos', 'computerState', 'computerSet', 'computerSources', 'computerPick', 'computerStop', 'computerShot'];
INVOKE.push(...DEVICES);

const LEARN = ['learnCandidates', 'learnEdit', 'learnApprove', 'learnReject', 'skillPatchList', 'skillPatchApprove', 'skillPatchReject', 'memorySuggest', 'memorySave', 'profileGet', 'profileSet', 'learnSettings'];
INVOKE.push(...LEARN);
const REMOTE = ['remoteState', 'remoteSshConfig', 'remoteHostSave', 'remoteHostRemove', 'remoteCheck', 'remoteInstall', 'remoteOpen', 'remoteClose', 'remoteProjectRemove',
  'companionState', 'companionStart', 'companionStop', 'companionPair', 'companionRevoke', 'companionRevokeAll',
  'botsState', 'botsRuleSave', 'botsRuleDelete', 'botsRuleToggle', 'botsMailSave', 'botsMailCheck', 'botsPollNow', 'botsRunNow'];
INVOKE.push(...REMOTE);
const STUDIO = ['studioDesign', 'fileOpen', 'fileBounds', 'fileClose', 'dictateStatus', 'dictateTranscribe', 'themesState', 'themesSelect', 'themesFollow', 'themesAccent', 'themesFonts', 'themesImport', 'themesImportVSCode', 'themesExport', 'themesDelete', 'pluginsList', 'pluginsEnable'];
INVOKE.push(...STUDIO);
INVOKE.push('pacing', 'pacingSave', 'pacingPlan', 'pacingAway');
INVOKE.push('apiDetect', 'apiState', 'apiScan', 'apiImport', 'apiSave', 'apiDelete', 'apiEnvSave', 'apiEnvDelete', 'apiEnvActive', 'apiPrefs', 'apiSend', 'apiCancel', 'apiCurl', 'apiAsk', 'apiExport');
INVOKE.push('nanoState', 'nanoSave', 'nanoDelete', 'nanoRestore', 'nanoSettings', 'nanoRun', 'nanoCancel', 'nanoRetry', 'nanoClear');

const CLAUDE = ['knowledgeGet', 'knowledgeAction', 'knowledgeAddFiles', 'artifactPut', 'artifactSave', 'branchFork', 'branchSwitch', 'sessionsOverview', 'sessionSummary', 'sessionMessage', 'sessionArchive',
  'shortcutsGet', 'shortcutsSet', 'quickOpen', 'captureSources', 'capturePick', 'captureSave'];
INVOKE.push(...CLAUDE);

const ENVS = ['envDetect', 'envTemplates', 'envOverview', 'envGet', 'envValidate', 'envSave', 'envInit', 'envImport', 'envStatus', 'envStats', 'envLogs', 'envLogsStart', 'envLogsStop', 'envAction', 'envExec', 'envConnections', 'envCopyConnection',
  'envImages', 'envImagesPrune', 'envVolumes', 'envVolumeRm', 'envSecretsState', 'envSecretSet', 'envSecretGenerate', 'envSecretClear', 'envSettings', 'envPrefs'];
INVOKE.push(...ENVS);
const DB = ['dbList', 'dbSave', 'dbDelete', 'dbSecretSet', 'dbSecretClear', 'dbTest', 'dbOpen', 'dbClose', 'dbSchema', 'dbTable', 'dbRun', 'dbCancel', 'dbEditPreview', 'dbEditApply', 'dbExplain',
  'dbHistory', 'dbHistoryClear', 'dbSaved', 'dbSavedSave', 'dbSavedDelete', 'dbHints', 'dbExport', 'dbAsk'];
INVOKE.push(...DB);

const CLITAB = ['cliStart', 'cliSend', 'cliStop', 'cliCommands', 'cliInstallState', 'cliInstall', 'cliUninstall'];
INVOKE.push(...CLITAB);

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
// the real path of a File the user dropped (the page itself cannot read it); an empty string when the File is not on disk
api.pathForFile = (file) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } };
api.onEvent = listen('jade:event');
api.onEngine = listen('jade:engine');
api.onPreview = listen('jade:preview');
api.onTerm = listen('jade:term');
api.onAppAction = listen('jade:appaction');
api.onAppCtl = listen('jade:appctl'); // an action of the agent, already validated by the main process (src/appctl.js)
api.onDevices = listen('jade:devices');
api.onTheme = listen('jade:theme'); // the saved theme changed (any window): every window repaints at once
api.onQuick = listen('jade:quick'); // a prompt typed in the quick-entry window

contextBridge.exposeInMainWorld('jade', Object.freeze(api));
