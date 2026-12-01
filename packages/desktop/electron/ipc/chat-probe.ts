/**
 * 通道探测与模型清单的 IPC（从 `ipc/chat.ts` 拆出）。
 *
 * ## 为什么单独成文件
 *
 * 这两个 handler 与群聊的会话 CRUD 没有关系：它们只提供「这台机器上装了什么」
 * 的事实，读的是 `agent-channels` 与 `model-local-discovery`，不碰数据库。
 * 留在 `ipc/chat.ts` 里时那个文件越过 400 行代码阈值，`registerAgentIpc`
 * 也跟着越过 80 行 —— 两处都是「顺手多写了两个不相干 handler」造成的。
 *
 * ## 两个 handler 的共同纪律
 *
 * **永不把异常抛给界面**：探测与模型清单都是「锦上添花」的事实查询，
 * 接不上时该给出一个空的、可渲染的结果，而不是让整个面板挂掉。
 */
import { ipcMain } from 'electron';
import { probeChannels } from '../agent-channels/registry';
import { discoverLocalModelsCached } from '../model-local-discovery';

/**
 * `chat:probeChannels` —— 探测各家通道可用性。
 *
 * 只检查可执行文件能否启动，**不发真实请求**：一次真实调用要 20 秒以上，
 * 探测不该这么贵。登录状态留给首次调用时报错（各家报错信息都很明确）。
 *
 * 入参（都可省略，旧调用方逐字不变）：
 * - `providers` —— 只探这几家（装完某一家后只重探它，不必等其余六家）；
 * - `force` —— 跳过缓存（界面上的「重新检测」）。
 *
 * 为什么必须支持按家探测：七家 `--version` 实测合计 48 秒。用户在群里
 * 只关心「我刚装的那家绿了没有」，让它陪着等另外六家毫无意义。
 */
function registerProbeIpc(): void {
  ipcMain.handle(
    'chat:probeChannels',
    async (_e, payload?: { providers?: string[]; force?: boolean }) => {
      const channels = await probeChannels({
        providers: Array.isArray(payload?.providers) ? payload.providers : undefined,
        force: payload?.force === true,
      });
      return { ok: true, channels };
    },
  );
}

/**
 * `chat:listModels` —— 本机模型清单（各家配置文件 + `opencode models`）。
 *
 * 菜单点开时读一次：读不到（没装 / 没配置）就返回空数组，渲染层据此回落到
 * 内置兜底清单 —— 这条链路永远不该抛给用户。
 */
function registerModelListIpc(): void {
  ipcMain.handle('chat:listModels', async () => {
    try {
      return { ok: true, providers: await discoverLocalModelsCached() };
    } catch (err) {
      // 读清单失败不该让菜单空着：返回空表，界面照旧显示内置清单
      console.warn('[chat:listModels] 读取本机模型清单失败:', err);
      return { ok: false, providers: {} };
    }
  });
}

export function registerChatProbeIpc(): void {
  registerProbeIpc();
  registerModelListIpc();
}
