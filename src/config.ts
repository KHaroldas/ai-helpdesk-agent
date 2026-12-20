import "dotenv/config";
import { z } from "zod";

/**
 * All settings come from environment variables (.env file).
 * Zod validates them at startup, so a missing or wrong value fails fast
 * with a clear message instead of a confusing error deep inside a Graph call.
 */
const csv = z
  .string()
  .default("")
  .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean));

const ConfigSchema = z.object({
  TENANT_ID: z.string().min(1),
  CLIENT_ID: z.string().min(1),
  // Path to the PEM file with the private key + certificate (kept outside the repo)
  CERT_PATH: z.string().min(1),
  TENANT_DOMAIN: z.string().min(3),

  LLM_API_KEY: z.string().min(1),
  LLM_MODEL: z.string().min(1).default("gpt-5.4-mini"),
  LLM_BASE_URL: z.string().url().optional(),

  ALLOWED_GROUPS: csv,
  PROTECTED_USERS: csv,
  LICENSE_SKU: z.string().default("SPB"),
  MAX_WRITE_ACTIONS: z.coerce.number().int().positive().default(6),
  USAGE_LOCATION: z.string().length(2).default("LT"),
  // --- Email intake (optional): shared mailbox the agent reads tickets from and replies with ---
  HELPDESK_MAILBOX: z.string().email().optional(),
  MAIL_POLL_SECONDS: z.coerce.number().int().min(10).default(30),
  // --- Web dashboard ---
  PORT: z.coerce.number().int().positive().default(3000),
  // Listen on this machine only. The dashboard is an admin tool, never exposed to the network.
  HOST: z.string().default("127.0.0.1"),
  // Second app registration used only to sign operators in (OpenID Connect)
  DASHBOARD_CLIENT_ID: z.string().optional(),
  DASHBOARD_CERT_PATH: z.string().optional(),
  // App role an operator must have (assigned via the "Helpdesk Operators" group)
  OPERATOR_ROLE: z.string().default("Helpdesk.Operator"),
  // How new sign-in names are built, to match the company's existing convention
  UPN_FORMAT: z.enum(["first.last", "firstlast", "f.last"]).default("first.last"),
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration in .env:\n${problems}`);
  }
  return parsed.data;
}
