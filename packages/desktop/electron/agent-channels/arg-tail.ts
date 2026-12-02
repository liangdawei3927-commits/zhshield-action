/**
 * 通道参数尾部：`--model`（可选）+ 提示词。
 *
 * 五家的参数都以这两段收尾，且顺序固定（提示词必须在最后，CLI 按位置参数收）。
 * 各写一遍时门禁实测到 codex/cursor 之间一处重复；更要紧的是
 * 「提示词放最后」这条约束靠人记忆，写错时 CLI 不报错、只是把模型名当提示词。
 *
 * 单独成文件是为了给 `types.ts` 减行：那个文件讲的是通道契约与注册，
 * 一条纯字符串拼接的规则塞在末尾会把它顶过 400 行阈值（加 `glm` 之后即越线）。
 */
export function pushModelAndPrompt(
  args: string[],
  opts: { prompt: string; model?: string },
): string[] {
  if (opts.model?.trim()) args.push('--model', opts.model.trim());
  args.push(opts.prompt);
  return args;
}
