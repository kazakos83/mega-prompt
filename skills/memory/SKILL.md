# Memory skill

The three-layer hybrid memory (Tier 3). How agents recall what the user told
them across sessions.

## When to use

The orchestrator builds a "Relevant memories" block automatically on every turn,
so agents usually don't invoke this directly. Understand the model:

- Layer 1 — keyword search (FTS5) over stored facts.
- Layer 2 — semantic similarity via embeddings (catches fuzzy recall:
  "that lawyer I mentioned a few weeks ago").
- Layer 3 — salience-weighted ranking, with pinned memories always boosted.

The three result sets are merged, deduped, and the top 10 are injected into the
agent's context. After the response, a relevance feedback step bumps the
salience of memories the agent actually used.

## Rules

- Tier 3 needs GEMINI_API_KEY (for both fact extraction and embeddings).
- A consolidation job extracts facts from recent conversations every 30 minutes.
- Old, unused, unpinned memories slowly decay. Pin anything that must persist.
- If an agent learns a durable fact mid-conversation, it should state it plainly
  so the extraction job captures it cleanly.
