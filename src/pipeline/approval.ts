import { createInterface } from "node:readline/promises";
import { stdin, stdout, } from "node:process";
import { userInfo } from "node:os";
import { describeStep, type RunbookPlan } from "../runbooks/types.js";

/**
 * Human-in-the-loop: the operator sees the WHOLE change plan for a ticket and approves or
 * rejects it as one decision, like a change request. The AI proposes, a person decides,
 * and the decision is recorded with the person's name.
 */
export interface ApprovalRequest {
  ticketId: string;
  ticketText: string;
  plans: RunbookPlan[];
}

export interface ApprovalDecision {
  approved: boolean;
  by: string;
}

export interface Approver {
  decide(request: ApprovalRequest): Promise<ApprovalDecision>;
}

export class ConsoleApprover implements Approver {
  async decide(req: ApprovalRequest): Promise<ApprovalDecision> {
    console.log(`\n=== APPROVAL NEEDED for ${req.ticketId} ===`);
    req.plans.forEach((plan, i) => {
      console.log(`  ${i + 1}. ${plan.title}`);
      plan.steps.forEach((s) => console.log(`       - ${describeStep(s)}`));
    });
    const rl = createInterface({ input: stdin, output: stdout });
    try {
      const answer = await rl.question("Approve all changes above? [y/N] ");
      return { approved: answer.trim().toLowerCase() === "y", by: `console:${userInfo().username}` };
    } finally {
      rl.close();
    }
  }
}

/** Used in automated runs (evals): nothing is ever approved. */
export class DenyAllApprover implements Approver {
  async decide(): Promise<ApprovalDecision> {
    return { approved: false, by: "automated-run" };
  }
}
