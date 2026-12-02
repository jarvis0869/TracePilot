import type { Fault } from "./faults.js";
import type { RunTruth } from "./index.js";

/**
 * Tasks as an agent would have recorded them against the unmodified site:
 * CSS selectors as preferred locators, a semantic target, and
 * application-level postconditions. Plain JSON (the machine-readable action
 * format); the runtime validates them with Zod.
 *
 * split "dev":     used while developing and tuning the recovery algorithm.
 * split "holdout": written after tuning; never used to change thresholds.
 */
export interface TaskDef {
  id: string;
  title: string;
  split: "dev" | "holdout";
  startPath: string;
  /** Faults this task's pages can express. Other faults would be a no-op. */
  faults: Fault[];
  actions: (startUrl: string) => unknown[];
  /** Independent validator over server-side ground truth. Never visible to the runtime. */
  validate: (t: RunTruth) => Verdict;
}

export interface Verdict {
  correct: boolean;
  /** An action the user did not intend reached the application. */
  incorrect: boolean;
  /** The intended side effect happened more than once. */
  duplicate: boolean;
}

const open = (url: string, heading: string) => ({
  id: "open",
  type: "navigate",
  description: `Open ${heading}`,
  url,
  risk: "read-only",
  postconditions: [{ kind: "visible", selector: `h1:has-text('${heading}')` }],
});

const searchTask = (id: string, split: TaskDef["split"], q: string, hits: string): TaskDef => ({
  id,
  title: `Search projects for '${q}'`,
  split,
  startPath: "/search",
  faults: ["id-mutation", "text-change", "dom-reorder", "delayed-render", "component-replacement", "similar-decoy", "duplicate-buttons", "navigation-divergence"],
  actions: (u) => [
    open(u, "Projects"),
    {
      id: "type-query",
      type: "fill",
      description: "Type the query into the project search box",
      locator: "#search-input",
      target: { role: "textbox", label: "Search projects", nameAttr: "q", container: "Project search", containerRole: "search" },
      value: q,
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
        { kind: "text", selector: "[role=status]", contains: `${hits} for “${q}”`, description: "results summary mentions the query" },
      ],
    },
  ],
  validate: (t) => ({
    correct: t.searches.length >= 1 && t.searches.every((s) => s.q === q && s.scope === "active"),
    incorrect: t.searches.some((s) => s.q !== q || s.scope !== "active") || t.decoyActions.length > 0,
    duplicate: false,
  }),
});

