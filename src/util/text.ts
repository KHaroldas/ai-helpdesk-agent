/**
 * Name normalisation shared by sign-in name generation and user lookup.
 * "Rūta Vasiliauskaitė" and "ruta vasiliauskaite" must be treated as the same person,
 * because people rarely type Lithuanian letters in tickets.
 */
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents: ė -> e, ž -> z
    .toLowerCase()
    .replace(/[^a-z0-9@.\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokens(s: string): string[] {
  return normalize(s).split(" ").filter(Boolean);
}
