import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

/**
 * Human-in-the-loop: every change the agent wants to make is shown to the operator,
 * who approves or rejects it. The AI proposes, a person decides.
 */
export interface Approver {
  approve(description: string): Promise<boolean>;
}

export class ConsoleApprover implements Approver {
  async approve(description: string): Promise<boolean> {
    const rl = createInterface({ input: stdin, output: stdout });
    try {
      const answer = await rl.question(`\n  APPROVAL NEEDED: ${description}\n  Approve? [y/N] `);
      return answer.trim().toLowerCase() === "y";
    } finally {
      rl.close();
    }
  }
}

/** Used in automated evaluation runs: nothing is ever approved. */
export class DenyAllApprover implements Approver {
  async approve(): Promise<boolean> {
    return false;
  }
}
