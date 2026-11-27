// @zh/db — 数据库层
export const VERSION = '0.1.0';

export { DbConnection, initDatabase } from './connection';
export type { DbConfig } from './connection';

export * from './types';
// 群聊表行与入参从 types.ts 拆出（该文件已超 400 行阈值），
// 仍从同一出口导出，导入方无需改动。
export * from './types-chat';
export * from './queries';
export * from './batch';
