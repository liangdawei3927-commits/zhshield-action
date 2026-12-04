/**
 * 档案提案确认的 IPC。
 *
 * ## 为什么权威来源是库里的那条消息
 *
 * 渲染层只发消息 id，不发提案内容。确认时这里重新读库、重新解析、重新校验
 * 发言人与会话归属——既保证“确认的就是屏幕上看到的那一条”，也避免渲染层
 * 或第三方调用伪造一条提案写进用户档案。
 *
 * ## 为什么只认参谋
 *
 * 档案是给参谋用的；项目群里任何一个执行者都能写 `PROFILE-PROPOSAL` 的话，
 * 就等于把用户档案的写入入口开放给了七个厂商。只认 `chief` + 参谋群，
 * 与“档案只注入参谋”是同一条边界。
 */
import { ipcMain } from 'electron';
import { getChatMessage, getChatSession } from '@zh/db';
import {
  parseProfileSignal,
  withMessageId,
  type ProfileProposal,
} from '../../src/agent-chat/chat-profile';
import type { ConfirmProfileProposalPayload } from '../../src/agent-chat/chat-contract';
import { getDb } from '../ipc-context';
import { STAFF_AGENT_KEY, STAFF_GROUP_ID } from './staff-group';
import {
  appendProfileAudit,
  profileWritePaths,
  writeProfileProposal,
  writeResultProposal,
} from './staff-profile-write';

type Db = ReturnType<typeof getDb>;

type ResolvedProposal = { ok: true; proposal: ProfileProposal } | { ok: false; error: string };

/** IPC 边界是 any：先把形状收窄，后续函数就不必反复判空 */
function normalizePayload(
  payload: ConfirmProfileProposalPayload,
): { sessionId: string; messageId: number } | null {
  if (!payload || typeof payload.sessionId !== 'string' || typeof payload.messageId !== 'string') {
    return null;
  }
  const messageId = Number(payload.messageId);
  if (!Number.isInteger(messageId) || messageId <= 0) return null;
  return { sessionId: payload.sessionId, messageId };
}

/**
 * 按消息 id 重新解析并校验。
 *
 * 不信任渲染层转述的内容：它只能指定“哪一条消息”，不能指定“写什么”。
 */
function resolveProposal(db: Db, sessionId: string, messageId: number): ResolvedProposal {
  const session = getChatSession(db, sessionId);
  if (!session) return { ok: false, error: '会话不存在' };
  if (session.group_id !== STAFF_GROUP_ID) {
    return { ok: false, error: '档案提案只接受参谋会话的确认' };
  }

  const message = getChatMessage(db, messageId);
  if (!message || message.session_id !== sessionId) {
    return { ok: false, error: '提案消息不存在或不属于当前会话' };
  }
  if (message.author_kind !== 'agent' || message.author_key !== STAFF_AGENT_KEY) {
    return { ok: false, error: '提案必须来自参谋本人' };
  }

  const parsed = parseProfileSignal(message.content);
  if (parsed === null) return { ok: false, error: '这条发言没有档案提案' };
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return { ok: true, proposal: withMessageId(parsed.proposal, String(messageId)) };
}

/** 确认即用户动作：先记 confirm，再写；写失败也留下“谁在何时点过确认” */
async function persistConfirmed(
  proposal: ProfileProposal,
  sessionId: string,
): Promise<
  { ok: true; kind: ProfileProposal['kind']; entryId: string } | { ok: false; error: string }
> {
  const paths = await profileWritePaths();
  await appendProfileAudit(paths.root, {
    action: 'confirm',
    entryId: proposal.entryId,
    messageId: proposal.messageId,
    sessionId,
  });

  const written =
    proposal.kind === 'profile'
      ? await writeProfileProposal(proposal, paths)
      : await writeResultProposal(proposal, paths);
  if (!written.ok) return written;
  return { ok: true, kind: proposal.kind, entryId: written.entryId };
}

export function registerProfileProposalIpc(): void {
  ipcMain.handle(
    'chat:confirmProfileProposal',
    async (_event, payload: ConfirmProfileProposalPayload) => {
      const normalized = normalizePayload(payload);
      if (!normalized) return { ok: false, error: '参数不完整或消息 id 不合法' };

      let db: Db;
      try {
        db = getDb();
      } catch {
        return { ok: false, error: '数据库未就绪' };
      }

      const resolved = resolveProposal(db, normalized.sessionId, normalized.messageId);
      if (!resolved.ok) return resolved;
      return persistConfirmed(resolved.proposal, normalized.sessionId);
    },
  );
}
