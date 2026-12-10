import { test } from "node:test";
import assert from "node:assert/strict";
import { renderFinancePreview } from "./preview-view.js";

test("dashboard shows fictional Ronda forecast without transaction controls", () => {
  const html = renderFinancePreview();
  assert.match(html,/OBEDIENT/);
  assert.match(html,/dados fictícios/);
  assert.match(html,/3\.400,00/);
  assert.match(html,/5\.000,00/);
  assert.match(html,/1\.600,00/);
  assert.doesNotMatch(html,/<(?:form|button|script)\b/i);
});
