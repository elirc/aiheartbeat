import { z } from "zod";

export const projectStatuses = ["idea", "active", "paused", "shipped"] as const;
export const applicationStages = ["saved", "applied", "interview", "offer", "rejected", "withdrawn"] as const;
export const priorities = ["low", "medium", "high"] as const;
const title = z.string().trim().min(1, "A title is required").max(160);
const notes = z.string().trim().max(10000).default("");
const date = z.union([z.literal(""), z.iso.date()]).default("");
const url = z.union([z.literal(""), z.url().refine(value => /^https?:\/\//i.test(value), "Use an http or https link")]).default("");

export const projectSchema = z.object({
  name: title,
  description: notes,
  status: z.enum(projectStatuses).default("idea"),
  targetDate: date,
  url,
});
export const taskSchema = z.object({
  title,
  notes,
  dueDate: date,
  priority: z.enum(priorities).default("medium"),
  projectId: z.number().int().positive().nullable().default(null),
  done: z.boolean().default(false),
});
export const applicationSchema = z.object({
  company: title,
  role: title,
  stage: z.enum(applicationStages).default("saved"),
  url,
  appliedDate: date,
  followUpDate: date,
  notes,
});
export type ProjectInput = z.infer<typeof projectSchema>;
export type TaskInput = z.infer<typeof taskSchema>;
export type ApplicationInput = z.infer<typeof applicationSchema>;
type RecordMeta = { id: number; createdAt: string; updatedAt: string };
export type Project = ProjectInput & RecordMeta;
export type Task = TaskInput & RecordMeta & { completedAt: string | null };
export type Application = ApplicationInput & RecordMeta;
export type Workspace = { projects: Project[]; tasks: Task[]; applications: Application[] };
export type Collection = keyof Workspace;
export const labels: Record<string, string> = {
  idea: "Idea", active: "In progress", paused: "Paused", shipped: "Shipped",
  saved: "Saved", applied: "Applied", interview: "Interview", offer: "Offer",
  rejected: "Rejected", withdrawn: "Withdrawn", low: "Low", medium: "Medium", high: "High",
};
export function localDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
export function projectProgress(tasks: Task[], projectId: number) {
  const linked = tasks.filter(task => task.projectId === projectId);
  const done = linked.filter(task => task.done).length;
  return { total: linked.length, done, percent: linked.length ? Math.round(done / linked.length * 100) : 0 };
}
export function needsFollowUp(application: Application, today: string) {
  return Boolean(application.followUpDate && application.followUpDate <= today &&
    !["rejected", "withdrawn"].includes(application.stage));
}
