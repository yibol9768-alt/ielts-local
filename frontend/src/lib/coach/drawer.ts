// 「问教练」全局抽屉的开关（侧栏、今天、计划、报告共用同一个抽屉）。抽屉本身挂在 Sidebar 里，所以只在带侧栏的页面出现。
import { reactive } from "vue";

export const drawer = reactive({ open: false, adjust: false, reason: "" });

/** 打开抽屉。adjust=true 时直接进入“调整计划”流程（可带预填原因） */
export function openCoach(o: { adjust?: boolean; reason?: string } = {}) {
  drawer.adjust = !!o.adjust;
  drawer.reason = o.reason || "";
  drawer.open = true;
}
export function closeCoach() { drawer.open = false; drawer.adjust = false; drawer.reason = ""; }
