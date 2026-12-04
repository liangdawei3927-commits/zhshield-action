/**
 * 参谋冷启动的持久化状态（C6 修复）。
 *
 * ## 为什么必须落盘
 *
 * 旧实现每轮用「本轮注入的档案字符串是否为空」判断是不是第一次见面。
 * 跳过引导不会写档案，于是下一轮仍然为空，参谋又把第一问问了一遍。
 * 状态属于“这个用户的档案”，不属于某一次请求，必须存在磁盘上。
 *
 * ## 为什么单独一个文件，而不是塞进 config.json
 *
 * `config.json` 是用户会手改的调参文件；冷启动进度是运行时状态，两者混在
 * 一起会让“用户改了配置”与“应用推进了状态”互相覆盖。单独文件也便于
 * 原子写和将来清空引导而不碰用户配置。
 *
 * ## 为什么读写都静默失败
 *
 * 它跑在每轮发送路径上。状态读坏最多重新问一次冷启动，不该让参谋不能回话；
 * 写失败同理。调用方拿到默认状态继续工作，下次再尝试。
 */
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  coldStartStateAfter,
  coldStartStateSkipped,
  type ColdStartPrompt,
  type ColdStartState,
  INITIAL_COLD_START_STATE,
} from '../../src/agent-chat/chat-cold-start';

export const STAFF_ONBOARDING_FILE = 'onboarding.json';

/** 读状态；缺文件、坏 JSON、脏字段一律回到初始状态 */
export async function readStaffOnboarding(root: string): Promise<ColdStartState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(root, STAFF_ONBOARDING_FILE), 'utf8'));
    return normalizeState(parsed);
  } catch {
    return { ...INITIAL_COLD_START_STATE };
  }
}

/** 归一化磁盘上的状态，防止手改成负数 / 字符串后把问号推错 */
function normalizeState(raw: unknown): ColdStartState {
  if (raw === null || typeof raw !== 'object') return { ...INITIAL_COLD_START_STATE };
  const obj = raw as { asked?: unknown; skipped?: unknown; completed?: unknown };
  const asked =
    typeof obj.asked === 'number' && Number.isInteger(obj.asked)
      ? Math.min(Math.max(obj.asked, 0), 4)
      : 0;
  const skipped = obj.skipped === true;
  const completed = skipped || obj.completed === true || asked >= 4;
  return { asked, skipped, completed };
}

/** 原子写状态；失败不抛给调用方（发送路径不能被引导状态挡死） */
export async function writeStaffOnboarding(
  root: string,
  state: ColdStartState,
): Promise<void> {
  try {
    await mkdir(root, { recursive: true });
    const file = join(root, STAFF_ONBOARDING_FILE);
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    const body = `${JSON.stringify(
      { version: 1, ...normalizeState(state), updatedAt: new Date().toISOString() },
      null,
      2,
    )}\n`;
    try {
      await writeFile(tmp, body, 'utf8');
      await rename(tmp, file);
    } catch (err) {
      await unlink(tmp).catch(() => undefined);
      throw err;
    }
  } catch {
    // 状态写失败最多导致下次重新引导；不能影响这一轮对话
  }
}

/** 某一问已经成功问出口：推进到下一问；失败轮不要调用 */
export async function markStaffOnboardingAsked(
  root: string,
  prompt: Exclude<ColdStartPrompt, { kind: 'off' }>,
): Promise<void> {
  const state = await readStaffOnboarding(root);
  const next = coldStartStateAfter(state, prompt);
  if (next.asked === state.asked && next.completed === state.completed) return;
  await writeStaffOnboarding(root, next);
}

/** 用户明确跳过：立刻落盘，此后即使再说“继续”也不再追 */
export async function markStaffOnboardingSkipped(root: string): Promise<void> {
  const state = await readStaffOnboarding(root);
  if (state.skipped) return;
  await writeStaffOnboarding(root, coldStartStateSkipped(state));
}
