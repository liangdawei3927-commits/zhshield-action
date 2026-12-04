/**
 * 参谋冷启动的状态机（C6）。
 *
 * ## 为什么独立成模块
 *
 * 冷启动的状态推进是纯逻辑：该不该问、问到第几题、用户跳过没有，都不依赖
 * 文件或 IPC。把它留在 `chat-profile.ts` 会让提案解析与引导状态混在一起，
 * 也会把那个文件顶过 400 行门禁。持久化在 `electron/ipc/staff-onboarding.ts`，
 * 这里只负责判定，测试不需要碰磁盘。
 */

/** 冷启动四问：一次问一个；第四个可选 */
const COLD_START_QUESTIONS = [
  '最近一次让你犹豫的取舍是什么？',
  '当时否掉了什么？',
  '你当时赌的是什么？',
  '如果重来，你会怎么判断？',
] as const;

export type ColdStartQuestion = 1 | 2 | 3 | 4;

/**
 * 本轮冷启动指令。
 *
 * `first` 只出现一次；之后按 `next` 逐题续问。`off` 表示不再引导——
 * 用户明确跳过、四问已经问完、或档案里已经有真实条目。
 */
export type ColdStartPrompt =
  | { kind: 'first' }
  | { kind: 'next'; question: ColdStartQuestion }
  | { kind: 'off' };

/** 冷启动的持久化状态；由 electron 侧读写，纯逻辑在这里判定 */
export interface ColdStartState {
  /** 已经问过几个问题 */
  asked: number;
  /** 用户明确表示不想聊 */
  skipped: boolean;
  /** 四问已问完（或用户跳过），以后不再主动引导 */
  completed: boolean;
}

export const INITIAL_COLD_START_STATE: ColdStartState = {
  asked: 0,
  skipped: false,
  completed: false,
};

/** 轮次参数里与冷启动有关的两项：主进程算出指令，轮次层只负责用与推进 */
export interface ColdStartHooks {
  /** 本轮冷启动指令；群聊或不再引导时为 undefined */
  profileColdStart?: ColdStartPrompt;
  /** 首轮确实问出口后推进持久化状态；失败轮不调用 */
  onProfileColdStartAsked?: (
    prompt: Exclude<ColdStartPrompt, { kind: 'off' }>,
  ) => Promise<void>;
}

/**
 * 用户是不是在说「跳过引导」。
 *
 * 只认短句命令，不做关键词包含匹配：`我不想跳过问题，继续问` 这类句子
 * 里也有“跳过”，按包含匹配会把用户明确的“继续”误判成拒绝。
 */
export function isColdStartSkip(text: string): boolean {
  const t = text.trim();
  if (t.length === 0 || t.length > 24) return false;
  return /^(?:好的?[，,]?\s*)?(?:先)?(?:跳过|不聊|不想聊|不想说|算了|以后再说|别问|不用问)(?:这个|这事|引导|问题)?(?:吧|了)?[。！!，,~～\s]*$/.test(
    t,
  );
}

/**
 * 本轮该不该追冷启动、追到第几问。
 *
 * 判据是“档案里有没有真实条目”，不是“注入字符串是否为空”——全新安装
 * 会写入一份索引模板，内容非空但一条判断都没有；用字符串判空会让冷启动
 * 永远不触发。反过来，跳过后档案仍然为空，若还按字符串判空，下一轮就会
 * 重复第一问（2026-12-05 真机现场）。
 */
export function coldStartPromptFor(
  state: ColdStartState,
  opts: { archiveEmpty: boolean; userText?: string },
): ColdStartPrompt {
  if (!opts.archiveEmpty) return { kind: 'off' };
  if (state.skipped || state.completed) return { kind: 'off' };
  if (isColdStartSkip(opts.userText ?? '')) return { kind: 'off' };
  if (state.asked <= 0) return { kind: 'first' };
  const next = Math.floor(state.asked) + 1;
  if (next > COLD_START_QUESTIONS.length) return { kind: 'off' };
  return { kind: 'next', question: next as ColdStartQuestion };
}

/** 一轮成功问出后推进状态；失败轮不得调用，否则会把没问出口的问题记成已问 */
export function coldStartStateAfter(
  state: ColdStartState,
  prompt: ColdStartPrompt,
): ColdStartState {
  if (prompt.kind === 'off') return state;
  const asked =
    prompt.kind === 'first' ? Math.max(state.asked, 1) : Math.max(state.asked, prompt.question);
  return {
    asked: Math.min(asked, COLD_START_QUESTIONS.length),
    skipped: state.skipped,
    completed: asked >= COLD_START_QUESTIONS.length,
  };
}

/** 用户明确跳过：立刻停，之后哪怕再说“继续”也不再追 */
export function coldStartStateSkipped(state: ColdStartState): ColdStartState {
  return { asked: state.asked, skipped: true, completed: true };
}

/** 生成追加到 system prompt 的冷启动段落 */
export function coldStartPromptText(prompt: ColdStartPrompt): string {
  if (prompt.kind === 'off') return '';
  if (prompt.kind === 'first') {
    return [
      '',
      '## 冷启动（档案为空）',
      '这是第一次见面，档案里还没有他的判断。不要假装知道他的偏好，也不要凭空生成身份。',
      '先一次问一个问题，至少问完前三个；第四个可选。',
      ...COLD_START_QUESTIONS.map((q, i) => `${i + 1}. ${q}`),
      '他每回答一个，就按下面的格式提一条；预测要写具体、可验证的结果。',
      '他不想聊就跳过，不要追着问。',
    ].join('\n');
  }
  const ordinal = prompt.question === 4 ? '第四个（可选）' : `第 ${prompt.question} 个`;
  return [
    '',
    '## 冷启动（档案为空，继续）',
    `这是第一次见面，档案里还没有他的判断。前 ${prompt.question - 1} 个问题已经问过，不要重复。`,
    `这一次只问${ordinal}：${COLD_START_QUESTIONS[prompt.question - 1]}`,
    '他不想聊就跳过，不要追着问。',
  ].join('\n');
}
