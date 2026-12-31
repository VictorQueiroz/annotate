import assert from "node:assert/strict";
import { test } from "node:test";
import { ESLint } from "eslint";

await test("the project rejects unsafe escape hatches and discarded promises", async () => {
  // In CI the parser normally reuses immutable on-disk source files.
  // This probe needs the in-memory text rather than the actual module.
  const eslint = new ESLint({
    overrideConfig: { languageOptions: { parserOptions: { disallowAutomaticSingleRunInference: true } } },
  });
  const [result] = await eslint.lintText(
    `declare const value: string | undefined;
    value!;
    value as unknown;
    value as any;
    const unsafe = JSON.parse("{}");
    unsafe.member();
    Promise.resolve(1);
    void Promise.resolve(1);
    void (await Promise.resolve(1));`,
    { filePath: "src/required.ts" },
  );
  for (const [line, rule] of [
    [2, "@typescript-eslint/no-non-null-assertion"],
    [3, "no-restricted-syntax"],
    [4, "@typescript-eslint/no-explicit-any"],
    [5, "@typescript-eslint/no-unsafe-assignment"],
    [6, "@typescript-eslint/no-unsafe-member-access"],
    [7, "@typescript-eslint/no-floating-promises"],
    [8, "no-void"],
    [9, "no-void"],
  ] as const) {
    assert.ok(
      result.messages.some((m) => m.line === line && m.ruleId === rule && m.severity === 2),
      rule + ": " + JSON.stringify(result.messages),
    );
  }
});
