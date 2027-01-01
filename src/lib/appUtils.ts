import { variableNames, type Task } from "../domain";

export type Page = "tasks" | "links" | "files" | "settings";

export type UpdateStatus =
  "idle" | "checking" | "available" | "up-to-date" | "error" | "installing";

export type TaskActionKey = "save" | "start" | "stop" | "restart";

export type Confirmation = {
  title: string;
  body: string;
  action: () => void;
  label?: string;
};

export const clone = <T>(value: T): T => structuredClone(value);

export function formatError(error: unknown): string {
  if (error instanceof Error) return error.message || String(error);
  return String(error).replace(/^Error:\s*/, "");
}

export function missingVariables(task: Task): string[] {
  return variableNames(task).filter(
    (name) => !task.variables[name]?.allowEmpty && !task.variables[name]?.value,
  );
}
