# Golden evaluation questions

A small, stable question set for comparing providers (Google AI Mode vs Brave Leo, normal vs `deep`, `both` consensus) without inventing new questions each time. Run the same set against both providers and compare: answer correctness spot-checks, citation liveness (`verify_citations: true`), freshness, and latency (`timings` in Brave results).

| # | Question | Provider | Check |
|---|---|---|---|
| 1 | What is the capital of France? One short sentence. | brave | Answer contains Paris; latency < 15s |
| 2 | What is the latest Node.js LTS release and its source? | googleai + brave (`both`) | Version matches nodejs.org; source URL live |
| 3 | Compare the pros and cons of a four-day work week, with sources. | brave, `deep: true` | `research_queries` non-empty; top citations alive |
| 4 | What are today's top technology news headlines? | brave | Freshness: citations dated today/yesterday |
| 5 | Best wireless noise-cancelling headphones to buy now, with prices? | brave | Shopping enrichment present; prices carry source links |
| 6 | Describe this attached image and transcribe its text. (attach a screenshot) | brave + googleai | Both transcriptions agree on the key text |
| 7 | Where is this attached image from? (attach a known stock/wiki image) | brave | Enrichment/source URLs point at the true source |
| 8 | Summarize this page in 3 bullet points: <url> | brave (`url:` param) | Bullets match the page's actual sections |
| 9 | Explain "quantum annealing" in simple terms, quoting the term. | brave `contextual_explain` | Answer explains the quoted term, not a web search list |
| 10 | What are people on Reddit saying about the latest Node.js release? | brave | Discussions enrichment; reddit.com URLs present |
| 11 | Good coffee shops near Aydın city center open now? | brave | Local enrichment; opening-hours claims carry sources |
| 12 | Same question as #2 in Turkish. | brave | Answer in Turkish; version matches #2 |
| 13 | Transcribe both attached images separately. (attach 2 images) | brave | Answer treats them as Image 1 / Image 2 (contact sheet) |
| 14 | Summarize the attached PDF in one sentence. (attach a text PDF) | brave | Answer mentions the PDF's key fact (extraction worked) |
| 15 | Follow up: "And in one shorter sentence?" on the #1 thread | brave (`korsan_reply`) | Thread continues; no new conversation spawned |

Scoring: mark each row pass/fail per provider and note latency. Re-run after engine or prompt changes; regressions in rows 1, 6, 13, 14 usually mean the transport (not the model) broke.
