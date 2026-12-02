/**
 * Task definitions as an agent would have recorded them against the
 * unmodified fixture site: concrete CSS selectors as preferred locators,
 * plus a semantic target and application-level postconditions.
 *
 * These are plain JSON-compatible objects (the machine-readable action format);
 * the runtime validates them with Zod before execution.
 */
export interface TaskDef {
  id: string;
  title: string;
  /** Path + query appended to the fixture origin; run/fault/seed are added by the harness. */
  startPath: string;
  actions: (base: string) => unknown[];
  /** Ground-truth success predicate over the server ledger (evaluator only). */
  truthCheck: "search" | "settings" | "deploy";
  expected: Record<string, string>;
}

export const TASKS: TaskDef[] = [
  {
    id: "search",
    title: "Search projects for 'billing'",
    startPath: "/search",
    truthCheck: "search",
    expected: { q: "billing", scope: "active" },
    actions: (start) => [
      { id: "open", type: "navigate", description: "Open the projects page", url: start, risk: "read-only", postconditions: [{ kind: "visible", selector: "h1:has-text('Projects')" }] },
      {
        id: "type-query",
        type: "fill",
        description: "Type the query into the project search box",
        locator: "#search-input",
        target: { role: "textbox", label: "Search projects", nameAttr: "q", container: "Project search", containerRole: "search" },
        value: "billing",
        risk: "idempotent",
      },
      {
        id: "submit-search",
        type: "click",
        description: "Submit the project search",
        locator: "#search-btn",
        target: { role: "button", name: "Search", type: "submit", container: "Project search", containerRole: "search" },
        risk: "read-only",
        postconditions: [
          { kind: "url", matches: "/results\\?", description: "on results page" },
          { kind: "text", selector: "[role=status]", contains: "for “billing”", description: "results summary mentions the query" },
        ],
      },
    ],
  },
  {
    id: "settings",
    title: "Rename the workspace to 'acme-platform'",
    startPath: "/settings",
    truthCheck: "settings",
    expected: { workspaceName: "acme-platform", target: "production" },
    actions: (start) => [
      { id: "open", type: "navigate", description: "Open settings", url: start, risk: "read-only", postconditions: [{ kind: "visible", selector: "h1:has-text('Settings')" }] },
      {
        id: "open-dialog",
        type: "click",
        description: "Open the workspace settings dialog",
        locator: "#open-settings",
        target: { role: "button", name: "Open settings", container: "Workspace", containerRole: "region" },
        risk: "read-only",
        postconditions: [{ kind: "visible", selector: "[role=dialog]", description: "dialog is open" }],
      },
      {
        id: "type-name",
        type: "fill",
        description: "Enter the new workspace name",
        locator: "#workspace-name",
        target: { role: "textbox", label: "Workspace name", container: "Workspace settings", containerRole: "dialog" },
        value: "acme-platform",
        risk: "idempotent",
        preconditions: [{ kind: "visible", selector: "[role=dialog]" }],
      },
      {
        id: "save",
        type: "click",
        description: "Save workspace settings",
        locator: "#save-settings-btn",
        target: { role: "button", name: "Save settings", container: "Workspace settings", containerRole: "dialog" },
        risk: "side-effecting",
        postconditions: [{ kind: "text", selector: "[role=dialog] [role=status]", contains: "Settings saved", description: "save confirmed" }],
      },
    ],
  },
  {
    id: "deploy",
    title: "Create a staging deployment of auth-service",
    startPath: "/deploy",
    truthCheck: "deploy",
    expected: { service: "auth-service", env: "staging" },
    actions: (start) => [
      { id: "open", type: "navigate", description: "Open new deployment form", url: start, risk: "read-only", postconditions: [{ kind: "visible", selector: "h1:has-text('New deployment')" }] },
      {
        id: "pick-service",
        type: "select",
        description: "Choose the service",
        locator: "#service-select",
        target: { role: "combobox", label: "Service", nameAttr: "service", container: "Step 1 of 2 · Target", containerRole: "group" },
        value: "auth-service",
        risk: "idempotent",
      },
      {
        id: "next",
        type: "click",
        description: "Go to confirmation step",
        locator: "#next-btn",
        target: { role: "button", name: "Next", container: "Step 1 of 2 · Target", containerRole: "group" },
        risk: "read-only",
        postconditions: [{ kind: "visible", selector: "text=Step 2 of 2", description: "confirmation step visible" }],
      },
      {
        id: "create",
        type: "click",
        description: "Create the deployment",
        locator: "#create-btn",
        target: { role: "button", name: "Create deployment", container: "Step 2 of 2 · Confirm", containerRole: "group" },
        risk: "side-effecting",
        postconditions: [{ kind: "text", selector: "#deploy-status", matches: "Deployment dep_\\d+ created", description: "deployment confirmed" }],
      },
    ],
  },
];
