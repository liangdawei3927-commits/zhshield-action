import { contextBridge, ipcRenderer } from 'electron';
import type { ExperienceRecord } from '@zh/kernel';
import type { ExperienceEntry } from '@zh/evolve';
import type { ScoreDimension } from '@zh/shared';
import type { SentinelEventQuery, DomainReportSource } from '../src/types/electron';
// 群聊 IPC 的入参类型直接用渲染层的契约：preload 与界面必须传同一份形状，
// 各写一遍是本仓库踩过的 duplicated-code 坑（见 chat-contract.ts 头注释）
import type {
  GroupMember,
  ConfirmHandoffPayload,
  ConfirmProfileProposalPayload,
  RemoveAgentPayload,
  SendPayload,
  UpsertAgentPayload,
} from '../src/agent-chat/chat-contract';

contextBridge.exposeInMainWorld('electronAPI', {
  // 应用信息
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  getToolAvailability: () => ipcRenderer.invoke('tools:availability'),

  // 国际化
  getLocale: () => ipcRenderer.invoke('app:getLocale'),
  setLanguage: (lng: string) => ipcRenderer.send('i18n:set-language', lng),

  // 窗口控制
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:isMaximized'),

  // 窗口状态监听
  onMaximized: (callback: (maximized: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized);
    ipcRenderer.on('window:maximized', handler);
    return () => ipcRenderer.removeListener('window:maximized', handler);
  },

  // 流水线进度监听
  onPipelineProgress: (
    callback: (progress: { stage: string; message: string; progress: number }) => void,
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { stage: string; message: string; progress: number },
    ) => callback(data);
    ipcRenderer.on('engine:pipeline:progress', handler);
    return () => ipcRenderer.removeListener('engine:pipeline:progress', handler);
  },

  // 平台信息
  platform: process.platform,

  // 项目持久化
  loadProjects: () => ipcRenderer.invoke('app:loadProjects'),
  saveProjects: (projects: Array<{ name: string; path: string }>) =>
    ipcRenderer.invoke('app:saveProjects', projects),
  removeProject: (projectPath: string) => ipcRenderer.invoke('app:removeProject', projectPath),

  // 对话框
  openFolderDialog: () => ipcRenderer.invoke('dialog:openFolder'),
  showSaveDialog: (options: {
    defaultPath: string;
    filters: Array<{ name: string; extensions: string[] }>;
  }) => ipcRenderer.invoke('dialog:showSave', options),
  writeFile: (filePath: string, content: string) =>
    ipcRenderer.invoke('dialog:writeFile', filePath, content),

  /** 打开外部链接或已注册 URL scheme（如 trae://）,返回是否成功唤起 */
  openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url),

  // ─── 项目文档（Markdown）只读查看 ────────────────────────
  docs: {
    list: (projectPath: string) => ipcRenderer.invoke('docs:list', projectPath),
    read: (projectPath: string, relPath: string) =>
      ipcRenderer.invoke('docs:read', projectPath, relPath),
  },

  // ─── AI 编程工具集成 ────────────────────────────────────
  ai: {
    loadConfig: () => ipcRenderer.invoke('ai:loadConfig'),
    saveConfig: (
      config: {
        id: string;
        name: string;
        enabled: boolean;
        mode: 'linter' | 'cli';
        configFile: string;
      },
      projectPaths: string[],
    ) => ipcRenderer.invoke('ai:saveConfig', config, projectPaths),
  },

  // ─── SOP 规则同步（智汇云脑） ────────────────────────────
  sop: {
    getVersion: () => ipcRenderer.invoke('sop:getVersion'),
    syncNow: () => ipcRenderer.invoke('sop:syncNow'),
    getStats: () => ipcRenderer.invoke('sop:getStats'),
    getSyncHealth: () => ipcRenderer.invoke('sop:getSyncHealth'),
    emergencyUpdate: (rulesJson: string) => ipcRenderer.invoke('sop:emergencyUpdate', rulesJson),
    checkRules: (domain?: string) => ipcRenderer.invoke('sop:checkRules', domain),
  },

  // ─── 云脑协同：工具规则下发 + 经验回写 ──────────────────
  sync: {
    syncRules: () => ipcRenderer.invoke('sync:rules'),
    resolveRules: () => ipcRenderer.invoke('sync:resolveRules'),
    getRulesStatus: () => ipcRenderer.invoke('sync:rulesStatus'),
    emergencyUpdate: (toolId: string) => ipcRenderer.invoke('sync:emergencyUpdate', toolId),
    submitExperience: (records: ExperienceRecord[]) =>
      ipcRenderer.invoke('sync:submitExperience', records),
    getQueueStatus: () => ipcRenderer.invoke('sync:queueStatus'),
  },

  // ─── 工具就绪探测与引导安装（工具半自动原则）────────────
  tools: {
    status: (projectPath?: string) => ipcRenderer.invoke('tools:status', { projectPath }),
    install: (toolIds: string[]) => ipcRenderer.invoke('tools:install', { toolIds }),
  },

  // ─── 治理引擎（Guard / Inspect / Security / Scoring）────
  engine: {
    runGuard: (projectPath: string, options?: Record<string, unknown>) =>
      ipcRenderer.invoke('engine:runGuard', projectPath, options),
    runSecurity: (projectPath: string) => ipcRenderer.invoke('engine:runSecurity', projectPath),
    runGarbageScan: (projectPath: string) =>
      ipcRenderer.invoke('engine:runGarbageScan', projectPath),
    cleanGarbage: (
      projectPath: string,
      items: Array<{ id: string; path: string; size: number; type: string }>,
    ) => ipcRenderer.invoke('engine:garbageClean', projectPath, items),
    restoreGarbage: (projectPath: string, batchId: string) =>
      ipcRenderer.invoke('engine:garbageRestore', projectPath, batchId),
    runPerformance: (projectPath: string) =>
      ipcRenderer.invoke('engine:runPerformance', projectPath),
    getScore: (projectId: string) => ipcRenderer.invoke('engine:getScore', projectId),
    getScoreHistory: (projectId: string) => ipcRenderer.invoke('engine:getScoreHistory', projectId),
    getDomainScore: (projectPath: string, dimension: ScoreDimension) =>
      ipcRenderer.invoke('engine:getDomainScore', projectPath, dimension),
    getHealthOverview: (projectPath: string) =>
      ipcRenderer.invoke('engine:getHealthOverview', projectPath),
    getDomainReport: (projectPath: string, source: DomainReportSource) =>
      ipcRenderer.invoke('engine:getDomainReport', projectPath, source),
    saveDomainReport: (projectPath: string, domain: string, report: unknown) =>
      ipcRenderer.invoke('engine:saveDomainReport', projectPath, domain, report),
    getSavedDomainReport: (projectPath: string, domain: string) =>
      ipcRenderer.invoke('engine:getSavedDomainReport', projectPath, domain),
    getDomainSnapshotRaw: (projectPath: string, domain: string) =>
      ipcRenderer.invoke('engine:getDomainSnapshotRaw', projectPath, domain),
    hasDomainResult: (projectPath: string, domain: string) =>
      ipcRenderer.invoke('engine:hasDomainResult', projectPath, domain),
    listDomainHistory: (projectPath: string, domain: string, limit?: number) =>
      ipcRenderer.invoke('engine:listDomainHistory', projectPath, domain, limit),
    getDomainScanBlob: (projectPath: string, blob: string) =>
      ipcRenderer.invoke('engine:getDomainScanBlob', projectPath, blob),
    getLatestDomainScan: (projectPath: string, domain: string) =>
      ipcRenderer.invoke('engine:getLatestDomainScan', projectPath, domain),
    getProfile: (projectPath: string) => ipcRenderer.invoke('engine:getProfile', projectPath),
    runRefactor: (projectPath: string) => ipcRenderer.invoke('engine:runRefactor', projectPath),
    applyRefactorFixes: (projectPath: string) =>
      ipcRenderer.invoke('engine:applyRefactorFixes', projectPath),
    listRefactorAutoFixBackups: (projectPath: string) =>
      ipcRenderer.invoke('engine:listRefactorAutoFixBackups', projectPath),
    restoreRefactorAutoFix: (projectPath: string, backupDir: string) =>
      ipcRenderer.invoke('engine:restoreRefactorAutoFix', projectPath, backupDir),
    runDeps: (projectPath: string) => ipcRenderer.invoke('engine:runDeps', projectPath),
    depsRelockBaseline: (projectPath: string) =>
      ipcRenderer.invoke('engine:depsRelockBaseline', projectPath),
    runTechDebt: (projectPath: string) => ipcRenderer.invoke('engine:runTechDebt', projectPath),
    planDebtRepayment: (
      projectPath: string,
      actionId: string,
      opts?: { sprint?: string; gate?: 'allow-with-record' },
    ) => ipcRenderer.invoke('debt:planRepayment', projectPath, actionId, opts),
    verifyDebtRepaid: (projectPath: string, actionId: string) =>
      ipcRenderer.invoke('debt:verifyRepaid', projectPath, actionId),
    dismissDebtAction: (projectPath: string, actionId: string) =>
      ipcRenderer.invoke('debt:dismiss', projectPath, actionId),
    runSecrets: (projectPath: string) => ipcRenderer.invoke('engine:runSecrets', projectPath),
    markSecretRotating: (secretId: string) => ipcRenderer.invoke('engine:secretRotating', secretId),
    verifySecretRotated: (secretId: string) => ipcRenderer.invoke('engine:secretVerify', secretId),
    dismissSecret: (secretId: string, reason: string) =>
      ipcRenderer.invoke('engine:secretDismiss', secretId, reason),
    runPipeline: (
      projectPath: string,
      options?: { dryRun?: boolean; sop?: boolean; presetName?: string; origin?: 'auto' },
    ) => ipcRenderer.invoke('engine:runPipeline', projectPath, options),
    runProfile: (projectPath: string) => ipcRenderer.invoke('engine:runProfile', projectPath),
    generateReportSummary: (projectPath: string) =>
      ipcRenderer.invoke('engine:generateReportSummary', projectPath),
  },

  // ─── 统一任务调度（受限并发 + 排队，状态/进度实时广播）────
  tasks: {
    start: (kind: string, projectPath: string, options?: Record<string, unknown>) =>
      ipcRenderer.invoke('tasks:start', kind, projectPath, options),
    list: () => ipcRenderer.invoke('tasks:list'),
    cancel: (id: string) => ipcRenderer.invoke('tasks:cancel', id),
    onChanged: (
      callback: (task: {
        id: string;
        kind: string;
        projectPath: string;
        status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
        stage?: string;
        message?: string;
        progress: number;
        startedAt: string;
        finishedAt?: string;
        result?: unknown;
        error?: string;
        queuePosition?: number;
      }) => void,
    ) => {
      const handler = (_event: Electron.IpcRendererEvent, task: Parameters<typeof callback>[0]) =>
        callback(task);
      ipcRenderer.on('tasks:changed', handler);
      return () => ipcRenderer.removeListener('tasks:changed', handler);
    },
  },

  // ─── 误报反馈（门禁 / 哨兵标记误报，落盘供智汇大脑校准）───
  feedback: {
    reportFalsePositive: (
      projectPath: string,
      item: {
        source: 'guard' | 'sentinel';
        ruleId: string;
        title?: string;
        message: string;
        severity?: string;
        file?: string;
        line?: number;
      },
    ) => ipcRenderer.invoke('feedback:reportFalsePositive', projectPath, item),
    listFalsePositives: (projectPath: string, source?: 'guard' | 'sentinel') =>
      ipcRenderer.invoke('feedback:listFalsePositives', projectPath, source),
  },

  // ─── 门禁 git hooks（本地自动守护）──────────────────────
  guardHooks: {
    getStatus: (projectPath: string) => ipcRenderer.invoke('guard:hooksStatus', projectPath),
    install: (projectPath: string) => ipcRenderer.invoke('guard:installHooks', projectPath),
    uninstall: (projectPath: string) => ipcRenderer.invoke('guard:uninstallHooks', projectPath),
    listReports: (projectPath: string, limit?: number) =>
      ipcRenderer.invoke('guard:listReports', projectPath, limit),
  },

  // ─── 门禁配置持久化 ──────────────────────────────────────
  guardConfig: {
    read: () => ipcRenderer.invoke('guard:readConfig'),
    write: (config: {
      enabled: boolean;
      preCommit: boolean;
      prePush: boolean;
      blockOnCritical: boolean;
    }) => ipcRenderer.invoke('guard:writeConfig', config),
  },

  // ─── 哨兵监控 ──────────────────────────────────────────────
  sentinel: {
    getEvents: (options?: SentinelEventQuery) => ipcRenderer.invoke('sentinel:getEvents', options),
    getEvent: (id: string) => ipcRenderer.invoke('sentinel:getEvent', id),
    startMonitoring: (projectId: string, projectPath: string) =>
      ipcRenderer.invoke('sentinel:startMonitoring', projectId, projectPath),
    stopMonitoring: (projectId: string) => ipcRenderer.invoke('sentinel:stopMonitoring', projectId),
    getState: () => ipcRenderer.invoke('sentinel:getState'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('sentinel:setEnabled', enabled),
  },

  // ─── 一键备份 ──────────────────────────────────────────────
  backup: {
    executeBackup: (projectPath: string, trigger?: string) =>
      ipcRenderer.invoke('backup:execute', projectPath, trigger),
    cancelBackup: (projectPath: string) => ipcRenderer.invoke('backup:cancel', projectPath),
    getRecords: (projectId?: string) => ipcRenderer.invoke('backup:records', projectId),
    getRecord: (recordId: string) => ipcRenderer.invoke('backup:record', recordId),
    deleteRecord: (recordId: string) => ipcRenderer.invoke('backup:deleteRecord', recordId),
    getConfig: (projectPath: string) => ipcRenderer.invoke('backup:getConfig', projectPath),
    saveConfig: (projectPath: string, config: unknown) =>
      ipcRenderer.invoke('backup:saveConfig', projectPath, config),
    authorizeGitHub: () => ipcRenderer.invoke('backup:authorizeGitHub'),
    openFolder: (projectPath: string, folderPath: string) =>
      ipcRenderer.invoke('backup:openFolder', projectPath, folderPath),
    // 备份进度/完成/失败推送（主进程 eventBus 转发）；返回退订函数
    onProgress: (callback: (payload: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on('backup:progress', handler);
      return () => ipcRenderer.removeListener('backup:progress', handler);
    },
    onCompleted: (callback: (payload: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on('backup:completed', handler);
      return () => ipcRenderer.removeListener('backup:completed', handler);
    },
    onFailed: (callback: (payload: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on('backup:failed', handler);
      return () => ipcRenderer.removeListener('backup:failed', handler);
    },
    onRecordsUpdated: (callback: (payload: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on('backup:records-updated', handler);
      return () => ipcRenderer.removeListener('backup:records-updated', handler);
    },
  },

  // ─── 多 Agent 群聊 ─────────────────────────────────────────
  chat: {
    createSession: (payload?: {
      projectPath?: string | null;
      groupId?: string | null;
      title?: string;
    }) => ipcRenderer.invoke('chat:createSession', payload),
    listSessions: (projectPath?: string | null) =>
      ipcRenderer.invoke('chat:listSessions', projectPath),
    getSession: (sessionId: string) => ipcRenderer.invoke('chat:getSession', sessionId),
    deleteSession: (sessionId: string) => ipcRenderer.invoke('chat:deleteSession', sessionId),
    renameSession: (payload: { sessionId: string; title: string }) =>
      ipcRenderer.invoke('chat:renameSession', payload),
    upsertAgent: (payload: UpsertAgentPayload) => ipcRenderer.invoke('chat:upsertAgent', payload),
    removeAgent: (payload: RemoveAgentPayload) => ipcRenderer.invoke('chat:removeAgent', payload),
    send: (payload: SendPayload) => ipcRenderer.invoke('chat:send', payload),
    // 手动解除讨论的轮次上限：给本会话再记一段额度，返回新的有效上限（迁移 026）
    extendRoundCap: (payload: { sessionId: string }) =>
      ipcRenderer.invoke('chat:extendRoundCap', payload),
    confirmHandoff: (payload: ConfirmHandoffPayload) =>
      ipcRenderer.invoke('chat:confirmHandoff', payload),
    confirmProfileProposal: (payload: ConfirmProfileProposalPayload) =>
      ipcRenderer.invoke('chat:confirmProfileProposal', payload),
    stop: () => ipcRenderer.invoke('chat:stop'),
    conclude: () => ipcRenderer.invoke('chat:conclude'),
    // 撤回自己的一条发言（用户气泡下方的「返回」按钮）
    retractMessage: (payload: { sessionId: string; messageId: string }) =>
      ipcRenderer.invoke('chat:retractMessage', payload),
    // 附件：选文件走主进程的原生对话框（渲染层拿不到可用的绝对路径）
    pickAttachments: () => ipcRenderer.invoke('chat:pickAttachments'),
    // 图片缩略图按需读（主进程限定「本应用管理的附件路径」才返回）
    attachmentPreview: (payload: { path: string }) =>
      ipcRenderer.invoke('chat:attachmentPreview', payload),
    // 在系统默认应用里打开附件
    openAttachment: (payload: { path: string }) =>
      ipcRenderer.invoke('chat:openAttachment', payload),
    builtinAgents: () => ipcRenderer.invoke('chat:builtinAgents'),
    // 探测各家 CLI 是否可用（只查可执行文件，不发真实请求）
    // 可只探指定几家 / 强制跳过缓存（界面的「重新检测」）
    probeChannels: (payload?: { providers?: string[]; force?: boolean }) =>
      ipcRenderer.invoke('chat:probeChannels', payload),
    // 本机模型清单（各家配置文件 + opencode models；读不到时返回空表）
    listModels: () => ipcRenderer.invoke('chat:listModels'),
    // 改动账本：列出可撤销的轮次 / 整轮撤销（撤销是真的写盘，主进程会先复核磁盘现状）
    listWriteRounds: (sessionId: string) => ipcRenderer.invoke('chat:listWriteRounds', sessionId),
    undoWriteRound: (roundId: string) => ipcRenderer.invoke('chat:undoWriteRound', roundId),
    // 轮次任务卡：一条会话里每一轮干了什么（结论 / 待办 / 改动 / 花费）
    listRoundCards: (payload: { sessionId: string; limit?: number }) =>
      ipcRenderer.invoke('chat:listRoundCards', payload),
    // 展开某张卡才拉的步骤明细（迁移 028）
    listRoundSteps: (payload: { roundId: string }) =>
      ipcRenderer.invoke('chat:listRoundSteps', payload),
    // 增量按段推送：单角色首个 token 约 20 秒才到，不推增量界面会像卡死
    onEvent: (callback: (event: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on('chat:event', handler);
      return () => ipcRenderer.removeListener('chat:event', handler);
    },
  },

  // ─── 群聊组（一级侧边栏厂商 → 二级侧边栏群）───────────────
  chatGroups: {
    list: (projectPath?: string | null) => ipcRenderer.invoke('chatGroups:list', projectPath),
    // 参谋群被 list 永久排除（迁移 025），这条是它唯一的读取入口
    staff: () => ipcRenderer.invoke('chatGroups:staff'),
    create: (payload?: {
      projectPath?: string | null;
      name?: string;
      announcement?: string;
      providers?: string[];
    }) => ipcRenderer.invoke('chatGroups:create', payload),
    // 改群名 / 群公告：两项独立可选，只传一项时另一项不动
    update: (payload: { groupId: string; name?: string; announcement?: string }) =>
      ipcRenderer.invoke('chatGroups:update', payload),
    rename: (payload: { groupId: string; name: string }) =>
      ipcRenderer.invoke('chatGroups:rename', payload),
    // 邀请 / 移出 Agent：整组厂商列表一次提交（与弹窗勾选一致）
    setProviders: (payload: { groupId: string; providers: string[] }) =>
      ipcRenderer.invoke('chatGroups:setProviders', payload),
    // 删除会连带删掉组内全部话题：界面必须先确认
    remove: (groupId: string) => ipcRenderer.invoke('chatGroups:delete', groupId),
    // 进群即读：推进已读位点，侧边栏红点随之消失
    markRead: (groupId: string) => ipcRenderer.invoke('chatGroups:markRead', groupId),
    members: (groupId: string) => ipcRenderer.invoke('chatGroups:members', groupId),
    upsertMember: (payload: GroupMember & { groupId: string }) =>
      ipcRenderer.invoke('chatGroups:upsertMember', payload),
    removeMember: (payload: { groupId: string; agentKey: string }) =>
      ipcRenderer.invoke('chatGroups:removeMember', payload),
  },

  // ─── 演进引擎 ──────────────────────────────────────────────
  evolve: {
    getSuggestions: (projectId: string) => ipcRenderer.invoke('evolve:getSuggestions', projectId),
    listExperiences: (projectId: string) => ipcRenderer.invoke('evolve:listExperiences', projectId),
    getRuleWeights: () => ipcRenderer.invoke('evolve:getRuleWeights'),
    recordExperience: (entry: Omit<ExperienceEntry, 'id' | 'createdAt' | 'updatedAt'>) =>
      ipcRenderer.invoke('evolve:recordExperience', entry),
    autoAdjustWeights: () => ipcRenderer.invoke('evolve:autoAdjustWeights'),
  },

  // ─── 应用更新 ──────────────────────────────────────────────
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    onStatus: (
      callback: (status: {
        state: string;
        version?: string;
        percent?: number;
        message?: string;
      }) => void,
    ) => {
      ipcRenderer.on('update:status', (_event, status) => callback(status));
    },
  },

  // ─── 调度器状态持久化 ──────────────────────────────────────
  scheduler: {
    readState: () => ipcRenderer.invoke('scheduler:readState'),
    writeState: (state: { jobs: unknown[] }) => ipcRenderer.invoke('scheduler:writeState', state),
  },

  // ─── 测试专用观测（仅 e2e 门控注册，生产不暴露）────────────
  // 供 e2e 删除全链用例观测主进程内存态；handler 仅在 E2E=1 时注册，
  // 生产调用会 reject（无 handler），但生产代码从不调用。
  e2e: {
    countSoftDeletedData: (projectPath: string) =>
      ipcRenderer.invoke('e2e:countSoftDeletedData', projectPath),
    countTotalData: (projectPath: string) => ipcRenderer.invoke('e2e:countTotalData', projectPath),
    getCachedProfileProjectPath: () => ipcRenderer.invoke('e2e:getCachedProfileProjectPath'),
    setCachedProfile: (projectPath: string) =>
      ipcRenderer.invoke('e2e:setCachedProfile', projectPath),
    seedOrphanData: (projectPath: string) => ipcRenderer.invoke('e2e:seedOrphanData', projectPath),
  },
});
