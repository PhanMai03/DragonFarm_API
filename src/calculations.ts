import { ExpenseCategory } from "@prisma/client";

export type CalculationNight = {
  status: string;
  kwhConsumed: number;
  appliedPricePerKwh: number;
};

export type CalculationExpense = { category: ExpenseCategory; amount: number };

export type ExpenseSummaryLine = {
  key: string;
  label: string;
  amount: number;
  paidAmount: number;
  debtAmount: number;
  count?: number;
};

export type ExpenseSummaryGroupBy = "category" | "month" | "stage";

export type ExpenseDebtInput = {
  isCredit: boolean;
  amount: number;
  payments: Array<{ amount: number }>;
};

export type CalculationExpenseWithPayments = CalculationExpense & ExpenseDebtInput;

export type CalculationHarvest = {
  gradeAKg: number;
  gradeBKg: number;
  gradeAPrice: number;
  gradeBPrice: number;
};

// Tính điện tiêu thụ cho một đêm theo số bóng, công suất và số giờ bật.
export function calculateNightKwh(bulbCount: number, bulbWattage: number, hoursPerNight: number) {
  return (bulbCount * bulbWattage * hoursPerNight) / 1000;
}

// Tính tiền điện của các đêm ACTIVE, đã bao gồm VAT.
export function calculateElectricityCost(nights: CalculationNight[], vatPercent: number) {
  const subtotal = nights
    .filter((night) => night.status === "ACTIVE")
    .reduce((total, night) => total + night.kwhConsumed * night.appliedPricePerKwh, 0);
  return subtotal * (1 + vatPercent / 100);
}

// Tính tổng chi phí theo bốn nhóm nghiệp vụ của DragonFarm.
export function calculateOtherCosts(expenses: CalculationExpense[]) {
  return expenses
    .filter((expense) => ["FERTILIZER", "PESTICIDE", "LABOR", "OTHER"].includes(expense.category))
    .reduce((total, expense) => total + expense.amount, 0);
}

// Tính số đã trả và còn nợ của một khoản chi mua chịu.
export function calculateExpenseDebt(expense: ExpenseDebtInput) {
  const paidAmount = expense.isCredit
    ? expense.payments.reduce((total, payment) => total + payment.amount, 0)
    : expense.amount;
  return { paidAmount, remainingAmount: expense.amount - paidAmount };
}

// Gộp chi phí theo nhóm, tính tỷ trọng và bảo đảm tổng được lấy từ chính các nhóm.
export function calculateExpenseSummary(lines: ExpenseSummaryLine[], groupBy: ExpenseSummaryGroupBy) {
  const grouped = new Map<string, Omit<ExpenseSummaryLine, "count"> & { count: number }>();
  for (const line of lines) {
    const group = grouped.get(line.key);
    if (group) {
      group.amount += line.amount;
      group.paidAmount += line.paidAmount;
      group.debtAmount += line.debtAmount;
      group.count += line.count ?? 1;
    } else {
      grouped.set(line.key, {
        key: line.key,
        label: line.label,
        amount: line.amount,
        paidAmount: line.paidAmount,
        debtAmount: line.debtAmount,
        count: line.count ?? 1,
      });
    }
  }
  const groups = [...grouped.values()].sort((first, second) =>
    second.amount - first.amount || first.label.localeCompare(second.label, "vi"),
  );
  const total = groups.reduce((sum, group) => sum + group.amount, 0);
  return {
    groupBy,
    total,
    groups: groups.map((group) => ({
      ...group,
      percent: total > 0 ? (group.amount / total) * 100 : 0,
    })),
  };
}

// Tính tổng vốn và giá hòa vốn dựa trên sản lượng dự kiến.
export function calculateBreakEven(electricityCost: number, expenses: CalculationExpense[], estimatedYieldKg: number) {
  const totalCapital = electricityCost + calculateOtherCosts(expenses);
  return {
    totalCapital,
    breakEvenPrice: estimatedYieldKg > 0 ? Math.ceil(totalCapital / estimatedYieldKg) : null,
  };
}

// Tính doanh thu và lãi/lỗ từ sản lượng loại A, loại B.
export function calculateProfit(harvests: CalculationHarvest[], totalCapital: number) {
  const revenue = harvests.reduce(
    (total, harvest) => total + harvest.gradeAKg * harvest.gradeAPrice + harvest.gradeBKg * harvest.gradeBPrice,
    0,
  );
  return { revenue, profit: revenue - totalCapital };
}

// Tính thống nhất lãi sổ sách, lãi tiền mặt và dư nợ của một đợt.
export function calculateCycleFinancialSummary(
  electricityCost: number,
  expenses: CalculationExpenseWithPayments[],
  harvests: CalculationHarvest[],
  estimatedYieldKg: number,
) {
  const breakEven = calculateBreakEven(electricityCost, expenses, estimatedYieldKg);
  const profit = calculateProfit(harvests, breakEven.totalCapital);
  const debts = expenses.map((expense) => calculateExpenseDebt(expense));
  const cashCosts = debts.reduce((total, debt) => total + debt.paidAmount, 0);
  const totalDebt = expenses.reduce((total, expense, index) =>
    total + (expense.isCredit ? Math.max(0, debts[index].remainingAmount) : 0), 0);

  return {
    ...breakEven,
    revenue: profit.revenue,
    profit: profit.profit,
    bookProfit: profit.profit,
    cashProfit: profit.revenue - electricityCost - cashCosts,
    totalDebt,
  };
}
