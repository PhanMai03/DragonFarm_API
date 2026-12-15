import { ExpenseCategory } from "@prisma/client";

export type CalculationNight = {
  status: string;
  kwhConsumed: number;
  appliedPricePerKwh: number;
};

export type CalculationExpense = { category: ExpenseCategory; amount: number };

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
