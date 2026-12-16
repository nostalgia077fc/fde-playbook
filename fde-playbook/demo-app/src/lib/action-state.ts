/** Server Action 的返回值：画面上显示 message，details 为附加的列表（缺货明细、受影响订单等） */
export type ActionState = {
  ok: boolean;
  message: string;
  details?: { text: string; href?: string }[];
  at?: number; // 每次提交都不同，用于让客户端组件判断"这是新结果"
} | null;
