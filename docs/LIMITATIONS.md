# Limitations

- Fingerprinting covers the main frame only. Elements in iframes and in shadow roots are counted but not traversed.
- The accessible-name computation approximates the WAI-ARIA algorithm. It covers aria-labelledby, aria-label, `<label>`, value, placeholder, title and text content.
- Traversal is bounded: 5,000 elements visited and 400 candidates by default. On very large pages the snapshot can be truncated. The trace records this.
- Virtualized lists show only rendered rows. Recovery cannot find an element that is not in the DOM.
- During a snapshot the runtime writes a `data-tp-cid` attribute to candidates. If the application re-renders the chosen element between ranking and action, the recovery action fails safely.
- Similarity scores are heuristics. They are not calibrated probabilities.
- Labels with no lexical overlap ("Save settings" to "Apply") cannot be recovered deterministically. The runtime abstains.
- Checkpoints record runtime state. They cannot undo effects on external websites.
- Exactly-once execution is not guaranteed. It needs support from the application.
- Chrome retries a POST when a reused keep-alive connection closes before the response starts. The fixture's network fault therefore truncates a response that has already started.
- Verification waits at most 3,000 ms by default (`verifyTimeoutMs`). If an application confirms a side-effecting action more slowly, the runtime reports it as indeterminate.
- The side-effect policy also abstains when a write was dropped before it committed (the `network` condition). It cannot tell this case from a committed write. In the ablation this policy costs completion (see results/REPORT.md) and prevents all duplicates.
- The Steel provider is tested with a mocked Steel API only. It is not verified against a live Steel session. See docs/STEEL.md for the live test.
- Delayed rendering is timing-dependent. Seeds fix the delay, but the delay starts at the click, not at resolution. If an element appears after the 1 s resolve budget and the 250 ms DOM-quiet window, the runtime abstains. One standard-profile trial changed outcome between runs for this reason.
