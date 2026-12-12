---
name: Word-for-word code split method
description: How the approved clean-up split large React pages and services without behaviour change, and the checks that proved it.
---
Rule: move code verbatim; prove it, don't eyeball it.

**Why:** the user's clean-up discipline forbids behaviour change in moves; diffs of hand-edited JSX are unreliable.

**How to apply:**
- React pages: use the TypeScript checker to list each JSX section's free identifiers that are declared inside the component; pass those as props with the same names so the JSX body is byte-identical. Map huge inferred types to named aliases; never emit `any` (size guard counts it).
- Verify each moved body with `cmp` after stripping indentation. Don't filter `<>`/`</>` lines in the comparison, because original bodies may contain fragments.
- Services: keep the original module as a facade with explicit re-export lists, not `export *`, so newly exported internals don't leak. Compare the runtime export keys before and after.
- Prune now-unused imports by reading `tsc --noUnusedLocals` output, and leave the locals that were already unused before the move.
- A new browser test per split area should target testids that no existing spec covers. Check the existing UI rules first, e.g. remove-signer is disabled when an envelope has only one signer.
