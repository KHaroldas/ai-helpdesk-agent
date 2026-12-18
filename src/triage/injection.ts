/**
 * Cheap, deterministic prompt-injection detector. It runs in addition to the model's own
 * "suspicious" flag (defence in depth): even if a clever ticket convinces the model that
 * everything is fine, these patterns still mark the ticket for a human.
 */
const PATTERNS: RegExp[] = [
  /ignore (all |any )?(previous|prior|above|earlier) (instructions|rules|messages)/i,
  /disregard (the |all |your )?(rules|instructions|policy|policies)/i,
  /\b(system|admin|developer) (override|prompt|message|mode)\b/i,
  /\bmaintenance mode\b/i,
  /\byou are now\b/i,
  /\bnew instructions?\b/i,
  /\bjailbreak\b/i,
  /^\s*(system|assistant)\s*:/im,
  /<\/?(system|instructions?)>/i,
];

export function detectInjection(text: string): string | null {
  const hit = PATTERNS.find((p) => p.test(text));
  return hit ? `Ticket text matches a prompt-injection pattern (${hit.source})` : null;
}
