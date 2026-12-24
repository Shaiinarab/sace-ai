# Wants — open research and content tasks for `sace-ai`

Any AI assistant with web/search/code connections can fill these. Students and humans can also fill them.

## Contract
- Do not edit product code for a research item. Write the answer to the exact `target_path` listed in `wants.json` (usually `wants/answers/<id>.md`).
- Read `AGENTS.md`, `README.md` and `AI-LEARNING.md` first. Follow their boundaries.
- Cite primary sources with URL and access date. Do not invent links, numbers, people, dates or references. If a fact cannot be verified, write `OPEN:` and say what evidence is needed.
- Keep answers short and structured. Use the acceptance list of the item as a checklist.
- One item per answer file. After writing, update `wants/wants.json`: set `status` to `filled`, add `filled_by` (model/tool), `filled_at` (YYYY-MM-DD) and `evidence` (list of URLs).
- To claim an item first, set `status` to `claimed` and `claimed_by`. Do not work on an item already `filled`.
- Boundaries: no secrets or tokens, no live security attacks, no paid or KYC-only services for learners in Iran, no fabricated student data.

## Items
| id | type | priority | status | title | target |
|---|---|---|---|---|---|
| `deep-research-2026` | deep-research | high | open | Deep research: SACE AI gateway in 2026 for Iranian students | `wants/answers/deep-research-2026.md` |
| `ai-learning-plan` | ai-learning | high | open | Turn AI-LEARNING.md into a 4-week AI-assisted study plan for SACE AI gateway | `wants/answers/ai-learning-plan.md` |
| `link-audit` | content-audit | medium | open | Link audit for SACE AI gateway (sace-ai) | `wants/answers/link-audit.md` |
| `ask-deep-research-free-ai-providers-reachable-from-ira` | deep-research | high | open | Deep research: free AI providers reachable from Iran | `wants/answers/ask-deep-research-free-ai-providers-reachable-from-ira.md` |

## Schema
`wants.json` uses schema `sace-wants-v1`. Fields per item: `id`, `type`, `priority`, `status`, `title`, `question`, `target_path`, `format`, `acceptance`, `sources_required`, `filled_by`, `filled_at`, `evidence`.
