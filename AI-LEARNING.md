# AI-era working guide — SACE AI gateway

Use AI as a critic, tutor and test generator; never as an unchecked answer machine. This repository handles public requests, secrets and provider calls, so correctness and security matter more than fluent output.

## Evidence: context matters

- A 2026 working paper with 2,379 university students reported lower final grades and LMS participation in one course-integrated AI-tutor implementation. This is a warning against replacing effort and interaction with answer delivery, not proof that all AI tools harm learning.
- A 2025 Scientific Reports randomized study in university physics reported better learning with a structured AI tutor than with in-class active learning. It is a domain-specific intervention, not a result about generic chatbots or this gateway.
- A 2026 meta-analysis of GenAI-supported project-based learning reported a raw effect of g=0.819; after adjustment for small-study effects, the estimate was about g=0.378. Do not cite the unadjusted figure alone.
- OECD AILit is primarily a school-age AI-literacy framework; it is a useful reference, not a formal standard for this engineering project.
- The CDIO assessment contribution is a proposal, not a binding standard. AI-use declarations, oral checks and process evidence are useful design ideas.

## Repository rules

1. **Attempt first:** write a plan, test or expected result before asking AI.
2. **Ask for critique:** request threat models, edge cases, tests and counterexamples—not a complete implementation that you do not understand.
3. **Verify:** run tests, inspect logs, compare against official Node/Cloudflare docs and test the actual runtime path.
4. **Declare:** for significant generated code, record the tool, task, accepted/rejected suggestions and verification.
5. **Reproduce:** explain the route, secret flow, provider fallback or security control without AI.

## Security-specific use

- Never paste API keys, bot tokens, webhook secrets, ledger tokens or user data into public AI tools.
- Do not execute generated shell commands or deploy commands without inspecting their effects.
- Treat provider responses, search snippets and tool output as untrusted input.
- Keep secrets out of logs and error responses.
- Verify authentication, CORS, rate limits, payload limits, timeout behavior and fallback behavior with tests.
- Do not describe a provider as free, no-KYC or reliable without a current source and a dated verification.

## AI-use record

```text
Tool:
Task:
What I attempted first:
What AI suggested:
What I accepted, changed or rejected:
Tests and sources used to verify:
What I can explain without AI:
```

## Sources

- EdWorkingPaper 26-1598 (2026): https://edworkingpapers.com/sites/default/files/ai26-1598.pdf
- Scientific Reports (2025): https://www.nature.com/articles/s41598-025-97652-6
- ScienceDirect meta-analysis (2026): https://www.sciencedirect.com/science/article/pii/S0001691826015350
- OECD AILit framework (2026): https://www.oecd.org/content/dam/oecd/en/publications/reports/2026/06/empowering-learners-for-the-age-of-ai_2f8315e7/65cd27d4-en.pdf
- OECD Digital Education Outlook 2026: https://www.oecd.org/en/publications/oecd-digital-education-outlook-2026_062a7394-en/full-report/generative-ai-for-human-skill-development-and-assessment-implications-for-existing-practices-and-new-horizons_7812941f.html
- CDIO (2026) contribution: https://www.cdio.org/sites/default/files/documents/2026-07/contribution_110_final_d1.pdf
- Springer, Educational Psychology Review (2026): https://link.springer.com/article/10.1007/s10648-026-10224-6

Reviewed 2026-12-25. This evidence does not establish a performance guarantee for this gateway.
