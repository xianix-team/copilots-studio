/**
 * Turns an agent's catalog text into plain parts for the What's new page and its announcement:
 *   short  one sentence on what it is
 *   when   one sentence on when to use it, or null when it would only repeat `short`
 *   body   the rest of the description, without the "Use when asked to…" trigger lines
 *   asks   the quoted trigger phrases, as things a person can say to it
 *
 * Agent descriptions are written in several styles ("X — details", several sentences, long
 * parenthetical lists), so this works sentence by sentence and keeps each part short.
 * Kept free of imports so it can be tested on its own.
 */

export type Explainable = { description: string; whenToUse: string };

const MAX = 240;

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

// Split at sentence ends, but not after "e.g.", "i.e.", "vs." or "etc.".
export function sentences(text: string): string[] {
  return tidy(text)
    .split(/(?<=[.!?])(?<!\be\.g\.)(?<!\bi\.e\.)(?<!\bvs\.)(?<!\betc\.)\s+(?=["“'(]?[A-Z0-9])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Trigger lines tell an AI tool when to pick the agent ("Use when asked to …", "Triggers: …").
const isTrigger = (s: string) => /^(?:Use (?:it |this (?:agent |skill )?)?when\b|Triggers?\b|Invoke when\b)/i.test(s);

/** Shortens one sentence: drop parentheticals first, then cut at a dash, then at a word. */
export function shorten(s: string, max = MAX): string {
  let t = tidy(s);
  if (t.length <= max) return t;
  t = tidy(t.replace(/\s*\([^()]*\)/g, "").replace(/\s+([,.;:])/g, "$1"));
  if (t.length <= max) return t;
  const dash = t.search(/\s[—–]\s/);
  if (dash > 40 && dash <= max) return t.slice(0, dash).replace(/[,;:]$/, "") + ".";
  const cut = t.slice(0, max).replace(/[\s,;:]+\S*$/, "");
  return `${cut}…`;
}

const endWithPeriod = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);

const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 3 && !["when", "want", "with", "that", "this", "your", "from", "into"].includes(w)),
  );

/** Share of the smaller sentence's words that also appear in the other. */
function overlap(a: string, b: string) {
  const A = words(a);
  const B = words(b);
  if (A.size === 0 || B.size === 0) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / Math.min(A.size, B.size);
}

export function explain(a: Explainable) {
  const desc = sentences(a.description);
  const triggers = desc.filter(isTrigger);
  const plain = desc.filter((s) => !isTrigger(s));

  // What it is: the first plain sentence, or its lead before a dash when that reads as a summary.
  const first = plain[0] ?? a.description;
  const lead = first.split(/\s+[—–]\s+/)[0];
  const short = endWithPeriod(shorten(lead.length >= 25 ? lead : first));

  // When to use it: the first sentence of "when to use", phrased as "Use it when/before/after …".
  const whenFirst = sentences(a.whenToUse)[0] ?? a.whenToUse;
  let when: string | null = shorten(whenFirst.split(/\s+[—–]\s+/)[0]).replace(/[.…]+$/, "");
  when = when.replace(/^Use (?:it |this )?(?=when\b|before\b|after\b|for\b|to\b)/i, "");
  when = /^[A-Z][a-z]/.test(when) ? when.charAt(0).toLowerCase() + when.slice(1) : when;
  if (!/^(when|before|after|for|to|during|while|if|once|as)\b/.test(when)) when = `when ${when}`;
  when = `Use it ${when}.`;
  if (overlap(short, when) > 0.7) when = null;

  // The details: everything else in the description that isn't a trigger line.
  const leadRest = first !== lead ? tidy(first.slice(lead.length).replace(/^\s*[—–]\s*/, "")) : "";
  const restParts = [leadRest, ...plain.slice(1)].filter(Boolean);
  const body = restParts.length ? restParts.map((s) => endWithPeriod(s.charAt(0).toUpperCase() + s.slice(1))).join(" ") : null;

  const asks = triggers
    .filter((s) => /\basked?\b|\basks\b|\bsays?\b/i.test(s))
    .flatMap((s) => [...s.matchAll(/["“]([^"”]{3,80})["”]/g)].map((m) => tidy(m[1])))
    .filter((q, i, all) => all.indexOf(q) === i)
    .slice(0, 6);

  return { short, when, body, asks };
}
