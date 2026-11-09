---
name: Dependency security and styling compatibility
description: Why the styling toolchain moved off Tailwind 3 and how to avoid accessibility regressions when maintaining compatibility.
---

The styling toolchain must not reintroduce the unpatched `braces` dependency through Tailwind 3's globbing and file-watching dependencies. Prefer the maintained Tailwind 4 toolchain rather than an unverified fork or hiding the finding.

**Why:** At remediation time, the latest Tailwind 3, micromatch, and braces releases still carried the stack-exhaustion advisory; updating within those release lines could not remove it.

**How to apply:** Check the actual resolved graph and audit when changing build dependencies. Preserve the existing theme and component behavior rather than treating a security upgrade as a redesign.

Tailwind 4 merges custom utilities with built-ins instead of reliably replacing them. A compatibility utility named `outline-none` can still become `outline-style: none` unless the transparent outline explicitly wins.

**Why:** Removing the transparent outline also removes the focus indication in forced-colors mode; a passing CSS build does not detect this.

**How to apply:** Verify computed browser styles, including focus variants, after changing compatibility utilities; do not rely solely on generated stylesheet text.

Keep one authoritative npm lockfile per independently installed app; do not retain stale lockfiles from an unused package manager.

**Why:** Dependency audits scan committed lockfiles, not just installed packages. A stale alternate lockfile can report vulnerabilities already fixed in the active dependency graph, while companion apps can independently retain real vulnerable dependencies.

**How to apply:** Audit every app's own lockfile and installed graph. Remove obsolete alternate-manager lockfiles only after confirming the project does not use that manager. Include companion preview tooling when checking for unpatched `braces`.

Use Zod's patched v4 implementation rather than reverting to v3 imports to resolve adapter incompatibilities.

**Why:** The oversized-collection memory-exhaustion advisory has no patched Zod 3 release; its first fix is 4.6.6. Merely making types compile against the v3 compatibility implementation would not address the vulnerable validation behavior.

**How to apply:** Upgrade schema-generation and form-resolver adapters together. Check runtime validation, field errors, and defaults as well as TypeScript when updating Zod.
