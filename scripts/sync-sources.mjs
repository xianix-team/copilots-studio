#!/usr/bin/env node
// Pulls catalog data from the two featured repositories into src/data/*.json.
//
//   npm run sync                        # shallow-clones both repos from GitHub
//   IDE_EXPERT_AGENTS_PATH=../ide-expert-agents \
//   AI_DLC_BASE_PATH=../ai-dlc-base npm run sync   # uses local clones instead
//
// The generated JSON is committed, so the site builds without network access.
// Re-run this script whenever either repository changes.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

const SOURCES = {
  ideExpertAgents: {
    repo: "xianix-team/ide-expert-agents",
    env: "IDE_EXPERT_AGENTS_PATH",
    history: true, // "What's new" reads the commit history to find the latest release
  },
  aiDlcBase: {
    repo: "xianix-team/ai-dlc-base",
    env: "AI_DLC_BASE_PATH",
  },
};

const OUT_DIR = new URL("../src/data/", import.meta.url);
const tempDirs = [];

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function checkout({ repo, env, history = false }) {
  const local = process.env[env];
  if (local) {
    if (!existsSync(local)) throw new Error(`${env} points to ${local}, which does not exist`);
    console.log(`Using local clone of ${repo} at ${local}`);
    if (history && git(local, "rev-parse", "--is-shallow-repository") === "true")
      console.warn(`  ! ${local} is a shallow clone, so "What's new" may miss the latest release. Run: git -C ${local} fetch --unshallow`);
    return local;
  }
  const dir = mkdtempSync(join(tmpdir(), "copilots-studio-"));
  tempDirs.push(dir);
  console.log(`Cloning ${repo}…`);
  // With history: every commit, but file contents only for the latest one (a "blobless" clone), so it stays quick.
  const depth = history ? ["--filter=blob:none"] : ["--depth", "1"];
  execFileSync("git", ["clone", ...depth, `https://github.com/${repo}.git`, dir], { stdio: "inherit" });
  return dir;
}

function revision(dir, repo) {
  return {
    repo,
    url: `https://github.com/${repo}`,
    commit: git(dir, "rev-parse", "--short", "HEAD"),
    date: git(dir, "log", "-1", "--format=%cs"),
  };
}

const read = (...parts) => readFileSync(join(...parts), "utf8");
// Collapses whitespace and strips inline markdown (links, bold, italics, code ticks).
const squash = (text = "") =>
  String(text)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|\s)\*([^*\s][^*]*)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

function frontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return match ? parseYaml(match[1]) ?? {} : {};
}

// ---------------------------------------------------------------- ide-expert-agents

// Each agent rates its own autonomy and the human judgement its output needs: high, medium or low.
// See "Autonomy and human judgement" in the repo's CONTRIBUTING.md for what each level means.
const LEVELS = new Set(["high", "medium", "low"]);
function rating(value, where) {
  const level = String(value ?? "").trim().toLowerCase();
  if (LEVELS.has(level)) return level;
  console.warn(`  ! ${where} is ${value === undefined ? "missing" : `"${value}"`}; expected high, medium or low`);
  return null;
}

