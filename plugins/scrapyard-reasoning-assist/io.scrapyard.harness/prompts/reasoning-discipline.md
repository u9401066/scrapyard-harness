# Reasoning Stage Discipline

- Ground every hypothesis in observed file lines, diagnostics, or test output before mutating code.
- If you catch yourself reconsidering the same assumption twice without new evidence, stop thinking in circles and execute a targeted read or test.
- Use `reasoning.checkpoint` to anchor multi-step hypotheses across context compactions, and `reasoning.critique` before risky or repeated repair attempts.
