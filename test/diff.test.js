import test from "node:test";
import assert from "node:assert/strict";

test("2.3 úplný diff zachová opakování, přesuny, bílé znaky a dlouhé řádky v obou směrech", async () => {
  const { diffLines } = await import("../public/diff.js");
  for (const [a,b] of [
    ["A\nB\nA\n", "A\nA\nB\n"], ["A\r\nB","A\nB"], ["",null], [null,"ž".repeat(300000)],
    ["a\n".repeat(5000)+"konec","b\n".repeat(5000)+"jiný konec"],
  ]) {
    const lines = diffLines(a,b);
    const original = sign => lines.filter(line=>line[0]!==sign).map(line=>line.slice(2));
    assert.deepEqual(original("+"),a===null?[]:a.split("\n"));
    assert.deepEqual(original("-"),b===null?[]:b.split("\n"));
    assert.ok(lines.some(line=>line[0]!==" "));
  }
});
