# copilots-studio

99x frontend application for easy onboarding of vetted copilot skills.

The site features 99x's two AI copilot libraries for product engineering teams:

- **[IDE Expert Agents](https://github.com/xianix-team/ide-expert-agents)**: specialist agents served by one MCP server as slash commands in Claude Code, Cursor and GitHub Copilot.
- **[Intent Delivery Framework](https://github.com/xianix-team/ai-dlc-base)** (`ai-dlc-base`): how a team and its AI work together, from written intent to production and back.

## Pages

| Page | What it does |
|---|---|
| `/` | A search box that matches a task to agents and skills from both libraries, how the libraries fit the delivery loop, and how to start |
| `/expert-agents/` | Every agent with its autonomy and human-judgement ratings, a map of agents by those two ratings, search and filters, the command for your tool, setup snippets, and a skill cart that downloads an install script |
| `/whats-new/` | The skills added in the latest release of ide-expert-agents: what each does, when to use it, its ratings and how to try it, plus an announcement to copy into an email or Teams post |
| `/inspected-skills/` | Inspection reports from ide-expert-agents' `docs/skill-inspections`: each skill's verdict, finding counts, source, version and date, with a page per report that shows the full report |
| `/delivery-framework/` | The delivery loop, agent suite, founding objective, every skill by classification, incremental adoption and entry points |

## Develop

Needs Node 20 or later.

```bash
npm install
npm run dev       # http://localhost:4321
npm run build     # static site in dist/
npm run preview   # serve dist/
```

## Keep the catalog current

Agent and skill data comes from the two source repositories, not from this one. `npm run sync` reads them and rewrites `src/data/expert-agents.json` and `src/data/delivery-framework.json`. Commit those files so the site builds without network access.

```bash
npm run sync   # shallow-clones both repositories from GitHub

# or read from local clones
IDE_EXPERT_AGENTS_PATH=../ide-expert-agents AI_DLC_BASE_PATH=../ai-dlc-base npm run sync
```

What the sync reads:

- **ide-expert-agents**: `catalog.json` for titles, "when to use" text and disciplines, plus each agent's `agent.md` or `SKILL.md` frontmatter for its description and its `autonomy` and `human-judgement` ratings (high, medium or low; defined in that repo's CONTRIBUTING.md).
- **ai-dlc-base**: `repository-agents/process-skills-agent/skills-guide.md` for skills, the README's Agent Suite table, `readme-content/incremental-adoption.md` for the adoption phases, and the npx installer's package name and profiles from `npm/package.json` and `npm/bin/idf-installer.js`.

The script stops with an error if a source file has moved or changed format, so a broken sync never overwrites good data.

The Delivery Framework page's "Get started" shows `npx @99x-ai-dlc/idf-installer <profile>` for each entry point. The entry points, and the sentence to say after each one, are written in `src/pages/delivery-framework.astro`; the build fails if one names a profile the installer doesn't have.

Hand-written content lives in `src/lib/catalog.ts`: discipline display names and blurbs, and which agents and skills appear at each stage of the delivery loop. The build fails if the loop names an agent or skill that no longer exists.

## What's new

`/whats-new/` shows newly added skills from ide-expert-agents' `main`, with what each does, when to use it, its ratings and how to try it, plus an announcement to copy into an email or Teams post. Pull requests are merged into `main`, so each merged pull request counts as one release.

**Choose the date** in `whats-new.config.json`:

```json
{ "since": "2026-12-09" }
```

- With a date, the page shows every skill added on or after it, grouped by discipline, and lists the pull requests they came from.
- With `"since": null`, it shows only the latest release that added skills. A later commit that adds none, like a docs fix, doesn't empty the page.
- For a one-off, `WHATS_NEW_SINCE=2026-12-09 npm run sync` overrides the file for that sync only.

The date is applied when you run `npm run sync`, which records the result under `whatsNew` in `src/data/expert-agents.json` and prints it, for example `What's new (since 2026-12-09): 17 skills from #68, #58, #63, #54, #65, #66`. A date in the wrong format stops the sync with an error.

The sync reads the repo's history for this, so it clones ide-expert-agents without file contents for older commits (`--filter=blob:none`). If you point `IDE_EXPERT_AGENTS_PATH` at a local clone, it must not be shallow; the sync warns if it is.

Each skill's text comes from its `description` and its "when to use" in `catalog.json`, summarised by `src/lib/explain.ts`: one sentence on what it is, one on when to use it (dropped if it only repeats the first), the rest of the description, and the quoted phrases after "Use when asked to" as "Things you can ask". With more than five skills, the announcement keeps one line per skill.

Those skills also get a "New" badge in the catalog, and the home page links to the page.

To announce: set the date, sync, commit and push, wait for the deploy, then open the page and use **Copy announcement**.

## Inspected skills

`/inspected-skills/` lists the reports in ide-expert-agents' `docs/skill-inspections` folder, and `/inspected-skills/<skill>/` shows each report in full, with a contents list and severity labels on each finding. Skills in the catalog and on What's new that have a report get an **Inspected: <verdict>** link to it.

`npm run sync` reads the reports into `inspections` in `src/data/expert-agents.json`. It takes each report's verdict, source, date, coverage and finding counts from the report itself, and the version and skill link from the index table in the folder's `README.md`. The intro, the verdict guide and the sources table on the page also come from that README. To publish a new report, add it to the folder as `docs/skill-inspections/<skill>-skill-inspection.md`, list it in the README index, then run `npm run sync`.

The reports are rendered from Markdown at build time with [marked](https://marked.js.org). Raw HTML in a report is shown as text, and only `http`, `https`, `mailto` and `#` links become links, so a report can't add markup or scripts to the site.

Following the folder's own guidance, the site calls these *inspected* skills, with their verdict and version. It never calls them verified, approved or safe.

## Skill cart

On `/expert-agents/`, people add agents to a cart, choose their tools (Claude Code, GitHub Copilot, Cursor), and check out to download `install-99x-skills.sh`. The cart is kept in the browser's local storage.

The downloaded script doesn't copy skills itself. It downloads `scripts/install-skills.sh` from ide-expert-agents, pinned to the commit the catalog was last synced from, checks its SHA-256 fingerprint, and answers the installer's questions (project folder, tools, skills, go ahead, replace existing) with the cart's choices. The skills themselves come from the installer's latest `main`.

- The generator is `src/lib/install-script.ts`. It only accepts known tool ids and lowercase-hyphen skill names, so nothing typed into the page can reach the script.
- `npm run sync` records the installer's commit and fingerprint in `src/data/expert-agents.json`. If the installer's questions change upstream, check the answer sequence in `install-script.ts` against the new version when you re-sync.
- If the installer is missing from the repo, the sync warns and the cart is turned off.

## Deploy

`.github/workflows/deploy.yml` publishes to GitHub Pages at https://xianix-team.github.io/copilots-studio/ on every push to `main`. Before the first run, set **Settings > Pages > Source** to **GitHub Actions**.

To host elsewhere, build with `SITE_URL` and `BASE_PATH` set for the target, for example `BASE_PATH=/` for a domain root.
