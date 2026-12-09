// 共享 DOM 快捷取元素；ui 各模块统一从这里导入，避免重复拷贝

export const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;
