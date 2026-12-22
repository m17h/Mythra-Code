/** Where a project's plan lives in the URL. Without a file: the likeliest one, which the engine names. */
export function planPath(projectId: string, file?: string) {
  return {
    to: "/projects/$projectId/plan",
    params: { projectId },
    search: file === undefined ? {} : { file },
  } as const;
}
