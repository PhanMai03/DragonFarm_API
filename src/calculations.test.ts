import assert from "node:assert/strict";
import { test } from "node:test";
import { ExpenseCategory } from "@prisma/client";
import {
  calculateBreakEven,
  calculateCycleFinancialSummary,
  calculateExpenseDebt,
  calculateExpenseSummary,
} from "./calculations";

test("mua trả ngay được xem là đã thanh toán đủ và không còn nợ", () => {
  assert.deepEqual(calculateExpenseDebt({
    isCredit: false,
    amount: 125000,
    payments: [],
  }), { paidAmount: 125000, remainingAmount: 0 });
});

test("cộng nhiều lần trả để tính số nợ còn lại", () => {
  assert.deepEqual(calculateExpenseDebt({
    isCredit: true,
    amount: 500000,
    payments: [{ amount: 125000 }, { amount: 100000 }],
  }), { paidAmount: 225000, remainingAmount: 275000 });
});

test("khoản đã trả đủ không còn dư nợ", () => {
  assert.deepEqual(calculateExpenseDebt({
    isCredit: true,
    amount: 250000,
    payments: [{ amount: 150000 }, { amount: 100000 }],
  }), { paidAmount: 250000, remainingAmount: 0 });
});

test("mua chịu vẫn được tính toàn bộ giá trị vào chi phí đợt", () => {
  const result = calculateBreakEven(0, [{ category: ExpenseCategory.FERTILIZER, amount: 500000 }], 100);
  assert.equal(result.totalCapital, 500000);
});

test("tổng biểu đồ bằng tổng nhóm và có tỷ trọng, số đã trả, số còn nợ", () => {
  const result = calculateExpenseSummary([
    { key: "FERTILIZER", label: "Phân bón", amount: 100, paidAmount: 100, debtAmount: 0 },
    { key: "FERTILIZER", label: "Phân bón", amount: 50, paidAmount: 20, debtAmount: 30 },
    { key: "ELECTRICITY", label: "Điện", amount: 50, paidAmount: 50, debtAmount: 0, count: 2 },
  ], "category");

  assert.equal(result.total, result.groups.reduce((total, group) => total + group.amount, 0));
  assert.equal(result.total, 200);
  assert.equal(result.groups[0].paidAmount, 120);
  assert.equal(result.groups[0].debtAmount, 30);
  assert.equal(result.groups[0].count, 2);
  assert.equal(result.groups.reduce((total, group) => total + group.percent, 0), 100);
});

test("lãi tiền mặt trừ lãi sổ sách bằng tổng nợ còn lại", () => {
  const result = calculateCycleFinancialSummary(
    100,
    [
      { category: ExpenseCategory.FERTILIZER, amount: 1000, isCredit: true, payments: [{ amount: 200 }] },
      { category: ExpenseCategory.LABOR, amount: 100, isCredit: false, payments: [] },
    ],
    [{ gradeAKg: 1, gradeBKg: 0, gradeAPrice: 2000, gradeBPrice: 0 }],
    1,
  );

  assert.equal(result.bookProfit, 800);
  assert.equal(result.cashProfit, 1600);
  assert.equal(result.totalDebt, 800);
  assert.equal(result.cashProfit - result.bookProfit, result.totalDebt);
});
