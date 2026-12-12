import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Evaluate the actual log calls without starting the database, OAuth or Gmail.
// In particular, a safe message plus an unsafe second error argument must fail.
const cases = [
  ["services/GoogleAuthService.ts", "Google sign-in rejected", "reason=domain_mismatch"],
  ["middleware/adminGuard.ts", "Unauthorized admin access attempt", "reason=domain_mismatch"],
  ["services/EnvelopeSendService.ts", "Failed to send email", "signer 42"],
  ["routes/envelopeAdmin.ts", "Failed to send reply", "signer 42"],
  ["services/NotificationService.ts", "Failed to send signed notification", "envelope 17"],
  ["routes/resend.ts", "Failed to resend email", "signer 42"],
] as const;

for (const [file, prefix, expectedContext] of cases) {
  test(`${file}: ${prefix} logs only safe diagnostic context`, () => {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        /^console\.(warn|error)$/.test(node.expression.getText(ast)) &&
        node.arguments[0]?.getText(ast).includes(prefix)
      ) {
        calls.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
    assert.equal(calls.length, 1, "The target log call must still exist");

    const email = "private.person@example.test";
    const signer = { id: 42, email };
    const err = Object.assign(new Error(`Delivery rejected for ${email}`), {
      response: { data: { recipient: email } },
      config: { body: email },
    });
    const captured: unknown[][] = [];
    const capture = (...args: unknown[]) => captured.push(args);
    runInNewContext(calls[0].getText(ast), {
      console: { warn: capture, error: capture },
      signer,
      s: signer,
      claimedSigner: signer,
      envelope: { id: 17 },
      projected: { email, hd: email, email_verified: false },
      userEmail: email,
      req: { method: "GET", path: `/api/${email}` },
      reason: "domain_mismatch",
      err,
    });
    assert.equal(captured.length, 1);
    assert.equal(captured[0].length, 1, "Do not append raw errors or request objects");
    assert.equal(typeof captured[0][0], "string");
    const message = captured[0][0] as string;
    assert.ok(message.includes(expectedContext));
    assert.ok(!message.includes(email), "Must not log a personal email address");
    assert.ok(!message.includes("@"), "Must not log even a masked email address");
  });
}
