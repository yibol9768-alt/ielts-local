// 手动打勾（口语等应用拿不到记录的任务）。和主进程 coach.setTaskStatus 约定一致：入参 { id, status }（见 main/coach/API.md）。
import type { Task } from "./types";
export function nextManualStatus(t: Pick<Task, "status">): Task["status"] { return t.status === "done" ? "todo" : "done"; }
export function taskStatusInput(t: Pick<Task, "id" | "status">): { id: string; status: Task["status"] } { return { id: t.id, status: nextManualStatus(t) }; }
