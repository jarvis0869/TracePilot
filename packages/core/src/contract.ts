import { z } from "zod";

/**
 * Conditions are checked against live browser state. Selectors use
 * Playwright selector syntax (CSS, text=, role=, etc.).
 */
export const ConditionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("url"), matches: z.string().min(1), description: z.string().optional() }),
  z.object({ kind: z.literal("visible"), selector: z.string().min(1), description: z.string().optional() }),
  z.object({ kind: z.literal("hidden"), selector: z.string().min(1), description: z.string().optional() }),
  z.object({
    kind: z.literal("text"),
    selector: z.string().min(1),
    contains: z.string().optional(),
    matches: z.string().optional(),
    description: z.string().optional(),
  }),
  z.object({ kind: z.literal("value"), selector: z.string().min(1), equals: z.string(), description: z.string().optional() }),
  z.object({
    kind: z.literal("count"),
    selector: z.string().min(1),
    min: z.number().int().nonnegative().optional(),
    max: z.number().int().nonnegative().optional(),
    description: z.string().optional(),
  }),
]);
export type Condition = z.infer<typeof ConditionSchema>;

export const TargetSchema = z
  .object({
    role: z.string().optional(),
    name: z.string().optional(),
    text: z.string().optional(),
    label: z.string().optional(),
    testId: z.string().optional(),
    tag: z.string().optional(),
    id: z.string().optional(),
    nameAttr: z.string().optional(),
    type: z.string().optional(),
    /** Accessible name of the enclosing landmark/dialog/form/section. */
    container: z.string().optional(),
    containerRole: z.string().optional(),
  })
  .strict();
export type Target = z.infer<typeof TargetSchema>;

/**
 * read-only:      no application side effects (navigate, read, assert, open a menu)
 * idempotent:     repeating yields the same state (fill a field, select an option)
 * side-effecting: may create or change server state (submit, purchase, delete)
 */
export const RiskSchema = z.enum(["read-only", "idempotent", "side-effecting"]);
export type Risk = z.infer<typeof RiskSchema>;

export const RetryPolicySchema = z
  .object({
    /** Allow semantic recovery when the preferred locator fails. */
    allowRecovery: z.boolean().default(true),
    /** Recovery attempts for this action. Hard-capped at 3. */
    maxRecoveries: z.number().int().min(0).max(3).default(1),
  })
  .strict();

export const ActionTypeSchema = z.enum(["navigate", "click", "fill", "select", "read", "assert"]);
export type ActionType = z.infer<typeof ActionTypeSchema>;

export const ActionContractSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/, "id must be 1-64 chars of [A-Za-z0-9_.:-]"),
    type: ActionTypeSchema,
    description: z.string().min(1),
    target: TargetSchema.optional(),
    /** Preferred locator (Playwright selector). Tried first; recovery only runs if it fails. */
    locator: z.string().optional(),
    url: z.string().optional(),
    value: z.string().optional(),
    preconditions: z.array(ConditionSchema).default([]),
    postconditions: z.array(ConditionSchema).default([]),
    /** Which postconditions must hold to count as completed. */
    evidence: z.enum(["all", "any"]).default("all"),
    risk: RiskSchema,
    retry: RetryPolicySchema.default({ allowRecovery: true, maxRecoveries: 1 }),
    /** Total time budget for this action including recovery. */
    timeoutMs: z.number().int().min(100).max(120_000).default(10_000),
    dependsOn: z.array(z.string()).default([]),
  })
  .strict()
  .superRefine((a, ctx) => {
    const need = (cond: boolean, msg: string) => {
      if (!cond) ctx.addIssue({ code: "custom", message: msg });
    };
    if (a.type === "navigate") need(!!a.url, "navigate requires url");
    if (a.type === "fill" || a.type === "select") need(a.value !== undefined, `${a.type} requires value`);
    if (["click", "fill", "select", "read"].includes(a.type))
      need(!!a.locator || !!a.target, `${a.type} requires a locator or a target description`);
    if (a.type === "assert") need(a.postconditions.length > 0, "assert requires at least one postcondition");
    if (a.risk === "side-effecting")
      need(a.postconditions.length > 0, "side-effecting actions must declare postconditions as completion evidence");
  });

export type ActionContract = z.infer<typeof ActionContractSchema>;
export type ActionInput = z.input<typeof ActionContractSchema>;

export function parseAction(input: unknown): ActionContract {
  return ActionContractSchema.parse(input);
}

export function parseWorkflow(input: unknown): ActionContract[] {
  const actions = z.array(z.unknown()).parse(input).map(parseAction);
  const ids = new Set<string>();
  for (const a of actions) {
    if (ids.has(a.id)) throw new Error(`Duplicate action id: ${a.id}`);
    for (const d of a.dependsOn) if (!ids.has(d)) throw new Error(`Action ${a.id} depends on unknown or later action ${d}`);
    ids.add(a.id);
  }
  return actions;
}
