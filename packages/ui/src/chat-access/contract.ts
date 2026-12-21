/**
 * 聊天接入设置分区的公开入口契约。
 * 组件无 props，挂载时只读取本机 Host 的 botsService；服务缺失时显示不可用提示。
 */
export interface ChatAccessSectionContract {
  readonly mount: "settings.chatAccess";
  readonly usesLocalHostOnly: true;
}
