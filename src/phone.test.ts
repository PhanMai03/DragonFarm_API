import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeVietnamesePhone } from "./phone";

test("chuẩn hóa số nội địa 0xxxxxxxxx thành 84xxxxxxxxx", () => {
  assert.equal(normalizeVietnamesePhone("0912 345 678"), "84912345678");
});

test("chấp nhận dạng +84 và dấu phân cách thường gặp", () => {
  assert.equal(normalizeVietnamesePhone("+84 (912) 345-678"), "84912345678");
});

test("từ chối số không đúng định dạng di động Việt Nam", () => {
  assert.equal(normalizeVietnamesePhone("123"), null);
  assert.equal(normalizeVietnamesePhone("+1 202 555 0100"), null);
  assert.equal(normalizeVietnamesePhone(null), null);
});