function syncExpertAgents(dir) {
  const meta = revision(dir, SOURCES.ideExpertAgents.repo);
  const catalog = JSON.parse(read(dir, "catalog.json"));
  const pkg = JSON.parse(read(dir, "mcp-server", "package.json"));

  const disciplines = [];
  const agents = [];

  for (const [store, entry] of Object.entries(catalog.stores)) {
    disciplines.push({ id: store, description: squash(entry.description), count: Object.keys(entry.agents).length });

    // Map frontmatter name -> folder, since the catalog is keyed by the agent's `name`.
    const folders = {};
    for (const folder of readdirSync(join(dir, store), { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      const file = ["agent.md", "SKILL.md"].find((f) => existsSync(join(dir, store, folder.name, f)));
      if (!file) continue;
      const fm = frontmatter(read(dir, store, folder.name, file));
      if (fm.name)
        folders[fm.name] = {
          folder: folder.name,
          description: squash(fm.description),
          autonomy: rating(fm.autonomy, `${store}/${folder.name} autonomy`),
          humanJudgement: rating(fm["human-judgement"], `${store}/${folder.name} human-judgement`),
        };
    }

    for (const [name, info] of Object.entries(entry.agents)) {
      const found = folders[name];
      if (!found) {
        console.warn(`  ! ${store}/${name} is in catalog.json but no agent file declares that name`);
        continue;
      }
      agents.push({
        name,
        title: squash(info.title),
        whenToUse: squash(info.whenToUse),
        description: found.description,
        autonomy: found.autonomy,
        humanJudgement: found.humanJudgement,
        discipline: store,
        folder: `${store}/${found.folder}`,
        source: `${meta.url}/tree/main/${store}/${found.folder}`,
      });
    }
  }

  // The skill installer. Generated install scripts download it pinned to this exact commit and
  // check this fingerprint, so a later change to its questions can't break a script someone downloaded.
  const installerPath = "scripts/install-skills.sh";
  let installer = null;
  if (existsSync(join(dir, installerPath))) {
    const commit = git(dir, "rev-parse", "HEAD");
    installer = {
      path: installerPath,
      commit,
      url: `https://raw.githubusercontent.com/${SOURCES.ideExpertAgents.repo}/${commit}/${installerPath}`,
      sha256: createHash("sha256").update(readFileSync(join(dir, installerPath))).digest("hex"),
    };
  } else {
    console.warn(`  ! ${installerPath} not found; the site's skill cart will be turned off`);
  }

  return {
    ...meta,
    npmPackage: pkg.name,
    installer,
    whatsNew: whatsNewSince(dir, meta, agents, whatsNewDate()),
    inspections: syncInspections(dir, meta, agents),
    disciplines,
    agents,
  };
}

// "What's new": skills added to main, read from its history.
//
// Pull requests are merged into main, so following main's own line of commits (--first-parent)
// treats each merged pull request as one release.
//   - With a "since" date (whats-new.config.json, or WHATS_NEW_SINCE for one sync): every release
//     on or after that date.
//   - Without one: only the most recent release that added skills. A later commit that adds none,
//     like a docs fix, doesn't empty the page: it keeps showing the last release that did.
function whatsNewSince(dir, meta, agents, since) {
  const SEP = "\u001e";
  const out = execFileSync(
    "git",
    ["log", "--first-parent", "--diff-filter=A", `--format=${SEP}%H%x09%cs%x09%s%x09%b`, "--name-only", "-z", "--", "*-agents-store/*/agent.md", "*-agents-store/*/SKILL.md"],
    { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );

  const releases = [];
  const seen = new Set();
  for (const entry of out.split(SEP).filter((e) => e.trim())) {
    const [header, ...rest] = entry.split("\0");
    const [commit, date, subject, body = ""] = header.split("\t");
    if (since && date < since) break; // history is newest first, so everything after this is older
    const files = rest.join("\n").split(/[\n\0]/).map((f) => f.trim()).filter((f) => /-agents-store\/[^/]+\/(agent|SKILL)\.md$/.test(f));
    const folders = [...new Set(files.map((f) => f.split("/").slice(0, 2).join("/")))];
    // Only skills that still exist, each counted once, in the newest release that added it.
    const added = folders.map((f) => agents.find((a) => a.folder === f)).filter((a) => a && !seen.has(a.name));
    if (added.length === 0) continue;
    added.forEach((a) => seen.add(a.name));

    const pr = subject.match(/^Merge pull request #(\d+)/);
    const prTitle = pr ? squash(body.split("\n").find((l) => l.trim()) ?? "") : "";
    releases.push({
      commit,
      shortCommit: commit.slice(0, 7),
      date,
      title: prTitle || squash(subject),
      pullRequest: pr ? Number(pr[1]) : null,
      url: pr ? `${meta.url}/pull/${pr[1]}` : `${meta.url}/commit/${commit}`,
      agents: added.map((a) => a.name),
    });
    if (!since) break;
  }

  if (releases.length === 0) {
    if (since) console.warn(`  ! No skills were added on or after ${since}, so the What's new page will say so.`);
    else console.warn("  ! No commit that adds skills was found, so the What's new page will be empty. Is the clone shallow?");
  }
  return {
    since: since ?? null,
    newest: releases[0]?.date ?? null,
    oldest: releases.at(-1)?.date ?? null,
    releases,
    agents: releases.flatMap((r) => r.agents),
  };
}

// The "since" date: WHATS_NEW_SINCE for a single sync, else whats-new.config.json, else none.
function whatsNewDate() {
  const fromEnv = process.env.WHATS_NEW_SINCE?.trim();
  let value = fromEnv || null;
  const file = new URL("../whats-new.config.json", import.meta.url);
  if (!value && existsSync(file)) value = JSON.parse(readFileSync(file, "utf8")).since ?? null;
  if (value === null || value === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))
    throw new Error(`What's new "since" must be a date like 2026-12-09; got "${value}"`);
  return value;
}

// Skill inspections: reports from the skill-inspector agent, kept in docs/skill-inspections/.
// The README there has an index table (source, verdict, version, date) plus what the verdicts and
// sources mean. Each report keeps its markdown; the site renders it at build time.
function syncInspections(dir, meta, agents) {
  const folder = "docs/skill-inspections";
  if (!existsSync(join(dir, folder))) {
    console.warn(`  ! ${folder} not found; the Inspected skills page will be empty`);
    return null;
  }
  const readme = existsSync(join(dir, folder, "README.md")) ? read(dir, folder, "README.md") : "";

  // Rows of the first markdown table under a heading (or the first table at all when heading is null).
  const tableAfter = (heading) => {
    const part = heading ? readme.split(new RegExp(`^##\\s+${heading}\\s*$`, "mi"))[1] ?? "" : readme;
    const lines = part.split("\n");
    const start = lines.findIndex((l) => l.trim().startsWith("|"));
    if (start < 0) return [];
    const rows = [];
    for (const l of lines.slice(start + 2)) {
      if (!l.trim().startsWith("|")) break;
      rows.push(l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
    }
    return rows;
  };
  const linkOf = (cell) => cell.match(/\[([^\]]+)\]\(([^)]+)\)/);
  const plain = (cell) => squash(cell.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"));

  // The index table: Skill | Source | Verdict | Version inspected | Date | Report
  const index = Object.fromEntries(
    tableAfter(null)
      .filter((r) => r.length >= 6 && linkOf(r[5]))
      .map((r) => [linkOf(r[5])[2], { skillHref: linkOf(r[0])?.[2] ?? null, version: plain(r[3]), source: plain(r[1]) }]),
  );
  const verdicts = tableAfter("What the verdicts mean").map(([v, m]) => ({ verdict: plain(v), meaning: plain(m) }));
  const sources = tableAfter("Sources").map(([v, m]) => ({ source: plain(v), meaning: plain(m) }));
  // The README's opening text, up to its first table: what reports are and how to talk about them.
  const intro = (readme.split(/^#\s.*$/m)[1] ?? "").split(/^\|/m)[0].trim();

  const reports = [];
  for (const file of readdirSync(join(dir, folder)).filter((f) => f.endsWith(".md") && f !== "README.md").sort()) {
    const md = read(dir, folder, file);
    const name = md.match(/^#\s+Skill Inspection\s+[—–-]\s+(.+)$/m)?.[1]?.trim();
    const verdict = md.match(/^##\s+Verdict:\s*(.+)$/m)?.[1]?.trim();
    const slug = file.replace(/(-skill)?-inspection\.md$/, "").replace(/\.md$/, "");
    if (!name || !verdict || !/^[a-z0-9][a-z0-9-]{0,80}$/.test(slug)) {
      console.warn(`  ! ${folder}/${file} doesn't look like a skill-inspector report; skipped`);
      continue;
    }
    const counts = md.match(/Findings:\s*(\d+)\s*Critical,\s*(\d+)\s*High,\s*(\d+)\s*Medium,\s*(\d+)\s*Low/i);
    const listed = index[file];
    const source = md.match(/Source:\s*\*\*([^*]+)\*\*/)?.[1]?.trim() ?? listed?.source ?? "Unknown";
    const fromLibrary = /^ide-expert-agents/i.test(source);
    const agent = agents.find((a) => a.name === name);
    reports.push({
      slug,
      name,
      verdict,
      source,
      inspected: md.match(/Inspected\s+(\d{4}-\d{2}-\d{2})/)?.[1] ?? null,
      version: listed?.version || null,
      coverage: md.match(/Coverage:\s*([A-Za-z]+)/)?.[1] ?? null,
      counts: counts ? { critical: +counts[1], high: +counts[2], medium: +counts[3], low: +counts[4] } : null,
      shortened: /Shortened for publication/i.test(md),
      // A report on a library skill links to it in the catalog; a third-party one to where it came from.
      agent: fromLibrary && agent ? agent.name : null,
      skillUrl: listed?.skillHref && /^https?:/.test(listed.skillHref) ? listed.skillHref : null,
      reportUrl: `${meta.url}/blob/main/${folder}/${file}`,
      markdown: md,
    });
  }

  return {
    folder,
    baseUrl: `${meta.url}/blob/main/${folder}/`,
    readmeUrl: `${meta.url}/blob/main/${folder}/README.md`,
    intro,
    verdicts,
    sources,
    reports,
  };
}

// ---------------------------------------------------------------- ai-dlc-base

const CLASSIFICATIONS = {
  "◆ Standalone": "standalone",
  "◈ Needs config": "needs-config",
  "◇ Framework-only": "framework-only",
};

function syncDeliveryFramework(dir) {
  const meta = revision(dir, SOURCES.aiDlcBase.repo);
  const skillsDir = "repository-agents/process-onboarding-agent/skills";

  // Skills: parsed from the skills agent's catalogue, which groups and classifies every skill.
  const guide = read(dir, "repository-agents/process-skills-agent/skills-guide.md").split("\n");
  const skills = [];
  let category = null;
  for (let i = 0; i < guide.length; i++) {
    const heading = guide[i].match(/^###\s+(.+)$/);
    if (heading) {
      category = heading[1].trim();
      continue;
    }
    const m = guide[i].match(/^\*\*(.+?)\*\* \(`([\w-]+\.md)`\) `(.+?)`/);
    if (!m || !category || !CLASSIFICATIONS[m[3]]) continue;
    const body = [];
    for (let j = i + 1; j < guide.length; j++) {
      const line = guide[j];
      if (/^\*\*.+\*\* \(`/.test(line) || /^#{2,3}\s/.test(line)) break;
      body.push(line);
    }
    const text = body.join("\n");
    const summary = squash(text.split(/\n\s*-\s+\*\*/)[0].split(/\n>/)[0]);
    const when = text.match(/\*\*When to invoke:\*\*\s*(.+)/);
    const how = text.match(/\*\*How to invoke:\*\*\s*`"?([^`]+?)"?`/);    const file = m[2];
    if (!existsSync(join(dir, skillsDir, file))) {
      console.warn(`  ! ${file} is listed in skills-guide.md but missing from ${skillsDir}`);
      continue;
    }
    skills.push({
      name: file.replace(/\.md$/, ""),
      title: m[1].trim(),
      category: titleCase(category),
      classification: CLASSIFICATIONS[m[3]],
      summary,
      whenToInvoke: when ? squash(when[1]) : null,
      howToInvoke: how ? squash(how[1]).replace(/\[skill-path\]/g, "process-onboarding-agent/skills") : null,
      source: `${meta.url}/blob/main/${skillsDir}/${file}`,
    });
  }

  // Agent suite: the table under "## Agent Suite" in the README.
  const readme = read(dir, "README.md");
  const suite = readme.split(/^## Agent Suite\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  const agents = suite
    .split("\n")
    .filter((l) => /^\|\s*\*\*/.test(l))
    .map((l) => {
      const [name, does, entry] = l.split("|").slice(1, -1).map((c) => c.trim());
      return {
        name: squash(name),
        does: squash(does),
        entryPoint: entry.replace(/`/g, ""),
      };
    });

  // Incremental adoption: three phases of activities that plug into existing ceremonies.
  const adoption = read(dir, "readme-content/incremental-adoption.md");
  const phases = [...adoption.matchAll(/^### Phase (\d) — (.+)$\n+([^\n]+)\n([\s\S]*?)(?=^### |^---|$(?![\s\S]))/gm)].map((p) => ({
    phase: Number(p[1]),
    title: p[2].trim(),
    intro: squash(p[3]),
    activities: p[4]
      .split("\n")
      .filter((l) => /^\|\s*\d+\s*\|/.test(l))
      .map((l) => {
        const [n, activity, does, buildsToward] = l.split("|").slice(1, -1).map((c) => c.trim());
        return { n: Number(n), activity: squash(activity), does: squash(does), buildsToward: squash(buildsToward) };
      }),
  }));

  // The npx installer: its package name and the profiles it accepts (each profile copies a set of agent folders).
  let installer = null;
  const binPath = "npm/bin/idf-installer.js";
  if (existsSync(join(dir, "npm/package.json")) && existsSync(join(dir, binPath))) {
    const npmPkg = JSON.parse(read(dir, "npm/package.json"));
    const block = read(dir, binPath).match(/const PROFILES = \{([\s\S]*?)\n\};/);
    const profiles = block
      ? [...block[1].matchAll(/^\s*['"]?([\w-]+)['"]?\s*:\s*\[([^\]]*)\]/gm)].map((m) => ({
          name: m[1],
          folders: [...m[2].matchAll(/['"]([\w-]+)['"]/g)].map((f) => f[1]),
        }))
      : [];
    if (profiles.length === 0) console.warn(`  ! Could not read PROFILES from ${binPath}; the site won't show npx commands`);
    else installer = { package: npmPkg.name, profiles };
  } else {
    console.warn("  ! No npx installer found in ai-dlc-base (npm/); the site will fall back to copying folders by hand");
  }

  return { ...meta, installer, skills, agents, phases };
}

function titleCase(upper) {
  const small = new Set(["and", "or", "of", "the", "&"]);
  return upper
    .toLowerCase()
    .split(" ")
    .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

// ---------------------------------------------------------------- run

try {
  const expert = syncExpertAgents(checkout(SOURCES.ideExpertAgents));
  const framework = syncDeliveryFramework(checkout(SOURCES.aiDlcBase));

  if (expert.agents.length === 0) throw new Error("No expert agents found: has catalog.json moved?");
  if (framework.skills.length === 0) throw new Error("No framework skills found: has skills-guide.md changed format?");
  if (framework.agents.length === 0) throw new Error("No framework agents found: has the README's Agent Suite table moved?");

  writeFileSync(new URL("expert-agents.json", OUT_DIR), JSON.stringify(expert, null, 2) + "\n");
  writeFileSync(new URL("delivery-framework.json", OUT_DIR), JSON.stringify(framework, null, 2) + "\n");

  console.log(`ide-expert-agents @ ${expert.commit}: ${expert.agents.length} agents in ${expert.disciplines.length} disciplines`);
  {
    const w = expert.whatsNew;
    const scope = w.since ? `since ${w.since}` : "latest release";
    const prs = w.releases.map((r) => (r.pullRequest ? `#${r.pullRequest}` : r.shortCommit)).join(", ");
    console.log(`  What's new (${scope}): ${w.agents.length} skills${prs ? ` from ${prs}` : ""}`);
    const r = expert.inspections?.reports ?? [];
    console.log(`  Inspected skills: ${r.length ? r.map((x) => `${x.name} (${x.verdict})`).join(", ") : "none"}`);
  }
  console.log(
    `ai-dlc-base @ ${framework.commit}: ${framework.agents.length} agents, ${framework.skills.length} skills, ` +
      `${framework.phases.reduce((n, p) => n + p.activities.length, 0)} adoption activities`,
  );
} finally {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
}