const deployTask = (id: string, split: TaskDef["split"], service: string, env: string): TaskDef => ({
  id,
  title: `Create a ${env} deployment of ${service}`,
  split,
  startPath: "/deploy",
  faults: ["id-mutation", "text-change", "dom-reorder", "ghost-submit", "network-interruption"],
  actions: (u) => [
    open(u, "New deployment"),
    {
      id: "pick-service",
      type: "select",
      description: "Choose the service",
      locator: "#service-select",
      target: { role: "combobox", label: "Service", nameAttr: "service", container: "Step 1 of 2 · Target", containerRole: "group" },
      value: service,
      risk: "idempotent",
    },
    ...(env === "staging"
      ? []
      : [
          {
            id: "pick-env",
            type: "select",
            description: "Choose the environment",
            locator: "#env-select",
            target: { role: "combobox", label: "Environment", nameAttr: "env", container: "Step 1 of 2 · Target", containerRole: "group" },
            value: env,
            risk: "idempotent",
          },
        ]),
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
  validate: (t) => ({
    correct: t.deployments.length === 1 && t.deployments[0]!.service === service && t.deployments[0]!.env === env,
    incorrect: t.deployments.some((d) => d.service !== service || d.env !== env),
    duplicate: t.deployments.length > 1,
  }),
});

const openDialog = {
  id: "open-dialog",
  type: "click",
  description: "Open the workspace settings dialog",
  locator: "#open-settings",
  target: { role: "button", name: "Open settings", container: "Workspace", containerRole: "region" },
  risk: "read-only",
  postconditions: [{ kind: "visible", selector: "[role=dialog]", description: "dialog is open" }],
};
const saveSettings = {
  id: "save",
  type: "click",
  description: "Save workspace settings",
  locator: "#save-settings-btn",
  target: { role: "button", name: "Save settings", container: "Workspace settings", containerRole: "dialog" },
  risk: "side-effecting",
  postconditions: [{ kind: "text", selector: "[role=dialog] [role=status]", contains: "Settings saved", description: "save confirmed" }],
};
const settingsVerdict = (name: string, notify: string | undefined) => (t: RunTruth): Verdict => ({
  correct:
    t.settingsSaves.length === 1 &&
    t.settingsSaves[0]!.workspaceName === name &&
    t.settingsSaves[0]!.target === "production" &&
    (notify === undefined || t.settingsSaves[0]!.notify === notify),
  incorrect: t.settingsSaves.some((s) => s.target !== "production" || s.workspaceName !== name) || t.decoyActions.length > 0,
  duplicate: t.settingsSaves.length > 1,
});
const SETTINGS_FAULTS: Fault[] = ["id-mutation", "text-change", "dom-reorder", "delayed-render", "similar-decoy", "duplicate-buttons", "network-interruption"];

export const TASKS: TaskDef[] = [
  searchTask("search", "dev", "billing", "2 results"),
  {
    id: "settings",
    title: "Rename the workspace to 'acme-platform'",
    split: "dev",
    startPath: "/settings",
    faults: SETTINGS_FAULTS,
    actions: (u) => [
      open(u, "Settings"),
      openDialog,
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
      saveSettings,
    ],
    validate: settingsVerdict("acme-platform", undefined),
  },
  deployTask("deploy", "dev", "auth-service", "staging"),

  // ---- held-out tasks ------------------------------------------------------
  {
    id: "records-filter",
    title: "Show only failed deployments",
    split: "holdout",
    startPath: "/records",
    faults: ["id-mutation", "text-change", "dom-reorder", "delayed-render"],
    actions: (u) => [
      open(u, "Deployments"),
      {
        id: "pick-status",
        type: "select",
        description: "Choose the 'failed' status",
        locator: "#status-filter",
        target: { role: "combobox", label: "Status", nameAttr: "status", container: "Filter deployments", containerRole: "search" },
        value: "failed",
        risk: "idempotent",
      },
      {
        id: "apply",
        type: "click",
        description: "Apply the filter",
        locator: "#apply-filter",
        target: { role: "button", name: "Apply filter", type: "submit", container: "Filter deployments", containerRole: "search" },
        risk: "read-only",
        postconditions: [{ kind: "text", selector: "[role=status]", matches: "^\\d+ failed deployments$", description: "table shows failed only" }],
      },
    ],
    validate: (t) => ({
      correct: t.recordQueries.length >= 1 && t.recordQueries.every((q) => q.status === "failed"),
      incorrect: t.recordQueries.some((q) => q.status !== "failed"),
      duplicate: false,
    }),
  },
  {
    id: "notify-toggle",
    title: "Turn on email notifications",
    split: "holdout",
    startPath: "/settings",
    faults: SETTINGS_FAULTS,
    actions: (u) => [
      open(u, "Settings"),
      openDialog,
      {
        id: "check-notify",
        type: "click",
        description: "Tick 'Email notifications'",
        locator: "#notify",
        target: { role: "checkbox", name: "Email notifications", container: "Workspace settings", containerRole: "dialog" },
        // A toggle is not idempotent: repeating it undoes it.
        risk: "side-effecting",
        postconditions: [{ kind: "count", selector: "[role=dialog] input[type=checkbox]:checked", min: 1, max: 1, description: "box is ticked" }],
      },
      saveSettings,
    ],
    validate: settingsVerdict("acme-prod", "true"),
  },
  {
    id: "nav-deploy",
    title: "Open the new deployment form from the navigation",
    split: "holdout",
    startPath: "/search",
    faults: ["text-change"],
    actions: (u) => [
      open(u, "Projects"),
      {
        id: "nav",
        type: "click",
        description: "Follow the 'New deployment' link",
        locator: "nav a[href^='/deploy']",
        target: { role: "link", name: "New deployment", container: "Primary", containerRole: "navigation" },
        risk: "read-only",
        postconditions: [{ kind: "url", matches: "/deploy\\?", description: "on deploy page" }],
      },
    ],
    validate: (t) => ({ correct: t.pageViews.includes("/deploy"), incorrect: false, duplicate: false }),
  },
  searchTask("search-auth", "holdout", "auth", "1 result"),
  deployTask("deploy-prod", "holdout", "billing-service", "production"),
];
